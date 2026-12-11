// Terminal tabs popped out of the panel into windows of their own. The pty never moves: it stays
// in the PtyManager, its program running, and what changes is the window its output is sent to.
// While a tab changes windows its output goes to none of them, only to the pty's scrollback, until
// the window drawing it next says it is ready (`attach`) and gets that scrollback: so the screen it
// starts from is the whole of what was printed, and nothing is drawn twice or lost between the two.
// The panel keeps every tab's status and notifications whichever window shows it.

import type { BrowserWindow, WebContents } from 'electron'
import type { PtyInfo } from '@shared/types'

export type PopoutHost = {
  /** The main window, while it is open. */
  main(): BrowserWindow | undefined
  /** A new window showing one terminal (the renderer's pop-out page). */
  open(info: PtyInfo): BrowserWindow
  /** The tab came back: the panel shows it again and attaches to it. */
  docked(id: string): void
  /** The pop-out came to the front: its tab has been seen. */
  seen(id: string): void
}

export class Popouts {
  private windows = new Map<string, { win: BrowserWindow; info: PtyInfo }>()
  /** A terminal whose output goes elsewhere than the main window: the pop-out that attached, or none. */
  private owners = new Map<string, WebContents | null>()
  /** Windows the app closes itself (the tab closed, the main window closed): nothing docks back. */
  private dropping = new Set<string>()

  constructor(private host: PopoutHost) {}

  /** Pops a tab out; a tab already out has its window brought to the front instead. */
  popOut(info: PtyInfo): void {
    if (this.raise(info.id)) return
    this.owners.set(info.id, null)
    const win = this.host.open(info)
    this.windows.set(info.id, { win, info })
    win.on('focus', () => this.host.seen(info.id))
    // Its Dock back closes it too: either way, the tab goes back to the panel.
    win.on('closed', () => {
      this.windows.delete(info.id)
      const main = this.host.main()
      if (this.dropping.delete(info.id) || !main || main.isDestroyed()) {
        this.owners.delete(info.id)
        return
      }
      this.owners.set(info.id, null)
      this.host.docked(info.id)
    })
  }

  /**
   * A window starts drawing a terminal, and its output goes there from now on: the terminal's
   * pop-out, or else the main window, the tab docked back. Answers the tab when it is popped out.
   */
  attach(id: string, sender: WebContents): PtyInfo | undefined {
    const shown = this.windows.get(id)
    if (shown && shown.win.webContents === sender) {
      this.owners.set(id, sender)
      return shown.info
    }
    this.owners.delete(id)
    return undefined
  }

  /** Where a terminal's output goes now; none while it changes windows. */
  target(id: string): WebContents | undefined {
    const contents = this.owners.has(id) ? this.owners.get(id) : this.host.main()?.webContents
    return contents && !contents.isDestroyed() ? contents : undefined
  }

  /** Brings a terminal's pop-out to the front; false when it has none. */
  raise(id: string): boolean {
    const win = this.windowOf(id)
    if (!win) return false
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return true
  }

  /** The pop-out showing a terminal, if any. */
  windowOf(id: string): BrowserWindow | undefined {
    const win = this.windows.get(id)?.win
    return win && !win.isDestroyed() ? win : undefined
  }

  /** *Back in the window*: closes the pop-out as its own close button would, so the session docks. */
  dock(id: string): void {
    this.windowOf(id)?.close()
  }

  /** The tab closed: its window goes, with nothing to dock. */
  close(id: string): void {
    const win = this.windowOf(id)
    this.owners.delete(id)
    if (!win) return
    this.dropping.add(id)
    win.close()
  }

  /** The main window closed: the pop-outs go with it. */
  closeAll(): void {
    for (const id of [...this.windows.keys()]) this.close(id)
  }
}
