import { describe, expect, it } from 'vitest'
import { sessionName } from '@shared/prompts'
import { cardsSummary, doneCount, foldIds, foldName, foldsCards, headChips, nameTooltip } from '@shared/sessioncards'
import type { Card } from '@shared/types'

const card = (id: string): Card => ({ id, title: `Card ${id}`, list: 'todo', pos: 0, labels: [], links: [], sessions: [], description: '', extra: {} }) as unknown as Card

describe('a session holding many cards, said short', () => {
  it('folds ids to the first and a count', () => {
    expect(foldIds([])).toBe('')
    expect(foldIds(['G-1'])).toBe('G-1')
    expect(foldIds(['G-1', 'G-2'])).toBe('G-1 +1')
    expect(foldIds(Array.from({ length: 19 }, (_, i) => `CORK-${169 + i}`))).toBe('CORK-169 +18')
  })

  it('folds every run of ids in a name, and leaves the rest of it alone', () => {
    expect(foldName('CORK-169 CORK-196 CORK-182')).toBe('CORK-169 +2')
    expect(foldName('Triage G-1 G-2 G-3')).toBe('Triage G-1 +2')
    expect(foldName('Discuss G-1 Turrets on the walls')).toBe('Discuss G-1 Turrets on the walls')
    expect(foldName('Fix G-1 and G-2')).toBe('Fix G-1 and G-2')
    expect(foldName('To do (2 cards)')).toBe('To do (2 cards)')
    expect(foldName('session')).toBe('session')
  })

  it('names a new session of several cards with them folded', () => {
    expect(sessionName([card('G-1'), card('G-2'), card('G-3')])).toBe('G-1 +2')
    expect(sessionName([card('G-1'), card('G-2')], undefined, 'discuss')).toBe('Triage G-1 +1')
    expect(sessionName([card('G-1'), card('G-2')], 'To do')).toBe('To do (2 cards)')
  })

  it('keeps the full list in the tooltip', () => {
    expect(nameTooltip('G-1 +2', ['G-1', 'G-2', 'G-3'])).toBe('G-1 +2\nCards: G-1 G-2 G-3')
    expect(nameTooltip('G-1 Turrets', ['G-1'])).toBe('G-1 Turrets')
    expect(nameTooltip('shell', undefined)).toBe('shell')
  })

  it('shows the first card in the header, the rest behind +n', () => {
    expect(headChips(['G-1'])).toEqual({ shown: ['G-1'], more: [] })
    expect(headChips(['G-1', 'G-2', 'G-3'])).toEqual({ shown: ['G-1'], more: ['G-2', 'G-3'] })
    expect(headChips([])).toEqual({ shown: [], more: [] })
  })

  it('folds the cards bar past a few cards, and counts those done', () => {
    expect(foldsCards(3)).toBe(false)
    expect(foldsCards(4)).toBe(true)
    const cards = [{ list: 'done' }, { list: 'done', archived: true }, { list: 'doing' }, undefined, { list: 'done' }]
    expect(doneCount(cards, 'done')).toBe(2)
    expect(doneCount(cards, undefined)).toBe(0)
    expect(cardsSummary(19, 18)).toBe('19 cards · 18 done')
    expect(cardsSummary(1, 0)).toBe('1 card · 0 done')
    expect(cardsSummary(4, undefined)).toBe('4 cards')
  })
})
