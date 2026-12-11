// The two modes of the main window's tab bar, and the Agents bar's tabs. *Boards* shows a tab per
// project, *Agents* a tab per running session; each mode keeps the tab it had in front, so a
// switch lands back where that mode was left. Every running session gets a tab of its own, in the
// order opened unless dragged into another; one in a window of its own has none there, and one
// whose tab was closed while a program ran in it is only hidden: it runs on in the side panel,
// which brings its tab back. Closing the tab of an idle shell (or of a session that ended) ends it,
// as there is nothing left in it to come back to. An Agents mode with nothing to show is a dead end,
// so the window falls back to Boards at a start with no session, and when its last tab leaves.
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import { inOrder } from './sideorder'
import type { TerminalStatus } from './types'

export type Mode = 'boards' | 'agents'

/** The mode a saved layout names: an older build saved none, and shows the boards. */
export function savedMode(value: unknown): Mode {
  return value === 'agents' ? 'agents' : 'boards'
}

/** The other mode: Ctrl+` and the toggle go between the two. */
export function otherMode(mode: Mode): Mode {
  return mode === 'boards' ? 'agents' : 'boards'
}

/**
 * The ids of the sessions with a tab in the Agents bar, in the bar's order: `order` (the tabs as
 * dragged) first, the rest as they were opened, without the hidden ones and those in a window of
 * their own.
 */
export function agentTabs(sessions: { id: string }[], order: string[], hidden: string[], poppedOut: string[]): string[] {
  const out = new Set([...hidden, ...poppedOut])
  return inOrder(sessions, s => s.id, order)
    .map(s => s.id)
    .filter(id => !out.has(id))
}

/**
 * The tab in front in the Agents bar: the one it had, while it still has a tab; else the last one,
 * the session opened latest; none in an empty bar.
 */
export function agentInFront(tabs: string[], remembered: string | null): string | null {
  if (remembered && tabs.includes(remembered)) return remembered
  return tabs[tabs.length - 1] ?? null
}

/**
 * The tab in front once `closed` leaves the bar: the same one when another tab closed, else the
 * tab to its left, else the one to its right; none when it was the last.
 */
export function frontAfterClose(tabs: string[], closed: string, current: string | null): string | null {
  if (current !== closed) return current
  const at = tabs.indexOf(closed)
  const rest = tabs.filter(id => id !== closed)
  if (!rest.length) return null
  return rest[Math.max(0, at - 1)] ?? rest[rest.length - 1]
}

/**
 * What closing a session's tab does: `hide` it while a program runs in its terminal (an agent,
 * at its prompt or working, or any command in the foreground), else `end` it (an idle shell, or one
 * whose program has ended). `running` is the foreground program's name, null for a shell at its
 * prompt; an agent's status says it is there without asking.
 */
export function closeTabAction(opts: { exited: boolean; status: TerminalStatus | undefined; running: string | null }): 'hide' | 'end' {
  if (opts.exited) return 'end'
  if (opts.status && opts.status !== 'shell') return 'hide'
  return opts.running ? 'hide' : 'end'
}

/**
 * The mode once the Agents bar's tabs went from `before` to `after` in number: Boards when the last
 * tab left it (closed, ended, hidden or popped out) while Agents was in front, else as it was. An
 * Agents bar chosen while empty stays, for its *New terminal*.
 */
export function modeAfterTabs(mode: Mode, before: number, after: number): Mode {
  return mode === 'agents' && before > 0 && after === 0 ? 'boards' : mode
}

/** The mode a window starts in: the saved one, but Boards for Agents with no session to show. */
export function modeAtStart(saved: Mode, tabs: number): Mode {
  return saved === 'agents' && tabs === 0 ? 'boards' : saved
}
