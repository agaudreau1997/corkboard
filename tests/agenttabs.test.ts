import { describe, expect, it } from 'vitest'
import {
  afterClose,
  agentInFront,
  agentTabs,
  closeTabAction,
  frontAfterClose,
  modeAfterTabs,
  modeAtStart,
  otherMode,
  reorderWithin,
  savedMode,
  tabRows,
} from '@shared/agenttabs'

const sessions = ['a', 'b', 'c', 'd'].map(id => ({ id }))

describe("the sessions' tabs", () => {
  it('gives every running session a tab, in the order opened', () => {
    expect(agentTabs(sessions, [], [], [])).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps a dragged order, and puts a session opened since at the end', () => {
    expect(agentTabs([...sessions, { id: 'e' }], ['c', 'a', 'b', 'd'], [], [])).toEqual(['c', 'a', 'b', 'd', 'e'])
  })

  it('leaves out a hidden session and one in a window of its own', () => {
    expect(agentTabs(sessions, [], ['b'], ['d'])).toEqual(['a', 'c'])
  })

  it("forgets a dragged order's sessions that ended", () => {
    expect(agentTabs([{ id: 'b' }], ['a', 'b'], [], [])).toEqual(['b'])
  })
})

describe('the tab in front', () => {
  it('is the one remembered while it has a tab', () => {
    expect(agentInFront(['a', 'b', 'c'], 'b')).toBe('b')
  })

  it("is the latest opened when the remembered one has no tab (hidden, ended, or a saved id from before a restart)", () => {
    expect(agentInFront(['a', 'b', 'c'], 'gone')).toBe('c')
    expect(agentInFront(['a', 'b', 'c'], null)).toBe('c')
  })

  it('is none in an empty bar', () => {
    expect(agentInFront([], 'a')).toBeNull()
  })
})

describe('closing a tab', () => {
  it('hides it while an agent runs in it, working or at its prompt', () => {
    for (const status of ['working', 'waiting', 'permission', 'error'] as const)
      expect(closeTabAction({ exited: false, status, running: null })).toBe('hide')
  })

  it('hides it while a command runs in the foreground of a shell', () => {
    expect(closeTabAction({ exited: false, status: 'shell', running: 'npm' })).toBe('hide')
    expect(closeTabAction({ exited: false, status: undefined, running: 'vim' })).toBe('hide')
  })

  it('ends an idle shell', () => {
    expect(closeTabAction({ exited: false, status: 'shell', running: null })).toBe('end')
    expect(closeTabAction({ exited: false, status: undefined, running: null })).toBe('end')
  })

  it('ends a session that has ended already', () => {
    expect(closeTabAction({ exited: true, status: 'waiting', running: null })).toBe('end')
  })

  it('puts the tab to its left in front, else the one to its right', () => {
    expect(frontAfterClose(['a', 'b', 'c'], 'b', 'b')).toBe('a')
    expect(frontAfterClose(['a', 'b', 'c'], 'a', 'a')).toBe('b')
    expect(frontAfterClose(['a', 'b', 'c'], 'c', 'c')).toBe('b')
  })

  it('leaves the tab in front as it is when another one closes', () => {
    expect(frontAfterClose(['a', 'b', 'c'], 'a', 'c')).toBe('c')
  })

  it('leaves none in front when the last tab closes', () => {
    expect(frontAfterClose(['a'], 'a', 'a')).toBeNull()
  })
})

describe("the bar's rows", () => {
  const session = (id: string, boardKey?: string) => ({ id, boardKey })

  it('give every project with a session a row, in the order of the projects, its sessions in the order of the bar', () => {
    const bar = [session('a', 'moon:base'), session('b', 'side:qa'), session('c', 'moon:base/story')]
    expect(tabRows(bar, ['side', 'moon'])).toEqual([
      { project: 'side', sessions: ['b'] },
      { project: 'moon', sessions: ['a', 'c'] },
    ])
  })

  it('give a project with no session no row', () => {
    expect(tabRows([session('a', 'moon:base')], ['side', 'moon', 'notes'])).toEqual([{ project: 'moon', sessions: ['a'] }])
    expect(tabRows([], ['side', 'moon'])).toEqual([])
  })

  it('give a project with its Files tab open a row, sessions or not', () => {
    expect(tabRows([session('a', 'moon:base')], ['side', 'moon', 'notes'], ['notes', 'gone'])).toEqual([
      { project: 'moon', sessions: ['a'] },
      { project: 'notes', sessions: [] },
    ])
  })

  it('end with the sessions of no project, or of one not known here, on a row of their own', () => {
    const bar = [session('update'), session('a', 'moon:base'), session('old', 'removed:board')]
    expect(tabRows(bar, ['moon'])).toEqual([
      { project: 'moon', sessions: ['a'] },
      { project: null, sessions: ['update', 'old'] },
    ])
  })

  it("move their own tabs among themselves, leaving the other rows' where they were", () => {
    // `b` and `d` are one row's: dragged into `d`, `b`, they swap the places they held.
    expect(reorderWithin(['a', 'b', 'c', 'd', 'e'], ['d', 'b'])).toEqual(['a', 'd', 'c', 'b', 'e'])
    expect(reorderWithin(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b'])
  })

  it('pass over a dragged tab that left the bar meanwhile', () => {
    expect(reorderWithin(['a', 'b', 'c'], ['c', 'gone', 'a'])).toEqual(['c', 'b', 'a'])
  })
})

describe('the session in front leaving the bar', () => {
  const rows = [
    { project: 'moon', sessions: ['a', 'b'] },
    { project: 'side', sessions: ['c'] },
    { project: null, sessions: ['update'] },
  ]
  const open = () => true
  const closed = () => false

  it('hands over to the tab beside it on its own row, not to another row', () => {
    expect(afterClose(rows, 'b', 'b', open)).toEqual({ session: 'a' })
    expect(afterClose(rows, 'a', 'a', open)).toEqual({ session: 'b' })
  })

  it("hands over to its project's board after the last tab of its row", () => {
    expect(afterClose(rows, 'c', 'c', open)).toEqual({ session: null, board: 'side' })
  })

  it("hands over to the tab before it in the bar when its project's tab is closed", () => {
    expect(afterClose(rows, 'c', 'c', closed)).toEqual({ session: 'b' })
  })

  it('hands over the same way from the sessions of no project, which have no board', () => {
    expect(afterClose(rows, 'update', 'update', open)).toEqual({ session: 'c' })
  })

  it('leaves none in front after the last session of all, with no board to go to', () => {
    expect(afterClose([{ project: null, sessions: ['update'] }], 'update', 'update', open)).toEqual({ session: null })
  })

  it('changes nothing in front when another tab leaves', () => {
    expect(afterClose(rows, 'c', 'a', open)).toEqual({ session: 'a' })
    expect(afterClose(rows, 'c', null, open)).toEqual({ session: null })
  })
})

describe('the board and the session in front', () => {
  it('take turns on Ctrl+`', () => {
    expect(otherMode('boards', 2)).toBe('agents')
    expect(otherMode('agents', 2)).toBe('boards')
  })

  it('stay on the board while no session has a tab to go to', () => {
    expect(otherMode('boards', 0)).toBe('boards')
    expect(otherMode('agents', 0)).toBe('boards')
  })

  it('come back from a saved layout, an older one with none on the boards', () => {
    expect(savedMode('agents')).toBe('agents')
    expect(savedMode('boards')).toBe('boards')
    expect(savedMode(undefined)).toBe('boards')
    expect(savedMode('session')).toBe('boards')
  })

  it("each keep their own tab: away to the board and back finds the session's tab where it was", () => {
    // The board's tab is `activeTab` and the session's `activeTerminal`: a switch touches neither.
    let mode = otherMode('agents', 3)
    const remembered = 'b'
    mode = otherMode(mode, 3)
    expect(mode).toBe('agents')
    expect(agentInFront(['a', 'b', 'c'], remembered)).toBe('b')
  })
})

describe('falling back to the board', () => {
  it("leaves the session in front for the board when the last session's tab leaves", () => {
    expect(modeAfterTabs('agents', 1, 0)).toBe('boards')
    expect(modeAfterTabs('agents', 3, 2)).toBe('agents')
    expect(modeAfterTabs('boards', 1, 0)).toBe('boards')
  })

  it('leaves a start left on a session alone until its sessions are listed', () => {
    expect(modeAfterTabs('agents', 0, 0)).toBe('agents')
  })

  it('starts on the board when left on a session with none to show', () => {
    expect(modeAtStart('agents', 0)).toBe('boards')
    expect(modeAtStart('agents', 2)).toBe('agents')
    expect(modeAtStart('boards', 0)).toBe('boards')
  })
})
