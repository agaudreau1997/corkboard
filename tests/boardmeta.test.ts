// A board's board.json as the store and the companion change it: keys kept in their order, new
// list ids slugs unique among the board's lists, and a commit line that says what changed.

import { describe, expect, it } from 'vitest'
import {
  describeBoardChange,
  metaText,
  newListId,
  parseMetaText,
  patchMeta,
  savedLists,
  setListComplete,
  uniqueListId,
} from '@shared/boardmeta'
import { completeAfterMove, listCompletes } from '@shared/cardfile'
import type { BoardMeta } from '@shared/types'

const meta: BoardMeta = {
  key: 'CORK',
  title: 'Cork',
  lists: [
    { id: 'todo', title: 'To do' },
    { id: 'doing', title: 'Doing' },
    { id: 'done', title: 'Done' },
  ],
  flow: { doing: 'doing', done: 'done' },
}

describe('board.json', () => {
  it('makes a new list’s id from its title, unique among the lists', () => {
    expect(newListId('Later, maybe', meta.lists)).toBe('later-maybe')
    expect(newListId('To do', meta.lists)).toBe('to-do')
    expect(newListId('Done!', meta.lists)).toBe('done-2')
    expect(uniqueListId('done', [...meta.lists, { id: 'done-2' }])).toBe('done-3')
    expect(newListId('???', [])).toBe('list')
  })

  it('patches in place: the key and key order kept, unknown keys kept, empty values dropped', () => {
    const text = '{\n  "title": "Cork",\n  "key": "CORK",\n  "mood": "kept",\n  "lists": [],\n  "promptNotes": "x"\n}\n'
    const patched = patchMeta(parseMetaText(text)!, { title: 'Corkboard', key: 'NOPE', promptNotes: '' })
    expect(metaText(patched)).toBe('{\n  "title": "Corkboard",\n  "key": "CORK",\n  "mood": "kept",\n  "lists": []\n}\n')
    expect(parseMetaText('[]')).toBeUndefined()
    expect(parseMetaText('{ "key": "A" }')?.lists).toEqual([])
  })

  it('keeps a list’s complete flag through a read and a write', () => {
    const flagged: BoardMeta = { ...meta, lists: [{ id: 'todo', title: 'To do' }, { id: 'done', title: 'Done', complete: false }] }
    const text = metaText(flagged)
    expect(text).toContain('"complete": false')
    expect(metaText(patchMeta(parseMetaText(text)!, { title: 'Cork' }))).toBe(text)
    expect(savedLists(flagged.lists, flagged.lists)).toEqual(flagged.lists)
  })

  it('completes the cards of the flagged lists, or of the done list when none is flagged', () => {
    const at = (lists: BoardMeta['lists']) => ({ ...meta, lists })
    expect(meta.lists.map(l => listCompletes(meta, l.id))).toEqual([false, false, true])
    expect(listCompletes(meta, null)).toBe(false)
    expect(listCompletes({ lists: meta.lists }, 'done')).toBe(false)
    const review = at([...meta.lists.slice(0, 2), { id: 'done', title: 'Done' }, { id: 'review', title: 'Review', complete: true }])
    expect(listCompletes(review, 'done')).toBe(false)
    expect(listCompletes(review, 'review')).toBe(true)

    expect(completeAfterMove({ list: 'doing' }, 'done', meta)).toBe(true)
    expect(completeAfterMove({ list: 'done', complete: true }, 'todo', meta)).toBeUndefined()
    expect(completeAfterMove({ list: 'todo', complete: true }, 'doing', meta)).toBe(true)
    expect(completeAfterMove({ list: 'todo' }, 'doing', meta)).toBeUndefined()
    // Across boards: out of one board's done list into another's ordinary one.
    expect(completeAfterMove({ list: 'done', complete: true }, 'done', meta, review)).toBeUndefined()
  })

  it('marks a list complete, keeping the done list that counted by default', () => {
    const marked = setListComplete(meta, 'doing', true)
    expect(marked.map(l => l.complete)).toEqual([undefined, true, true])
    // Unmarking every list leaves the done list told not to, or the default would bring it back.
    const none = setListComplete({ ...meta, lists: setListComplete({ ...meta, lists: marked }, 'doing', false) }, 'done', false)
    expect(none.map(l => l.complete)).toEqual([undefined, undefined, false])
    expect(none.some(l => listCompletes({ ...meta, lists: none }, l.id))).toBe(false)
    expect(setListComplete({ ...meta, lists: none }, 'done', true).map(l => l.complete)).toEqual([undefined, undefined, true])
    expect(describeBoardChange('cork', meta, { ...meta, lists: marked })).toEqual(['Complete the cards of Doing on cork'])
    expect(describeBoardChange('cork', meta, { ...meta, lists: none })).toEqual(['Stop completing the cards of Done on cork'])
  })

  it('says what changed, for the commit', () => {
    const say = (now: Partial<BoardMeta>) => describeBoardChange('cork', meta, { ...meta, ...now })
    const lists = (...edit: ((l: BoardMeta['lists']) => BoardMeta['lists'])[]) => edit.reduce((l, f) => f(l), meta.lists)
    expect(say({ title: 'Corkboard' })).toEqual(['Rename board cork: Corkboard'])
    expect(say({ lists: [...meta.lists, { id: 'later', title: 'Later' }] })).toEqual(['Add list Later on cork'])
    expect(say({ lists: lists(l => l.map(x => (x.id === 'todo' ? { ...x, title: 'Next' } : x))) })).toEqual(['Rename list To do → Next on cork'])
    expect(say({ lists: lists(l => l.map(x => (x.id === 'doing' ? { ...x, archived: true } : x))) })).toEqual(['Archive list Doing on cork'])
    expect(describeBoardChange('cork', { ...meta, lists: lists(l => l.map(x => ({ ...x, archived: true }))) }, meta)).toHaveLength(3)
    expect(say({ lists: lists(l => l.map(x => (x.id === 'todo' ? { ...x, sort: 'newest' } : x))) })).toEqual(['Sort To do by Newest first on cork'])
    expect(say({ lists: lists(l => l.map(x => (x.id === 'todo' ? { ...x, color: '#ff0000' } : x))) })).toEqual(['Recolour list To do on cork'])
    expect(say({ lists: [meta.lists[1], meta.lists[0], meta.lists[2]] })).toContain('Reorder the lists on cork')
    expect(say({ flow: { doing: 'todo', done: 'done' } })).toEqual(['Tackling moves cards to To do on cork'])
    expect(say({ flow: { doing: 'doing' } })).toEqual(['Finished cards stay where they are on cork'])
    expect(say({ promptNotes: 'x' })).toEqual(['Edit board cork'])
    expect(describeBoardChange('cork', undefined, meta)).toEqual(['Edit board cork'])
  })

  it('saves the settings dialog’s lists without dropping a key it doesn’t edit', () => {
    const saved = [
      { id: 'todo', title: 'To do', color: '#112233', sort: 'oldest', mood: 'kept' },
      { id: 'doing', title: 'Doing' },
      { id: 'old', title: 'Old', archived: true },
    ] as BoardMeta['lists']
    const edited = [
      { ...saved[0], title: ' Next up ' },
      saved[1],
      { ...saved[2], archived: undefined },
      { id: 'new-list', title: 'Later, maybe' },
      { id: 'new-list-2', title: '' },
    ]
    expect(savedLists(edited, saved)).toEqual([
      { id: 'todo', title: 'Next up', color: '#112233', sort: 'oldest', mood: 'kept' },
      { id: 'doing', title: 'Doing' },
      { id: 'old', title: 'Old' },
      { id: 'later-maybe', title: 'Later, maybe' },
      { id: 'list', title: 'list' },
    ])
    // A restored list has no `archived` key left at all, so the saved board.json drops it.
    expect('archived' in savedLists(edited, saved)[2]).toBe(false)
  })

  it('doesn’t call colours written down for the lists a recolour', () => {
    const frozen = meta.lists.map((l, i) => ({ ...l, color: ['#5b8def', '#e0a93b', '#4cb782'][i] }))
    expect(describeBoardChange('cork', meta, { ...meta, lists: [...frozen, { id: 'later', title: 'Later', color: '#d9645b' }] })).toEqual([
      'Add list Later on cork',
    ])
  })
})
