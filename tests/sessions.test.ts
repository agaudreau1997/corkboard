import { describe, expect, it } from 'vitest'
import { needsYou, nextWaiting, sessionProject, sessionsByProject } from '@shared/sessions'

const s = (id: string, boardKey?: string) => ({ id, boardKey })

describe('sessions under their project', () => {
  it('names the project of a board key, none without one', () => {
    expect(sessionProject(s('a', 'p:main/child'))).toBe('p')
    expect(sessionProject(s('a'))).toBeUndefined()
  })

  it("groups them in the projects' order, those of no known project last", () => {
    const groups = sessionsByProject([s('a', 'q:x'), s('b'), s('c', 'p:y'), s('d', 'q:z'), s('e', 'gone:x')], ['p', 'q'])
    expect([...groups.keys()]).toEqual(['p', 'q', null])
    expect(groups.get('p')!.map(x => x.id)).toEqual(['c'])
    expect(groups.get('q')!.map(x => x.id)).toEqual(['a', 'd'])
    expect(groups.get(null)!.map(x => x.id)).toEqual(['b', 'e'])
  })
})

describe('n waiting for you', () => {
  it('counts your turn, a permission and an error, not a working or ended session', () => {
    expect(needsYou('waiting', false)).toBe(true)
    expect(needsYou('permission', false)).toBe(true)
    expect(needsYou('error', false)).toBe(true)
    expect(needsYou('working', false)).toBe(false)
    expect(needsYou('shell', false)).toBe(false)
    expect(needsYou(undefined, false)).toBe(false)
    expect(needsYou('waiting', true)).toBe(false)
  })

  it('goes to the next one down the panel, round to the top', () => {
    const waiting = ['a', 'b', 'c']
    expect(nextWaiting(waiting, null)).toBe('a')
    expect(nextWaiting(waiting, 'a')).toBe('b')
    expect(nextWaiting(waiting, 'c')).toBe('a')
    expect(nextWaiting(waiting, 'x')).toBe('a')
    expect(nextWaiting([], 'a')).toBeUndefined()
  })

  it('reaches every one of them, clicked again and again', () => {
    const waiting = ['a', 'b', 'c']
    const seen: string[] = []
    let at: string | null = null
    for (let i = 0; i < 3; i++) seen.push((at = nextWaiting(waiting, at)!))
    expect(seen).toEqual(['a', 'b', 'c'])
  })
})
