// What the status bar and the side panel say about a board repo's sync, and a code repo's hue.

import { describe, expect, it } from 'vitest'
import { noticeToShow, repoHue, SYNC_SHOW_AFTER_MS, syncNotice } from '@shared/syncstate'

describe('syncNotice', () => {
  it('says nothing while all is well', () => {
    expect(syncNotice({ state: 'synced', at: 1 })).toBeNull()
    expect(syncNotice({ state: 'idle' })).toBeNull()
    expect(syncNotice({ state: 'local', message: 'No remote: changes stay on this machine' })).toBeNull()
  })

  it('shows a sync under way', () => {
    expect(syncNotice({ state: 'syncing' })).toEqual({ kind: 'syncing', text: 'Syncing the board repo…' })
  })

  it('says why a sync stopped', () => {
    const conflict = syncNotice({ state: 'conflict', message: 'Could not merge README.md automatically' })
    expect(conflict).toEqual({ kind: 'stopped', text: 'Sync stopped: Could not merge README.md automatically' })
    const refused = syncNotice({ state: 'error', message: '[remote rejected] main -> main (pre-receive hook declined)' })
    expect(refused?.kind).toBe('stopped')
    expect(refused?.text).toContain('push was refused: [remote rejected]')
  })

  it('says an unreachable remote quietly, as offline', () => {
    expect(syncNotice({ state: 'offline', message: 'fatal: unable to access' })).toEqual({ kind: 'offline', text: 'Board repo offline' })
  })

  it('shows a sync only once it has run a while, and the rest at once', () => {
    const syncing = syncNotice({ state: 'syncing' })
    expect(noticeToShow(syncing, 0)).toBeNull()
    expect(noticeToShow(syncing, SYNC_SHOW_AFTER_MS - 1)).toBeNull()
    expect(noticeToShow(syncing, SYNC_SHOW_AFTER_MS)).toEqual(syncing)
    const stopped = syncNotice({ state: 'conflict' })
    expect(noticeToShow(stopped, 0)).toEqual(stopped)
    expect(noticeToShow(null, 5000)).toBeNull()
  })
})

describe('repoHue', () => {
  it('is the same for a name everywhere, and an angle', () => {
    expect(repoHue('engine')).toBe(repoHue('engine'))
    for (const name of ['game', 'engine', 'corkboard', '']) {
      expect(repoHue(name)).toBeGreaterThanOrEqual(0)
      expect(repoHue(name)).toBeLessThan(360)
    }
    expect(repoHue('game')).not.toBe(repoHue('engine'))
  })
})
