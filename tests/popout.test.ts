import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { Popouts } from '../src/main/popout'
import type { PtyInfo } from '../src/shared/types'

// Stand-ins for Electron's windows: what Popouts calls on them, and their `focus` and `closed`.
class FakeWindow extends EventEmitter {
  webContents = { isDestroyed: () => false } as unknown as WebContents
  destroyed = false
  focused = false
  isDestroyed = () => this.destroyed
  isMinimized = () => false
  restore() {}
  show() {}
  focus() {
    this.focused = true
  }
  close() {
    this.destroyed = true
    this.emit('closed')
  }
}

const info: PtyInfo = { id: 't1', title: 'shell', cwd: '/tmp', kind: 'shell' }

function setup() {
  const main = new FakeWindow()
  const opened: FakeWindow[] = []
  const docked: string[] = []
  const popouts = new Popouts({
    main: () => main as unknown as BrowserWindow,
    open: () => {
      const win = new FakeWindow()
      opened.push(win)
      return win as unknown as BrowserWindow
    },
    docked: id => docked.push(id),
    seen: () => {},
  })
  return { main, opened, docked, popouts }
}

describe('Popouts', () => {
  it("sends a terminal's output to the main window until it pops out", () => {
    const { main, popouts } = setup()
    expect(popouts.target('t1')).toBe(main.webContents)
  })

  it('sends it nowhere while the pop-out loads, then to the pop-out once it attaches', () => {
    const { opened, popouts } = setup()
    popouts.popOut(info)
    expect(popouts.target('t1')).toBeUndefined()
    expect(popouts.attach('t1', opened[0].webContents)).toEqual(info)
    expect(popouts.target('t1')).toBe(opened[0].webContents)
  })

  it('brings up the window a tab already has rather than opening another', () => {
    const { opened, popouts } = setup()
    popouts.popOut(info)
    popouts.popOut(info)
    expect(opened).toHaveLength(1)
    expect(opened[0].focused).toBe(true)
  })

  it('docks the tab back when its window closes, and the main window takes it on attaching', () => {
    const { main, opened, docked, popouts } = setup()
    popouts.popOut(info)
    popouts.attach('t1', opened[0].webContents)
    opened[0].close()
    expect(docked).toEqual(['t1'])
    expect(popouts.windowOf('t1')).toBeUndefined()
    expect(popouts.target('t1')).toBeUndefined()
    expect(popouts.attach('t1', main.webContents)).toBeUndefined()
    expect(popouts.target('t1')).toBe(main.webContents)
  })

  it('docks a session asked back from the main window, as its window closing would', () => {
    const { opened, docked, popouts } = setup()
    popouts.popOut(info)
    popouts.dock('t1')
    expect(opened[0].destroyed).toBe(true)
    expect(docked).toEqual(['t1'])
    popouts.dock('t1')
    expect(docked).toEqual(['t1'])
  })

  it('closes the window of a tab that was closed, with nothing to dock', () => {
    const { main, opened, docked, popouts } = setup()
    popouts.popOut(info)
    popouts.close('t1')
    expect(opened[0].destroyed).toBe(true)
    expect(docked).toEqual([])
    expect(popouts.target('t1')).toBe(main.webContents)
  })

  it('closes every pop-out with the main window', () => {
    const { opened, docked, popouts } = setup()
    popouts.popOut(info)
    popouts.popOut({ ...info, id: 't2' })
    popouts.closeAll()
    expect(opened.every(w => w.destroyed)).toBe(true)
    expect(docked).toEqual([])
  })
})
