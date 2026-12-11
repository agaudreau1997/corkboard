// The layout a board keeps on this machine (its collapsed lists, the folds of its child boards'
// previews, the view it was last shown in), as it goes from a project's own window to the others.
//
// Only the main window saves the layout: it holds the tabs, and the windows share one storage, so
// a project window writing it too would overwrite the main window's tabs with its own. A project
// window instead sends what it changed of its own boards' layout through the main process, which
// passes it to the other windows; the main window takes it into its layout and saves it, so it is
// there for the next start, for a project window opened later, and for the tab that comes back.

/** A board's share of the layout, by board key: only the boards whose entries changed. */
export type LayoutChange = {
  collapsed?: Record<string, string[]>
  folds?: Record<string, Record<string, boolean>>
  views?: Record<string, string>
}

export type BoardLayout = Required<LayoutChange>

const KEYS = ['collapsed', 'folds', 'views'] as const

/**
 * What changed from `before` to `after` in the boards `mine` says are this window's: each entry
 * that is not the same object any more. Null when nothing did.
 */
export function layoutChange(before: BoardLayout, after: BoardLayout, mine: (path: string) => boolean): LayoutChange | null {
  const change: Record<string, Record<string, unknown>> = {}
  for (const key of KEYS) {
    if (before[key] === after[key]) continue
    for (const [path, value] of Object.entries(after[key])) {
      if (!mine(path) || before[key][path] === value) continue
      change[key] = { ...change[key], [path]: value }
    }
  }
  return Object.keys(change).length ? (change as LayoutChange) : null
}

/** The layout with another window's change taken in: its boards' entries replace these. */
export function applyLayoutChange<T extends BoardLayout>(layout: T, change: LayoutChange): Pick<T, keyof BoardLayout> {
  return {
    collapsed: change.collapsed ? { ...layout.collapsed, ...change.collapsed } : layout.collapsed,
    folds: change.folds ? { ...layout.folds, ...change.folds } : layout.folds,
    views: change.views ? { ...layout.views, ...change.views } : layout.views,
  } as Pick<T, keyof BoardLayout>
}
