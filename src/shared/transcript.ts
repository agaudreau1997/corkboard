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
  | (Base & { t: 'prompt'; text: string; full: string; images?: string[] })
  /**
   * Something the person said later, a slash command (`/compact`), or a shell line (`! ls`), with
   * the images pasted into it as `data:` URLs.
   */
  | (Base & { t: 'user'; text: string; images?: string[] })
  /** The agent's prose, Markdown. */
  | (Base & { t: 'text'; text: string })
  | ToolEvent
  /** A turn that died: an API error, a usage limit. */
  | (Base & { t: 'error'; text: string })
  /** Something that happened to the conversation rather than in it. */
  | (Base & { t: 'note'; kind: 'compact' | 'interrupt'; text: string })
  /** The agent finished its turn and waits for the person, after `ms` of work when it said. */
  | (Base & { t: 'turn'; ms?: number })
  | SettingsEvent
  | SubagentsEvent
  | QueuedEvent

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
  /** How the session runs, as the transcript last said: kept aside from `events` (`EventLog`). */
  settings?: SettingsEvent
  /** The subagents the session started, as the transcript last said: kept aside too. */
  subagents?: SubagentsEvent
  /** The person's messages waiting for the turn to take them, kept aside too. */
  queued?: QueuedEvent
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

  /** The latest settings: kept aside, so the cap never lets them go and they are no line of the conversation. */
  settings?: SettingsEvent
  /** The latest list of subagents, kept aside as the settings are. */
  subagents?: SubagentsEvent
  /** The latest list of queued messages, kept aside too. */
  queued?: QueuedEvent

  apply(events: TranscriptEvent[]): void {
    for (const event of events) {
      if (event.t === 'settings') {
        this.settings = event
        continue
      }
      if (event.t === 'subagents') {
        this.subagents = event
        continue
      }
      if (event.t === 'queued') {
        this.queued = event
        continue
      }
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
    this.settings = undefined
    this.subagents = undefined
    this.queued = undefined
  }

  snapshot(): TranscriptSnapshot {
    return {
      events: [...this.kept.values()],
      earlier: this.earlier,
      ...(this.settings ? { settings: this.settings } : {}),
      ...(this.subagents ? { subagents: this.subagents } : {}),
      ...(this.queued ? { queued: this.queued } : {}),
    }
  }

  /** Everything kept, what is kept aside included, as upserts that rebuild it (for a file read again). */
  all(): TranscriptEvent[] {
    const aside = [this.settings, this.subagents, this.queued].filter((e): e is SettingsEvent | SubagentsEvent | QueuedEvent => !!e)
    return [...this.kept.values(), ...aside]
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

// How a session runs: its permission mode, its model and how hard it thinks. They aren't lines of
// the conversation but what the composer's status row says, so a parser sends them as one
// `settings` event, upserted whenever one changes, which every `EventLog` keeps aside from the
// others: the latest is there however long the session grows.

/**
 * How a session runs, as its transcript last said. A field is left out until the transcript holds
 * it; once it does, every later settings event carries it too.
 */
export type SessionSettings = {
  /**
   * The permission mode, by the agent's own name for it: Claude Code's `manual`, `acceptEdits`,
   * `plan`, `auto`, ...; Codex's collaboration mode, `default` or `plan`.
   */
  mode?: string
  /** The model's id, as the agent sends it (`claude-opus-5-5`, `gpt-6-luna`). */
  model?: string
  /** How hard the model thinks, in the agent's words (`medium`, `high`, `xhigh`). */
  effort?: string
}

/** The session's settings: one event, its id always `settings`, the latest replacing the one before. */
export type SettingsEvent = Base & { t: 'settings' } & SessionSettings

/**
 * A parser's settings so far: `set` merges what a line said, and answers the event to send when
 * that changed something (none when it didn't).
 */
export class SettingsTracker {
  private now: SessionSettings = {}

  set(change: SessionSettings): SettingsEvent | undefined {
    let changed = false
    for (const [key, value] of Object.entries(change) as [keyof SessionSettings, string | undefined][]) {
      if (!value || this.now[key] === value) continue
      this.now = { ...this.now, [key]: value }
      changed = true
    }
    return changed ? { id: 'settings', t: 'settings', ...this.now } : undefined
  }
}

// The subagents a session started (Claude Code's Agent tool), each with its state: what the
// conversation's right gutter lists. Like the settings, they aren't a line of the conversation but
// a state the whole of it builds, so a parser sends them as one `subagents` event, the whole list,
// upserted whenever one of them changes, and every `EventLog` keeps it aside: a subagent started at
// the session's start still shows once the cap has let its call go.

/** Where a subagent is: at work, finished, failed, or stopped before it finished. */
export type SubagentState = 'running' | 'done' | 'failed' | 'stopped'

/** A subagent the session started. */
export type Subagent = {
  /** The call that started it: its tool call's id, the line in the conversation. */
  call: string
  /** The agent's own id, once its result says it (a background one's, at once). */
  agentId?: string
  /** What it was asked to do, in the few words the call gave. */
  description: string
  /** Its type (`Explore`, `general-purpose`), when the call named one. */
  type?: string
  /** The model it ran on, when its result said. */
  model?: string
  /** Started in the background: the session went on while it worked. */
  background?: boolean
  state: SubagentState
  /** When it started, and when it last finished (ISO), as the transcript's lines say. */
  started?: string
  ended?: string
  /** How long it worked, its tool calls and tokens, once it reported them. */
  ms?: number
  tools?: number
  tokens?: number
  /** One line on how it ended: its notification's summary, or the error. */
  note?: string
}

/** The session's subagents: one event, its id always `subagents`, the latest list replacing the one before. */
export type SubagentsEvent = Base & { t: 'subagents'; agents: Subagent[] }

// The messages the person sent while a turn ran, which the agent hasn't taken yet: Claude Code
// queues them, and takes them in at the next tool result or once the turn ends. Until then the
// transcript has no line of them in the conversation, only its queue's, so a parser sends the
// queue as one `queued` event, kept aside like the subagents: the view shows them below the
// conversation, and each one becomes a line of it when the agent takes it.

/** A message the person sent that waits in the agent's queue. */
export type QueuedMessage = { text: string; at?: string }

/** The person's queued messages: one event, its id always `queued`, the latest list replacing the one before. */
export type QueuedEvent = Base & { t: 'queued'; messages: QueuedMessage[] }
