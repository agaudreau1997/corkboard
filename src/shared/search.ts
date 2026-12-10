// Finding cards by text: the desktop's filter over a board and the companion's search use this
// one rule, so a card found on one is found on the other. A card matches when its id, title,
// description or one of its labels holds the text, ignoring case; no text matches every card.
//
// `label:ui` (or `label:"to do"`, for a name with spaces) asks for exactly that label, ignoring
// case: plain `ui` would also find "build". A click on a label's pill writes it. Several terms
// must all hold, and whatever text is left over is matched as above.

import type { Card } from './types'

/** The `label:` terms of a query, and the rest of its text. */
export function parseQuery(query: string): { labels: string[]; text: string } {
  const labels: string[] = []
  const text = query.replace(/(^|\s)label:(?:"([^"]*)"?|(\S+))/gi, (_, lead: string, quoted?: string, bare?: string) => {
    const name = (quoted ?? bare ?? '').trim()
    if (name) labels.push(name.toLowerCase())
    return lead
  })
  return { labels, text: text.replace(/\s+/g, ' ').trim().toLowerCase() }
}

/** Whether a card matches the query, as a reusable test (built once per query). */
export function cardMatcher(query: string): (card: Pick<Card, 'id' | 'title' | 'body' | 'labels'>) => boolean {
  const { labels, text: q } = parseQuery(query)
  if (!q && !labels.length) return () => true
  return card => {
    const own = card.labels.map(l => l.toLowerCase())
    if (!labels.every(l => own.includes(l))) return false
    if (!q) return true
    return (
      card.id.toLowerCase().includes(q) ||
      card.title.toLowerCase().includes(q) ||
      card.body.toLowerCase().includes(q) ||
      own.some(l => l.includes(q))
    )
  }
}
