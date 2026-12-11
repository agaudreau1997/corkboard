// A project's archive, in its settings, reads `projectArchive`: every board's archived boards,
// lists and cards, child boards included, with what is archived inside an archived thing counted on
// its row rather than listed on its own.

import { describe, expect, it } from 'vitest'
import { archiveCount, projectArchive, type ArchiveSource } from '@shared/archive'
import type { BoardMeta, Card, ListDef } from '@shared/types'

const card = (id: string, list: string | null, extra: Partial<Card> = {}): Card => ({
  id,
  title: `Card ${id}`,
  list,
  pos: 1,
  labels: [],
  links: [],
  after: [],
  sessions: [],
  body: '',
  extra: {},
  ...extra,
})

const board = (path: string, key: string, lists: ListDef[], cards: Card[], meta: Partial<BoardMeta> = {}): ArchiveSource => ({
  path,
  meta: { key, title: `${key} board`, lists, ...meta },
  cards,
})

const lists = (...ids: string[]): ListDef[] => ids.map(id => ({ id, title: id.toUpperCase() }))

describe('projectArchive', () => {
  it('lists the archived cards of every board, child boards included, with where they were', () => {
    const archive = projectArchive([
      board('p:main', 'M', lists('todo', 'done'), [
        card('M-1', 'todo', { archived: true, updated: '2026-01-01T00:00:00Z' }),
        card('M-2', 'done'),
        card('M-3', 'done', { archived: true, updated: '2026-02-01T00:00:00Z' }),
        card('M-4', null, { archived: true }),
      ]),
      board('p:main/qa', 'QA', lists('open'), [card('QA-1', 'open', { archived: true })]),
    ])
    expect(archive.boards).toEqual([])
    expect(archive.lists).toEqual([])
    // The most recently changed first, board by board.
    expect(archive.cards.map(c => c.id)).toEqual(['M-3', 'M-1', 'M-4', 'QA-1'])
    expect(archive.cards[0]).toMatchObject({ board: 'p:main', list: 'done', listTitle: 'DONE', where: [{ path: 'p:main', title: 'M board' }] })
    expect(archive.cards[2].list).toBeNull()
    expect(archive.cards[3].where.map(w => w.title)).toEqual(['M board', 'QA board'])
    expect(archiveCount(archive)).toBe(4)
  })

  it('counts an archived list with its cards, and keeps its archived cards under it', () => {
    const archive = projectArchive([
      board('p:main', 'M', [...lists('todo'), { id: 'old', title: 'Old', archived: true }], [
        card('M-1', 'old'),
        card('M-2', 'old'),
        card('M-3', 'old', { archived: true }),
        card('M-4', 'todo', { archived: true }),
        card('M-5', 'old', { title: '---' }),
      ]),
    ])
    expect(archive.lists).toEqual([
      { board: 'p:main', where: [{ path: 'p:main', title: 'M board' }], id: 'old', title: 'Old', cards: 2, archivedCards: 1 },
    ])
    expect(archive.cards.map(c => c.id)).toEqual(['M-4'])
  })

  it('lists an archived board once, with its child boards and what is archived inside them', () => {
    const archive = projectArchive([
      board('p:main', 'M', lists('todo'), []),
      board('p:main/beta', 'B', [...lists('todo', 'done'), { id: 'x', title: 'X', archived: true }], [
        card('B-1', 'todo'),
        card('B-2', 'done', { archived: true }),
      ], { archived: true }),
      board('p:main/beta/sub', 'S', lists('todo'), [card('S-1', 'todo', { archived: true })]),
      // Archived itself too: it comes back with the board around it, still archived.
      board('p:main/beta/old', 'O', lists('todo'), [], { archived: true }),
    ])
    expect(archive.boards).toEqual([
      {
        path: 'p:main/beta',
        title: 'B board',
        key: 'B',
        above: [{ path: 'p:main', title: 'M board' }],
        lists: 2,
        cards: 1,
        children: [
          { path: 'p:main/beta/old', title: 'O board', key: 'O' },
          { path: 'p:main/beta/sub', title: 'S board', key: 'S' },
        ],
        archivedLists: 1,
        archivedCards: 2,
      },
    ])
    expect(archive.lists).toEqual([])
    expect(archive.cards).toEqual([])
    expect(archiveCount(archive)).toBe(1)
  })

  it('finds the board above over a folder that holds none', () => {
    const archive = projectArchive([
      board('p:main', 'M', lists('todo'), []),
      board('p:main/folder/deep', 'D', lists('todo'), [], { archived: true }),
    ])
    expect(archive.boards[0].above).toEqual([{ path: 'p:main', title: 'M board' }])
  })

  it('counts nothing for a project with nothing archived, or none read yet', () => {
    expect(projectArchive([board('p:main', 'M', lists('todo'), [card('M-1', 'todo')])])).toEqual({ boards: [], lists: [], cards: [] })
    expect(archiveCount(undefined)).toBe(0)
  })
})
