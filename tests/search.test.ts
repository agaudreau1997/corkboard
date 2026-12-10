// The filter over a board, the desktop's and the companion's: id, title, description or labels,
// any case, and `label:` for exactly one label.

import { describe, expect, it } from 'vitest'
import { cardMatcher, parseQuery } from '@shared/search'

const card = { id: 'CORK-12', title: 'Fix the Login', body: 'It forgets the session.', labels: ['UI', 'needs design'] }

describe('finding a card', () => {
  it('matches the id, the title or the description, ignoring case and spaces around', () => {
    expect(cardMatcher('cork-12')(card)).toBe(true)
    expect(cardMatcher('  LOGIN ')(card)).toBe(true)
    expect(cardMatcher('session')(card)).toBe(true)
    expect(cardMatcher('logout')(card)).toBe(false)
  })

  it('matches every card when there is no text', () => {
    expect(cardMatcher('')(card)).toBe(true)
    expect(cardMatcher('   ')(card)).toBe(true)
  })

  it('matches the labels as text', () => {
    expect(cardMatcher('design')(card)).toBe(true)
    expect(cardMatcher('u')(card)).toBe(true)
  })

  it('takes label: as exactly that label, in any case', () => {
    expect(cardMatcher('label:ui')(card)).toBe(true)
    expect(cardMatcher('label:u')(card)).toBe(false)
    expect(cardMatcher('label:"Needs Design"')(card)).toBe(true)
    expect(cardMatcher('label:needs')(card)).toBe(false)
    expect(cardMatcher('label:build')({ ...card, labels: ['ui'] })).toBe(false)
  })

  it('needs every label: term and the rest of the text', () => {
    expect(cardMatcher('label:ui label:"needs design"')(card)).toBe(true)
    expect(cardMatcher('label:ui label:audio')(card)).toBe(false)
    expect(cardMatcher('label:ui login')(card)).toBe(true)
    expect(cardMatcher('login label:ui')(card)).toBe(true)
    expect(cardMatcher('label:ui logout')(card)).toBe(false)
  })

  it('reads the label: terms out of a query', () => {
    expect(parseQuery('a label:UI b label:"to do"')).toEqual({ labels: ['ui', 'to do'], text: 'a b' })
    expect(parseQuery('relabel:x')).toEqual({ labels: [], text: 'relabel:x' })
    expect(parseQuery('label:')).toEqual({ labels: [], text: 'label:' })
  })
})
