// The embedded terminals: one pseudo-terminal per tab, each a login shell. A tackle runs
// `claude …` inside it and drops back to an interactive shell when Claude exits, so the tab
// stays usable (`claude --resume`, git, the game's tests).

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as pty from 'node-pty'
import type { PtyInfo, TerminalStatus } from '@shared/types'
import { shellLaunch, shellLine } from './shell'
import { foregroundGroup, scanTitles, statusFromTitle } from './termstatus'

type Entry = {
  proc: pty.IPty
  info: PtyInfo
  listeners: ((data: string) => void)[]
  status: TerminalStatus
  /** The end of the last chunk when it cut a title sequence in two. */
  titleCarry: string
  /** Called once it has ended. */
  exited: (() => void)[]
}

export type PtyEvents = {
  created: (info: PtyInfo) => void
  data: (id: string, data: string) => void
  exit: (id: string, code: number, info: PtyInfo, status: TerminalStatus) => void
  status: (id: string, status: TerminalStatus, previous: TerminalStatus, info: PtyInfo) => void
}

export class PtyManager {
  private ptys = new Map<string, Entry>()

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
    const proc = pty.spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 30, cwd: opts.cwd, env })
    const info: PtyInfo = { id: randomUUID(), ...rest }
    const entry: Entry = { proc, info, listeners: [], status: 'shell', titleCarry: '', exited: [] }
    this.ptys.set(info.id, entry)
    proc.onData(data => {
      this.events.data(info.id, data)
      for (const listener of entry.listeners) listener(data)
      this.readStatus(entry, data)
    })
    proc.onExit(({ exitCode }) => {
      this.ptys.delete(info.id)
      this.events.exit(info.id, exitCode, info, entry.status)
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
    const status = statusFromTitle(titles[titles.length - 1])
    if (status === entry.status) return
    const previous = entry.status
    entry.status = status
    this.events.status(entry.info.id, status, previous, entry.info)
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
   * whatever is still there after `graceMs` is killed. Resolves once the terminal has ended.
   */
  stop(id: string, graceMs = 4000): Promise<void> {
    const entry = this.ptys.get(id)
    if (!entry) return Promise.resolve()
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.kill(id)
        resolve()
      }, graceMs)
      entry.exited.push(() => {
        clearTimeout(timer)
        resolve()
      })
      entry.proc.write('\x03')
    })
  }

  kill(id: string): void {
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
