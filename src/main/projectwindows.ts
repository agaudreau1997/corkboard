// Projects popped out of the tab bar into windows of their own. A project window is another
// renderer of the same page (`?project=<id>`, see `bootProject` in the renderer's state.ts) with a
// zustand store of its own, showing that one project's boards. The data stays here in the main
// process, which is why a second window costs nothing to keep in step: every store event (board
// deltas, the tree, commits, sync status, the sessions' starts, statuses and ends) goes to the main
// window and to each project window alike (`broadcast` in index.ts), and every write a window makes
// goes through the same store, whose delta comes back to all of them. What runs once runs here,
// once, whatever the number of windows: the auto-commit, the sync, the notifications, the MCP
// server. The renderers only draw, and a project window registers none of the main window's
// once-only reactions (fronting a new session, closing a finished run, the saved layout). What it
// changes of its boards' layout (a list collapsed, a preview folded) it sends to main, which passes
// it to the other windows (`windows:layout` in index.ts): the main window saves it with the rest.
//
// The main window drops the project's tab while it is out. Where the project window is (its board
// and view) is reported here as it changes (`moved`), so that when the window closes (its *Back in
// the window*, or its close button) the tab comes back to the main window on the board it was
// left on. The app closing a window itself (the project removed, the main window closed) docks
// nothing.

import type { BrowserWindow, WebContents } from 'electron'
import { movedPath } from '@shared/boardmove'
import type { ProjectPlace } from '@shared/types'

export type ProjectWindowHost = {
  /** The main window, while it is open. */
  main(): BrowserWindow | undefined
  /** A new window showing one project (the renderer's `?project=` page), on a board. */
  open(place: ProjectPlace): BrowserWindow
  /** The project came back: the main window shows its tab again, at this place. */
  docked(place: ProjectPlace): void
}

export class ProjectWindows {
  private windows = new Map<string, { win: BrowserWindow; place: ProjectPlace }>()
  /** Windows the app closes itself: nothing docks back. */
  private dropping = new Set<string>()

  constructor(private host: ProjectWindowHost) {}

  /** Pops a project out; a project already out has its window brought to the front instead. */
  popOut(place: ProjectPlace): void {
    if (this.raise(place.project)) return
    const win = this.host.open(place)
    const entry = { win, place }
    this.windows.set(place.project, entry)
    win.on('closed', () => {
      if (this.windows.get(place.project) === entry) this.windows.delete(place.project)
      const main = this.host.main()
      if (this.dropping.delete(place.project) || !main || main.isDestroyed()) return
      this.host.docked(entry.place)
    })
  }

  /** A project window went to another board or view: where its tab comes back to. */
  moved(sender: WebContents, place: ProjectPlace): void {
    const entry = this.windows.get(place.project)
    if (entry && !entry.win.isDestroyed() && entry.win.webContents === sender) entry.place = place
  }

  /** A board moved within its project: a window on it (or a board under it) comes back to it there. */
  rekey(from: string, to: string): void {
    for (const entry of this.windows.values()) entry.place = { ...entry.place, board: movedPath(entry.place.board, from, to) }
  }

  /** Brings a project's window to the front; false when it has none. */
  raise(project: string): boolean {
    const win = this.windowOf(project)
    if (!win) return false
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return true
  }

  /** The window showing a project, if any. */
  windowOf(project: string): BrowserWindow | undefined {
    const win = this.windows.get(project)?.win
    return win && !win.isDestroyed() ? win : undefined
  }

  /** The project a window shows, when it is a project window. */
  projectOf(sender: WebContents): string | undefined {
    for (const [project, { win }] of this.windows) if (!win.isDestroyed() && win.webContents === sender) return project
    return undefined
  }

  /** Every project window open, for the events each of them hears. */
  all(): BrowserWindow[] {
    return [...this.windows.values()].map(e => e.win).filter(w => !w.isDestroyed())
  }

  /** The projects out, and where: what a main window that loads again starts from. */
  list(): ProjectPlace[] {
    return [...this.windows.values()].filter(e => !e.win.isDestroyed()).map(e => e.place)
  }

  /** *Back in the window*: closes it as its own close button would, so the tab comes back. */
  dock(project: string): void {
    this.windowOf(project)?.close()
  }

  /** The project went (removed from the app): its window goes, with nothing to dock. */
  close(project: string): void {
    const win = this.windowOf(project)
    if (!win) return
    this.dropping.add(project)
    win.close()
  }

  /** The main window closed: the project windows go with it. */
  closeAll(): void {
    for (const project of [...this.windows.keys()]) this.close(project)
  }
}
