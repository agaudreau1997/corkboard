import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { ProjectWindows } from '../src/main/projectwindows'
import type { ProjectPlace } from '../src/shared/types'

// Stand-ins for Electron's windows: what ProjectWindows calls on them, and their `closed`.
class FakeWindow extends EventEmitter {
  webContents = { isDestroyed: () => false } as unknown as WebContents
  destroyed = false
  focused = 0
  isDestroyed = () => this.destroyed
  isMinimized = () => false
  restore() {}
  show() {}
  focus() {
    this.focused++
  }
  close() {
    this.destroyed = true
    this.emit('closed')
  }
}

const place: ProjectPlace = { project: 'cork', board: 'cork:main', view: 'board' }

function setup() {
  const main = new FakeWindow()
  const opened: { win: FakeWindow; place: ProjectPlace }[] = []
  const docked: ProjectPlace[] = []
  const windows = new ProjectWindows({
    main: () => main as unknown as BrowserWindow,
    open: at => {
      const win = new FakeWindow()
      opened.push({ win, place: at })
      return win as unknown as BrowserWindow
    },
    docked: at => docked.push(at),
  })
  return { main, opened, docked, windows }
}

describe('ProjectWindows', () => {
  it('opens a window on the place the tab showed, once: a second pop-out raises it', () => {
    const { opened, windows } = setup()
    windows.popOut(place)
    windows.popOut(place)
    expect(opened).toHaveLength(1)
    expect(opened[0].place).toEqual(place)
    expect(opened[0].win.focused).toBe(1)
    expect(windows.list()).toEqual([place])
  })

  it('docks the tab back where the window was left when it closes', () => {
    const { opened, docked, windows } = setup()
    windows.popOut(place)
    const moved = { ...place, board: 'cork:main/child', view: 'map' }
    windows.moved(opened[0].win.webContents, moved)
    windows.dock('cork')
    expect(docked).toEqual([moved])
    expect(windows.windowOf('cork')).toBeUndefined()
    expect(windows.raise('cork')).toBe(false)
  })

  it("takes a place only from the project's own window", () => {
    const { main, opened, docked, windows } = setup()
    windows.popOut(place)
    windows.moved(main.webContents, { ...place, board: 'cork:elsewhere' })
    opened[0].win.close()
    expect(docked).toEqual([place])
  })

  it('docks nothing when the app closes the window itself', () => {
    const { main, docked, windows } = setup()
    windows.popOut(place)
    windows.popOut({ project: 'other', board: 'other:main', view: 'table' })
    windows.close('cork')
    expect(docked).toEqual([])
    main.destroyed = true
    windows.closeAll()
    expect(docked).toEqual([])
    expect(windows.all()).toEqual([])
  })

  it('names the project a window shows', () => {
    const { opened, windows } = setup()
    windows.popOut(place)
    expect(windows.projectOf(opened[0].win.webContents)).toBe('cork')
    expect(windows.all()).toHaveLength(1)
  })
})
