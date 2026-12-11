// What the Conversation view of a session draws, worked out from its transcript's events
// (src/shared/transcript.ts) before any of it is drawn: which sessions have the view, the folded
// line of a tool call, runs of reads folded into one line, an edit's diff as numbered lines, the
// recent part of a long session, and whether a turn still runs or a call waits for an answer.
//
// The transcript alone can't say that a turn is running, nor that a tool call waits for the person
// rather than running (the spike, CORK-170): both come from the tab's status (the companion mod's
// reports, or the terminal's title), read with the events the transcript has so far.
//
// Nor does it say how the session's cards moved: those lines come from the board itself (the
// window's store sees every change to a card, whoever made it: a board tool, the window, an agent
// editing the file by hand), are stamped with the time they were seen, and go in among the
// transcript's events by time (`conversationItems`).
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { AgentDefinition } from './agents'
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
 * One line of the conversation: an event, a run of reads folded into one line (`Read 3 files`),
 * which opens into each of them, or a card move.
 */
export type ConversationItem =
  | { t: 'event'; event: TranscriptEvent }
  | { t: 'reads'; id: string; tools: ToolEvent[] }
  | { t: 'move'; move: CardMove }

/** A read that has ended well, the kind a run of them folds. */
const foldable = (e: TranscriptEvent): e is ToolEvent => e.t === 'tool' && e.kind === 'read' && !e.pending && e.ok !== false

/** An ISO time as a number to compare, NaN when there is none. */
const timeOf = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN)

/**
 * The events as the view's lines: two reads or more in a row (finished, and not failed) become one
 * line; a turn's end is no line of its own. A run's line keeps its first read's id, so it stays the
 * same line (opened or not) as the run grows.
 *
 * The card moves go in by time: before the first event written after them, so a board tool's move
 * follows its call's line, and a move breaks a run of reads. An event with no time of its own is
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
    if (run.length > 1) items.push({ t: 'reads', id: `reads:${run[0].id}`, tools: run })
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

/** A run of reads' line: `Read 3 files` when each read a file, else what it was. */
export function readsTitle(tools: ToolEvent[]): string {
  return tools.every(t => t.name === 'Read') ? `Read ${tools.length} files` : `${tools.length} reads and searches`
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
