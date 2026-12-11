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
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { ToolEvent } from './transcript'

/** The keys the view forwards as they are. */
export const KEYS = {
  /** Interrupts a turn; in a dialog, cancels it. */
  esc: '\x1b',
  enter: '\r',
  /** Claude Code's mode switch (manual, accept edits, plan, auto). */
  shiftTab: '\x1b[Z',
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

export type AskMenu = { question: string; options: AskOption[] }

const QUESTION = /^\s{0,3}(Do you want to .+\?)$/
const OPTION = /^\s{0,3}(❯\s+|\s{2})?([1-9])\.\s+(\S.*)$/
const CONTINUED = /^\s{5,}\S/
const FOOTER = /^\s{0,3}Esc to cancel\b/
/** A dialog's top edge: a row drawn of one line character across. */
const RULE = /^\s*[─━]{20,}\s*$/

/**
 * The permission menu the screen ends with, or undefined when it doesn't end with one that can be
 * read for sure. `rows` are the screen's rows, top to bottom. `expect` is text the dialog must show
 * above its question (`askEvidence`), compared without white space, as the dialog wraps it.
 */
export function readAskMenu(rows: string[], expect?: string): AskMenu | undefined {
  const lines = rows.map(r => r.replace(/\s+$/, ''))
  let end = lines.length
  while (end > 0 && !lines[end - 1]) end--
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
  if (expect !== undefined) {
    let top = q - 1
    while (top >= 0 && !RULE.test(lines[top])) top--
    const shown = squeeze(lines.slice(top + 1, q + 1).join(''))
    const wanted = squeeze(expect)
    if (!wanted || !shown.includes(wanted)) return undefined
  }
  return { question: QUESTION.exec(lines[q])![1], options }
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

/**
 * The key that answers `option`, if the menu on screen now still has it, under the same digit and
 * label: read again right before a key is sent, so what was clicked is what gets answered.
 */
export function answerKey(now: AskMenu | undefined, option: AskOption): string | undefined {
  const same = now?.options.find(o => o.key === option.key)
  return same && same.label === option.label ? same.key : undefined
}
