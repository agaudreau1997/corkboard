// Search everywhere (Ctrl+K): one query over every project's cards, boards and sessions and the
// app's actions, the results grouped by kind. The board header's filter (`search.ts`) narrows the
// board in front; this jumps anywhere, so it ranks rather than only filters: what a person types
// is nearly always the start of an id or of a word of a title, and those come first.
//
// The rule, kept simple so it stays predictable: every term of the query must be found in the
// item (its label, an id or key it goes by, its other words, or where it is), and at least one of
// them outside where it is, so a project's name alone doesn't list every card of the project.
// Then, best first: the query is an id or key; a term starts one (`CORK-19`, or `193` for its
// number); every term starts a word of the label; the label holds the query as typed; the rest.
// Ties go live before archived, then the most recent first, then the order given.
//
// Archived cards are left out unless the query says `is:archived`, which then shows only archived
// cards and boards. An archived board is otherwise found too, after the live ones, and marked:
// there are few of them, and its table is where its cards are restored from.

export type FindKind = 'card' | 'board' | 'session' | 'action'

/** The groups, in the order they are shown. */
export const FIND_KINDS: readonly FindKind[] = ['card', 'board', 'session', 'action']

/** How many of each kind are shown; the query narrows the rest down. */
export const FIND_LIMITS: Record<FindKind, number> = { card: 8, board: 5, session: 6, action: 6 }

export type FindItem = {
  kind: FindKind
  label: string
  /** Where it is: a card's project › board › list, a session's project and state. */
  where?: string
  /** The ids or keys it goes by: a card's id and Jira key, a board's key, a session's cards. */
  codes?: string[]
  /** Other words it answers to (an action's synonyms). */
  words?: string[]
  archived?: boolean
  /** Larger first among equals: a card's last update, a board's last visit. */
  recent?: number
}

export type FindQuery = {
  /** The query's words, lower case. */
  terms: string[]
  /** The words as one string, single-spaced. */
  text: string
  /** `is:archived` asked for what is archived. */
  archived: boolean
}

const ARCHIVED_TERM = /(^|\s)is:archived(?=\s|$)/gi

/** A query's terms, and whether it asks for archived things. */
export function parseFind(query: string): FindQuery {
  let archived = false
  const rest = query.replace(ARCHIVED_TERM, (_, lead: string) => {
    archived = true
    return lead
  })
  const text = rest.replace(/\s+/g, ' ').trim().toLowerCase()
  return { terms: text ? text.split(' ') : [], text, archived }
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Whether a term starts an id or key, or, all digits, the number after its last dash. */
function startsCode(code: string, term: string): boolean {
  const c = code.toLowerCase()
  if (c.startsWith(term)) return true
  return /^\d+$/.test(term) && c.includes('-') && c.slice(c.lastIndexOf('-') + 1).startsWith(term)
}

/** How well an item answers a query with text: higher is better, -1 not at all. */
export function findScore(item: FindItem, q: FindQuery): number {
  if (!q.terms.length) return 0
  const codes = (item.codes ?? []).filter(Boolean)
  const own = [item.label, ...codes, ...(item.words ?? [])].join('\n').toLowerCase()
  const all = `${own}\n${(item.where ?? '').toLowerCase()}`
  if (!q.terms.every(t => all.includes(t)) || !q.terms.some(t => own.includes(t))) return -1
  if (codes.some(c => c.toLowerCase() === q.text)) return 5
  if (q.terms.some(t => codes.some(c => startsCode(c, t)))) return 4
  const labelWords = words(item.label)
  if (q.terms.every(t => labelWords.some(w => w.startsWith(t)))) return 3
  if (item.label.toLowerCase().includes(q.text)) return 2
  return 1
}

/** Whether an item is offered at all for the query: archived cards only when asked, and then only archived things. */
function offered(item: FindItem, q: FindQuery): boolean {
  if (q.archived) return !!item.archived && (item.kind === 'card' || item.kind === 'board')
  if (!item.archived) return true
  // An archived board is found by name, not listed before anything is typed.
  return item.kind === 'board' && q.terms.length > 0
}

/**
 * The items that answer the query, best first, grouped by kind in `FIND_KINDS` order, each group
 * cut at its limit; a kind with none is left out. With no text, each kind's most recent first.
 */
export function findEverywhere<T extends FindItem>(
  items: readonly T[],
  query: string,
  limits: Record<FindKind, number> = FIND_LIMITS,
): { kind: FindKind; items: T[] }[] {
  const q = parseFind(query)
  const scored = items
    .map((item, index) => ({ item, index, score: offered(item, q) ? findScore(item, q) : -1 }))
    .filter(s => s.score >= 0)
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(!!a.item.archived) - Number(!!b.item.archived) ||
      (b.item.recent ?? -Infinity) - (a.item.recent ?? -Infinity) ||
      a.index - b.index,
  )
  return FIND_KINDS.map(kind => ({ kind, items: scored.filter(s => s.item.kind === kind).slice(0, limits[kind]).map(s => s.item) })).filter(
    g => g.items.length,
  )
}
