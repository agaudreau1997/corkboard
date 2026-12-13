// The sessions (terminals) as the side panel lists them and the tab bar counts them. Each is
// listed under the project it was opened for, in the order the side panel shows the projects, and
// the ones with no project (a shell opened from nowhere, `claude update`) come last. The tab bar's
// rows of sessions are these same groups (`tabRows` in agenttabs.ts), each in the order its tabs
// were dragged into. The tab bar's *n waiting for you* walks the side panel's order, so the next
// one it shows is the next one down the panel.

import type { PtyInfo, TerminalStatus } from './types'

/** The project a session was opened for, from its board key; none for a session of no board. */
export function sessionProject(info: Pick<PtyInfo, 'boardKey'>): string | undefined {
  return info.boardKey ? info.boardKey.slice(0, info.boardKey.indexOf(':')) : undefined
}

/**
 * The sessions grouped by project, in `projects`' order, each group in the sessions' own order;
 * those of no project known here go under `null`, last.
 */
export function sessionsByProject<T extends Pick<PtyInfo, 'boardKey'>>(sessions: T[], projects: string[]): Map<string | null, T[]> {
  const known = new Set(projects)
  const groups = new Map<string | null, T[]>(projects.map(id => [id, []]))
  groups.set(null, [])
  for (const s of sessions) {
    const project = sessionProject(s)
    groups.get(project && known.has(project) ? project : null)!.push(s)
  }
  return groups
}

/**
 * Whether a session waits for the person: its agent is at its prompt (your turn), asks for a
 * permission, or stopped on an error. An ended one waits for nothing.
 */
export function needsYou(status: TerminalStatus | undefined, exited: boolean): boolean {
  return !exited && (status === 'waiting' || status === 'permission' || status === 'error')
}

/**
 * The session *n waiting for you* shows next: the first one waiting after `current` in `waiting`
 * (ids in the side panel's order, the one in front among them if it waits too), going round to the
 * top; the first when `current` is none of them. Counting from the one in front, rather than
 * leaving it out, lets repeated clicks go through them all instead of between the first two.
 */
export function nextWaiting(waiting: string[], current: string | null): string | undefined {
  if (!waiting.length) return undefined
  const at = current ? waiting.indexOf(current) : -1
  return waiting[(at + 1) % waiting.length]
}
