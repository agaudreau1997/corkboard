// A board moved within its project: where its folder goes, what is refused, the flows of the
// boards it leaves and joins, and the keys of everything kept under it.

import { describe, expect, it } from 'vitest'
import { flowWith, flowWithout, isUnder, movedPath, parentBoard, planBoardMove, rekeyRecord } from '@shared/boardmove'

const BOARDS = ['game', 'game/ideas', 'game/ideas/enemies', 'game/story', 'proto', 'notes/old']

describe('planBoardMove', () => {
  it('moves a top-level board into another, child boards and all', () => {
    expect(planBoardMove('proto', 'game', { boards: BOARDS })).toEqual({
      from: 'proto',
      to: 'game/proto',
      newParent: { path: 'game', folder: 'proto' },
    })
  })

  it('moves a child board out to the top level, out of its parent flow', () => {
    expect(planBoardMove('game/ideas', null, { boards: BOARDS })).toEqual({
      from: 'game/ideas',
      to: 'ideas',
      oldParent: { path: 'game', folder: 'ideas' },
    })
  })

  it('moves a child board from one board into another', () => {
    expect(planBoardMove('game/ideas/enemies', 'game/story', { boards: BOARDS })).toEqual({
      from: 'game/ideas/enemies',
      to: 'game/story/enemies',
      oldParent: { path: 'game/ideas', folder: 'enemies' },
      newParent: { path: 'game/story', folder: 'enemies' },
    })
  })

  it('names the folder apart from one already there', () => {
    const boards = [...BOARDS, 'game/proto', 'game/proto-2']
    expect(planBoardMove('proto', 'game', { boards }).to).toBe('game/proto-3')
    expect(planBoardMove('proto', 'game', { boards: BOARDS, taken: p => p === 'game/proto' }).to).toBe('game/proto-2')
    expect(planBoardMove('game/ideas', null, { boards: BOARDS, taken: p => p === 'ideas' }).to).toBe('ideas-2')
  })

  it('refuses the main board, and a board that holds it', () => {
    expect(() => planBoardMove('game', 'proto', { boards: BOARDS, main: 'game' })).toThrow(/main board/)
    expect(() => planBoardMove('game/ideas', 'proto', { boards: BOARDS, main: 'game/ideas/enemies' })).toThrow(/holds the main board/)
    expect(planBoardMove('proto', 'game', { boards: BOARDS, main: 'game' }).to).toBe('game/proto')
  })

  it('refuses a move into the board itself or one of its own child boards', () => {
    expect(() => planBoardMove('game', 'game', { boards: BOARDS })).toThrow(/itself or one of its own child boards/)
    expect(() => planBoardMove('game', 'game/ideas/enemies', { boards: BOARDS })).toThrow(/itself/)
    // A board named like the start of another is not under it.
    expect(planBoardMove('game', 'game-2', { boards: [...BOARDS, 'game-2'] }).to).toBe('game-2/game')
  })

  it('refuses a move to where the board already is, and a board that is not there', () => {
    expect(() => planBoardMove('game/ideas', 'game', { boards: BOARDS, titleOf: p => p.toUpperCase() })).toThrow('“GAME/IDEAS” is already in “GAME”.')
    expect(() => planBoardMove('proto', null, { boards: BOARDS })).toThrow(/already at the top level/)
    expect(() => planBoardMove('nope', 'game', { boards: BOARDS })).toThrow(/No board/)
    expect(() => planBoardMove('proto', 'nope', { boards: BOARDS })).toThrow(/No board/)
  })

  it('takes a board in a plain folder for a top-level one', () => {
    expect(parentBoard('notes/old', BOARDS)).toBeUndefined()
    expect(() => planBoardMove('notes/old', null, { boards: BOARDS })).toThrow(/top level/)
    expect(planBoardMove('notes/old', 'game', { boards: BOARDS })).toEqual({ from: 'notes/old', to: 'game/old', newParent: { path: 'game', folder: 'old' } })
  })
})

describe('the flows', () => {
  const lists = [
    { id: 'todo', title: 'To do' },
    { id: 'done', title: 'Done' },
  ]

  it('adds the board at the end of a written flow, once', () => {
    const children = [{ list: 'todo' }, { board: 'story' }, { list: 'done' }]
    expect(flowWith({ lists, children }, 'proto', ['story'])).toEqual([...children, { board: 'proto' }])
    expect(flowWith({ lists, children: [...children, { board: 'proto' }, { list: 'later' }] }, 'proto', ['story'])).toEqual([
      ...children,
      { list: 'later' },
      { board: 'proto' },
    ])
  })

  it('writes a flow for a board with child boards and none written, to put the new one last', () => {
    expect(flowWith({ lists }, 'aaa', ['story', 'zeta'])).toEqual([{ list: 'todo' }, { list: 'done' }, { board: 'story' }, { board: 'zeta' }, { board: 'aaa' }])
    // With no other child board, it goes last without a flow written.
    expect(flowWith({ lists }, 'proto', [])).toBeUndefined()
    expect(flowWith({ lists }, 'proto', ['proto'])).toBeUndefined()
  })

  it('takes the board out of the flow it left, the rest as it was', () => {
    const children = [{ board: 'ideas' }, { list: 'todo' }, { board: 'story' }, { list: 'done' }]
    expect(flowWithout({ children }, 'ideas')).toEqual([{ list: 'todo' }, { board: 'story' }, { list: 'done' }])
    expect(flowWithout({}, 'ideas')).toBeUndefined()
  })
})

describe('keys', () => {
  it('changes the keys of the board and those under it, and no other', () => {
    expect(movedPath('p:proto', 'p:proto', 'p:game/proto')).toBe('p:game/proto')
    expect(movedPath('p:proto/sub', 'p:proto', 'p:game/proto')).toBe('p:game/proto/sub')
    expect(movedPath('p:proto-2', 'p:proto', 'p:game/proto')).toBe('p:proto-2')
    expect(movedPath('q:proto', 'p:proto', 'p:game/proto')).toBe('q:proto')
    expect(isUnder('p:protozoa', 'p:proto')).toBe(false)
  })

  it('rekeys a record, and hands back the same one when nothing is under the board', () => {
    const views = { 'p:proto': 'map', 'p:proto/sub': 'table', 'p:game': 'board' }
    expect(rekeyRecord(views, 'p:proto', 'p:game/proto')).toEqual({ 'p:game/proto': 'map', 'p:game/proto/sub': 'table', 'p:game': 'board' })
    const other = { 'p:game': 'board' }
    expect(rekeyRecord(other, 'p:proto', 'p:game/proto')).toBe(other)
  })
})
