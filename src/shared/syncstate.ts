// What the window says about a board repo's sync, and what a code repo's box is painted with in the
// status bar under a project.
//
// Syncing the board repo is the app's job, not the person's: it commits and syncs by itself, so
// while all is well nothing about it shows. It shows while a sync runs (a spinner), and once one
// stopped short of the remote: a conflict it could not settle, a push the remote refused, a remote
// it could not reach. Each of those stays until a sync goes through. A board repo with no remote,
// or one that has not synced yet, shows nothing either: there is nothing wrong to say.

import type { SyncStatus } from './types'

/** The sync as the status bar and the side panel show it: running, stopped (with why), or nothing. */
export type SyncNotice = { kind: 'syncing'; text: string } | { kind: 'stopped'; text: string }

/** What to show of a board repo's sync; null while all is well. */
export function syncNotice(sync: SyncStatus): SyncNotice | null {
  const why = sync.message?.trim()
  switch (sync.state) {
    case 'syncing':
      return { kind: 'syncing', text: 'Syncing the board repo…' }
    case 'conflict':
      return { kind: 'stopped', text: `Sync stopped: ${why || 'a conflict in the board repo'}` }
    case 'error':
      return { kind: 'stopped', text: `The board repo's push was refused${why ? `: ${why}` : ''}` }
    case 'offline':
      return { kind: 'stopped', text: `Could not reach the board repo's remote${why ? `: ${why}` : ''}` }
    default:
      return null
  }
}

/**
 * A code repo's hue, from its name: the same repo takes the same colour on every machine and
 * under every board, and two repos of a board most likely two apart. The stylesheet sets its
 * lightness and strength (`--repo-edge`), so it reads under a light theme as under a dark one.
 */
export function repoHue(name: string): number {
  let hue = 0
  for (const ch of name) hue = (hue * 37 + ch.charCodeAt(0)) % 360
  return hue
}
