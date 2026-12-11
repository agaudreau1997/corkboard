// What the Conversation view of a session draws, worked out from its transcript's events
// (src/shared/transcript.ts) before any of it is drawn: which sessions have the view, the folded
// line of a tool call, runs of calls folded into one line, an edit's diff as numbered lines, the
// recent part of a long session, and whether a turn still runs or a call waits for an answer.
//
// A session works in runs of calls between two things it says (a few commands, a read, a search),
// and a line each buried what it said under them: a run of two calls or more is one line, `Ran 4
// commands and read 1 file`, which opens into the calls' own lines (one that failed folds in too,
// and the run's line says how many did). An edit is never folded in: its diff is what people look
// for in a conversation, so it stays on a line of its own and breaks the run, as a question to the
// person does (the question and its answer are what the person said). Nor is a call still
// running: the run folds what has ended, and the live call stays on its own line under it (with its
// ask, when it waits for an answer), to go into the run once it ends.
//
// The transcript alone can't say that a turn is running, nor that a tool call waits for the person
// rather than running (the spike, CORK-170): both come from the tab's status (the companion mod's
// reports, or the terminal's title), read with the events the transcript has so far. A question
// the agent asks the person (Claude Code's AskUserQuestion) isn't in the transcript at all until it
// is answered, so the view reads it off the terminal's screen while it is asked.
//
// Nor does it say how the session's cards moved: those lines come from the board itself (the
// window's store sees every change to a card, whoever made it: a board tool, the window, an agent
// editing the file by hand), are stamped with the time they were seen, and go in among the
// transcript's events by time (`conversationItems`).
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { AgentDefinition } from './agents'
import type { QuestionMenu } from './ptyinput'
import type { DiffLine } from './changes'
import type { ToolEvent, TranscriptEvent } from './transcript'
import type { BoardMeta, Card, PtyInfo, TerminalStatus } from './types'

/** Events the view keeps of a session it follows; the main process keeps as many for a late window. */
export const KEPT_EVENTS = 2000
/** Lines drawn at first, and added by each *Show earlier*: a long session draws its recent part. */
export const SHOWN_STEP = 150

/**
 * Whether a session has a Conversation view: an agent that keeps a transcript, run here (a cloud
 * session's transcript is on claude.ai), with the session id its transcript is named by.
 */
export function hasConversation(info: Pick<PtyInfo, 'kind' | 'sessionId'>, agent: AgentDefinition): boolean {
  return !!agent.transcript && !!info.sessionId && (info.kind === 'local' || info.kind === 'local-worktree')
}

/** Moves a session's view keeps, the oldest dropped first. */
export const KEPT_MOVES = 500

/**
 * A change to one of a session's cards, as a line of its conversation: moved from a list to
 * another, archived or restored, taken into the session or let go of. Its card's id, title and Jira
 * key are as they were then (the line still names a card since gone); its lists are by title.
 */
export type CardMove = {
  id: string
  /** When the window saw it (ISO). */
  at: string
  kind: 'move' | 'archive' | 'restore' | 'adopt' | 'release'
  card: string
  title: string
  jira?: string
  /** The list it left (a move). */
  from?: string
  /** The list it went to (a move), or the one it is in (the others). */
  to?: string
}

/** A list's title on its board, or what a card in no list is. */
export function listName(meta: Pick<BoardMeta, 'lists'>, list: string | null): string {
  if (list === null) return 'Map only'
  return meta.lists.find(l => l.id === list)?.title ?? list
}

/** How a card changed, when it is one its session's conversation shows: its list, or archived. */
export function cardMove(meta: Pick<BoardMeta, 'lists'>, before: Card, after: Card): Omit<CardMove, 'id' | 'at'> | undefined {
  const card = { card: after.id, title: after.title, ...(after.jira ? { jira: after.jira } : {}) }
  if (!!before.archived !== !!after.archived) {
    return { kind: after.archived ? 'archive' : 'restore', ...card, to: listName(meta, after.list) }
  }
  if (before.list === after.list) return undefined
  return { kind: 'move', ...card, from: listName(meta, before.list), to: listName(meta, after.list) }
}

/** The cards a session took and let go of, between two readings of its card ids. */
export function heldChange(before: string[] | undefined, after: string[] | undefined): { adopted: string[]; released: string[] } {
  const was = before ?? []
  const now = after ?? []
  return { adopted: now.filter(id => !was.includes(id)), released: was.filter(id => !now.includes(id)) }
}

/**
 * How the view names a card: its id, and in a work project its Jira key after it, as the companion
 * mod's pane does. Only on screen: nothing here goes to the code repo or the clipboard.
 */
export function cardLabel(card: { id: string; jira?: string }, work: boolean): string {
  return work && card.jira ? `${card.id} (${card.jira})` : card.id
}

/** A card move's words between its card and its lists (a card taken or let go of names its list when known). */
export function moveWords(move: Pick<CardMove, 'kind' | 'to'>): string {
  const inList = move.to ? ', in' : ''
  switch (move.kind) {
    case 'move':
      return 'moved from'
    case 'archive':
      return 'archived from'
    case 'restore':
      return 'restored to'
    case 'adopt':
      return `joined the session${inList}`
    case 'release':
      return `left the session${inList}`
  }
}

/**
 * One line of the conversation: an event, a run of calls folded into one line (`Ran 2 commands and
 * read 1 file`), which opens into each of them, or a card move.
 */
export type ConversationItem =
  | { t: 'event'; event: TranscriptEvent }
  | { t: 'tools'; id: string; tools: ToolEvent[] }
  | { t: 'move'; move: CardMove }

/** A call a run folds: one that has ended, and isn't an edit or a question to the person. */
const foldable = (e: TranscriptEvent): e is ToolEvent => e.t === 'tool' && !e.pending && e.kind !== 'edit' && e.kind !== 'ask'

/** An ISO time as a number to compare, NaN when there is none. */
const timeOf = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN)

/**
 * The events as the view's lines: two calls or more in a row that a run folds (ended, neither an
 * edit nor a question) become one line; a turn's end is no line of its own, and ends a run. A run's
 * line keeps its first call's id, so it stays the same line (opened or not) as the run grows.
 *
 * The card moves go in by time: before the first event written after them, so a board tool's move
 * follows its call's line, and a move breaks a run. An event with no time of its own is
 * as late as the one before it; moves after every event close the list.
 */
export function conversationItems(events: TranscriptEvent[], moves: CardMove[] = []): ConversationItem[] {
  const items: ConversationItem[] = []
  const pending = moves
    .map((move, i) => ({ move, i, at: timeOf(move.at) }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
  let next = 0
  let run: ToolEvent[] = []
  const flush = () => {
    if (run.length > 1) items.push({ t: 'tools', id: `tools:${run[0].id}`, tools: run })
    else for (const event of run) items.push({ t: 'event', event })
    run = []
  }
  const movesBefore = (at: number) => {
    if (next >= pending.length || !(pending[next].at < at)) return
    flush()
    while (next < pending.length && pending[next].at < at) items.push({ t: 'move', move: pending[next++].move })
  }
  for (const event of events) {
    const at = timeOf(event.at)
    if (!Number.isNaN(at)) movesBefore(at)
    if (foldable(event)) {
      run.push(event)
      continue
    }
    flush()
    if (event.t !== 'turn') items.push({ t: 'event', event })
  }
  flush()
  while (next < pending.length) items.push({ t: 'move', move: pending[next++].move })
  return items
}

/** What one sort of call in a run did, `n` times: `ran 3 commands`, `read 1 file`. */
function runClause(sort: string, n: number): string {
  switch (sort) {
    case 'bash':
      return n === 1 ? 'ran 1 command' : `ran ${n} commands`
    case 'file':
      return n === 1 ? 'read 1 file' : `read ${n} files`
    case 'search':
      return n === 1 ? 'searched once' : `searched ${n} times`
    case 'mcp':
      return n === 1 ? 'called 1 MCP tool' : `called ${n} MCP tools`
    default:
      return n === 1 ? 'used 1 other tool' : `used ${n} other tools`
  }
}

/** The sort of call a run's line counts it as: a read of a file and a search are told apart. */
const runSort = (t: ToolEvent) => (t.kind === 'read' ? (t.name === 'Read' ? 'file' : 'search') : t.kind)

/**
 * A run's line: what its calls did, each sort counted, in the order they first came: `Ran 4
 * commands and read 1 file`.
 */
export function runTitle(tools: ToolEvent[]): string {
  const counts = new Map<string, number>()
  for (const t of tools) counts.set(runSort(t), (counts.get(runSort(t)) ?? 0) + 1)
  const clauses = [...counts].map(([sort, n]) => runClause(sort, n))
  const text = clauses.length > 1 ? `${clauses.slice(0, -1).join(', ')} and ${clauses.at(-1)}` : clauses[0] ?? ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The kind of call a run's icon shows: theirs when they are all of one kind, none when mixed. */
export function runKind(tools: ToolEvent[]): ToolEvent['kind'] | undefined {
  return tools.every(t => t.kind === tools[0]?.kind) ? tools[0]?.kind : undefined
}

/** What goes before a tool call's title on its line: `$ ` for a command, `Edited ` for an edit. */
export function toolVerb(tool: Pick<ToolEvent, 'kind'>): string {
  return tool.kind === 'bash' ? '$ ' : tool.kind === 'edit' ? 'Edited ' : ''
}

/** Whether a tool call's line opens: there is a diff or output behind it. */
export function toolOpens(tool: ToolEvent): boolean {
  return !!tool.diff?.length || !!tool.detail?.length
}

/**
 * A tool call's diff as numbered lines. Each `@@` header restarts the count; lines before any (an
 * edit whose result had no patch, only the strings swapped) have no numbers.
 */
export function toolDiffLines(diff: string[]): DiffLine[] {
  let old = NaN
  let now = NaN
  const at = (n: number) => (Number.isNaN(n) ? undefined : n)
  return diff.map((line): DiffLine => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      old = Number(hunk[1])
      now = Number(hunk[2])
      return { kind: 'hunk', text: line }
    }
    if (line.startsWith('+')) return { kind: 'add', text: line.slice(1), new: at(now++) }
    if (line.startsWith('-')) return { kind: 'del', text: line.slice(1), old: at(old++) }
    if (line.startsWith('\\')) return { kind: 'note', text: line.slice(2) }
    return { kind: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line, old: at(old++), new: at(now++) }
  })
}

/** The items drawn: the last `shown` of them, and how many are left above for *Show earlier*. */
export function recentItems<T>(items: T[], shown: number): { items: T[]; hidden: number } {
  const hidden = Math.max(0, items.length - shown)
  return { items: hidden ? items.slice(hidden) : items, hidden }
}

/**
 * Where a tool call is among the items: the place of its line, and the run that folds it, if one
 * does (to open, so the call shows). None for a call the items don't hold (the cap let it go).
 */
export function callItem(items: ConversationItem[], call: string): { index: number; run?: string } | undefined {
  const index = items.findIndex(it => (it.t === 'tools' ? it.tools.some(t => t.id === call) : it.t === 'event' && it.event.id === call))
  if (index < 0) return undefined
  const item = items[index]
  return item.t === 'tools' ? { index, run: item.id } : { index }
}

/**
 * The tool call waiting for the person's answer: the last one still pending while the tab's status
 * says a permission is asked. None otherwise (a pending call is then running).
 */
export function askingTool(events: TranscriptEvent[], status: TerminalStatus | undefined): string | undefined {
  if (status !== 'permission') return undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.t === 'tool' && e.pending) return e.id
  }
  return undefined
}

/** The last question to the person the transcript has with no answer yet, if any. */
export function pendingQuestion(events: TranscriptEvent[]): ToolEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.t === 'tool' && e.kind === 'ask' && e.pending) return e
  }
  return undefined
}

/**
 * Whether the question on the screen is one a call asks: one of its questions (compared without
 * white space, as the screen wraps it), or the review of their answers.
 */
export function asksOnScreen(tool: Pick<ToolEvent, 'questions' | 'title'>, menu: QuestionMenu): boolean {
  if (menu.kind === 'review') return true
  const squeeze = (s: string) => s.replace(/\s+/g, '')
  const asked = tool.questions?.length ? tool.questions.map(q => q.question) : [tool.title]
  return asked.some(q => squeeze(q) === squeeze(menu.question))
}

/**
 * Whether a turn still runs, for the working line at the foot: the tab's status says the agent works,
 * and no turn has ended since it started saying so. `since` is the id of the last event there was
 * when it did (none: the transcript was empty then); a turn's end after it hides the line, as the
 * status can lag behind the transcript, or stay on `working` when nothing reports the end.
 */
export function turnRunning(events: TranscriptEvent[], status: TerminalStatus | undefined, since: string | undefined): boolean {
  if (status !== 'working') return false
  const from = since === undefined ? 0 : events.findIndex(e => e.id === since) + 1
  return !events.slice(from).some(e => e.t === 'turn')
}
