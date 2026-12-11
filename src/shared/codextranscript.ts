// Codex's rollout, turned into the rich view's events (src/shared/transcript.ts).
//
// Codex writes `<CODEX_HOME>/sessions/<y>/<m>/<d>/rollout-<time>-<session id>.jsonl` as it goes,
// from the TUI as much as from `codex exec`: one JSON object a line, `{timestamp, ordinal, type,
// payload}` (read from codex-cli 0.176.0). The model's own history is there twice: as
// `response_item` lines (what the model was sent and answered, its tool calls being scripts that
// call Codex's tools) and as `event_msg` lines (what happened, as the TUI shows it). Only the
// `event_msg` lines are read, and the rest (`response_item`, `token_usage_record`, `world_state`,
// `turn_context`, the first line's `session_meta` with all of Codex's instructions) are told from
// their start and skipped without parsing. The format is Codex's own and changes without notice,
// so everything is read defensively: an unknown line, item or field is skipped, never thrown on,
// and the tests pin what is read to captured lines.
//
// - `item_completed` carries one finished item: `UserMessage` (the person's, the first being the
//   prompt), `AgentMessage` (prose), `CommandExecution` (its command, output and exit code),
//   `FileChange` (each file's unified diff), `McpToolCall` (a board tool), `Reasoning` (not shown).
//   An item is written once it is done, so a call is never seen pending, and a refused one isn't
//   told from a failed one: the view gets no permission of Codex's.
// - `task_complete` ends a turn, with its length, and the error that ended it if one did (a model
//   refused, say): the rollout has no error line of its own for it.
// - `turn_aborted` (a turn interrupted) is in Codex's protocol but wasn't seen in a capture: it is
//   read as an interrupt note, carefully, and nothing else is assumed of it.
// - The session's folder, for paths shown from it, is the first line's `cwd`.
// - `thread_settings_applied` (as the session starts, and when a turn's settings change) holds the
//   collaboration mode (`default` or `plan`, which Shift+Tab switches) as the session's mode, the
//   model, and its reasoning effort (none when it is the model's default). A switch is written with
//   the next turn, not as it is made.

import type { ToolEvent, TranscriptEvent, TranscriptParser } from './transcript'
import { capLines, firstLine, LineSplitter, SettingsTracker } from './transcript'

type Item = { type?: unknown; id?: unknown; [k: string]: unknown }
type Payload = { type?: unknown; item?: unknown; [k: string]: unknown }
type Line = { timestamp?: unknown; type?: unknown; payload?: unknown }

// A line's start, up to its type: every line but an `event_msg` is skipped from this alone (the
// `session_meta` line is tens of kilobytes, and `response_item` lines carry every tool output).
const HEAD = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"([\w-]+)"/
const CWD = /"cwd":("(?:[^"\\]|\\.)*")/

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.map(obj).filter((o): o is Record<string, unknown> => !!o) : []

/** The text of an item's `content`: its text parts (`text` for the person's, `Text` for the agent's). */
function textOf(content: unknown): string {
  return list(content)
    .filter(c => c.type === 'text' || c.type === 'Text')
    .map(c => str(c.text))
    .filter(Boolean)
    .join('\n\n')
}

/** A command's folded line: the script of a `bash -lc <script>`, else its words. */
function commandTitle(command: unknown): string {
  if (typeof command === 'string') return firstLine(command)
  const words = Array.isArray(command) ? command.map(str) : []
  if (words.length === 3 && /^-l?c$/.test(words[1])) return firstLine(words[2])
  return firstLine(words.join(' '))
}

/** Output as the view shows it: its lines, capped, with what its folded line ends with. */
function outputOf(text: string): { detail?: string[]; cut?: number; last?: string } {
  if (!text.trim()) return {}
  const all = text.replace(/\n+$/, '').split('\n')
  const { lines, cut } = capLines(all)
  const last = all.filter(l => l.trim()).at(-1)
  return { detail: lines, ...(cut ? { cut } : {}), ...(last ? { last: firstLine(last, 80) } : {}) }
}

/** A parser for one Codex rollout, from its first line. */
export function codexTranscriptParser(): TranscriptParser {
  const splitter = new LineSplitter()
  let cwd = ''
  let prompted = false
  let count = 0
  const settings = new SettingsTracker()

  const rel = (p: string) => {
    for (const sep of ['/', '\\']) if (cwd && p.startsWith(cwd + sep)) return p.slice(cwd.length + 1)
    return p
  }

  function item(base: { at?: string }, it: Item, out: TranscriptEvent[]): void {
    const id = str(it.id) || `n${count++}`
    const event = { id, ...base }
    switch (it.type) {
      case 'UserMessage': {
        const text = textOf(it.content)
        if (!text.trim()) return
        if (!prompted) {
          prompted = true
          out.push({ ...event, t: 'prompt', text: firstLine(text, 120), full: text })
        } else out.push({ ...event, t: 'user', text })
        return
      }
      case 'AgentMessage': {
        const text = textOf(it.content)
        if (text.trim()) out.push({ ...event, t: 'text', text })
        return
      }
      case 'CommandExecution': {
        const code = typeof it.exit_code === 'number' ? it.exit_code : undefined
        const ok = code !== undefined ? code === 0 : it.status === 'completed'
        const { detail, cut, last } = outputOf(str(it.aggregated_output))
        const tool: ToolEvent = { ...event, t: 'tool', kind: 'bash', name: 'exec_command', title: commandTitle(it.command), ok }
        if (detail) tool.detail = detail
        if (cut) tool.cut = cut
        if (last) tool.meta = last
        else if (!ok && code !== undefined) tool.meta = `Exit code ${code}`
        out.push(tool)
        return
      }
      case 'FileChange': {
        const files = Object.entries(obj(it.changes) ?? {})
        const ok = it.status === 'completed'
        files.forEach(([file, change], i) => {
          const c = obj(change) ?? {}
          const moved = str(c.move_path)
          const tool: ToolEvent = {
            ...event,
            id: i ? `${id}:${i}` : id,
            t: 'tool',
            kind: 'edit',
            name: 'apply_patch',
            title: moved ? `${rel(file)} → ${rel(moved)}` : rel(file),
            ok,
          }
          // Only the diff Codex gives: none is made up for a change that came without one.
          const diff = str(c.unified_diff).replace(/\n$/, '')
          if (ok && diff) {
            const lines = diff.split('\n')
            const capped = capLines(lines)
            tool.diff = capped.lines
            if (capped.cut) tool.cut = capped.cut
            tool.add = lines.filter(l => l.startsWith('+') && !l.startsWith('+++ ')).length
            tool.del = lines.filter(l => l.startsWith('-') && !l.startsWith('--- ')).length
          }
          if (!ok) {
            const why = str(it.stderr) || str(it.stdout)
            if (why.trim()) tool.meta = firstLine(why, 80)
          }
          out.push(tool)
        })
        return
      }
      case 'McpToolCall': {
        const server = str(it.server)
        const name = str(it.tool)
        const args = obj(it.arguments) ?? {}
        const what = str(args.id) || str(args.card) || str(args.query)
        const ok = it.status === 'completed'
        const result = textOf(obj(it.result)?.content)
        const error = str(it.error) || str(obj(it.error)?.message)
        const { detail, cut, last } = outputOf(result || error)
        const tool: ToolEvent = {
          ...event,
          t: 'tool',
          kind: 'mcp',
          name: `mcp__${server}__${name}`,
          title: `${server} · ${name}${what ? ' ' + firstLine(what, 60) : ''}`,
          ok,
        }
        if (detail) tool.detail = detail
        if (cut) tool.cut = cut
        if (ok && last) tool.meta = last
        else if (!ok && error) tool.meta = firstLine(error, 80)
        out.push(tool)
        return
      }
      // `Reasoning` (not shown, as Claude's thinking isn't), and items of a kind not known here.
    }
  }

  function event(line: Line, out: TranscriptEvent[]): void {
    const p = obj(line.payload) as Payload | undefined
    if (!p) return
    const base = str(line.timestamp) ? { at: str(line.timestamp) } : {}
    const turn = str(p.turn_id)
    switch (p.type) {
      case 'item_completed': {
        const it = obj(p.item)
        if (it) item(base, it as Item, out)
        return
      }
      case 'thread_settings_applied': {
        const thread = obj(p.thread_settings)
        const dir = str(thread?.cwd)
        if (dir) cwd = dir
        const collaboration = obj(thread?.collaboration_mode)
        const chosen = obj(collaboration?.settings)
        const changed = settings.set({
          mode: str(collaboration?.mode),
          model: str(thread?.model) || str(chosen?.model),
          effort: str(chosen?.reasoning_effort) || str(thread?.reasoning_effort),
        })
        if (changed) out.push(changed)
        return
      }
      case 'task_complete': {
        const error = obj(p.error)
        const message = str(error?.message) || str(p.error)
        if (message) out.push({ id: `${turn || count++}:error`, ...base, t: 'error', text: firstLine(message, 300) })
        const ms = typeof p.duration_ms === 'number' ? { ms: p.duration_ms } : {}
        out.push({ id: `turn:${turn || count++}`, ...base, t: 'turn', ...ms })
        return
      }
      case 'turn_aborted':
        out.push({ id: `turn:${turn || count++}`, ...base, t: 'note', kind: 'interrupt', text: 'Interrupted' })
        return
    }
  }

  return {
    push(text) {
      const out: TranscriptEvent[] = []
      for (const raw of splitter.push(text)) {
        if (!raw) continue
        const head = HEAD.exec(raw)?.[1]
        if (head && head !== 'event_msg') {
          // The first line names the session's folder: read from it without parsing the rest.
          const quoted = head === 'session_meta' && !cwd ? CWD.exec(raw)?.[1] : undefined
          if (quoted) {
            try {
              cwd = JSON.parse(quoted) as string
            } catch {
              // A folder spelled in a way this build doesn't read: paths are shown whole.
            }
          }
          continue
        }
        let line: Line
        try {
          line = JSON.parse(raw)
        } catch {
          continue
        }
        if (!obj(line) || line.type !== 'event_msg') continue
        try {
          event(line, out)
        } catch {
          // A line of a shape this build doesn't know: skipped, as an unknown type is.
        }
      }
      return out
    },
  }
}
