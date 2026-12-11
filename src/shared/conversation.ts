// What the Conversation view of a session draws, worked out from its transcript's events
// (src/shared/transcript.ts) before any of it is drawn: which sessions have the view, the folded
// line of a tool call, runs of reads folded into one line, an edit's diff as numbered lines, the
// recent part of a long session, and whether a turn still runs or a call waits for an answer.
//
// The transcript alone can't say that a turn is running, nor that a tool call waits for the person
// rather than running (the spike, CORK-170): both come from the tab's status (the companion mod's
// reports, or the terminal's title), read with the events the transcript has so far.
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { AgentCapability, AgentDefinition } from './agents'
import type { DiffLine } from './changes'
import type { ToolEvent, TranscriptEvent } from './transcript'
import type { PtyInfo, TerminalStatus } from './types'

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

/** The settings' chip for the rich view, read from the agent's `transcript` like the others. */
export function richViewCapability(agent: AgentDefinition): AgentCapability {
  return agent.transcript
    ? { key: 'transcript', label: 'Rich view', on: true }
    : { key: 'transcript', label: 'No rich view', on: false }
}

/**
 * One line of the conversation: an event, or a run of reads folded into one line (`Read 3 files`),
 * which opens into each of them.
 */
export type ConversationItem = { t: 'event'; event: TranscriptEvent } | { t: 'reads'; id: string; tools: ToolEvent[] }

/** A read that has ended well, the kind a run of them folds. */
const foldable = (e: TranscriptEvent): e is ToolEvent => e.t === 'tool' && e.kind === 'read' && !e.pending && e.ok !== false

/**
 * The events as the view's lines: two reads or more in a row (finished, and not failed) become one
 * line; a turn's end is no line of its own. A run's line keeps its first read's id, so it stays the
 * same line (opened or not) as the run grows.
 */
export function conversationItems(events: TranscriptEvent[]): ConversationItem[] {
  const items: ConversationItem[] = []
  let run: ToolEvent[] = []
  const flush = () => {
    if (run.length > 1) items.push({ t: 'reads', id: `reads:${run[0].id}`, tools: run })
    else for (const event of run) items.push({ t: 'event', event })
    run = []
  }
  for (const event of events) {
    if (foldable(event)) {
      run.push(event)
      continue
    }
    flush()
    if (event.t !== 'turn') items.push({ t: 'event', event })
  }
  flush()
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
