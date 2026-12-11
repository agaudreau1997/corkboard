// A session that holds many cards, said short. A session can take cards on as it works (the board
// tools' `adopt_card`), and one that held nineteen listed every id in its name, in its header's
// chips and in its Conversation view's bar, until they ran past the window's edge or took half of
// it. So a list of ids folds to its first and a count (*CORK-169 +18*), and the bar folds to a count
// of the cards and of those done (*19 cards · 18 done*). The full list stays a hover or a click away.
//
// Pure (no Electron, no DOM), so the tests and the renderer share it.

import type { Card } from './types'

/** What a card id looks like: a board's key, a dash, a number. */
const CARD_ID = /^[A-Za-z][A-Za-z0-9_]*-\d+$/

/** Ids as one short label: the first, then how many more (`G-1 +2`); the id alone for one. */
export function foldIds(ids: string[]): string {
  if (ids.length <= 1) return ids[0] ?? ''
  return `${ids[0]} +${ids.length - 1}`
}

/**
 * A session's name with every run of two or more card ids in it folded (`foldIds`): a name an older
 * build made, or one a resumed session took from its cards, reads `Triage G-1 +18` like a new one.
 */
export function foldName(name: string): string {
  const words = name.split(' ')
  const out: string[] = []
  for (let i = 0; i < words.length; ) {
    let j = i
    while (j < words.length && CARD_ID.test(words[j])) j++
    if (j - i >= 2) {
      out.push(foldIds(words.slice(i, j)))
      i = j
    } else {
      out.push(words[i])
      i++
    }
  }
  return out.join(' ')
}

/** Cards the header shows as chips before the rest go in a menu behind `+n`. */
export const HEAD_CHIPS = 1

/** The header's chips: the first cards, and those behind its `+n` menu. */
export function headChips(ids: string[]): { shown: string[]; more: string[] } {
  return { shown: ids.slice(0, HEAD_CHIPS), more: ids.slice(HEAD_CHIPS) }
}

/**
 * Whether the cards bar folds to one line on a window too narrow for it in the gutter: past a few
 * cards it would wrap over several lines and push the conversation down.
 */
export function foldsCards(count: number): boolean {
  return count > 3
}

/** The session's cards in the done list of the board's flow (an archived one isn't). */
export function doneCount(cards: (Pick<Card, 'list' | 'archived'> | undefined)[], done: string | undefined): number {
  return done ? cards.filter(c => c && !c.archived && c.list === done).length : 0
}

/** The bar's folded line: `19 cards · 18 done`, the count of done left out for a board with no done list. */
export function cardsSummary(total: number, done: number | undefined): string {
  const cards = `${total} card${total === 1 ? '' : 's'}`
  return done === undefined ? cards : `${cards} · ${done} done`
}

/** What a folded name's tooltip says: the name in full, and every card the session holds. */
export function nameTooltip(name: string, ids: string[] | undefined): string {
  return ids && ids.length > 1 ? `${name}\nCards: ${ids.join(' ')}` : name
}
