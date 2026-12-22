// A board's board.json as the store and the companion change it: keys kept in their order, new
// list ids slugs unique among the board's lists, and a commit line that says what changed.

import { describe, expect, it } from 'vitest'
import {
  boardFlow,
  describeBoardChange,
  failuresList,
  metaText,
  moveInFlow,
  moveListDefs,
  newListId,
  parseMetaText,
  patchMeta,
  savedFlow,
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

  it('round-trips the run command, and drops it when emptied', () => {
    const text = '{\n  "key": "CORK",\n  "title": "Cork",\n  "lists": [],\n  "run": {\n    "command": "npm run dev",\n    "close": true,\n    "mood": "kept"\n  },\n  "promptNotes": "x"\n}\n'
    const read = parseMetaText(text)!
    expect(read.run).toEqual({ command: 'npm run dev', close: true, mood: 'kept' })
    expect(metaText(read)).toBe(text)
    expect(metaText(patchMeta(read, { promptNotes: 'y' }))).toBe(text.replace('"x"', '"y"'))
    expect(patchMeta(read, { run: undefined }).run).toBeUndefined()
    expect(Object.keys(patchMeta(read, { run: { command: 'npm start' } }))).toEqual(['key', 'title', 'lists', 'run', 'promptNotes'])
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

  it('says a board was archived or restored', () => {
    expect(describeBoardChange('qa', meta, { ...meta, archived: true })).toEqual(['Archive board qa'])
    expect(describeBoardChange('qa', { ...meta, archived: true }, meta)).toEqual(['Restore board qa'])
  })

  it('moves a list to another board completing its cards there as it did here, and no others', () => {
    const at = (lists: BoardMeta['lists']) => ({ ...meta, lists })
    const completing = (m: Pick<BoardMeta, 'lists' | 'flow'>) => m.lists.filter(l => listCompletes(m, l.id)).map(l => l.id)
    const flagged = at([...meta.lists.slice(0, 2), { id: 'done', title: 'Done', complete: true }, { id: 'review', title: 'Review', complete: true }])

    // A flagged list doesn't switch off the target's default done list: both complete there.
    const review = moveListDefs(flagged, 'review', meta, 'review')
    expect(completing({ ...meta, lists: review.to })).toEqual(['done', 'review'])
    expect(completing({ ...meta, lists: review.from })).toEqual(['done'])

    // A list flagged not to complete takes no flag along, so the target's done list still does.
    const off = at([...meta.lists.slice(0, 2), { id: 'done', title: 'Done', complete: false }])
    const moved = moveListDefs(off, 'done', meta, 'done-2')
    expect(moved.to.at(-1)).toEqual({ id: 'done-2', title: 'Done' })
    expect(completing({ ...meta, lists: moved.to })).toEqual(['done'])

    // The default done list goes on completing its cards on the target, beside the target's own.
    const done = moveListDefs(meta, 'done', meta, 'done-2')
    expect(completing({ ...meta, lists: done.to })).toEqual(['done', 'done-2'])
    expect(completing({ ...meta, lists: done.from })).toEqual([])

    // Taking away the only flagged list doesn't bring the source's default done list back.
    const only = at([...meta.lists.slice(0, 2), { id: 'done', title: 'Done' }, { id: 'review', title: 'Review', complete: true }])
    const left = moveListDefs(only, 'review', meta, 'review').from
    expect(completing({ ...meta, lists: left })).toEqual([])

    // An ordinary list leaves both boards' lists as they were.
    const todo = moveListDefs(meta, 'todo', meta, 'todo-2')
    expect(todo.from).toEqual(meta.lists.slice(1))
    expect(todo.to).toEqual([...meta.lists, { id: 'todo-2', title: meta.lists[0].title }])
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
    expect(say({ flow: { ...meta.flow, failures: 'todo' } })).toEqual(['Known test failures go in To do on cork'])
    expect(describeBoardChange('cork', { ...meta, flow: { ...meta.flow, failures: 'todo' } }, meta)).toEqual(['Known test failures go in no list on cork'])
    expect(say({ run: { command: 'npm run dev' } })).toEqual(['Run npm run dev on cork'])
    expect(describeBoardChange('cork', { ...meta, run: { command: 'npm run dev' } }, meta)).toEqual(['Remove the run command on cork'])
    expect(describeBoardChange('cork', { ...meta, run: { command: 'x' } }, { ...meta, run: { command: 'x', close: true } })).toEqual([
      "Close the run's tab when it ends on cork",
    ])
    const repos = (engine?: BoardMeta['run']): Partial<BoardMeta> => ({ repos: [{ name: 'game' }, { name: 'engine', run: engine }] })
    const between = (a: Partial<BoardMeta>, b: Partial<BoardMeta>) => describeBoardChange('cork', { ...meta, ...a }, { ...meta, ...b })
    expect(between(repos(), repos({ command: 'scons' }))).toEqual(['Run scons in engine on cork'])
    expect(between(repos({ command: 'scons' }), repos())).toEqual(['Remove the run command in engine on cork'])
    expect(between(repos({ command: 'scons' }), repos({ command: 'scons', close: true }))).toEqual([
      "Close the run's tab in engine when it ends on cork",
    ])
    expect(between({}, repos({ command: 'scons' }))).toEqual(['Edit board cork'])
    expect(say({ promptNotes: 'x' })).toEqual(['Edit board cork'])
    expect(describeBoardChange('cork', undefined, meta)).toEqual(['Edit board cork'])
  })

  it('saves the settings dialog’s flow with a list added there under the id it was saved with', () => {
    const edited = [...meta.lists, { id: 'new-list', title: 'Known test failures' }]
    const saved = savedLists(edited, meta.lists)
    expect(savedFlow({ doing: 'doing', done: 'done', failures: 'new-list' }, edited, saved)).toEqual({
      doing: 'doing',
      done: 'done',
      failures: 'known-test-failures',
    })
    // A role cleared leaves no key, the last one no flow; one a newer build wrote stays.
    expect(savedFlow({ doing: undefined, done: 'done' }, meta.lists, meta.lists)).toEqual({ done: 'done' })
    expect(savedFlow({ doing: undefined }, meta.lists, meta.lists)).toBeUndefined()
    expect(savedFlow(undefined, meta.lists, meta.lists)).toBeUndefined()
    expect(savedFlow({ review: 'todo' } as BoardMeta['flow'], meta.lists, meta.lists)).toEqual({ review: 'todo' })
  })

  it('takes a known test failures list that is archived or gone for none', () => {
    const at = (lists: BoardMeta['lists']) => failuresList('cork', { ...meta, lists, flow: { failures: 'flaky' } })
    expect(at([{ id: 'flaky', title: 'Flaky' }])).toEqual({ board: 'cork', boardTitle: 'Cork', list: 'flaky', title: 'Flaky' })
    expect(at([{ id: 'flaky', title: 'Flaky', archived: true }])).toBeUndefined()
    expect(at(meta.lists)).toBeUndefined()
    expect(failuresList('cork', meta)).toBeUndefined()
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

describe('a board’s flow (children)', () => {
  const flowMeta: BoardMeta = { ...meta, children: [{ list: 'todo' }, { board: 'qa' }, { list: 'doing' }, { list: 'done' }] }

  it('round-trips children, keeping the keys and entries it doesn’t know', () => {
    const text =
      '{\n  "key": "CORK",\n  "title": "Cork",\n  "lists": [\n    {\n      "id": "todo",\n      "title": "To do"\n    },\n    {\n      "id": "done",\n      "title": "Done"\n    }\n  ],\n  "children": [\n    {\n      "list": "todo",\n      "mood": "kept"\n    },\n    {\n      "board": "qa"\n    },\n    {\n      "list": "done"\n    }\n  ],\n  "mood": "kept"\n}\n'
    const read = parseMetaText(text)!
    expect(metaText(read)).toBe(text)
    expect(metaText(patchMeta(read, { title: 'Cork' }))).toBe(text)
    expect(metaText(patchMeta(read, { lists: read.lists.map(l => ({ ...l })) }))).toBe(text)
    expect(boardFlow(read, ['qa'])).toEqual([{ list: 'todo', mood: 'kept' }, { board: 'qa' }, { list: 'done' }])
  })

  it('without children, lays out the lists, then the child boards', () => {
    expect(boardFlow(meta, ['qa', 'art'])).toEqual([{ list: 'todo' }, { list: 'doing' }, { list: 'done' }, { board: 'qa' }, { board: 'art' }])
  })

  it('puts a list an older build added after the list before it in lists', () => {
    const lists = [meta.lists[0], { id: 'review', title: 'Review' }, ...meta.lists.slice(1), { id: 'later', title: 'Later' }]
    expect(boardFlow({ ...flowMeta, lists }, ['qa'])).toEqual([
      { list: 'todo' },
      { list: 'review' },
      { board: 'qa' },
      { list: 'doing' },
      { list: 'done' },
      { list: 'later' },
    ])
    // A new first list goes first.
    expect(boardFlow({ ...flowMeta, children: [{ board: 'qa' }, { list: 'todo' }], lists: [{ id: 'new', title: 'New' }, meta.lists[0]] }, ['qa'])).toEqual([
      { list: 'new' },
      { board: 'qa' },
      { list: 'todo' },
    ])
  })

  it('drops an entry for a list an older build removed, and one for a board that is gone', () => {
    expect(boardFlow({ ...flowMeta, lists: meta.lists.filter(l => l.id !== 'doing') }, [])).toEqual([{ list: 'todo' }, { list: 'done' }])
  })

  it('puts a child board folder the flow doesn’t name at the end', () => {
    expect(boardFlow(flowMeta, ['art', 'qa'])).toEqual([{ list: 'todo' }, { board: 'qa' }, { list: 'doing' }, { list: 'done' }, { board: 'art' }])
  })

  it('reads a malformed children key as no flow, and a repeated entry once', () => {
    expect(boardFlow({ ...meta, children: 'nope' as unknown as BoardMeta['children'] }, ['qa'])).toEqual(boardFlow(meta, ['qa']))
    const twice = { ...meta, children: [{ board: 'qa' }, { list: 'done' }, { board: 'qa' }, { list: 'done' }, 7] as BoardMeta['children'] }
    expect(boardFlow(twice, ['qa'])).toEqual([{ list: 'todo' }, { list: 'doing' }, { board: 'qa' }, { list: 'done' }])
  })

  it('writes lists in the flow’s order, their colours written down when that moves one', () => {
    const moved = patchMeta(meta, { children: [{ list: 'done' }, { board: 'qa' }, { list: 'todo' }, { list: 'doing' }] })
    expect(moved.lists.map(l => l.id)).toEqual(['done', 'todo', 'doing'])
    expect(moved.lists.map(l => l.color)).toEqual(['#4cb782', '#5b8def', '#e0a93b'])
    expect(moved.children).toEqual([{ list: 'done' }, { board: 'qa' }, { list: 'todo' }, { list: 'doing' }])
    // Only a board moving leaves the lists, and their colours, as they were.
    const board = patchMeta(meta, { children: [{ board: 'qa' }, { list: 'todo' }, { list: 'doing' }, { list: 'done' }] })
    expect(board.lists).toEqual(meta.lists)
    expect(describeBoardChange('cork', flowMeta, board)).toEqual(['Reorder the lists and boards on cork'])
    expect(describeBoardChange('cork', meta, board)).toEqual(['Reorder the lists and boards on cork'])
    expect(describeBoardChange('cork', meta, patchMeta(meta, { children: [...flowMeta.children!.filter(e => !('board' in e)), { board: 'qa' }] }))).toEqual([
      'Edit board cork',
    ])
  })

  it('keeps the flow in step when the lists alone are written', () => {
    // A new list goes after the list before it, a removed one leaves.
    const added = patchMeta(flowMeta, { lists: [...meta.lists.slice(0, 1), { id: 'review', title: 'Review' }, ...meta.lists.slice(2)] })
    expect(added.children).toEqual([{ list: 'todo' }, { list: 'review' }, { board: 'qa' }, { list: 'done' }])
    expect(added.lists.map(l => l.id)).toEqual(['todo', 'review', 'done'])
    // A reorder of the lists moves them through the list places, the board keeping its place.
    const swapped = patchMeta(flowMeta, { lists: [meta.lists[1], meta.lists[0], meta.lists[2]] })
    expect(swapped.children).toEqual([{ list: 'doing' }, { board: 'qa' }, { list: 'todo' }, { list: 'done' }])
    expect(swapped.lists.map(l => l.id)).toEqual(['doing', 'todo', 'done'])
    // A rename leaves a flow whose list order differs from lists' (a hand edit) as it was.
    const hand = { ...meta, children: [{ list: 'done' }, { list: 'todo' }, { list: 'doing' }] }
    const renamed = patchMeta(hand, { lists: meta.lists.map(l => (l.id === 'todo' ? { ...l, title: 'Next' } : l)) })
    expect(renamed.children).toEqual(hand.children)
    expect(renamed.lists.map(l => l.id)).toEqual(['done', 'todo', 'doing'])
    // A board with no flow gets none.
    expect('children' in patchMeta(meta, { lists: meta.lists.slice(1) })).toBe(false)
  })

  it('moves an entry to another’s place, hidden ones keeping theirs', () => {
    const flow = boardFlow(flowMeta, ['qa', 'old'])
    expect(moveInFlow(flow, 'board:qa', 'list:done')).toEqual([{ list: 'todo' }, { list: 'doing' }, { list: 'done' }, { board: 'qa' }, { board: 'old' }])
    const hidden = (e: (typeof flow)[number]) => 'board' in e && e.board === 'old'
    expect(moveInFlow(flow, 'list:todo', 'list:done', hidden)).toEqual([{ board: 'qa' }, { list: 'doing' }, { list: 'done' }, { list: 'todo' }, { board: 'old' }])
    expect(moveInFlow(flow, 'list:todo', 'list:todo')).toBeNull()
    expect(moveInFlow(flow, 'board:old', 'list:todo', hidden)).toBeNull()
  })
})
