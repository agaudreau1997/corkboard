// A session's conversation, as the rich view draws it: the events an agent's own transcript file
// turns into, whichever agent wrote it. An agent that keeps a readable transcript says where and
// how to read it (`TranscriptSource`, its definition's `transcript`); one that doesn't has no rich
// view, only its terminal.
//
// The transcript is followed while the agent runs, and it grows to tens of megabytes, so a parser
// is fed the file's text as it is read and keeps what it needs between reads: each line is read
// once. What it answers is a stream of upserts: an event whose `id` was sent before replaces it in
// place (a tool call when its result comes, which is a later line), any other is new and goes at
// the end. Whoever keeps the events (the main process's tail, and the view) applies them the same
// way (`EventLog`).
//
// Pure (no Electron, no Node I/O): the main process reads the file, the renderer draws the events.

/** How a tool call is folded to one line: its icon, and what its line says (`ask`: a question to the person). */
export type ToolKind = 'read' | 'edit' | 'bash' | 'mcp' | 'ask' | 'other'

/** A question the agent asked the person with its options (Claude Code's AskUserQuestion), and the answer once given. */
export type ToolQuestion = {
  question: string
  /** Its short name, the dialog's tab. */
  header?: string
  /** Several options can be picked. */
  multiSelect?: boolean
  options: { label: string; description?: string }[]
  /** What the person answered: an option's label, several joined by commas, or their own words. */
  answer?: string
}

/** Who let a tool call run, or refused it: the person at a prompt, a rule or mode, or a hook. */
export type ToolPermission = { allowed: boolean; by: 'user' | 'rule' | 'hook' }

type Base = {
  /** Stable for the event's life: a later event with the same id replaces it. */
  id: string
  /** When the agent wrote it (ISO), if it said. */
  at?: string
}

export type ToolEvent = Base & {
  t: 'tool'
  kind: ToolKind
  /** The tool's own name (`Bash`, `Edit`, `mcp__corkboard__get_card`). */
  name: string
  /** Its folded line: the command, the file, the board tool and its card. */
  title: string
  /** No result yet: it runs, or waits for the person to allow it (the transcript can't tell which). */
  pending?: boolean
  /** It ran and succeeded; false when it failed or was refused. Unset while pending. */
  ok?: boolean
  /** The line's right side, when the result has one: `3 lines`, the output's last line, an error. */
  meta?: string
  /** An edit's lines added and removed. */
  add?: number
  del?: number
  /** An edit's unified diff: `@@` headers, then lines starting with `+`, `-` or a space. */
  diff?: string[]
  /** What anything else printed or answered, a line each. */
  detail?: string[]
  /** Lines of `diff` or `detail` left out, past what an event carries. */
  cut?: number
  permission?: ToolPermission
  /** What a call that asks the person (`ask`) asked, and the answers once given. */
  questions?: ToolQuestion[]
}

export type TranscriptEvent =
  /** The session's first prompt (the tackle or discuss prompt): folded to its first line. */
  | (Base & { t: 'prompt'; text: string; full: string })
  /** Something the person said later, a slash command (`/compact`), or a shell line (`! ls`). */
  | (Base & { t: 'user'; text: string })
  /** The agent's prose, Markdown. */
  | (Base & { t: 'text'; text: string })
  | ToolEvent
  /** A turn that died: an API error, a usage limit. */
  | (Base & { t: 'error'; text: string })
  /** Something that happened to the conversation rather than in it. */
  | (Base & { t: 'note'; kind: 'compact' | 'interrupt'; text: string })
  /** The agent finished its turn and waits for the person, after `ms` of work when it said. */
  | (Base & { t: 'turn'; ms?: number })

/** Turns a transcript's text into events, kept between calls: feed it the file as it is read. */
export type TranscriptParser = {
  /**
   * Takes the next text read from the file, cut anywhere (a line in two, at the end of a read).
   * Answers the events that text made or changed, as upserts, in order.
   */
  push(text: string): TranscriptEvent[]
}

/**
 * Where an agent keeps its sessions' transcripts, and how to read them: its definition's
 * `transcript`. The files are under its own folder, which is per account (`home`).
 */
export type TranscriptSource = {
  /**
   * The agent's own folder: `dir` under the home folder, unless `envVar` names another (a work
   * account's config folder, for Claude Code).
   */
  home: { dir: string; envVar: string }
  /** The folder under it that holds the transcripts. */
  folder: string
  /** How many folders below `folder` a transcript sits (Claude Code's: one, the project's). */
  depth: number
  /** Whether a file, by its name, is a session's transcript. */
  isFile: (name: string, sessionId: string) => boolean
  /** A parser for one file, from its start. */
  parser: () => TranscriptParser
}

/** What a window gets when it starts showing a conversation: the latest events, and how many came before. */
export type TranscriptSnapshot = {
  events: TranscriptEvent[]
  /** Events left out before the first one, for a long session (an *earlier events* note). */
  earlier: number
}

/**
 * What a window showing a conversation hears after its snapshot: upserts. `reset`: the file was
 * replaced, and `events` is a fresh snapshot in place of everything. `ended`: the session's tab
 * ended, and nothing more is followed until the view asks again.
 */
export type TranscriptUpdate = {
  sessionId: string
  events: TranscriptEvent[]
  earlier?: number
  reset?: boolean
  ended?: boolean
}

/**
 * Events kept by id, in their order, the last `cap` of them: an upsert of an event seen before
 * replaces it where it is, a new one goes at the end, and the oldest go once there are too many.
 */
export class EventLog {
  private kept = new Map<string, TranscriptEvent>()
  /** Pending tool calls the cap let go of: their results, when they come, are let go of too. */
  private gone = new Set<string>()
  /** How many events were let go of from the front. */
  earlier = 0

  constructor(private cap = Infinity) {}

  apply(events: TranscriptEvent[]): void {
    for (const event of events) {
      if (this.gone.delete(event.id)) continue
      this.kept.set(event.id, event)
      while (this.kept.size > this.cap) {
        const [id, first] = this.kept.entries().next().value as [string, TranscriptEvent]
        this.kept.delete(id)
        if (first.t === 'tool' && first.pending) this.gone.add(id)
        this.earlier++
      }
    }
  }

  /** Forgets everything: the file is read again from its start. */
  reset(): void {
    this.kept.clear()
    this.gone.clear()
    this.earlier = 0
  }

  snapshot(): TranscriptSnapshot {
    return { events: [...this.kept.values()], earlier: this.earlier }
  }
}

/** Lines of a command's output, or of a diff, that one event carries; the rest are counted. */
const MAX_LINES = 400
/** Characters of one such line. */
const MAX_LINE = 400

/** A text's first line, cut to `max` characters, for a folded line. */
export function firstLine(text: string, max = 120): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}

/** Lines, each and all of them cut to what an event carries, and how many were left out. */
export function capLines(lines: string[]): { lines: string[]; cut: number } {
  const kept = lines.slice(0, MAX_LINES).map(l => (l.length > MAX_LINE ? l.slice(0, MAX_LINE - 1) + '…' : l))
  return { lines: kept, cut: Math.max(0, lines.length - MAX_LINES) }
}

/**
 * Cuts text read from a file into whole lines, keeping a last line with no newline yet for the
 * next read: the file is appended to while it is read.
 */
export class LineSplitter {
  private carry = ''

  push(text: string): string[] {
    const all = this.carry + text
    const end = all.lastIndexOf('\n')
    if (end < 0) {
      this.carry = all
      return []
    }
    this.carry = all.slice(end + 1)
    return all.slice(0, end).split('\n')
  }
}
