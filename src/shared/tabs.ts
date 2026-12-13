// The project tabs: which board a project's tab shows when one is opened, and how tabs saved by an
// older build (one per board) fold into one per project. A project has one tab, showing whichever
// of its boards was opened last, and a board shown before in it is still somewhere to go back to.
// A tab is named by the board it shows, so opening another board of the project renames the tab
// rather than adding one. Each board keeps its own view (board, map, table) in `views`, so it
// comes back as it was left. A project with sessions has its tab at the head of their row in the
// tab bar; the sessions' tabs and the rows are in agenttabs.ts.

export type BoardTab = { path: string; view: string }

/** The project a board key (`<project id>:<path>`) belongs to. */
export const projectOfKey = (key: string): string => key.slice(0, key.indexOf(':'))

/**
 * The tabs once `path` is shown, in `view` when given, else in the view it was last shown in:
 * in its project's tab, else in a new one at the end.
 */
export function showBoard<T extends BoardTab>(
  tabs: T[],
  path: string,
  opts: { view?: T['view']; views: Record<string, T['view']>; fallback: T['view'] },
): T[] {
  const view = opts.view ?? opts.views[path] ?? opts.fallback
  if (tabs.some(t => t.path === path)) return tabs.map(t => (t.path === path && opts.view ? { ...t, view } : t))
  const project = projectOfKey(path)
  const index = tabs.findIndex(t => projectOfKey(t.path) === project)
  if (index < 0) return [...tabs, { path, view } as T]
  return tabs.map((t, i) => (i === index ? { ...t, path, view } : t))
}

/** Whether `path` can be shown without opening a tab: its project has one. */
export function hasPlace(tabs: BoardTab[], path: string): boolean {
  return tabs.some(t => projectOfKey(t.path) === projectOfKey(path))
}

/** The tab of a project, when it has one. */
export function projectTab<T extends BoardTab>(tabs: T[], projectId: string): T | undefined {
  return tabs.find(t => projectOfKey(t.path) === projectId)
}

/**
 * The tabs folded to one per project (tabs an older build saved, one per board), each where the project's first tab was and on its most
 * recently active board: the active tab if it is the project's, else the first of `recent` (board
 * keys, the latest first), else the rightmost, the one opened last.
 */
export function foldTabs<T extends BoardTab>(tabs: T[], active: string | null, recent: string[]): T[] {
  const rank = (path: string) => (path === active ? -1 : recent.includes(path) ? recent.indexOf(path) : Infinity)
  const kept = new Map<string, T>()
  for (const tab of tabs) {
    const project = projectOfKey(tab.path)
    const before = kept.get(project)
    if (!before || rank(tab.path) <= rank(before.path)) kept.set(project, tab)
  }
  const seen = new Set<string>()
  const folded: T[] = []
  for (const tab of tabs) {
    const project = projectOfKey(tab.path)
    if (seen.has(project)) continue
    seen.add(project)
    folded.push(kept.get(project)!)
  }
  return folded
}
