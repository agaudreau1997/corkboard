// A board repo's sync as the status bar and the side panel show it (syncNotice), held back while a
// sync is young (noticeToShow): the automatic sync every minute is over before it would show, so
// it never flickers, and one that takes a while shows its spinner once it has run that long.

import { useEffect, useState } from 'react'
import { noticeToShow, SYNC_SHOW_AFTER_MS, syncNotice, type SyncNotice } from '@shared/syncstate'
import type { SyncStatus } from '@shared/types'

/** What to show of a sync now, coming back to show a sync once it has run long enough. */
export function useSyncNotice(sync: SyncStatus | undefined): SyncNotice | null {
  const notice = sync ? syncNotice(sync) : null
  const syncing = notice?.kind === 'syncing'
  // When the sync in progress started, as this window saw it.
  const [since, setSince] = useState<number | null>(null)
  const [, wake] = useState(0)
  useEffect(() => {
    if (!syncing) {
      setSince(null)
      return
    }
    setSince(Date.now())
    const timer = setTimeout(() => wake(n => n + 1), SYNC_SHOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [syncing])
  return noticeToShow(notice, syncing && since !== null ? Date.now() - since : 0)
}
