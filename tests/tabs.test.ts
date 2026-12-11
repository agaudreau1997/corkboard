import { describe, expect, it } from 'vitest'
import { foldTabs, hasPlace, projectTab, showBoard, type BoardTab } from '@shared/tabs'

const tab = (path: string, view = 'board'): BoardTab => ({ path, view })
const opts = (views: Record<string, string> = {}) => ({ views, fallback: 'board' })

describe('showing a board', () => {
  it("puts it in its project's tab, else in a new one at the end", () => {
    const tabs = [tab('p:a'), tab('q:x', 'map')]
    expect(showBoard(tabs, 'p:b', opts())).toEqual([tab('p:b'), tab('q:x', 'map')])
    expect(showBoard(tabs, 'r:z', opts())).toEqual([...tabs, tab('r:z')])
  })

  it('in the view it was last shown in, unless one is asked for', () => {
    const views = { 'p:b': 'table' }
    expect(showBoard([tab('p:a', 'map')], 'p:b', opts(views))).toEqual([tab('p:b', 'table')])
    expect(showBoard([tab('p:a', 'map')], 'p:b', { ...opts(views), view: 'map' })).toEqual([tab('p:b', 'map')])
  })

  it('keeps a board already in a tab where it is, its view changed only when asked', () => {
    const tabs = [tab('p:a', 'map'), tab('p:b')]
    expect(showBoard(tabs, 'p:b', opts({ 'p:b': 'table' }))).toEqual(tabs)
    expect(showBoard(tabs, 'p:b', { ...opts(), view: 'table' })).toEqual([tab('p:a', 'map'), tab('p:b', 'table')])
  })

  it('has a place for any board of a project with a tab', () => {
    expect(hasPlace([tab('p:a')], 'p:b')).toBe(true)
    expect(hasPlace([tab('p:a')], 'q:a')).toBe(false)
  })

  it("finds a project's tab by the project", () => {
    expect(projectTab([tab('p:a'), tab('q:x')], 'q')).toEqual(tab('q:x'))
    expect(projectTab([tab('p:a')], 'r')).toBeUndefined()
  })
})

describe('folding the tabs into one per project', () => {
  const tabs = [tab('p:a'), tab('q:x'), tab('p:b', 'map'), tab('p:c'), tab('q:y')]

  it("keeps each project's tab where its first was, on the active board", () => {
    expect(foldTabs(tabs, 'p:b', [])).toEqual([tab('p:b', 'map'), tab('q:y')])
  })

  it('else on the most recently active one, else the one opened last', () => {
    expect(foldTabs(tabs, 'q:x', ['p:c', 'p:a'])).toEqual([tab('p:c'), tab('q:x')])
    expect(foldTabs(tabs, null, ['z:z'])).toEqual([tab('p:c'), tab('q:y')])
  })

  it('leaves one tab per project as it is', () => {
    expect(foldTabs([tab('p:a'), tab('q:x')], null, [])).toEqual([tab('p:a'), tab('q:x')])
  })
})
