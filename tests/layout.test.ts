import { describe, expect, it } from 'vitest'
import { applyLayoutChange, type BoardLayout, layoutChange } from '@shared/layout'

const empty: BoardLayout = { collapsed: {}, folds: {}, views: {} }
const mine = (path: string) => path.startsWith('p:')

describe("a project window's layout", () => {
  it('sends the entries of its own boards that changed, and nothing else', () => {
    const before: BoardLayout = { collapsed: { 'p:a': ['x'], 'q:a': ['y'] }, folds: {}, views: { 'p:a': 'board' } }
    const after: BoardLayout = {
      ...before,
      collapsed: { ...before.collapsed, 'p:b': ['z'], 'q:a': ['y', 'w'] },
      folds: { 'p:a': { done: true } },
    }
    expect(layoutChange(before, after, mine)).toEqual({ collapsed: { 'p:b': ['z'] }, folds: { 'p:a': { done: true } } })
    expect(layoutChange(before, { ...before }, mine)).toBeNull()
    expect(layoutChange(before, { ...before, views: { ...before.views, 'p:a': 'map' } }, mine)).toEqual({ views: { 'p:a': 'map' } })
  })

  it('is taken in by the other windows, replacing those boards’ entries only', () => {
    const layout = { ...empty, collapsed: { 'p:a': ['x'], 'q:a': ['y'] }, views: { 'q:a': 'table' }, tabs: ['kept'] }
    const taken = applyLayoutChange(layout, { collapsed: { 'p:a': [] }, folds: { 'p:b': { done: false } } })
    expect(taken).toEqual({ collapsed: { 'p:a': [], 'q:a': ['y'] }, folds: { 'p:b': { done: false } }, views: { 'q:a': 'table' } })
    // What the change leaves out stays the same object, so nothing re-renders for it.
    expect(taken.views).toBe(layout.views)
  })
})
