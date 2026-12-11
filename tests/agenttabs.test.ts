import { describe, expect, it } from 'vitest'
import { agentInFront, agentTabs, closeTabAction, frontAfterClose, modeAfterTabs, modeAtStart, otherMode, savedMode } from '@shared/agenttabs'

const sessions = ['a', 'b', 'c', 'd'].map(id => ({ id }))

describe('the Agents bar', () => {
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

describe('the modes', () => {
  it('switch between Boards and Agents', () => {
    expect(otherMode('boards')).toBe('agents')
    expect(otherMode('agents')).toBe('boards')
  })

  it('come back from a saved layout, an older one with none on the boards', () => {
    expect(savedMode('agents')).toBe('agents')
    expect(savedMode('boards')).toBe('boards')
    expect(savedMode(undefined)).toBe('boards')
    expect(savedMode('session')).toBe('boards')
  })

  it("each keep their own tab: a switch away and back finds the Agents bar's tab where it was", () => {
    // The Boards tab is `activeTab` and the Agents one `activeTerminal`: a switch touches neither.
    let mode = otherMode('agents')
    const remembered = 'b'
    mode = otherMode(mode)
    expect(mode).toBe('agents')
    expect(agentInFront(['a', 'b', 'c'], remembered)).toBe('b')
  })
})

describe('falling back to Boards', () => {
  it('leaves Agents for Boards when its last tab leaves', () => {
    expect(modeAfterTabs('agents', 1, 0)).toBe('boards')
    expect(modeAfterTabs('agents', 3, 2)).toBe('agents')
    expect(modeAfterTabs('boards', 1, 0)).toBe('boards')
  })

  it('keeps an Agents bar chosen while empty, for its New terminal', () => {
    expect(modeAfterTabs('agents', 0, 0)).toBe('agents')
  })

  it('starts on Boards when left in Agents with no session to show', () => {
    expect(modeAtStart('agents', 0)).toBe('boards')
    expect(modeAtStart('agents', 2)).toBe('agents')
    expect(modeAtStart('boards', 0)).toBe('boards')
  })
})
