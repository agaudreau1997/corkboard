// A card's labels as both apps show them: colour, face, offers and the filter a pill sets.

import { describe, expect, it } from 'vitest'
import { boardLabels, faceLabels, labelFilter, labelHue, labelToAdd, offeredLabels, selectionLabels, sortedLabels, withLabel } from '@shared/labels'
import { cardMatcher } from '@shared/search'

const cards = [
  { labels: ['ui', 'audio'] },
  { labels: ['ui'] },
  { labels: ['bug', 'ui'] },
  { labels: ['audio'] },
  { labels: ['old'], archived: true },
]

describe('labels', () => {
  it('colours a label by its name, the same in any case', () => {
    expect(labelHue('ui')).toBe(labelHue('UI'))
    expect(labelHue('ui')).toBe(labelHue(' ui '))
    expect(labelHue('ui')).not.toBe(labelHue('ux'))
    for (const name of ['ui', 'audio', 'a', '', 'été']) {
      expect(labelHue(name)).toBeGreaterThanOrEqual(0)
      expect(labelHue(name)).toBeLessThan(360)
    }
  })

  it('shows three on a face and counts the rest, but never a +1', () => {
    expect(faceLabels(['a', 'b'])).toEqual({ shown: ['a', 'b'], more: 0 })
    expect(faceLabels(['a', 'b', 'c', 'd'])).toEqual({ shown: ['a', 'b', 'c', 'd'], more: 0 })
    expect(faceLabels(['a', 'b', 'c', 'd', 'e'])).toEqual({ shown: ['a', 'b', 'c'], more: 2 })
  })

  it('shows a card\'s labels by name, ignoring case, whatever order the file has them in', () => {
    expect(sortedLabels(['ui', 'Bug', 'audio'])).toEqual(['audio', 'Bug', 'ui'])
    const labels = ['zeta', 'ui', 'Docs', 'bug', 'audio']
    expect(faceLabels(labels)).toEqual({ shown: ['audio', 'bug', 'Docs'], more: 2 })
    expect(labels).toEqual(['zeta', 'ui', 'Docs', 'bug', 'audio'])
  })

  it("orders the board's labels by use, then name, leaving archived cards out", () => {
    expect(boardLabels(cards)).toEqual(['ui', 'audio', 'bug'])
  })

  it("offers the board's labels the card hasn't, in any case, narrowed by what is typed", () => {
    expect(offeredLabels({ labels: ['UI'] }, cards)).toEqual(['audio', 'bug'])
    expect(offeredLabels({ labels: [] }, cards, 'u')).toEqual(['ui', 'audio', 'bug'])
    expect(offeredLabels({ labels: [] }, cards, 'AU')).toEqual(['audio'])
  })

  it("reuses the board's spelling of a label typed in another case", () => {
    expect(labelToAdd(' UI ', cards)).toBe('ui')
    expect(labelToAdd('Sound', cards)).toBe('Sound')
    expect(labelToAdd('  ', cards)).toBe('')
    expect(labelToAdd('Ui', [{ labels: ['Ui', 'ui'] }])).toBe('Ui')
  })

  it('adds a label once', () => {
    expect(withLabel(['ui'], 'audio')).toEqual(['ui', 'audio'])
    expect(withLabel(['ui'], 'UI')).toEqual(['ui'])
    expect(withLabel(['ui'], ' ')).toEqual(['ui'])
  })

  it('writes a filter that finds exactly the label', () => {
    expect(labelFilter('ui')).toBe('label:ui')
    expect(labelFilter('to do')).toBe('label:"to do"')
    const card = { id: 'A-1', title: 't', body: '', labels: ['to do'] }
    expect(cardMatcher(labelFilter('to do'))(card)).toBe(true)
    expect(cardMatcher(labelFilter('to'))(card)).toBe(false)
  })
})

describe('labels for a selection', () => {
  const cards = [
    { labels: ['ui', 'bug'], archived: false },
    { labels: ['ui'], archived: false },
    { labels: ['audio'], archived: false },
  ]

  it('offers the most used first, with how many of the picked cards have each', () => {
    expect(selectionLabels([{ labels: ['UI'] }, { labels: [] }], cards)).toEqual([
      { label: 'ui', have: 1 },
      { label: 'audio', have: 0 },
      { label: 'bug', have: 0 },
    ])
  })

  it('keeps the ones holding what was typed', () => {
    expect(selectionLabels([{ labels: ['Audio'] }], cards, ' AU ')).toEqual([{ label: 'audio', have: 1 }])
  })
})
