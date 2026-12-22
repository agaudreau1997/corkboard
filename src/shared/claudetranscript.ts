// Claude Code's transcript, turned into the rich view's events (src/shared/transcript.ts).
//
// Claude Code writes `<config folder>/projects/<cwd slug>/<session id>.jsonl` as it goes, from the
// interactive TUI as much as from `-p`, about a second behind the screen: one JSON object a line
// (read from 2.1.332). The lines that matter have `type` `user`, `assistant` or `system`; the rest
// (`attachment`, `api-request-blob`, `data-flow-records`, `mode`, `last-prompt`, ...) are
// bookkeeping, and most of the file. The format is Claude Code's own and changes without notice, so
// everything here is read defensively: an unknown type of line, a missing field or a line that
// isn't JSON is skipped, never thrown on, and the tests pin what is read to captured lines.
//
// - An assistant line holds one content block: text, thinking, or a tool call. A tool call is
//   written as soon as the model makes it, before any permission prompt is answered.
// - Thinking is shown only when the line's `thinkingDisplay` is `updates` (2.1.332's default):
//   then its text, when there is any, is a short progress note to the person, which the TUI shows
//   as prose with a `· summary` mark, so the view shows it as the agent's prose too. Most such
//   blocks are empty. `summarized` thinking is the model's reasoning cut short and `omitted` has no
//   text: neither is said to the person.
// - Its result comes in a later user line, matched by `tool_use_id`, with `toolUseResult` (an
//   edit's `structuredPatch`, a command's stdout) and `permissionDecision` (who allowed it). A call
//   refused at the prompt has no decision, and `User rejected tool use` for a result.
// - A user line is the person's only when it isn't `isMeta`, its `origin` (when it has one) is
//   `human`, and it isn't one of the tags Claude Code wraps what it injects in (a system reminder,
//   a background task's notification, a local command's output).
// - An image the person pasted is a block of their line (`image`, its `source` base64 with a
//   `media_type`) after the text, which names each one `[Image #1]` where it was pasted. Text they
//   pasted is wrapped in `<pasted_content id="d117">` ... `</pasted_content id="d117">` (2.1.332).
//   The view shows the images and the pasted words, so the names and the tags are taken out.
// - `system` lines end a turn (`turn_duration`), mark a compaction (`compact_boundary`), or carry an
//   error; the rest are notices.
// - `isSidechain` lines are a subagent's own, folded into its tool call.
// - The permission mode is in `permission-mode` lines (`{"type":"permission-mode","permissionMode":
//   "auto"}`, written as the session starts and again with each turn's bookkeeping) and on the
//   person's lines (`permissionMode`). A switch with Shift+Tab writes nothing until the next turn
//   (tried with 2.1.332): the view reads the TUI's footer for it (`readClaudeMode`).
// - The model and the thinking effort are on each of the main thread's assistant lines
//   (`message.model`, and `effort` beside it), so `/model` and `/effort` show with the next reply.
//   An API error's line names a `<synthetic>` model, which isn't one.
// - An AskUserQuestion call (a question to the person, with options) has its questions in its
//   input, and its result the answers by question (`toolUseResult.answers`). Unlike a call waiting
//   for a permission, its line is written only once the person answered, with its result: while the
//   question is asked, the transcript holds nothing of it (2.1.332, in manual and auto mode alike),
//   so the view reads the question off the terminal's screen (src/shared/ptyinput.ts).
// - A subagent is an Agent call (`Task` before), its `description` and `subagent_type` in its
//   input. One in the foreground has its result when it finishes (`toolUseResult.status`
//   `completed`, with `totalDurationMs`, `totalToolUseCount`, `totalTokens`). One in the background
//   has one at once (`async_launched`, with its `agentId`), and a `<task-notification>` in a later
//   user line (its `origin` `task-notification`) says how it ended: `<task-id>` its agent id (or
//   several, for a session that ended under them), `<status>` `completed`, `failed`, `killed` or
//   `stopped`, a `<summary>` and its `<usage>`. One that comes while a turn runs is queued first,
//   in a `queue-operation` line (`operation` `enqueue`, the notification its `content`), as it
//   comes. A TaskStop call stops one by id, and a SendMessage
//   to a finished one starts it again (`resumedAgentId` in its result). Its own lines are in a file
//   of their own (`<session>/subagents/`), not read here: the list says where each one is, not
//   what it does (`Subagents`).
// - A message the person sends while a turn runs is queued too (an `enqueue` line, its text the
//   `content`; before 2.1.2xx, with no content). The turn takes it in one of two ways (2.1.332): at
//   the next tool result, as a `remove` line (`reason` `absorbed_mid_turn`) and an `attachment` line
//   (`attachment.type` `queued_command`, its `prompt` the text, `origin.kind` `human`), with no user
//   line at all; or once the turn ends, as a `dequeue` line (no content) and the user line it
//   becomes. `popAll` takes them all back into the TUI's input (Up, or Esc). The queue holds the
//   notifications and other sessions' messages too, in the same lines (`Queue`).
// - A session whose tools are REPL and Poll (2.1.354) queues an event each time a script ends or is
//   still running: `<event kind="repl-eval" at="..." eval="1" ms="48" status="settled"></event>`, or
//   `repl-status`. It leaves as the others do at a tool result (`remove`), or, when the agent waits
//   in a Poll call, as a `dequeue` line and that call's result, which holds the event (a `nonce`
//   added, its text filled in) and no text of the line's own.

import type {
  QueuedMessage,
  Subagent,
  SubagentState,
  ToolEvent,
  ToolKind,
  ToolPermission,
  ToolQuestion,
  TranscriptEvent,
  TranscriptParser,
} from './transcript'
import { capLines, firstLine, LineSplitter, SettingsTracker } from './transcript'

/** Calls whose result is still to come that the parser remembers (an interrupted turn leaves some). */
const MAX_OPEN = 200
/** Subagents the list keeps, the latest ones: an orchestrating session starts hundreds. */
const MAX_SUBAGENTS = 100
/** Queued messages the parser remembers, the latest ones: a long run of notifications queues many. */
const MAX_QUEUED = 50
/** The tool that starts a subagent, by its name now and before. */
const AGENT_TOOLS = ['Agent', 'Task']

type Block = { type?: unknown; [k: string]: unknown }
type Line = {
  type?: unknown
  subtype?: unknown
  uuid?: unknown
  timestamp?: unknown
  cwd?: unknown
  level?: unknown
  content?: unknown
  operation?: unknown
  attachment?: unknown
  durationMs?: unknown
  isMeta?: unknown
  isSidechain?: unknown
  isCompactSummary?: unknown
  isVisibleInTranscriptOnly?: unknown
  isApiErrorMessage?: unknown
  effort?: unknown
  thinkingDisplay?: unknown
  origin?: { kind?: unknown }
  message?: { content?: unknown; model?: unknown }
  toolUseResult?: unknown
  permissionDecision?: { decision?: unknown; source?: unknown }
  permissionMode?: unknown
}

// What Claude Code wraps the text it puts in the person's turn in: never the person's own words.
// `event` is a word a person's own markup could start with, so it counts only with its attributes.
const INJECTED =
  /^\s*<(?:(?:system-reminder|agent-message|local-command-[\w-]+|bash-stdout|bash-stderr|task-notification|ci-monitor-event|ide_[\w-]+|scheduled-task|artifact-content[\w-]*|command-message|command-args)\b|event (?:nonce|kind)=")/
// A line whose type is a bookkeeping one, told from its start without parsing it: most of a long
// transcript's bytes are these (`api-request-blob` lines reach a megabyte).
// A queue-operation line is read for what it queues, and an attachment for a queued message taken in.
const BOOKKEEPING = /^\{"type":"(?!user"|assistant"|system"|permission-mode"|queue-operation"|attachment")/
const INTERRUPTED = /^\[Request interrupted by user( for tool use)?\]/
/** The image types a pasted image is shown as (no SVG: it can hold scripts). */
const SHOWN_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** The longest base64 of an image shown: Claude Code scales a pasted one well below it. */
const MAX_IMAGE_BASE64 = 8 * 1024 * 1024

/** A pasted image's block as a `data:` URL, or undefined for one that can't be shown. */
function imageUrl(block: Block): string | undefined {
  const source = obj(block.source)
  if (!source || source.type !== 'base64') return undefined
  const type = str(source.media_type)
  const data = str(source.data).replace(/\s/g, '')
  if (!SHOWN_IMAGES.includes(type) || !data || data.length > MAX_IMAGE_BASE64) return undefined
  if (!/^[A-Za-z0-9+/]+=*$/.test(data)) return undefined
  return `data:${type};base64,${data}`
}

/**
 * The person's words as they wrote them: pasted text out of its `<pasted_content>` tags, and the
 * first `images` of the `[Image #N]` names taken out (the view shows the images themselves).
 */
export function personText(text: string, images = 0): string {
  let left = images
  return text
    .replace(/<\/?pasted_content\b[^>]*>\n?/g, '')
    .replace(/( ?)\[Image #\d+\]( ?)/g, (name, before: string, after: string) => {
      if (left-- <= 0) return name
      return before && after ? ' ' : ''
    })
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
const blocks = (v: unknown): Block[] => (Array.isArray(v) ? v.filter((b): b is Block => !!obj(b)) : [])

/** The kind of a Claude Code tool, by its name: how its folded line looks. */
export function claudeToolKind(name: string): ToolKind {
  if (['Read', 'Glob', 'Grep', 'LS'].includes(name)) return 'read'
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)) return 'edit'
  if (name === 'Bash' || name === 'PowerShell') return 'bash'
  if (name.startsWith('mcp__')) return 'mcp'
  if (name === 'AskUserQuestion') return 'ask'
  return 'other'
}

/** A tool call's folded line, paths shown from the session's folder. */
function toolTitle(name: string, input: Record<string, unknown>, cwd: string): string {
  const rel = (p: unknown) => {
    const s = str(p)
    return cwd && s.startsWith(cwd + '/') ? s.slice(cwd.length + 1) : s
  }
  switch (claudeToolKind(name)) {
    case 'bash':
      return firstLine(str(input.command))
    case 'read':
      if (name === 'Read') return rel(input.file_path)
      return `${name} ${str(input.pattern) || rel(input.path)}`.trim()
    case 'edit':
      return rel(input.file_path ?? input.notebook_path)
    case 'ask':
      return firstLine(str(obj(questionsOf(input)[0])?.question) || name)
    case 'mcp': {
      const [, server = '', tool = ''] = name.split('__')
      const what = str(input.id) || str(input.card) || str(input.query)
      return `${server} · ${tool}${what ? ' ' + firstLine(what, 60) : ''}`
    }
    default: {
      const what = str(input.description) || str(input.skill) || str(input.prompt) || str(input.url)
      return what ? `${name} ${firstLine(what, 80)}` : name
    }
  }
}

/** The questions of an AskUserQuestion call's input, as given. */
const questionsOf = (input: Record<string, unknown>): unknown[] => (Array.isArray(input.questions) ? input.questions : [])

/** An AskUserQuestion call's questions, with the answers its result gives (by question), when it has them. */
function toolQuestions(input: Record<string, unknown>, answers?: Record<string, unknown>): ToolQuestion[] {
  return questionsOf(input).flatMap(q => {
    const it = obj(q)
    if (!it || !str(it.question)) return []
    const options = (Array.isArray(it.options) ? it.options : []).flatMap(o => {
      const option = obj(o)
      if (!option || !str(option.label)) return []
      return [{ label: str(option.label), ...(str(option.description) ? { description: str(option.description) } : {}) }]
    })
    const answer = answers?.[str(it.question)]
    return [
      {
        question: str(it.question),
        ...(str(it.header) ? { header: str(it.header) } : {}),
        ...(it.multiSelect === true ? { multiSelect: true } : {}),
        options,
        ...(typeof answer === 'string' ? { answer } : {}),
      },
    ]
  })
}

/** The text of a tool result's content: a string, or blocks of text (images are left out). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  return blocks(content)
    .map(b => (b.type === 'text' ? str(b.text) : ''))
    .filter(Boolean)
    .join('\n')
}

/** An edit's diff: Claude Code's `structuredPatch`, else a new file's lines, else the strings swapped. */
function editDiff(result: Record<string, unknown> | undefined, input: Record<string, unknown>): string[] | undefined {
  const hunks = Array.isArray(result?.structuredPatch) ? result.structuredPatch.map(obj).filter(h => !!h) : []
  if (hunks.length) {
    return hunks.flatMap(h => [
      `@@ -${Number(h.oldStart) || 0},${Number(h.oldLines) || 0} +${Number(h.newStart) || 0},${Number(h.newLines) || 0} @@`,
      ...(Array.isArray(h.lines) ? h.lines.map(str) : []),
    ])
  }
  const created = str(result?.content) || str(input.content)
  if (created) {
    const lines = created.replace(/\n$/, '').split('\n')
    return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => '+' + l)]
  }
  const before = str(input.old_string)
  const after = str(input.new_string)
  if (before || after) return [...before.split('\n').map(l => '-' + l), ...after.split('\n').map(l => '+' + l)]
  return undefined
}

/** Who allowed a call, from its result line; a call refused at the prompt has no decision of its own. */
function permissionOf(line: Line, rejected: boolean): ToolPermission | undefined {
  if (rejected) return { allowed: false, by: 'user' }
  const d = obj(line.permissionDecision)
  if (!d) return undefined
  const source = str(d.source)
  const by = source.startsWith('user') ? 'user' : source === 'hook' ? 'hook' : 'rule'
  return { allowed: d.decision !== 'reject', by }
}

/** A call that awaits its result: the event as sent, and its input, for a diff the result lacks. */
type Open = { event: ToolEvent; input: Record<string, unknown> }

/** A notification's status, as a subagent's state; another status (a shell's) is none. */
const NOTIFIED: Record<string, SubagentState> = { completed: 'done', failed: 'failed', killed: 'stopped', stopped: 'stopped' }

/**
 * The session's subagents as the lines tell of them, in the order they started: `changed` says
 * when the list is news, and `event` is the list to send then.
 */
class Subagents {
  private list: Subagent[] = []
  changed = false

  start(call: string, input: Record<string, unknown>, at: string): void {
    const type = str(input.subagent_type)
    this.list.push({
      call,
      description: firstLine(str(input.description) || str(input.prompt) || 'A subagent', 80),
      ...(type ? { type } : {}),
      ...(input.run_in_background === true ? { background: true } : {}),
      state: 'running',
      ...(at ? { started: at } : {}),
    })
    if (this.list.length > MAX_SUBAGENTS) this.list.shift()
    this.changed = true
  }

  /** Changes the subagent a call started, or the one an agent id names; a field set to undefined goes. */
  update(by: { call?: string; agentId?: string }, change: Partial<Subagent>): void {
    const i = this.list.findIndex(a => (by.call && a.call === by.call) || (by.agentId && a.agentId === by.agentId))
    if (i < 0) return
    const now = this.list[i]
    // The same end told twice (queued while a turn ran, then handed to the model) keeps its first time.
    const again = change.state && change.state === now.state && now.ended && change.ended
    const next: Subagent = { ...now, ...change, ...(again ? { ended: now.ended } : {}) }
    for (const key of Object.keys(next) as (keyof Subagent)[]) if (next[key] === undefined) delete next[key]
    if (JSON.stringify(next) === JSON.stringify(now)) return
    this.list[i] = next
    this.changed = true
  }

  has(agentId: string): boolean {
    return this.list.some(a => a.agentId === agentId)
  }

  event(): TranscriptEvent {
    this.changed = false
    return { id: 'subagents', t: 'subagents', agents: this.list.map(a => ({ ...a })) }
  }
}

/** A number of a notification's `<usage>`, by its tag. */
function usageOf(text: string, tag: string): number | undefined {
  const m = new RegExp(`<${tag}>(\\d+)</${tag}>`).exec(text)
  return m ? Number(m[1]) : undefined
}

/** What the `<task-notification>` blocks of a user line say of the session's subagents. */
function notified(text: string, agents: Subagents, at: string): void {
  for (const [block] of text.matchAll(/<task-notification>[\s\S]*?(?:<\/task-notification>|$)/g)) {
    const state = NOTIFIED[/<status>([^<]*)<\/status>/.exec(block)?.[1].trim() ?? '']
    if (!state) continue
    const ids = [...block.matchAll(/<task-id>([^<]*)<\/task-id>/g)].map(m => m[1].trim())
    const call = /<tool-use-id>([^<]*)<\/tool-use-id>/.exec(block)?.[1].trim()
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1]
    const change: Partial<Subagent> = { state, ...(at ? { ended: at } : {}), ...(summary ? { note: firstLine(summary, 160) } : {}) }
    const ms = usageOf(block, 'duration_ms')
    const tools = usageOf(block, 'tool_uses')
    const tokens = usageOf(block, 'subagent_tokens')
    if (ms !== undefined) change.ms = ms
    if (tools !== undefined) change.tools = tools
    if (tokens !== undefined) change.tokens = tokens
    if (call) agents.update({ call }, change)
    for (const agentId of ids) if (agents.has(agentId)) agents.update({ agentId }, change)
  }
}

/** A user line's text: its string, or its text blocks. */
function lineText(content: unknown): string {
  return typeof content === 'string' ? content : blocks(content).map(b => (b.type === 'text' ? str(b.text) : '')).join('\n')
}

/** What a call's result says of the subagents: one it started, stopped, or started again. */
function subagentResult(
  agents: Subagents,
  call: Open,
  result: Record<string, unknown> | undefined,
  text: string,
  failed: boolean,
  rejected: boolean,
  at: string,
): void {
  const name = call.event.name
  const ended = at ? { ended: at } : {}
  if (AGENT_TOOLS.includes(name)) {
    const by = { call: call.event.id }
    if (rejected) return agents.update(by, { state: 'stopped', note: 'Refused', ...ended })
    if (failed) {
      const interrupted = INTERRUPTED.test(text)
      const note = interrupted ? 'Interrupted' : firstLine(text.replace(/^Error: /, ''), 160) || undefined
      return agents.update(by, { state: interrupted ? 'stopped' : 'failed', note, ...ended })
    }
    const num = (v: unknown) => (typeof v === 'number' ? v : undefined)
    const known = { agentId: str(result?.agentId) || undefined, model: str(result?.resolvedModel) || undefined }
    if (result?.status === 'async_launched') return agents.update(by, { ...known, background: true })
    return agents.update(by, {
      ...known,
      type: str(result?.agentType) || str(call.input.subagent_type) || undefined,
      state: 'done',
      ms: num(result?.totalDurationMs),
      tools: num(result?.totalToolUseCount),
      tokens: num(result?.totalTokens),
      ...ended,
    })
  }
  if (failed) return
  if (name === 'TaskStop') {
    const agentId = str(result?.task_id) || str(call.input.task_id)
    if (agentId) agents.update({ agentId }, { state: 'stopped', note: 'Stopped', ...ended })
  } else if (name === 'SendMessage') {
    // A message to a finished subagent starts it again; one to a running one only queues.
    const agentId = str(result?.resumedAgentId)
    if (agentId) agents.update({ agentId }, { state: 'running', ended: undefined, note: undefined })
  }
}

/** What a queued message shows as, when the person sent it: their words, or a shell line (`! ls`). */
function queuedWords(content: string): string | undefined {
  const bash = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(content)
  if (bash) return `! ${bash[1].trim()}`
  if (INJECTED.test(content) || !content.trim()) return undefined
  return content.trim()
}

/**
 * Claude Code's queue as its lines tell it, in order: `changed` says when the person's part of it
 * is news, and `event` is the list to send then. A `dequeue` line doesn't say what it took, so the
 * user line after it does: the queued texts it holds leave, or the first in line when it holds none.
 * When that line is a Poll's result, what the dequeues took was Claude Code's own (`polled`).
 */
class Queue {
  private list: { content: string; at: string }[] = []
  /** Dequeues whose user line is still to come. */
  private dequeued = 0
  private sent = '[]'
  changed = false

  private shown(): QueuedMessage[] {
    return this.list.flatMap(q => {
      const text = queuedWords(q.content)
      return text ? [{ text, ...(q.at ? { at: q.at } : {}) }] : []
    })
  }

  private update(list: { content: string; at: string }[]): void {
    this.list = list.slice(-MAX_QUEUED)
    const now = JSON.stringify(this.shown())
    if (now !== this.sent) {
      this.sent = now
      this.changed = true
    }
  }

  operation(line: Line): void {
    const content = lineText(line.content)
    switch (line.operation) {
      case 'enqueue':
        return this.update([...this.list, { content, at: str(line.timestamp) }])
      case 'remove':
      case 'dequeue': {
        const i = content ? this.list.findIndex(q => q.content === content) : -1
        if (i >= 0) return this.update(this.list.filter((_, j) => j !== i))
        // A dequeue says nothing of what it took: the user line that follows does.
        if (line.operation === 'dequeue') this.dequeued++
        return
      }
      case 'popAll':
        return this.update([])
    }
  }

  /** A user line's text (or an absorbed message's): the queued messages it holds have left the queue. */
  took(text: string): void {
    const said = text.trim()
    if (!said) return
    const left = this.list.filter(q => !q.content.trim() || !said.includes(q.content.trim()))
    if (left.length === this.list.length && this.dequeued) left.shift()
    this.dequeued = 0
    this.update(left)
  }

  /**
   * A Poll's result, which the events dequeued before it are in: they leave, first in line first.
   * Left in the list, they would be what the next unmatched dequeue drops, not the person's message.
   */
  polled(): void {
    let left = this.dequeued
    this.dequeued = 0
    this.update(this.list.filter(q => queuedWords(q.content) !== undefined || left-- <= 0))
  }

  event(): TranscriptEvent {
    this.changed = false
    return { id: 'queued', t: 'queued', messages: this.shown() }
  }
}

/** A parser for one Claude Code transcript, from its first line. */
export function claudeTranscriptParser(): TranscriptParser {
  const splitter = new LineSplitter()
  const open = new Map<string, Open>()
  let cwd = ''
  let prompted = false
  let count = 0
  const settings = new SettingsTracker()
  const agents = new Subagents()
  const queue = new Queue()

  /** An id for an event that has none of its own: the line's, with the block's place in it. */
  const idOf = (line: Line, i: number) => (str(line.uuid) ? `${str(line.uuid)}:${i}` : `n${count++}`)
  const atOf = (line: Line) => (str(line.timestamp) ? { at: str(line.timestamp) } : {})

  function said(line: Line, i: number, text: string, out: TranscriptEvent[], images: string[] = []): void {
    if (!text.trim() && !images.length) return
    const event = { id: idOf(line, i), ...atOf(line) }
    if (INTERRUPTED.test(text)) {
      const tool = !!/for tool use/.exec(text)
      out.push({ ...event, t: 'note', kind: 'interrupt', text: tool ? 'Interrupted at a tool call' : 'Interrupted' })
      return
    }
    const words = personText(text, images.length)
    const pictures = images.length ? { images } : {}
    if (!prompted) {
      prompted = true
      out.push({ ...event, t: 'prompt', text: firstLine(words, 120), full: words, ...pictures })
    } else out.push({ ...event, t: 'user', text: words, ...pictures })
  }

  /** A string the person's turn holds: their words, a slash command, a shell line, or something injected. */
  function userString(line: Line, content: string, out: TranscriptEvent[]): void {
    const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(content)
    if (command) {
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(content)?.[1] ?? ''
      const name = command[1].trim()
      out.push({ id: idOf(line, 0), ...atOf(line), t: 'user', text: `${name.startsWith('/') ? name : '/' + name} ${args.trim()}`.trim() })
      return
    }
    const bash = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(content)
    if (bash) {
      out.push({ id: idOf(line, 0), ...atOf(line), t: 'user', text: `! ${bash[1].trim()}` })
      return
    }
    if (INJECTED.test(content)) return
    said(line, 0, content, out)
  }

  function result(line: Line, block: Block, out: TranscriptEvent[]): void {
    const call = open.get(str(block.tool_use_id))
    if (!call) return
    open.delete(call.event.id)
    if (call.event.name === 'Poll') queue.polled()
    const result = obj(line.toolUseResult)
    const rejected = line.toolUseResult === 'User rejected tool use'
    const failed = block.is_error === true || rejected
    const text = resultText(block.content)
    subagentResult(agents, call, result, text, failed, rejected, str(line.timestamp))
    const event: ToolEvent = { ...call.event, ok: !failed }
    delete event.pending
    if (result?.status === 'async_launched' && AGENT_TOOLS.includes(event.name)) {
      // A subagent sent to the background: its result is Claude Code's note to the model, not the
      // agent's report, which comes later (the gutter's list of subagents follows it).
      event.meta = 'In the background'
      out.push(event)
      return
    }
    const permission = permissionOf(line, rejected)
    if (permission) event.permission = permission
    if (rejected) event.meta = 'Refused'
    else if (failed) event.meta = firstLine(text.replace(/^Error: /, ''), 80)
    if (event.kind === 'ask') {
      // A question: the answers by question, and none of the text Claude Code wrote for the model.
      const answers = obj(result?.answers)
      event.questions = toolQuestions(call.input, answers)
      if (!failed) {
        const given = event.questions.map(q => q.answer).filter(a => a !== undefined)
        if (given.length) event.meta = given.join(' · ')
      }
    } else if (event.kind === 'edit') {
      const diff = !failed ? editDiff(result, call.input) : undefined
      if (diff) {
        const { lines, cut } = capLines(diff)
        event.diff = lines
        if (cut) event.cut = cut
        event.add = diff.filter(l => l.startsWith('+')).length
        event.del = diff.filter(l => l.startsWith('-')).length
      }
    } else if (!rejected) {
      const file = obj(result?.file)
      if (event.name === 'Read' && file) {
        // A file read: its line count, not its text. An image (or a PDF, a notebook) has no lines:
        // what it was (`image`), as the result's type says.
        const sort = str(result?.type)
        if (!failed) event.meta = sort && sort !== 'text' && file.numLines === undefined ? sort : `${Number(file.numLines) || 0} lines`
      } else {
        const output =
          result && typeof result.stdout === 'string'
            ? [str(result.stdout), str(result.stderr)].filter(Boolean).join('\n')
            : text
        const all = output.replace(/\n+$/, '').split('\n')
        if (output.trim()) {
          const { lines, cut } = capLines(all)
          event.detail = lines
          if (cut) event.cut = cut
        }
        if (!failed) {
          const last = all.filter(l => l.trim()).at(-1)
          if (last) event.meta = firstLine(last, 80)
        }
      }
    }
    out.push(event)
  }

  function user(line: Line, out: TranscriptEvent[]): void {
    // A background subagent's end: never the person's words, so it goes no further.
    const told = lineText(line.message?.content)
    queue.took(told)
    if (str(obj(line.origin)?.kind) === 'task-notification' || told.includes('<task-notification>')) {
      notified(told, agents, str(line.timestamp))
    }
    if (line.isMeta === true || line.isCompactSummary === true || line.isVisibleInTranscriptOnly === true) return
    const origin = str(obj(line.origin)?.kind)
    if (origin && origin !== 'human') return
    const content = line.message?.content
    if (typeof content === 'string') return userString(line, content, out)
    const texts: string[] = []
    const images: string[] = []
    let i = 0
    for (const block of blocks(content)) {
      if (block.type === 'tool_result') result(line, block, out)
      else if (block.type === 'image') {
        const url = imageUrl(block)
        if (url) images.push(url)
      } else if (block.type === 'text') {
        const text = str(block.text)
        if (INTERRUPTED.test(text)) said(line, ++i, text, out)
        else if (!INJECTED.test(text) && text.trim()) texts.push(text)
      }
    }
    if (texts.length || images.length) said(line, 0, texts.join('\n\n'), out, images)
  }

  function assistant(line: Line, out: TranscriptEvent[]): void {
    const content = blocks(line.message?.content)
    if (line.isApiErrorMessage === true) {
      const text = content.map(b => str(b.text)).join('\n') || 'The request failed.'
      out.push({ id: idOf(line, 0), ...atOf(line), t: 'error', text: firstLine(text, 300) })
      return
    }
    const model = str(line.message?.model)
    const changed = settings.set({ model: model.startsWith('<') ? undefined : model, effort: str(line.effort) })
    if (changed) out.push(changed)
    content.forEach((block, i) => {
      if (block.type === 'text' && str(block.text).trim()) {
        out.push({ id: idOf(line, i), ...atOf(line), t: 'text', text: str(block.text) })
      } else if (block.type === 'thinking' && line.thinkingDisplay === 'updates' && str(block.thinking).trim()) {
        out.push({ id: idOf(line, i), ...atOf(line), t: 'text', text: str(block.thinking).trim() })
      } else if (block.type === 'tool_use' && str(block.id)) {
        const name = str(block.name)
        const input = obj(block.input) ?? {}
        const event: ToolEvent = {
          id: str(block.id),
          ...atOf(line),
          t: 'tool',
          kind: claudeToolKind(name),
          name,
          title: toolTitle(name, input, cwd),
          pending: true,
        }
        if (event.kind === 'ask') event.questions = toolQuestions(input)
        if (AGENT_TOOLS.includes(name)) agents.start(event.id, input, str(line.timestamp))
        open.set(event.id, { event, input })
        if (open.size > MAX_OPEN) open.delete(open.keys().next().value as string)
        out.push(event)
      }
    })
  }

  /**
   * A message taken from the queue in the middle of a turn: the person's words have no user line
   * then, only this one, where the agent read them.
   */
  function attachment(line: Line, out: TranscriptEvent[]): void {
    const it = obj(line.attachment)
    if (!it || it.type !== 'queued_command') return
    const text = lineText(it.prompt)
    queue.took(text)
    const origin = str(obj(it.origin)?.kind)
    if (origin && origin !== 'human') return
    userString(line, text, out)
  }

  function system(line: Line, out: TranscriptEvent[]): void {
    const event = { id: idOf(line, 0), ...atOf(line) }
    if (line.subtype === 'turn_duration') {
      out.push({ ...event, t: 'turn', ...(typeof line.durationMs === 'number' ? { ms: line.durationMs } : {}) })
    } else if (line.subtype === 'compact_boundary') {
      out.push({ ...event, t: 'note', kind: 'compact', text: 'The conversation was compacted' })
    } else if (line.level === 'error' && str(line.content)) {
      out.push({ ...event, t: 'error', text: firstLine(str(line.content), 300) })
    }
  }

  return {
    push(text) {
      const out: TranscriptEvent[] = []
      for (const raw of splitter.push(text)) {
        if (!raw || BOOKKEEPING.test(raw)) continue
        let line: Line
        try {
          line = JSON.parse(raw)
        } catch {
          continue
        }
        if (!obj(line) || line.isSidechain === true) continue
        if (str(line.cwd)) cwd = str(line.cwd)
        try {
          if (line.type === 'queue-operation') {
            const queued = lineText(line.content)
            if (line.operation === 'enqueue' && queued.includes('<task-notification>')) notified(queued, agents, str(line.timestamp))
            queue.operation(line)
          }
          if (line.type === 'permission-mode' || line.type === 'user') {
            const changed = settings.set({ mode: str(line.permissionMode) })
            if (changed) out.push(changed)
          }
          if (line.type === 'user') user(line, out)
          else if (line.type === 'assistant') assistant(line, out)
          else if (line.type === 'system') system(line, out)
          else if (line.type === 'attachment') attachment(line, out)
        } catch {
          // A line of a shape this build doesn't know: skipped, as an unknown type is.
        }
        if (agents.changed) out.push(agents.event())
        if (queue.changed) out.push(queue.event())
      }
      return out
    },
  }
}
