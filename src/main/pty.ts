// The embedded terminals: one pseudo-terminal per tab, each a login shell. A tackle runs
// `claude …` inside it and drops back to an interactive shell when Claude exits, so the tab
// stays usable (`claude --resume`, git, the game's tests).

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as pty from 'node-pty'
import { type PtyInfo, TERMINAL_SIZE, type TerminalStatus } from '@shared/types'
import { shellLaunch, shellLine } from './shell'
import { agentOf } from '@shared/agents'
import { afterReport, afterTitle, foregroundGroup, type ReportedStatus, scanTitles, type TabStatus } from './termstatus'

type Entry = {
  proc: pty.IPty
  info: PtyInfo
  listeners: ((data: string) => void)[]
  status: TerminalStatus
  /** The session reports its status (the companion mod): its titles no longer decide it. */
  reported: boolean
  /** The end of the last chunk when it cut a title sequence in two. */
  titleCarry: string
  /** Called once it has ended. */
  exited: (() => void)[]
  /** What it printed lately, for a window that starts drawing it part-way (a tab popped out). */
  scrollback: string[]
  scrollbackSize: number
}

// About what the panel's 10,000 lines hold. Cut by whole chunks, so the replay may start mid-line.
const SCROLLBACK_MAX = 2_000_000

export type PtyEvents = {
  created: (info: PtyInfo) => void
  data: (id: string, data: string) => void
  exit: (id: string, code: number, info: PtyInfo, status: TerminalStatus) => void
  status: (id: string, status: TerminalStatus, previous: TerminalStatus, info: PtyInfo) => void
  updated: (info: PtyInfo) => void
}

export class PtyManager {
  private ptys = new Map<string, Entry>()
  /** The output of terminals that ended, kept until their tab closes (`kill`), to dock them back. */
  private ended = new Map<string, string[]>()

  constructor(private events: PtyEvents) {}

  /**
   * Opens a terminal in `cwd`. With `command`, the shell runs it first (argv, never re-parsed
   * by a shell, so a prompt needs no quoting) and then stays open. With `line`, the shell runs that
   * command line instead and the terminal ends with it. `env` is added to the app's own
   * environment, for what the tab holds (the companion mod reads it).
   */
  create(opts: Omit<PtyInfo, 'id'> & { command?: string[]; line?: string; env?: Record<string, string> }): PtyInfo {
    const { command, line, env: extra, ...rest } = opts
    const { file, args, env } = line !== undefined ? shellLine(line, extra) : shellLaunch(command, extra)
    const proc = pty.spawn(file, args, { name: 'xterm-256color', ...TERMINAL_SIZE, cwd: opts.cwd, env })
    const info: PtyInfo = { id: randomUUID(), ...rest }
    const entry: Entry = {
      proc,
      info,
      listeners: [],
      status: 'shell',
      reported: false,
      titleCarry: '',
      exited: [],
      scrollback: [],
      scrollbackSize: 0,
    }
    this.ptys.set(info.id, entry)
    proc.onData(data => {
      keep(entry, data)
      this.events.data(info.id, data)
      for (const listener of entry.listeners) listener(data)
      this.readStatus(entry, data)
    })
    proc.onExit(({ exitCode }) => {
      // A kill took it out already: its tab is closed, and nothing will ask for its output.
      if (this.ptys.get(info.id) === entry) this.ended.set(info.id, entry.scrollback)
      this.ptys.delete(info.id)
      this.events.exit(info.id, exitCode, entry.info, entry.status)
      for (const done of entry.exited) done()
    })
    this.events.created(info)
    return info
  }

  /** Follows the titles the output sets; tells the window when the status changes, not per title. */
  private readStatus(entry: Entry, data: string): void {
    const { titles, carry } = scanTitles(entry.titleCarry, data)
    entry.titleCarry = carry
    if (!titles.length) return
    this.setStatus(entry, afterTitle(entry, titles[titles.length - 1], agentOf(entry.info.agent)))
  }

  /**
   * A status the companion mod reported for its session, put on the tab that runs it. False when
   * no tab here does (a session of another machine's, or one whose tab was closed).
   */
  report(sessionId: string, report: ReportedStatus): boolean {
    const entry = [...this.ptys.values()].find(e => e.info.sessionId === sessionId)
    if (!entry) return false
    this.setStatus(entry, afterReport(report))
    return true
  }

  /** The tab that runs a session, by the id it was started or resumed with. */
  tab(sessionId: string): PtyInfo | undefined {
    return [...this.ptys.values()].find(e => e.info.sessionId === sessionId)?.info
  }

  /**
   * The id of the session a tab runs, found once it started (an agent that takes none up front):
   * the tab knows it from then on, for its conversation and its status reports, as a tab started
   * with one does. A tab that ended, or that knows its id already, is left as it is.
   */
  identify(id: string, sessionId: string): void {
    const entry = this.ptys.get(id)
    if (!entry || entry.info.sessionId) return
    entry.info = { ...entry.info, sessionId }
    this.events.updated(entry.info)
  }

  /** A session took or let go of a card: its tab names the cards it holds now. */
  retitle(sessionId: string, cardIds: string[], title: string): void {
    const entry = [...this.ptys.values()].find(e => e.info.sessionId === sessionId)
    if (!entry) return
    entry.info = { ...entry.info, cardIds, title }
    this.events.updated(entry.info)
  }

  private setStatus(entry: Entry, next: TabStatus): void {
    entry.reported = next.reported
    if (next.status === entry.status) return
    const previous = entry.status
    entry.status = next.status
    this.events.status(entry.info.id, next.status, previous, entry.info)
  }

  /** Extra reader of a terminal's output (a cloud tackle watching for its session URL). */
  listen(id: string, listener: (data: string) => void): () => void {
    const entry = this.ptys.get(id)
    if (!entry) return () => {}
    entry.listeners.push(listener)
    return () => {
      entry.listeners = entry.listeners.filter(l => l !== listener)
    }
  }

  /** Everything kept of a terminal's output, oldest first, its program running or ended. */
  scrollback(id: string): string {
    return (this.ptys.get(id)?.scrollback ?? this.ended.get(id) ?? []).join('')
  }

  /** A running terminal's tab, and its status. */
  info(id: string): { info: PtyInfo; status: TerminalStatus } | undefined {
    const entry = this.ptys.get(id)
    return entry && { info: entry.info, status: entry.status }
  }

  write(id: string, data: string): void {
    this.ptys.get(id)?.proc.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.ptys.get(id)
    if (entry && cols > 0 && rows > 0) entry.proc.resize(cols, rows)
  }

  /**
   * What runs in the foreground of a terminal, by name, when that is not its shell waiting at the
   * prompt: a dev server, an editor, a `claude` typed by hand. Null on Windows, where the shell has
   * no foreground job to ask about; the window still knows from the title when Claude works.
   */
  running(id: string): string | null {
    const entry = this.ptys.get(id)
    if (!entry || process.platform === 'win32') return null
    const shell = entry.proc.pid
    let group: number | null = null
    try {
      group =
        process.platform === 'linux'
          ? foregroundGroup(readFileSync(`/proc/${shell}/stat`, 'utf8'))
          : Number(execFileSync('ps', ['-o', 'tpgid=', '-p', String(shell)], { encoding: 'utf8' }).trim()) || null
    } catch {
      return null // the shell just ended
    }
    if (group === null || group === shell) return null
    return entry.proc.process || 'a command'
  }

  /**
   * Stops what runs in a terminal the way a person would, with Ctrl+C, so a dev server can tidy up;
   * whatever is still there after `graceMs` is killed. Resolves once the terminal has ended and the
   * window was told (its `exit` event), so a restart finds the old run ended and replaces its tab.
   * The kill keeps the entry, unlike `kill`, for that event to come; a process that outlives even
   * the kill by `graceMs` is let go of, and the window told it ended all the same.
   */
  stop(id: string, graceMs = 4000): Promise<void> {
    const entry = this.ptys.get(id)
    if (!entry) return Promise.resolve()
    return new Promise(resolve => {
      let timer = setTimeout(() => {
        entry.proc.kill()
        timer = setTimeout(() => {
          this.kill(id)
          this.events.exit(id, -1, entry.info, entry.status)
          resolve()
        }, graceMs)
      }, graceMs)
      entry.exited.push(() => {
        clearTimeout(timer)
        resolve()
      })
      entry.proc.write('\x03')
    })
  }

  kill(id: string): void {
    this.ended.delete(id)
    const entry = this.ptys.get(id)
    if (!entry) return
    this.ptys.delete(id)
    entry.proc.kill()
  }

  list(): PtyInfo[] {
    return [...this.ptys.values()].map(e => e.info)
  }

  killAll(): void {
    for (const id of [...this.ptys.keys()]) this.kill(id)
  }
}

function keep(entry: Entry, data: string): void {
  entry.scrollback.push(data)
  entry.scrollbackSize += data.length
  while (entry.scrollbackSize > SCROLLBACK_MAX && entry.scrollback.length > 1) {
    entry.scrollbackSize -= entry.scrollback.shift()!.length
  }
}
