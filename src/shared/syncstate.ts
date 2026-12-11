// What the window says about a board repo's sync, and what a code repo's box is painted with in the
// status bar under a project.
//
// Syncing the board repo is the app's job, not the person's: it commits and syncs by itself, so
// while all is well nothing about it shows. It shows while a sync runs, but only one that has run
// a while (SYNC_SHOW_AFTER_MS), so the quick sync every minute doesn't flicker; and once one
// stopped short of the remote for a reason to act on: a conflict it could not settle, or a push the
// remote refused. A remote it could not reach (offline) is nothing to act on from the app: it is
// said quietly, with nothing to click. Each stays until a sync goes through. A board repo with no
// remote, or one that has not synced yet, shows nothing: there is nothing wrong to say.

import type { SyncStatus } from './types'

/** The sync as the status bar and the side panel show it: running, stopped (with why), offline. */
export type SyncNotice = { kind: 'syncing' | 'stopped' | 'offline'; text: string }

/** How long a sync runs before it shows: a quicker one comes and goes unseen. */
export const SYNC_SHOW_AFTER_MS = 600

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
      return { kind: 'offline', text: 'Board repo offline' }
    default:
      return null
  }
}

/** The notice to show once a sync has run `runningMs` (none for a sync that only just started). */
export function noticeToShow(notice: SyncNotice | null, runningMs: number): SyncNotice | null {
  return notice?.kind === 'syncing' && runningMs < SYNC_SHOW_AFTER_MS ? null : notice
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
