import { describe, expect, it } from 'vitest'
import { findEverywhere, findScore, parseFind, type FindItem } from '@shared/everywhere'

const card = (id: string, label: string, more: Partial<FindItem> = {}): FindItem & { id: string } => ({
  id,
  kind: 'card',
  label,
  codes: [id],
  where: 'Game › Moon base › To do',
  ...more,
})
const ids = (groups: { items: { id?: string; label: string }[] }[]) => groups.flatMap(g => g.items.map(i => i.id ?? i.label))

describe('the query', () => {
  it('splits into lower-case terms, and takes is:archived out', () => {
    expect(parseFind('  Fix   the Drill ')).toEqual({ terms: ['fix', 'the', 'drill'], text: 'fix the drill', archived: false })
    expect(parseFind('drill is:archived')).toEqual({ terms: ['drill'], text: 'drill', archived: true })
    expect(parseFind('IS:ARCHIVED')).toEqual({ terms: [], text: '', archived: true })
    // Only the whole word asks: it is part of no other.
    expect(parseFind('this:archived').archived).toBe(false)
  })
})

describe('a score', () => {
  const q = (s: string) => parseFind(s)
  it('ranks an exact id, then an id prefix, then title words, then the title, then the rest', () => {
    const c = card('MB-201', 'Rover gets stuck after a storm', { codes: ['MB-201', 'SPDI-42'] })
    expect(findScore(c, q('mb-201'))).toBe(5)
    expect(findScore(c, q('spdi-42'))).toBe(5)
    expect(findScore(c, q('MB-2'))).toBe(4)
    expect(findScore(c, q('201'))).toBe(4)
    expect(findScore(c, q('sto rov'))).toBe(3)
    expect(findScore(c, q('gets stuck af'))).toBe(3)
    expect(findScore(c, q('ets stu'))).toBe(2)
    expect(findScore(c, q('over moon'))).toBe(1)
    expect(findScore(c, q('drill'))).toBe(-1)
  })

  it('needs one term outside where it is: a project name alone finds none of its cards', () => {
    expect(findScore(card('MB-1', 'Drill'), q('moon'))).toBe(-1)
    expect(findScore(card('MB-1', 'Drill'), q('moon drill'))).toBe(1)
  })

  it('reads a number as an id prefix only after the dash', () => {
    expect(findScore(card('MB-201', 'Rover'), q('20'))).toBe(4)
    expect(findScore(card('MB-120', 'Rover'), q('20'))).toBe(1)
  })

  it("matches an action's other words", () => {
    const action: FindItem = { kind: 'action', label: 'Corkboard settings › General', words: ['preferences'] }
    expect(findScore(action, q('pref'))).toBe(1)
    expect(findScore(action, q('sett'))).toBe(3)
  })
})

describe('search everywhere', () => {
  const items: (FindItem & { id?: string })[] = [
    card('MB-12', 'Tune the drill sound'),
    card('MB-201', 'Rover gets stuck', { recent: 5 }),
    card('MB-2', 'Drill through the ice', { recent: 1 }),
    card('MB-3', 'An old drill', { archived: true }),
    { kind: 'board', label: 'Moon base', codes: ['MB'], where: 'Game' },
    { kind: 'board', label: 'Old drills', codes: ['OD'], where: 'Game', archived: true },
    { kind: 'session', label: 'MB-2 Drill through the ice', codes: ['MB-2'], where: 'Game · waiting' },
    { kind: 'action', label: 'New board…', where: 'Game' },
    { kind: 'action', label: 'Show the map' },
  ]

  it('groups by kind in a fixed order, the best of each first', () => {
    const groups = findEverywhere(items, 'drill')
    expect(groups.map(g => g.kind)).toEqual(['card', 'board', 'session'])
    expect(ids(groups)).toEqual(['MB-2', 'MB-12', 'Old drills', 'MB-2 Drill through the ice'])
  })

  it('puts an id prefix first', () => {
    expect(ids(findEverywhere(items, 'mb-2')).slice(0, 2)).toEqual(['MB-2', 'MB-201'])
  })

  it('leaves archived cards out unless asked, and then shows only what is archived', () => {
    expect(ids(findEverywhere(items, 'old'))).toEqual(['Old drills'])
    expect(ids(findEverywhere(items, 'old is:archived'))).toEqual(['MB-3', 'Old drills'])
    expect(ids(findEverywhere(items, 'is:archived'))).toEqual(['MB-3', 'Old drills'])
  })

  it('shows the most recent of each kind before anything is typed, no archived board', () => {
    const groups = findEverywhere(items, '')
    expect(groups.map(g => g.kind)).toEqual(['card', 'board', 'session', 'action'])
    expect(ids(groups).slice(0, 3)).toEqual(['MB-201', 'MB-2', 'MB-12'])
    expect(ids(groups)).not.toContain('Old drills')
    expect(ids(groups)).not.toContain('MB-3')
  })

  it('cuts each group at its limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => card(`MB-${i + 1}`, `Drill ${i + 1}`))
    const groups = findEverywhere(many, 'drill', { card: 3, board: 1, session: 1, action: 1 })
    expect(groups[0].items).toHaveLength(3)
  })

  it('finds nothing for text nothing holds', () => {
    expect(findEverywhere(items, 'zebra')).toEqual([])
  })
})
