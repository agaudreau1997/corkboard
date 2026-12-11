// What a project has archived, for the Archive section of its settings: its boards, lists and
// cards, each a thing a Restore brings back. Every board of the project counts, child boards
// included. An archived thing inside another one (a card of an archived list, a list or card of an
// archived board, a child board archived with its parent) isn't listed on its own: it goes with
// the thing around it, whose entry counts it, and stays archived when that one is restored, to be
// listed here on its own then. Restoring it alone would change nothing anyone sees, since what holds it is still archived.

import { isDivider } from './cardfile'
import type { BoardMeta, Card } from './types'

/** A board as the archive reads it: its path (a board key, or a path in the repo), meta and cards. */
export type ArchiveSource = { path: string; meta: BoardMeta; cards: Card[] }

/** Where a thing sits: the boards from the project's top down to the one holding it. */
export type ArchivePlace = { path: string; title: string }[]

export type ArchivedBoard = {
  path: string
  title: string
  key: string
  /** The boards above it, the outermost first; empty for a top-level board. */
  above: ArchivePlace
  /** Its lists not archived, and its cards (dividers left out), archived ones not counted. */
  lists: number
  cards: number
  /** Its child boards, which went with it: each opens read-only and comes back with it. */
  children: { path: string; title: string; key: string }[]
  /** Archived lists and cards in it and its child boards, which stay archived when it is restored. */
  archivedLists: number
  archivedCards: number
}

export type ArchivedList = {
  board: string
  /** Its board and the boards above it, the outermost first. */
  where: ArchivePlace
  id: string
  title: string
  /** Its cards (dividers left out) not archived, which come back with it. */
  cards: number
  /** Its cards archived on their own, which stay archived when it is restored. */
  archivedCards: number
}

export type ArchivedCard = {
  board: string
  /** Its board and the boards above it, the outermost first. */
  where: ArchivePlace
  id: string
  title: string
  /** The list it was in: its id (null for a card on the map only), and its title when the board has it. */
  list: string | null
  listTitle?: string
  updated?: string
}

export type ProjectArchive = { boards: ArchivedBoard[]; lists: ArchivedList[]; cards: ArchivedCard[] }

/** The count the side panel shows by a project's *Archive*: the entries of its page. */
export function archiveCount(archive: ProjectArchive | undefined): number {
  return archive ? archive.boards.length + archive.lists.length + archive.cards.length : 0
}

const parentOf = (p: string): string | undefined => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : undefined)

/**
 * A project's archive, read from its boards. Boards come by their place in the project, lists and
 * cards board by board; the most recently changed cards first, since those are the ones looked for.
 */
export function projectArchive(sources: ArchiveSource[]): ProjectArchive {
  const byPath = new Map(sources.map(b => [b.path, b]))
  // The nearest board above, over folders that hold no board, as the side panel's tree has it.
  const parent = (p: string): ArchiveSource | undefined => {
    for (let at = parentOf(p); at !== undefined; at = parentOf(at)) {
      const found = byPath.get(at)
      if (found) return found
    }
    return undefined
  }
  const above = (p: string): ArchivePlace => {
    const out: ArchivePlace = []
    for (let b = parent(p); b; b = parent(b.path)) out.unshift({ path: b.path, title: b.meta.title })
    return out
  }
  const underArchived = (p: string) => {
    for (let b = parent(p); b; b = parent(b.path)) if (b.meta.archived === true) return true
    return false
  }
  const within = (outer: string, p: string) => p.startsWith(`${outer}/`)
  const sorted = [...sources].sort((a, b) => a.path.localeCompare(b.path))
  const real = (cards: Card[]) => cards.filter(c => !isDivider(c))

  const archive: ProjectArchive = { boards: [], lists: [], cards: [] }
  for (const board of sorted) {
    if (board.meta.archived === true) {
      if (underArchived(board.path)) continue
      const inside = sorted.filter(b => b === board || within(board.path, b.path))
      const cards = real(board.cards)
      archive.boards.push({
        path: board.path,
        title: board.meta.title,
        key: board.meta.key,
        above: above(board.path),
        lists: board.meta.lists.filter(l => !l.archived).length,
        cards: cards.filter(c => !c.archived).length,
        children: inside.filter(b => b !== board).map(b => ({ path: b.path, title: b.meta.title, key: b.meta.key })),
        archivedLists: inside.reduce((n, b) => n + b.meta.lists.filter(l => l.archived).length, 0),
        archivedCards: inside.reduce((n, b) => n + real(b.cards).filter(c => c.archived).length, 0),
      })
      continue
    }
    if (underArchived(board.path)) continue
    const where = [...above(board.path), { path: board.path, title: board.meta.title }]
    const archivedLists = new Set(board.meta.lists.filter(l => l.archived).map(l => l.id))
    for (const list of board.meta.lists) {
      if (!list.archived) continue
      const cards = real(board.cards).filter(c => c.list === list.id)
      archive.lists.push({
        board: board.path,
        where,
        id: list.id,
        title: list.title,
        cards: cards.filter(c => !c.archived).length,
        archivedCards: cards.filter(c => c.archived).length,
      })
    }
    const cards = real(board.cards)
      .filter(c => c.archived && !(c.list !== null && archivedLists.has(c.list)))
      .sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? '') || a.id.localeCompare(b.id, 'en', { numeric: true }))
    for (const card of cards) {
      const listTitle = card.list === null ? undefined : board.meta.lists.find(l => l.id === card.list)?.title
      archive.cards.push({
        board: board.path,
        where,
        id: card.id,
        title: card.title,
        list: card.list,
        ...(listTitle !== undefined ? { listTitle } : {}),
        ...(card.updated ? { updated: card.updated } : {}),
      })
    }
  }
  return archive
}
