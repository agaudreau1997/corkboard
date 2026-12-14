// The main window's tab bar, and the sessions' tabs in it. The bar is a stack of rows: every
// project with a session in the bar has a row of its own, its board's tab first and its sessions'
// tabs after it, so a project's board and its sessions are one click apart; the sessions of no
// project share a row; and the projects with no session sit together on the last row, a tab each
// (`tabRows`). One flat bar of every project's sessions, behind a *Boards | Agents* switch, hid the
// boards while a session was in front and mixed the projects' sessions together.
//
// What fills the main area is the tab that is lit, a board's or a session's: the `Mode`, `boards`
// or `agents`. Each keeps the tab it had in front, so Ctrl+` goes between the board and the session
// shown last. Every running session gets a tab, in the order opened unless dragged into another;
// one in a window of its own has none there, and one whose tab was closed while a program ran in it
// is only hidden: it runs on in the side panel, which brings its tab back. Closing the tab of an
// idle shell (or of a session that ended) ends it, as there is nothing left in it to come back to.
// A session in front with no tab to show is a dead end, so the window falls back to its board at a
// start with no session, and when the last session's tab leaves.
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import { sessionsByProject } from './sessions'
import { inOrder } from './sideorder'
import type { PtyInfo, TerminalStatus } from './types'

/**
 * What fills the main area: a board (`boards`), a session (`agents`), or a project's Files tab
 * (`files`), which a start never comes back to.
 */
export type Mode = 'boards' | 'agents' | 'files'

/** The mode a saved layout names: an older build saved none, and shows the boards. */
export function savedMode(value: unknown): Mode {
  return value === 'agents' ? 'agents' : 'boards'
}

/**
 * Ctrl+`: from the board to the session shown last, and back. With no session's tab in the bar
 * (`tabs` of them) there is none to go to, and the board stays.
 */
export function otherMode(mode: Mode, tabs: number): Mode {
  return mode === 'boards' && tabs > 0 ? 'agents' : 'boards'
}

/** A row of the tab bar's sessions: a project's, or (`project` null) that of the sessions of none. */
export type TabRow = { project: string | null; sessions: string[] }

/**
 * The tab bar's rows of sessions: one per project with a session in the bar, in `projects`' order
 * (the side panel's, so the bar reads as the panel does), then one for the sessions of no project
 * known here. `sessions` are those with a tab, in the bar's order (`agentTabs`), which each row
 * keeps. A project with no session has no row, unless it is one of `withRow` (its Files tab is
 * open, and goes beside its board's tab).
 */
export function tabRows(sessions: Pick<PtyInfo, 'id' | 'boardKey'>[], projects: string[], withRow: string[] = []): TabRow[] {
  return [...sessionsByProject(sessions, projects)]
    .filter(([project, list]) => list.length || (project !== null && withRow.includes(project)))
    .map(([project, list]) => ({ project, sessions: list.map(s => s.id) }))
}

/**
 * `all` once some of its items were dragged into the order of `part`: those take, in that order,
 * the places they held between them, and the others stay where they were. A row shows only its
 * own tabs, and a drag along it must not move another row's.
 */
export function reorderWithin(all: string[], part: string[]): string[] {
  const moved = new Set(part)
  const next = part.filter(id => all.includes(id))
  let at = 0
  return all.map(id => (moved.has(id) ? next[at++] : id))
}

/**
 * The ids of the sessions with a tab in the bar, in the bar's order: `order` (the tabs as dragged)
 * first, the rest as they were opened, without the hidden ones and those in a window of their own.
 */
export function agentTabs(sessions: { id: string }[], order: string[], hidden: string[], poppedOut: string[]): string[] {
  const out = new Set([...hidden, ...poppedOut])
  return inOrder(sessions, s => s.id, order)
    .map(s => s.id)
    .filter(id => !out.has(id))
}

/**
 * The session's tab in front: the one that was, while it still has a tab; else the last one, the
 * session opened latest; none when no session has a tab.
 */
export function agentInFront(tabs: string[], remembered: string | null): string | null {
  if (remembered && tabs.includes(remembered)) return remembered
  return tabs[tabs.length - 1] ?? null
}

/**
 * The tab in front once `closed` leaves `tabs` (a row's, or the whole bar's in its order): the same
 * one when another tab closed, else the tab to its left, else the one to its right; none when it
 * was the last.
 */
export function frontAfterClose(tabs: string[], closed: string, current: string | null): string | null {
  if (current !== closed) return current
  const at = tabs.indexOf(closed)
  const rest = tabs.filter(id => id !== closed)
  if (!rest.length) return null
  return rest[Math.max(0, at - 1)] ?? rest[rest.length - 1]
}

/**
 * What is in front once the session `closed` leaves the bar (closed, hidden, popped out). While
 * another tab was in front (`current`), that one stays. Else the tab beside it on its row takes
 * its place (to its left, else to its right); and after its row's last tab, its project's `board`,
 * the row's first button, when the project has a tab (`hasTab`): the window stays on the project
 * rather than jumping to another one's session. A row with no board to go to (the sessions of no
 * project, a project whose tab is closed) hands over to the tab before it in the bar, the row
 * above's last; none when it was the last of all.
 */
export function afterClose(
  rows: TabRow[],
  closed: string,
  current: string | null,
  hasTab: (project: string) => boolean,
): { session: string | null; board?: string } {
  if (current !== closed) return { session: current }
  const row = rows.find(r => r.sessions.includes(closed))
  const beside = frontAfterClose(row?.sessions ?? [], closed, closed)
  if (beside) return { session: beside }
  if (row?.project && hasTab(row.project)) return { session: null, board: row.project }
  return {
    session: frontAfterClose(
      rows.flatMap(r => r.sessions),
      closed,
      closed,
    ),
  }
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
 * The mode once the sessions' tabs went from `before` to `after` in number: the board when the last
 * one left the bar (closed, ended, hidden or popped out) while a session was in front, else as it
 * was. A start left on a session is not judged here, before its sessions are listed: `modeAtStart`.
 */
export function modeAfterTabs(mode: Mode, before: number, after: number): Mode {
  return mode === 'agents' && before > 0 && after === 0 ? 'boards' : mode
}

/** The mode a window starts in: the saved one, but the board when it names a session and none is there. */
export function modeAtStart(saved: Mode, tabs: number): Mode {
  return saved === 'agents' && tabs === 0 ? 'boards' : saved
}
