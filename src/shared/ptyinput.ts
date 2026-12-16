// What the Conversation view types into a session's terminal, and how it reads an ask off the
// screen before it answers one. The terminal stays the session's source of truth (the spike,
// CORK-170): the composer and the ask's buttons only send keys to the agent's TUI through its pty,
// as a person at the terminal would.
//
// Text goes in as a bracketed paste and then Enter, which Claude Code and Codex both take as one
// message, newlines and all (both turn the paste mode on; tried with claude 2.1.332 and codex
// 0.176.0). A permission ask is answered with its menu's digit, which picks that option at once in
// Claude Code. A wrong digit would answer the ask the wrong way, so a key is only ever sent for an
// option read off the screen as it is now: the menu must be the last thing on the screen, under its
// question, numbered from 1 with one option focused, and the call it asks about must be shown above
// it. Anything else (another dialog, a menu without numbers, a screen that is half drawn) is no
// match, and the person answers in the terminal.
//
// A question the agent asks with its options (Claude Code's AskUserQuestion) is a dialog of its
// own, read the same way by `readQuestionMenu`: a row of the questions' tabs under the dialog's top
// edge, the question, its options numbered from 1 (each with its description under it, and a box
// to tick when several can be picked), a last option to type an answer of one's own, then *Chat
// about this* and the dialog's foot (captured from 2.1.332). A digit picks a single-choice option
// and goes on to the next question, ticks or unticks a multiple-choice one, and Right goes to the
// next question; once the last is answered, a review of the answers asks to submit them. A digit
// typed while the pointer is on the free answer goes into its text instead, so no key is sent
// unless the pointer is on one of the options the view offers.
//
// After a turn, Claude Code may suggest the person's next prompt, drawn faint in its empty box,
// which Tab takes there; `readClaudeSuggestion` reads it so the composer can offer it the same way.
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { ToolEvent } from './transcript'

/** The keys the view forwards as they are. */
export const KEYS = {
  /** Interrupts a turn; in a dialog, cancels it. */
  esc: '\x1b',
  enter: '\r',
  /** Claude Code's mode switch (manual, accept edits, plan, auto). */
  shiftTab: '\x1b[Z',
  /** In a dialog of several questions, the next one. */
  right: '\x1b[C',
} as const

/**
 * A message as the TUI takes it: a bracketed paste, then Enter. The text loses any escape
 * character, so nothing in it can end the paste early or act as a key; line ends become `\n`.
 */
export function pasteInput(text: string): string {
  return pasteText(text) + KEYS.enter
}

/** Text as one bracketed paste, with no Enter after it (`pasteInput` says what is taken out). */
export function pasteText(text: string): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(/\x1b/g, '')
  return `\x1b[200~${clean}\x1b[201~`
}

/** One option of a permission menu, as the screen shows it. */
export type AskOption = {
  /** What picks it: its digit. */
  key: string
  label: string
  /** The menu's pointer is on it. */
  focused: boolean
}

export type AskMenu = {
  question: string
  options: AskOption[]
  /**
   * The dialog's first lines under its top edge, what it asks about: its kind (`Edit file`, `Bash
   * command`) and its subject (the file, the command). None when the top edge isn't on the screen.
   */
  head?: string[]
}

const QUESTION = /^\s{0,3}(Do you want to .+\?)$/
const OPTION = /^\s{0,3}(❯\s+|\s{2})?([1-9])\.\s+(\S.*)$/
const CONTINUED = /^\s{5,}\S/
const FOOTER = /^\s{0,3}Esc to cancel\b/
/** A dialog's top edge: a row drawn of one line character across. */
const RULE = /^\s*[─━]{20,}\s*$/
/**
 * The row a session with a name (`--name`, as Corkboard starts them) has under its dialog or its
 * prompt box: a rule with the name in it, near its right end (captured from 2.1.332).
 */
const NAME_RULE = /^\s*[─━]{3,} \S.* [─━]+\s*$/

/** Where a screen's own content ends: past its last row that isn't empty or the session's name. */
function contentEnd(lines: string[]): number {
  let end = lines.length
  while (end > 0 && (!lines[end - 1] || NAME_RULE.test(lines[end - 1]))) end--
  return end
}

/** The dashed rows a dialog draws around a diff or a command. */
const DASHES = /^[╌┄┈─\s]+$/
/** A line of advice a dialog may add under its kind, which says nothing of the call. */
const TIP = /^Tip:\s/

/**
 * The permission menu the screen ends with, or undefined when it doesn't end with one that can be
 * read for sure. `rows` are the screen's rows, top to bottom. `expect` is text the dialog must show
 * above its question (`askEvidence`), compared without white space, as the dialog wraps it.
 */
export function readAskMenu(rows: string[], expect?: string): AskMenu | undefined {
  const lines = rows.map(r => r.replace(/\s+$/, ''))
  let end = contentEnd(lines)
  if (end > 0 && FOOTER.test(lines[end - 1])) {
    end--
    while (end > 0 && !lines[end - 1]) end--
  }
  let q = end - 1
  while (q >= 0 && !QUESTION.test(lines[q])) q--
  if (q < 0) return undefined
  const options: AskOption[] = []
  for (const line of lines.slice(q + 1, end)) {
    const option = OPTION.exec(line)
    if (option) {
      options.push({ key: option[2], label: option[3].trim(), focused: !!option[1]?.startsWith('❯') })
      continue
    }
    // A long label wraps onto rows indented under it; anything else under the question is no menu.
    if (!options.length || !CONTINUED.test(line)) return undefined
    options[options.length - 1].label += ` ${line.trim()}`
  }
  if (options.length < 2 || options.some((o, i) => o.key !== String(i + 1))) return undefined
  if (options.filter(o => o.focused).length !== 1) return undefined
  let top = q - 1
  while (top >= 0 && !RULE.test(lines[top])) top--
  if (expect !== undefined) {
    const shown = squeeze(lines.slice(top + 1, q + 1).join(''))
    const wanted = squeeze(expect)
    if (!wanted || !shown.includes(wanted)) return undefined
  }
  const head = top < 0 ? [] : lines.slice(top + 1, q).map(l => l.trim()).filter(l => l && !DASHES.test(l) && !TIP.test(l)).slice(0, 2)
  return { question: QUESTION.exec(lines[q])![1], options, ...(head.length ? { head } : {}) }
}

/**
 * Whether two reads of the screen show the same dialog: the same question, the same head, and the
 * same options under the same digits. The pointer may have moved between them.
 */
export function sameAsk(a: AskMenu | undefined, b: AskMenu | undefined): boolean {
  if (!a || !b || a.question !== b.question || (a.head ?? []).join('\n') !== (b.head ?? []).join('\n')) return false
  return a.options.length === b.options.length && a.options.every((o, i) => o.key === b.options[i].key && o.label === b.options[i].label)
}

const squeeze = (s: string) => s.replace(/\s+/g, '')

/**
 * What a call's permission dialog shows of it, for `readAskMenu` to find there: a command's start,
 * a file's name. Undefined for a call whose dialog isn't known to show its title (a board tool, the
 * rest): its menu is matched on its own.
 */
export function askEvidence(tool: Pick<ToolEvent, 'kind' | 'name' | 'title'>): string | undefined {
  const title = tool.title.replace(/…$/, '').trim()
  if (tool.kind === 'bash') return title.slice(0, 40) || undefined
  if (tool.kind === 'edit' || (tool.kind === 'read' && tool.name === 'Read')) return title.split(/[\\/]/).pop() || undefined
  return undefined
}

/** The modes Claude Code's footer names, by its words for them, and the mode's own name. */
const FOOTER_MODES: Record<string, string> = {
  'manual mode': 'manual',
  'accept edits': 'acceptEdits',
  'plan mode': 'plan',
  'auto mode': 'auto',
  'bypass permissions': 'bypassPermissions',
}
const FOOTER_MODE = /^\s{0,4}(?:⏸|⏵⏵|⏵)\s+(.+?) on(?:\s|$)/
const SHORTCUTS = /^\s{0,4}\? for shortcuts\b/

/**
 * The permission mode Claude Code's footer shows, by the mode's own name (`acceptEdits`), or
 * undefined when the screen doesn't end with that footer as it is known. Shift+Tab switches the
 * mode without a line in the transcript, so the footer is where a switch shows at once. It is the
 * row under the prompt box's bottom edge: `⏵⏵ accept edits on (shift+tab to cycle)`, `⏸ manual
 * mode on · ? for shortcuts` (2.1.332); a build whose default mode has no words shows only `? for
 * shortcuts` there. Words not in the list (a row half drawn, a mode not known here) are no match.
 */
export function readClaudeMode(rows: string[]): string | undefined {
  const lines = rows.map(r => r.replace(/\s+$/, ''))
  let end = lines.length
  while (end > 0 && !lines[end - 1]) end--
  let rule = end - 1
  while (rule >= 0 && rule >= end - 4 && !RULE.test(lines[rule])) rule--
  if (rule < 0 || rule < end - 4) return undefined
  const footer = lines.slice(rule + 1, end)
  for (const line of footer) {
    const words = FOOTER_MODE.exec(line)?.[1]
    if (words) return FOOTER_MODES[words]
  }
  return footer.some(l => SHORTCUTS.test(l)) ? 'default' : undefined
}

/** A rule that starts a row: the prompt box's edges, the top one with the session's name at its end. */
const EDGE = /^\s*[─━]{20,}/
/** The prompt box's first row: its `❯` (a non-breaking space after it in 2.1.332), then the input. */
const PROMPT = /^(\s{0,2}[❯>][\s ])/
/** Claude Code's placeholder in an empty box of a new session, faint too, which is no suggestion. */
const PLACEHOLDER = /^Try "/

/**
 * The prompt Claude Code suggests in its empty prompt box, or undefined when it shows none. After
 * a turn it may predict the person's next message and draw it in the box, faint, where Tab takes it
 * (2.1.332). What is typed is drawn in the usual colour, so the box's text is a suggestion only when
 * every character of it is faint: `faint` is the screen again with only its faint characters, each
 * other one a space (src/renderer/src/screens.ts). The box is the rows between the last two rules
 * near the screen's foot, under which only its footer may be; a long suggestion wraps onto its rows.
 */
export function readClaudeSuggestion(rows: string[], faint: string[]): string | undefined {
  const lines = rows.map(r => r.replace(/\s+$/, ''))
  let end = lines.length
  while (end > 0 && !lines[end - 1]) end--
  let bottom = end - 1
  while (bottom >= 0 && bottom >= end - 6 && !EDGE.test(lines[bottom])) bottom--
  if (bottom < 0 || bottom < end - 6) return undefined
  let top = bottom - 1
  while (top >= 0 && !EDGE.test(lines[top])) top--
  if (top < 0 || bottom - top < 2) return undefined
  const prompt = PROMPT.exec(lines[top + 1])?.[1]
  if (!prompt) return undefined
  const box = (from: string[]) =>
    from
      .slice(top + 1, bottom)
      .map(r => (r ?? '').slice(prompt.length))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  const text = box(lines)
  if (!text || PLACEHOLDER.test(text) || box(faint) !== text) return undefined
  return text
}

/**
 * The key that answers `option`, if the menu on screen now still has it, under the same digit and
 * label: read again right before a key is sent, so what was clicked is what gets answered.
 */
export function answerKey(now: AskMenu | undefined, option: AskOption): string | undefined {
  const same = now?.options.find(o => o.key === option.key)
  return same && same.label === option.label ? same.key : undefined
}

/** One option of a question the agent asks, as the screen shows it. */
export type QuestionOption = AskOption & {
  /** The line under its label. */
  description?: string
  /** Ticked, in a question that takes several answers. */
  checked?: boolean
}

/**
 * A question the agent asks, read off the screen: `pick` takes one option (its digit picks it),
 * `toggle` several (its digit ticks it), `review` is the last step of several questions, which
 * submits the answers.
 */
export type QuestionMenu = {
  kind: 'pick' | 'toggle' | 'review'
  question: string
  /** The options the view offers: not the free answer, nor *Chat about this*. */
  options: QuestionOption[]
  /** The dialog has several questions, and Right goes on to the next one. */
  tabs: boolean
  /** The pointer is on an offered option, so a digit is taken as one (not typed into the free answer). */
  ready: boolean
  /** The answers a review shows, a question each. */
  review?: { question: string; answer: string }[]
}

const Q_OPTION = /^\s?(❯\s+|\s{2})([1-9])\.\s+(?:\[([ ✔])\]\s+)?(\S.*)$/
const Q_CHAT = /^\s?(❯\s+|\s{2})([1-9])\.\s+Chat about this$/
const Q_DESCRIPTION = /^\s{5,}\S/
const Q_SUBMIT = /^\s?(❯\s*|\s{2,})Submit$/
const Q_FOOTER = /^\s?Enter to select\b/
/** The row of the questions' tabs: a box for each (`☐` to answer, `☒` answered), arrows when several. */
const Q_TABS = /^\s?(←\s+)?[☐☒]\s+\S/
const Q_REVIEW = /^\s?Review your answers$/

/**
 * The question the screen ends with, as Claude Code's AskUserQuestion dialog draws it, or undefined
 * when the screen doesn't end with one that can be read for sure. `rows` are the screen's rows, top
 * to bottom.
 */
export function readQuestionMenu(rows: string[]): QuestionMenu | undefined {
  const lines = rows.map(r => r.replace(/\s+$/, ''))
  const end = contentEnd(lines)
  if (end > 0 && Q_FOOTER.test(lines[end - 1])) return readQuestion(lines, end - 1)
  return readReview(lines, end)
}

/** The dialog's top: its tabs row, right under its edge, searched from row `at` up. Its index, or -1. */
function tabsAbove(lines: string[], at: number): number {
  let i = at
  while (i >= 0 && !Q_TABS.test(lines[i])) i--
  return i > 0 && RULE.test(lines[i - 1]) ? i : -1
}

/** A question over its options, the dialog's foot at row `foot`. */
function readQuestion(lines: string[], foot: number): QuestionMenu | undefined {
  let i = foot - 1
  while (i >= 0 && !lines[i]) i--
  let chatFocused = false
  let chatKey: string | undefined
  const chat = Q_CHAT.exec(lines[i] ?? '')
  if (chat) {
    chatFocused = chat[1].startsWith('❯')
    chatKey = chat[2]
    i--
  }
  if (!RULE.test(lines[i] ?? '')) return undefined
  const bottom = i
  const top = tabsAbove(lines, bottom - 1)
  if (top < 0) return undefined
  // The question: the rows of text after the tabs (it may wrap), then the options.
  let at = top + 1
  while (at < bottom && !lines[at]) at++
  const text: string[] = []
  while (at < bottom && lines[at] && !Q_OPTION.test(lines[at])) text.push(lines[at++].trim())
  while (at < bottom && !lines[at]) at++
  if (!text.length) return undefined
  const all: QuestionOption[] = []
  let submitFocused = false
  for (const line of lines.slice(at, bottom)) {
    const option = Q_OPTION.exec(line)
    if (option) {
      all.push({
        key: option[2],
        label: option[4].trim(),
        focused: option[1].startsWith('❯'),
        ...(option[3] !== undefined ? { checked: option[3] === '✔' } : {}),
      })
      continue
    }
    // A multiple-choice question's own *Submit* row, under its options.
    const submit = Q_SUBMIT.exec(line)
    if (submit && all.length && all.every(o => o.checked !== undefined)) {
      submitFocused = submit[1].startsWith('❯')
      continue
    }
    if (!all.length || !Q_DESCRIPTION.test(line)) return undefined
    const last = all[all.length - 1]
    last.description = last.description ? `${last.description} ${line.trim()}` : line.trim()
  }
  if (all.some((o, n) => o.key !== String(n + 1))) return undefined
  if (chatKey !== undefined && chatKey !== String(all.length + 1)) return undefined
  if (all.filter(o => o.focused).length + (chatFocused ? 1 : 0) + (submitFocused ? 1 : 0) !== 1) return undefined
  const toggles = all.filter(o => o.checked !== undefined).length
  if (toggles && toggles !== all.length) return undefined
  // The last option is the free answer, typed: never offered.
  const options = all.slice(0, -1)
  if (options.length < 2) return undefined
  return {
    kind: toggles ? 'toggle' : 'pick',
    question: text.join(' '),
    options,
    tabs: lines[top].includes('→'),
    ready: options.some(o => o.focused),
  }
}

/** The review of several answers: its menu (*Submit answers*, *Cancel*) ends the screen at row `end`. */
function readReview(lines: string[], end: number): QuestionMenu | undefined {
  let i = end - 1
  while (i >= 0 && Q_OPTION.test(lines[i])) i--
  const options: QuestionOption[] = []
  for (const line of lines.slice(i + 1, end)) {
    const option = Q_OPTION.exec(line)!
    if (option[3] !== undefined) return undefined
    options.push({ key: option[2], label: option[4].trim(), focused: option[1].startsWith('❯') })
  }
  if (options.length < 2 || options.some((o, n) => o.key !== String(n + 1))) return undefined
  if (options.filter(o => o.focused).length !== 1) return undefined
  // The answers above it, up to its heading: each question, and its answer under it.
  const review: { question: string; answer: string }[] = []
  for (; i >= 0 && !Q_REVIEW.test(lines[i]); i--) {
    const line = lines[i]
    if (!line) continue
    const answer = /^\s+→\s+(.*)$/.exec(line)
    const question = /^\s?●\s+(.*)$/.exec(line)
    if (answer) review.unshift({ question: '', answer: answer[1].trim() })
    else if (question && review.length && !review[0].question) review[0].question = question[1].trim()
    else return undefined
  }
  if (i < 0 || tabsAbove(lines, i - 1) < 0 || !review.length || review.some(r => !r.question)) return undefined
  return { kind: 'review', question: 'Review your answers', options, tabs: true, ready: true, review }
}

/**
 * The key that answers `option` of the question clicked (`before`), if the screen's question now is
 * still that one, with that option under the same digit and label, and the pointer on an offered
 * option: read again right before a key is sent.
 */
export function questionKey(now: QuestionMenu | undefined, before: QuestionMenu, option: QuestionOption): string | undefined {
  if (!now?.ready || now.kind !== before.kind || now.question !== before.question) return undefined
  const same = now.options.find(o => o.key === option.key)
  return same && same.label === option.label ? same.key : undefined
}

/** The key that goes on to the next question (Right), from a multiple-choice question still on screen. */
export function nextQuestionKey(now: QuestionMenu | undefined, before: QuestionMenu): string | undefined {
  if (!now?.ready || now.kind !== 'toggle' || !now.tabs || now.question !== before.question) return undefined
  return KEYS.right
}
