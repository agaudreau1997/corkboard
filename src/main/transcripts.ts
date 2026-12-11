// Follows a session's transcript for the rich view, in the main process: finds the file the
// agent writes (its definition's `transcript`), reads it as it grows, and sends the windows that
// show the conversation only what is new.
//
// A session's file is under its agent's folder of the account it runs in: for Claude Code,
// `~/.claude` (or `CLAUDE_CONFIG_DIR` as the app was given it) for the personal account, the work
// folder for a work project's sessions. A session started before the setting changed may be in
// either, and a session id is unique, so both are looked in. The file may not exist yet (Claude
// Code writes it with the first prompt), so the tail looks for it until it appears. Codex's
// rollout is under `~/.codex` (or `CODEX_HOME`), in a folder per day; its session's id is the one
// the app read off that same file once Codex started (src/main/sessionfind.ts), so it is there.
//
// One tail per session, started when the first window asks for it and stopped when the last one
// lets go (or closes), or when the session's tab ends. It reads from where it stopped, never the
// whole file again, through a watch on the file and a slow poll beside it (a watch can miss a
// change, and there is nothing to watch before the file exists). It keeps the last events
// (`EventLog`, capped): a window that comes late gets those, with how many came before.
//
// Test seam: `CORKBOARD_TRANSCRIPTS_DIR` is the one folder looked in, in place of every account's
// (the end-to-end test's stand-in `claude` writes a transcript there). An agent with no accounts
// has one folder, and its own variable for it is the seam (`CODEX_HOME`, for Codex's stand-in).

import { promises as fs, watch, type FSWatcher } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { AgentDefinition } from '@shared/agents'
import { EventLog, type TranscriptEvent, type TranscriptParser, type TranscriptSnapshot, type TranscriptSource, type TranscriptUpdate } from '@shared/transcript'

/** The events a tail keeps for a window that comes late. */
export const TRANSCRIPT_CAP = 1000
/** How often a tail looks for its file, and at it, besides the watch. */
const POLL_MS = 1000
/** What one read takes of the file at most: a long transcript is read in pieces. */
const READ_BYTES = 1 << 20

/**
 * The folders an agent's transcripts are in, in each account's folder: the personal one first,
 * then the work one (`workDir`, for an agent whose account is that folder's). The test seam's
 * folder alone when it is set, for an agent with accounts: one without has a single folder, whose
 * own variable is its seam (`CODEX_HOME`, whose rollouts the app reads a session's id from too).
 */
export function transcriptDirs(
  agent: AgentDefinition,
  workDir?: string,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  const source = agent.transcript
  if (!source) return []
  if (env.CORKBOARD_TRANSCRIPTS_DIR && agent.account) return [env.CORKBOARD_TRANSCRIPTS_DIR]
  const homes = [env[source.home.envVar] || path.join(home, source.home.dir)]
  if (workDir?.trim() && agent.account?.configVar === source.home.envVar) homes.push(workDir.trim())
  return [...new Set(homes.map(h => path.join(h, source.folder)))]
}

/** A session's transcript in one of the folders, `depth` folders down, if it has been written. */
export async function findTranscript(dirs: string[], source: TranscriptSource, sessionId: string): Promise<string | undefined> {
  const look = async (dir: string, depth: number): Promise<string | undefined> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return undefined
    }
    for (const e of entries) {
      if (depth === 0 && e.isFile() && source.isFile(e.name, sessionId)) return path.join(dir, e.name)
      if (depth > 0 && e.isDirectory()) {
        const found = await look(path.join(dir, e.name), depth - 1)
        if (found) return found
      }
    }
    return undefined
  }
  for (const dir of dirs) {
    const found = await look(dir, source.depth)
    if (found) return found
  }
  return undefined
}

type TailOptions = {
  sessionId: string
  source: TranscriptSource
  dirs: string[]
  /** New and changed events, as upserts; or, with `reset`, the file was replaced and this is all of it. */
  onEvents: (events: TranscriptEvent[], reset: boolean) => void
  cap?: number
  pollMs?: number
}

/** One session's transcript, followed from its start: found, read as it grows, parsed once. */
export class TranscriptTail {
  readonly log: EventLog
  private file?: string
  private offset = 0
  private parser: TranscriptParser
  private decoder = new StringDecoder('utf8')
  private watcher?: FSWatcher
  private timer?: ReturnType<typeof setInterval>
  private reading?: Promise<void>
  /** A change came in while a read ran: read again once it is done. */
  private again = false
  private stopped = false

  constructor(private opts: TailOptions) {
    this.log = new EventLog(opts.cap ?? TRANSCRIPT_CAP)
    this.parser = opts.source.parser()
  }

  /** Starts following; resolves once what the file holds now (if it exists) has been read. */
  start(): Promise<void> {
    this.timer = setInterval(() => void this.read(), this.opts.pollMs ?? POLL_MS)
    return this.read()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.watcher?.close()
    this.watcher = undefined
  }

  /** Reads what was added since the last read; one read at a time, and one more for a change during it. */
  read(): Promise<void> {
    if (this.reading) {
      this.again = true
      return this.reading
    }
    this.reading = (async () => {
      do {
        this.again = false
        await this.readOnce().catch(() => {
          // Unreadable for a moment: the poll tries again.
        })
      } while (this.again && !this.stopped)
    })().finally(() => (this.reading = undefined))
    return this.reading
  }

  private async readOnce(): Promise<void> {
    if (this.stopped) return
    if (!this.file) {
      this.file = await findTranscript(this.opts.dirs, this.opts.source, this.opts.sessionId)
      if (!this.file) return
      try {
        this.watcher = watch(this.file, () => void this.read())
        this.watcher.on('error', () => this.watcher?.close())
      } catch {
        // No watch on this file system: the poll still reads it.
      }
    }
    let handle: fs.FileHandle
    try {
      handle = await fs.open(this.file, 'r')
    } catch {
      return // gone for a moment, or for good: the poll tries again
    }
    try {
      let { size } = await handle.stat()
      let reset = false
      if (size < this.offset) {
        // Shorter than what was read: replaced, so it is read again from its start.
        this.offset = 0
        this.parser = this.opts.source.parser()
        this.decoder = new StringDecoder('utf8')
        this.log.reset()
        reset = true
      }
      const buffer = Buffer.alloc(Math.min(READ_BYTES, Math.max(0, size - this.offset)))
      while (this.offset < size && !this.stopped) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - this.offset), this.offset)
        if (!bytesRead) break
        this.offset += bytesRead
        const events = this.parser.push(this.decoder.write(buffer.subarray(0, bytesRead)))
        this.log.apply(events)
        if (!reset && events.length) this.opts.onEvents(events, false)
        if (this.offset === size) size = (await handle.stat()).size
      }
      if (reset) this.opts.onEvents(this.log.snapshot().events, true)
    } finally {
      await handle.close()
    }
  }
}

type Entry<W> = { tail: TranscriptTail; ready: Promise<void>; watchers: Set<W>; joining: number }

/**
 * The tails of the sessions some window shows the conversation of, and those windows (`W`, a
 * window's contents in the app, anything in the tests): each window hears its sessions' new
 * events through `send`.
 */
export class TranscriptTails<W> {
  private tails = new Map<string, Entry<W>>()

  constructor(private opts: { send: (watcher: W, update: TranscriptUpdate) => void; cap?: number; pollMs?: number }) {}

  /**
   * A window starts showing a session's conversation: the tail starts if it wasn't running, and
   * the window gets the events so far (the last ones of a long session). What comes next is sent.
   */
  async watch(watcher: W, req: { sessionId: string; source: TranscriptSource; dirs: string[] }): Promise<TranscriptSnapshot> {
    const { sessionId } = req
    let entry = this.tails.get(sessionId)
    if (!entry) {
      const watchers = new Set<W>()
      const tail: TranscriptTail = new TranscriptTail({
        ...req,
        cap: this.opts.cap,
        pollMs: this.opts.pollMs,
        onEvents: (events, reset) => {
          const update: TranscriptUpdate = reset
            ? { sessionId, events, earlier: tail.log.earlier, reset }
            : { sessionId, events }
          for (const w of watchers) this.opts.send(w, update)
        },
      })
      entry = { tail, ready: tail.start(), watchers, joining: 0 }
      this.tails.set(sessionId, entry)
    }
    entry.joining++
    try {
      await entry.ready
    } finally {
      entry.joining--
    }
    // Taken in the same tick as the window joins: what comes after is sent to it, what came
    // before is in here.
    entry.watchers.add(watcher)
    return entry.tail.log.snapshot()
  }

  /** A window stopped showing a session's conversation: its tail stops when no window shows it. */
  unwatch(watcher: W, sessionId: string): void {
    const entry = this.tails.get(sessionId)
    if (!entry) return
    entry.watchers.delete(watcher)
    if (!entry.watchers.size && !entry.joining) this.close(sessionId)
  }

  /** A window closed: it shows nothing any more. */
  drop(watcher: W): void {
    for (const id of [...this.tails.keys()]) this.unwatch(watcher, id)
  }

  /**
   * The session's tab ended: what it wrote last is read and sent, the windows are told, and the
   * tail stops. A window that shows the session again (resumed) asks again.
   */
  async ended(sessionId: string): Promise<void> {
    const entry = this.tails.get(sessionId)
    if (!entry) return
    await entry.ready
    await entry.tail.read()
    if (this.tails.get(sessionId) !== entry) return
    for (const w of entry.watchers) this.opts.send(w, { sessionId, events: [], ended: true })
    this.close(sessionId)
  }

  /** The sessions followed now, for the tests. */
  following(): string[] {
    return [...this.tails.keys()]
  }

  stopAll(): void {
    for (const id of [...this.tails.keys()]) this.close(id)
  }

  private close(sessionId: string): void {
    this.tails.get(sessionId)?.tail.stop()
    this.tails.delete(sessionId)
  }
}
