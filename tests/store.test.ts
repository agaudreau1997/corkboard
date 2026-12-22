import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutoCommitter, codeCommits, git } from '../src/main/git'
import { BoardStore, moveCardBetween, moveListBetween } from '../src/main/store'
import { setListComplete } from '@shared/boardmeta'
import { listCompletes, parseCard, serializeCard } from '@shared/cardfile'
import type { BoardDelta } from '@shared/types'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'corkboard-test-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** The first bytes of a PNG, as the store tells an image: by its bytes. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// Waits for the recursive watch to report a change, which takes as long as the machine is busy:
// a deadline tuned for a quiet one made the watch tests flaky on a loaded CI runner.
async function until<T>(fn: () => T | undefined, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = fn()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await sleep(25)
  }
}

describe('BoardStore', () => {
  it('creates nested boards and builds the tree with inherited code repos', async () => {
    const store = new BoardStore(root)
    await store.init()
    const parent = await store.createBoard('', 'Robot shooter', 'RS')
    const code = os.tmpdir()
    await store.updateMeta(parent, { codeRepo: code })
    const child = await store.createBoard(parent, 'Ideas')
    const other = await store.createBoard('', 'Robot shooter', 'RS')

    expect(parent).toBe('robot-shooter')
    expect(child).toBe('robot-shooter/ideas')
    expect(other).toBe('robot-shooter-2')
    expect(store.board(other).meta.key).toBe('RS2')
    expect(store.board(child).codeRepo).toBe(code)

    const fresh = new BoardStore(root)
    await fresh.init()
    const tree = fresh.tree()
    expect(tree.map(n => n.path)).toEqual(['robot-shooter', 'robot-shooter-2'])
    expect(tree[0].children.map(n => n.path)).toEqual(['robot-shooter/ideas'])
    expect(tree[0].jiraPrefixes).toEqual([])
    expect(fresh.board('robot-shooter/ideas').codeRepo).toBe(code)
  })

  it("lists the Jira projects of a board's cards in the tree, archived cards included", async () => {
    const store = new BoardStore(root)
    await store.init()
    const board = await store.createBoard('', 'Client', 'OGC')
    const one = await store.createCard(board, { title: 'Cart', list: 'todo' })
    const two = await store.createCard(board, { title: 'Footer', list: 'todo' })
    await store.updateCard(board, one.id, { jira: 'OGC-620' })
    await store.updateCard(board, two.id, { jira: 'BATO-3', archived: true })
    expect(store.tree()[0].jiraPrefixes).toEqual(['OGC', 'BATO'])
  })

  it('resolves code repos: this machine first, then board.json, relative to the repo', async () => {
    const store = new BoardStore(root)
    await store.init()
    const parent = await store.createBoard('', 'Game', 'G')
    const child = await store.createBoard(parent, 'Ideas', 'I')
    const sibling = mkdtempSync(path.join(path.dirname(root), 'game-code-'))
    const relative = path.relative(root, sibling)
    await store.updateMeta(parent, { codeRepo: relative })
    expect(store.board(child).codeRepo).toBe(sibling)
    expect(store.board(parent).codeRepoFrom).toBe('shared')
    expect(store.board(child).codeRepoFrom).toBe('parent-shared')
    rmSync(sibling, { recursive: true })
    store.setLocalRepos({ [parent]: '/elsewhere/game' })
    expect(store.board(child).codeRepo).toBe('/elsewhere/game')
    expect(store.board(child).codeRepoLocal).toBe(true)
    expect(store.board(child).codeRepoFrom).toBe('parent-local')
    store.setLocalRepos({ [child]: '/elsewhere/ideas' })
    expect(store.board(child).codeRepoFrom).toBe('local')
    store.setLocalRepos({}, '/elsewhere/code')
    expect(store.board(child).codeRepoFrom).toBe('project')
    store.setLocalRepos({})
    expect(store.board(parent).codeRepoLocal).toBeFalsy()
  })

  it('gives child boards the nearest run command', async () => {
    const store = new BoardStore(root)
    await store.init()
    const parent = await store.createBoard('', 'Game', 'G')
    const child = await store.createBoard(parent, 'Ideas', 'I')
    expect(store.board(child).run).toBeUndefined()
    await store.updateMeta(parent, { run: { command: 'npm run dev', close: true } })
    expect(store.board(child).run).toEqual({ command: 'npm run dev', close: true })
    await store.updateMeta(child, { run: { command: 'npm run preview' } })
    expect(store.board(child).run).toEqual({ command: 'npm run preview' })
    expect(store.board(parent).run?.command).toBe('npm run dev')
    const fresh = new BoardStore(root)
    await fresh.init()
    expect(fresh.board(child).run).toEqual({ command: 'npm run preview' })
  })

  it('gives child boards the known test failures list of the board whose code repo they share', async () => {
    const store = new BoardStore(root)
    await store.init()
    const parent = await store.createBoard('', 'Game', 'G')
    const child = await store.createBoard(parent, 'Ideas', 'I')
    expect(store.board(child).failures).toBeUndefined()
    const { lists, flow } = store.board(parent).meta
    await store.updateMeta(parent, { lists: [...lists, { id: 'flaky', title: 'Flaky' }], flow: { ...flow, failures: 'flaky' } })
    const expected = { board: parent, boardTitle: 'Game', list: 'flaky', title: 'Flaky' }
    expect(store.board(parent).failures).toEqual(expected)
    expect(store.board(child).failures).toEqual(expected)
    // One of its own wins; a code repo of its own ends the inheritance.
    await store.updateMeta(child, { flow: { failures: 'todo' } })
    expect(store.board(child).failures).toMatchObject({ board: child, list: 'todo' })
    await store.updateMeta(child, { flow: undefined, codeRepo: '../ideas' })
    expect(store.board(child).failures).toBeUndefined()
    await store.updateMeta(child, { codeRepo: undefined, repos: [{ name: 'tools' }] })
    expect(store.board(child).failures).toBeUndefined()
    await store.updateMeta(child, { repos: undefined })
    expect(store.board(child).failures).toEqual(expected)
  })

  it('numbers cards per board and writes them as files', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const a = await store.createCard(p, { title: 'First', list: 'todo' })
    const b = await store.createCard(p, { title: 'Second', list: 'todo' })
    const idea = await store.createCard(p, { title: 'An idea', list: null })
    expect([a.id, b.id, idea.id]).toEqual(['G-1', 'G-2', 'G-3'])
    expect(b.pos).toBeGreaterThan(a.pos)
    const file = readFileSync(store.cardFile(p, 'G-2'), 'utf8')
    expect(parseCard(file).title).toBe('Second')
    const moved = await store.updateCard(p, 'G-2', { list: 'done' })
    expect(moved.list).toBe('done')
    expect(parseCard(readFileSync(store.cardFile(p, 'G-2'), 'utf8')).list).toBe('done')
  })

  it('gives a new card a uid of its own, and every card without one a uid, updated left alone', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const made = await store.createCard(p, { title: 'Made here', list: 'todo' })
    const copy = await store.duplicateCard(p, made.id)
    expect(made.uid).toMatch(/^[0-9a-f-]{36}$/)
    expect(copy.uid).toMatch(/^[0-9a-f-]{36}$/)
    expect(copy.uid).not.toBe(made.uid)

    // Two cards made by hand or by an older build: no uid.
    const old = (id: string) => ({ ...parseCard(''), id, title: id, list: 'todo', pos: 1, updated: '2026-10-01T10:00:00.000Z' })
    writeFileSync(store.cardFile(p, 'G-8'), serializeCard(old('G-8')))
    writeFileSync(store.cardFile(p, 'G-9'), serializeCard(old('G-9')))
    const before = readFileSync(store.cardFile(p, 'G-8'), 'utf8')
    const fresh = new BoardStore(root)
    await fresh.init()
    const deltas: BoardDelta[] = []
    fresh.watch({ onDelta: d => deltas.push(d), onTreeChanged: () => {} })
    expect(await fresh.backfillUids()).toBe(2)
    fresh.close()

    const after = readFileSync(store.cardFile(p, 'G-8'), 'utf8')
    const card = parseCard(after)
    expect(card.uid).toMatch(/^[0-9a-f-]{36}$/)
    expect(card.updated).toBe('2026-10-01T10:00:00.000Z')
    expect(after.split('\n').filter(l => !before.split('\n').includes(l))).toEqual([`uid: ${card.uid}`])
    expect(fresh.board(p).cards.every(c => c.uid)).toBe(true)
    expect(deltas.flatMap(d => d.cards.map(c => c.id)).sort()).toEqual(['G-8', 'G-9'])
    // The cards made here kept theirs; a second pass has nothing to do.
    expect(parseCard(readFileSync(store.cardFile(p, made.id), 'utf8')).uid).toBe(made.uid)
    expect(await fresh.backfillUids()).toBe(0)
  })

  it('moves a card and a whole list to another board, ids kept', async () => {
    const store = new BoardStore(root)
    await store.init()
    const a = await store.createBoard('', 'Alpha', 'A')
    const b = await store.createBoard('', 'Beta', 'B')
    const one = await store.createCard(a, { title: 'One', list: 'todo' })
    await store.createCard(a, { title: 'Two', list: 'doing' })
    await store.createCard(a, { title: 'Three', list: 'doing' })

    const moved = await store.moveCard(a, one.id, b, 'done')
    expect(moved.id).toBe('A-1')
    expect(readFileSync(store.cardFile(b, 'A-1'), 'utf8')).toContain('list: done')
    expect(() => readFileSync(store.cardFile(a, 'A-1'))).toThrow()
    // B's own numbering ignores the guest: its next card is B-1.
    expect((await store.createCard(b, { title: 'Native', list: 'todo' })).id).toBe('B-1')

    const listId = await store.moveList(a, 'doing', b)
    expect(listId).toBe('doing-2')
    expect(store.board(b).meta.lists.at(-1)).toEqual({ id: 'doing-2', title: 'Doing' })
    expect(store.board(a).meta.lists.map(l => l.id)).toEqual(['todo', 'done'])
    expect(store.board(b).cards.filter(c => c.list === 'doing-2').map(c => c.id)).toEqual(['A-2', 'A-3'])
    expect(store.board(a).cards).toEqual([])
  })

  it('ticks a card moved into a complete list and unticks it moved out', async () => {
    const store = new BoardStore(root)
    await store.init()
    const a = await store.createBoard('', 'Alpha', 'A')
    const card = await store.createCard(a, { title: 'One', list: 'todo' })
    const file = () => readFileSync(store.cardFile(a, card.id), 'utf8')

    // No list has the flag: the board's done list counts as complete.
    expect((await store.moveCard(a, card.id, a, 'done')).complete).toBe(true)
    expect(file()).toContain('complete: true')
    expect((await store.updateCard(a, card.id, { list: 'doing' })).complete).toBeUndefined()
    expect(file()).not.toContain('complete')

    // A tick by hand stays through a move between ordinary lists; a move that says otherwise wins.
    await store.updateCard(a, card.id, { complete: true })
    expect((await store.updateCard(a, card.id, { list: 'todo' })).complete).toBe(true)
    expect((await store.updateCard(a, card.id, { list: 'done', complete: undefined })).complete).toBeUndefined()

    // Once a list has the flag, only flagged lists complete: done is ordinary now.
    await store.updateMeta(a, { lists: store.board(a).meta.lists.map(l => (l.id === 'doing' ? { ...l, complete: true } : l)) })
    expect((await store.updateCard(a, card.id, { list: 'doing' })).complete).toBe(true)
    expect((await store.updateCard(a, card.id, { list: 'done' })).complete).toBeUndefined()
    // Moving within the list (a new pos only) changes nothing.
    await store.updateCard(a, card.id, { complete: true })
    expect((await store.updateCard(a, card.id, { list: 'done', pos: 5 })).complete).toBe(true)

    // Across boards, by the target board's lists.
    const b = await store.createBoard('', 'Beta', 'B')
    expect((await store.moveCard(a, card.id, b, 'todo')).complete).toBe(true)
    await store.updateCard(b, card.id, { complete: undefined })
    expect((await store.moveCard(b, card.id, a, 'doing')).complete).toBe(true)
    expect((await store.moveCard(a, card.id, b, 'todo')).complete).toBeUndefined()
  })

  it('moves a list with its cards ticked as they were, completing them there if it did here', async () => {
    const store = new BoardStore(root)
    await store.init()
    const a = await store.createBoard('', 'Alpha', 'A')
    const b = await store.createBoard('', 'Beta', 'B')
    const ticked = await store.createCard(a, { title: 'Ticked', list: 'done' })
    await store.updateCard(a, ticked.id, { complete: true })
    const unticked = await store.createCard(a, { title: 'Unticked by hand', list: 'done' })
    const flagged = await store.createCard(a, { title: 'In review', list: 'review' })
    await store.updateMeta(a, { lists: [...store.board(a).meta.lists, { id: 'review', title: 'Review' }] })
    await store.updateMeta(a, { lists: setListComplete(store.board(a).meta, 'review', true) })
    await store.updateCard(a, flagged.id, { complete: true })
    const lists = (p: string) => store.board(p).meta.lists.filter(l => listCompletes(store.board(p).meta, l.id)).map(l => l.id)

    // A flagged list: B's default done list keeps completing, and so does the list.
    expect(await store.moveList(a, 'review', b)).toBe('review')
    expect(lists(b)).toEqual(['done', 'review'])
    expect(store.board(b).cards.find(c => c.id === flagged.id)?.complete).toBe(true)

    // A's default done list: still complete on B, and the hand untick in it stays.
    expect(await store.moveList(a, 'done', b)).toBe('done-2')
    expect(lists(b)).toEqual(['done', 'review', 'done-2'])
    expect(store.board(b).cards.find(c => c.id === ticked.id)?.complete).toBe(true)
    expect(store.board(b).cards.find(c => c.id === unticked.id)?.complete).toBeUndefined()
    expect(lists(a)).toEqual([])
  })

  it('ticks a card moved to a board of another repo, and moves a list there as within one', async () => {
    const one = new BoardStore(path.join(root, 'one'))
    const two = new BoardStore(path.join(root, 'two'))
    mkdirSync(path.join(root, 'one'))
    mkdirSync(path.join(root, 'two'))
    await one.init()
    await two.init()
    const a = await one.createBoard('', 'Alpha', 'A')
    const b = await two.createBoard('', 'Beta', 'B')
    const card = await one.createCard(a, { title: 'One', list: 'doing' })

    const done = await moveCardBetween(one, a, card.id, two, b, 'done')
    expect(done.complete).toBe(true)
    expect(readFileSync(two.cardFile(b, card.id), 'utf8')).toContain('complete: true')
    expect(one.findCard(card.id)).toBeUndefined()
    expect((await moveCardBetween(two, b, card.id, one, a, 'todo')).complete).toBeUndefined()

    await one.updateCard(a, card.id, { list: 'done' })
    await one.updateCard(a, card.id, { complete: undefined })
    expect(await moveListBetween(one, a, 'done', two, b)).toBe('done-2')
    expect(two.board(b).cards.find(c => c.id === card.id)).toMatchObject({ list: 'done-2', complete: undefined })
    expect(two.board(b).meta.lists.filter(l => listCompletes(two.board(b).meta, l.id)).map(l => l.id)).toEqual(['done', 'done-2'])
    expect(one.board(a).meta.lists.map(l => l.id)).toEqual(['todo', 'doing'])
  })

  it('deletes a board with cards and children when forced', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Old game', 'OG')
    const child = await store.createBoard(p, 'Old ideas', 'OI')
    await store.createCard(p, { title: 'x', list: 'todo' })
    await store.createCard(child, { title: 'y', list: 'todo' })
    await expect(store.deleteBoard(p)).rejects.toThrow()
    await store.deleteBoard(p, true)
    expect(store.tree()).toEqual([])
    expect(() => readFileSync(path.join(root, p, 'board.json'))).toThrow()
  })

  it('hands a card to another repo and takes it back out (ids kept)', async () => {
    const a = new BoardStore(root)
    await a.init()
    const otherRoot = mkdtempSync(path.join(os.tmpdir(), 'corkboard-other-'))
    const b = new BoardStore(otherRoot)
    await b.init()
    const pa = await a.createBoard('', 'Alpha', 'A')
    const pb = await b.createBoard('', 'Beta', 'B')
    const card = await a.createCard(pa, { title: 'Travels', list: 'todo' })
    await b.adoptCard(pb, { ...card, list: 'done' })
    await a.dropCard(pa, card.id)
    expect(parseCard(readFileSync(b.cardFile(pb, 'A-1'), 'utf8'))).toMatchObject({ id: 'A-1', list: 'done' })
    expect(a.board(pa).cards).toEqual([])
    rmSync(otherRoot, { recursive: true, force: true })
  })

  it("saves a card's images beside it, by the hash of their bytes, and refuses what is no image", async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const card = await store.createCard(p, { title: 'Shot', list: 'todo' })
    const src = await store.addImage(p, card.id, PNG)
    expect(src).toMatch(/^G-1\/[0-9a-f]{16}\.png$/)
    expect(readFileSync(path.join(root, p, 'cards', src))).toEqual(Buffer.from(PNG))
    // The same picture again is the same file.
    expect(await store.addImage(p, card.id, PNG)).toBe(src)
    await expect(store.addImage(p, card.id, new TextEncoder().encode('<svg onload="x()"/>'))).rejects.toThrow(/not a PNG/)
    const huge = new Uint8Array(2 * 1024 * 1024)
    huge.set(PNG)
    await expect(store.addImage(p, card.id, huge)).rejects.toThrow(/under 1.0 MB/)
    await expect(store.addImage(p, 'G-99', PNG)).rejects.toThrow(/No card/)

    // The folder is no card and no board: the card scan reads the same cards.
    const fresh = new BoardStore(root)
    await fresh.init()
    expect(fresh.board(p).cards.map(c => c.id)).toEqual([card.id])
    expect(fresh.tree().map(n => n.path)).toEqual([p])
  })

  it('moves the images with their card, to another board and to another repo; archiving keeps them', async () => {
    const store = new BoardStore(root)
    await store.init()
    const a = await store.createBoard('', 'Alpha', 'A')
    const b = await store.createBoard('', 'Beta', 'B')
    const card = await store.createCard(a, { title: 'Pictured', list: 'todo' })
    const src = await store.addImage(a, card.id, PNG)
    await store.updateCard(a, card.id, { archived: true })
    expect(existsSync(path.join(root, a, 'cards', src))).toBe(true)
    await store.moveCard(a, card.id, b, 'done')
    expect(existsSync(path.join(root, b, 'cards', src))).toBe(true)
    expect(existsSync(store.imagesDir(a, card.id))).toBe(false)

    const otherRoot = mkdtempSync(path.join(os.tmpdir(), 'corkboard-other-'))
    const other = new BoardStore(otherRoot)
    await other.init()
    const c = await other.createBoard('', 'Gamma', 'C')
    await other.adoptCard(c, store.board(b).cards[0], store.imagesDir(b, card.id))
    await store.dropCard(b, card.id)
    expect(existsSync(path.join(otherRoot, c, 'cards', src))).toBe(true)
    expect(existsSync(store.imagesDir(b, card.id))).toBe(false)
    rmSync(otherRoot, { recursive: true, force: true })
  })

  it('falls back to the project code folder, and prefers a board.json repo that exists here', async () => {
    const store = new BoardStore(root, {}, '/project/code')
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    expect(store.board(p).codeRepo).toBe('/project/code')
    await store.updateMeta(p, { codeRepo: '/does/not/exist/here' })
    expect(store.board(p).codeRepo).toBe('/project/code')
    await store.updateMeta(p, { codeRepo: root })
    expect(store.board(p).codeRepo).toBe(root)
  })

  it('refuses to delete a board that still has cards', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    await store.createCard(p, { title: 'x', list: 'todo' })
    await expect(store.deleteBoard(p)).rejects.toThrow(/cards/)
    const empty = await store.createBoard('', 'Empty', 'E')
    await store.deleteBoard(empty)
    expect(store.tree().map(n => n.path)).toEqual(['game'])
  })

  it('archives a board and its child boards, keeps its key taken, and restores it as it was', async () => {
    const store = new BoardStore(root)
    await store.init()
    const main = await store.createBoard('', 'OGC', 'OGC')
    const qa = await store.createBoard('', 'QA', 'QA')
    const sub = await store.createBoard(qa, 'Smoke', 'SMK')
    await store.createCard(qa, { title: 'x', list: 'todo' })
    await store.createCard(qa, { title: 'y', list: 'todo' })
    await store.updateCard(qa, 'QA-2', { archived: true })
    const before = readFileSync(path.join(root, qa, 'board.json'), 'utf8')

    await store.archiveBoard(qa, true)
    expect(JSON.parse(readFileSync(path.join(root, qa, 'board.json'), 'utf8')).archived).toBe(true)
    expect([main, qa, sub].map(p => store.isArchived(p))).toEqual([false, true, true])
    const nodes = new Map(store.tree().flatMap(n => [n, ...n.children]).map(n => [n.path, n]))
    expect(nodes.get(qa)).toMatchObject({ archived: true, archivedSelf: true })
    expect(nodes.get(sub)).toMatchObject({ archived: true })
    expect(nodes.get(sub)!.archivedSelf).toBeUndefined()
    expect(nodes.get(main)!.archived).toBeUndefined()
    // Its key and its child's stay taken: their ids are in commits.
    expect(store.uniqueKey('QA')).toBe('QA2')
    expect(store.uniqueKey('SMK')).toBe('SMK2')
    // Read again from disk, it is still archived.
    const again = new BoardStore(root)
    await again.init()
    expect(again.isArchived(sub)).toBe(true)

    await store.archiveBoard(qa, false)
    expect(readFileSync(path.join(root, qa, 'board.json'), 'utf8')).toBe(before)
    expect(store.isArchived(sub)).toBe(false)
    expect(store.board(qa).cards.map(c => !!c.archived)).toEqual([false, true])
  })

  it('deletes a board whose cards are all archived without force', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Performance', 'PERF')
    await store.createCard(p, { title: 'x', list: 'todo' })
    await store.createCard(p, { title: 'y', list: 'todo' })
    await store.updateCard(p, 'PERF-1', { archived: true })
    await expect(store.deleteBoard(p)).rejects.toThrow(/cards/)
    await store.updateCard(p, 'PERF-2', { archived: true })
    await store.deleteBoard(p)
    expect(store.tree()).toEqual([])
    expect(() => readFileSync(path.join(root, p, 'board.json'))).toThrow()
  })

  it('sees a card edited, added and removed on disk by someone else', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const card = await store.createCard(p, { title: 'Move me', list: 'todo' })
    const deltas: BoardDelta[] = []
    let treeChanges = 0
    store.watch({ onDelta: d => deltas.push(d), onTreeChanged: () => treeChanges++ })
    await sleep(100)

    // A Claude session moves the card by editing its front matter.
    writeFileSync(store.cardFile(p, card.id), serializeCard({ ...card, list: 'done' }))
    const moved = await until(() => deltas.find(d => d.cards.some(c => c.id === card.id && c.list === 'done')))
    expect(moved.path).toBe(p)
    expect(store.board(p).cards.find(c => c.id === card.id)?.list).toBe('done')

    // ...adds one...
    writeFileSync(store.cardFile(p, 'G-7'), '---\nid: G-7\ntitle: Written by hand\nlist: todo\npos: 5\n---\n')
    await until(() => deltas.find(d => d.cards.some(c => c.id === 'G-7')))
    expect(treeChanges).toBeGreaterThan(0)

    // ...saves one half-way (front matter that does not parse): the card stays as it was...
    writeFileSync(store.cardFile(p, 'G-7'), '---\nid: G-7\ntitle: [unclosed\nlist: done\n---\n')
    await sleep(300)
    expect(store.board(p).cards.find(c => c.id === 'G-7')?.list).toBe('todo')
    writeFileSync(store.cardFile(p, 'G-7'), '---\nid: G-7\ntitle: Written by hand\nlist: done\npos: 5\n---\n')
    await until(() => deltas.find(d => d.cards.some(c => c.id === 'G-7' && c.list === 'done')))

    // ...and removes one.
    rmSync(store.cardFile(p, 'G-7'))
    await until(() => deltas.find(d => d.removed.includes('G-7')))
    expect(store.board(p).cards.map(c => c.id)).toEqual([card.id])
    store.close()
  })

  it("leaves a card's image folder out of the watch", async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const card = await store.createCard(p, { title: 'Shot', list: 'todo' })
    const deltas: BoardDelta[] = []
    let treeChanges = 0
    store.watch({ onDelta: d => deltas.push(d), onTreeChanged: () => treeChanges++ })
    await sleep(100)
    await store.addImage(p, card.id, PNG)
    mkdirSync(path.join(root, p, 'cards', 'G-1', 'nested'))
    writeFileSync(path.join(root, p, 'cards', 'G-1', 'nested', 'board.json'), '{"key":"N","title":"No board","lists":[]}')
    writeFileSync(path.join(root, p, 'cards', 'G-1', 'note.md'), '---\nid: G-50\n---\n')
    await sleep(400)
    expect(deltas).toEqual([])
    expect(treeChanges).toBe(0)
    expect(store.board(p).cards.map(c => c.id)).toEqual([card.id])

    // The cards themselves are still seen.
    writeFileSync(store.cardFile(p, card.id), serializeCard({ ...card, list: 'done' }))
    await until(() => deltas.find(d => d.cards.some(c => c.list === 'done')))
    store.close()
  })

  it('reads, writes and watches the project theme at the root', async () => {
    writeFileSync(path.join(root, 'theme.json'), '{\n  "colors": { "accent": "#D9A46C" },\n  "fonts": "kept"\n}\n')
    const store = new BoardStore(root)
    await store.init()
    expect(store.theme).toEqual({ colors: { accent: '#d9a46c' } })
    let treeChanges = 0
    store.watch({ onDelta: () => {}, onTreeChanged: () => treeChanges++ })
    await sleep(100)

    // Saved from the settings: the file keeps what this app does not know, and is not echoed back.
    await store.saveTheme({ name: 'Cork', colors: { background: '#1f1610', accent: '#d9a46c' } })
    expect(JSON.parse(readFileSync(path.join(root, 'theme.json'), 'utf8'))).toEqual({
      name: 'Cork',
      colors: { background: '#1f1610', accent: '#d9a46c' },
      fonts: 'kept',
    })
    expect(treeChanges).toBe(1)
    await sleep(300)
    expect(treeChanges).toBe(1)

    // Edited by hand (or pulled from the other machine): the theme follows the file.
    writeFileSync(path.join(root, 'theme.json'), '{ "colors": { "accent": "#5ec4d6" } }\n')
    await until(() => store.theme?.colors.accent === '#5ec4d6')
    expect(treeChanges).toBe(2)
    // Half saved: the colours on screen stay until the file reads again.
    writeFileSync(path.join(root, 'theme.json'), '{ "colors": { "acc')
    await sleep(300)
    expect(store.theme?.colors.accent).toBe('#5ec4d6')
    rmSync(path.join(root, 'theme.json'))
    await until(() => store.theme === undefined)

    // A file with no colour is no theme; an empty theme is no file at all.
    writeFileSync(path.join(root, 'theme.json'), '{ "name": "Nothing yet" }\n')
    await until(() => treeChanges === 4)
    expect(store.theme).toBeUndefined()
    await store.saveTheme({ colors: { text: '#ffffff' } })
    await store.saveTheme({ colors: {} })
    expect(existsSync(path.join(root, 'theme.json'))).toBe(false)
    expect(store.theme).toBeUndefined()
    await store.saveTheme(null)
    store.close()
  })

  it('reads, writes and watches project.json at the root', async () => {
    const file = path.join(root, 'project.json')
    const store = new BoardStore(root)
    await store.init()
    expect(store.settings).toEqual({})
    let treeChanges = 0
    store.watch({ onDelta: () => {}, onTreeChanged: () => treeChanges++ })
    await sleep(100)

    await store.saveSettings({ work: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ work: true })
    expect(store.settings.work).toBe(true)
    expect(treeChanges).toBe(1)
    await sleep(300)
    expect(treeChanges).toBe(1)

    // Pulled from the other machine, or edited by hand: the settings follow the file.
    writeFileSync(file, '{ "work": false, "jira": { "site": "https://example.atlassian.net" } }\n')
    await until(() => (store.settings.work ? undefined : true))
    expect(treeChanges).toBe(2)
    writeFileSync(file, '{ "work": tr')
    await sleep(300)
    expect(store.settings).toEqual({})
    // Turned on again from the settings: the key this build does not know stays in the file.
    writeFileSync(file, '{ "jira": { "site": "https://example.atlassian.net" } }\n')
    await until(() => (treeChanges === 3 ? true : undefined))
    await store.saveSettings({ work: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ work: true, jira: { site: 'https://example.atlassian.net' } })
    // Nothing set and nothing else in it: no file, a personal project.
    writeFileSync(file, '{ "work": true }\n')
    await until(() => (treeChanges === 5 ? true : undefined))
    await store.saveSettings({ work: false })
    expect(existsSync(file)).toBe(false)
    expect(store.settings).toEqual({})
    const fresh = new BoardStore(root)
    writeFileSync(file, '{ "work": true }\n')
    await fresh.init()
    expect(fresh.settings).toEqual({ work: true })
    store.close()
  })

  it('drops the watch echo of its own writes', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const deltas: BoardDelta[] = []
    store.watch({ onDelta: d => deltas.push(d), onTreeChanged: () => {} })
    await sleep(100)
    await store.createCard(p, { title: 'Mine', list: 'todo' })
    await sleep(400)
    // One delta from the write itself, none from the watch.
    expect(deltas.length).toBe(1)
    store.close()
  })
})

describe('the watch and git', () => {
  it('keeps seeing card files through commits, branch switches and a rebase', async () => {
    const run = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
    run('init', '-q', '-b', 'main')
    run('config', 'user.email', 't@example.com')
    run('config', 'user.name', 'Test')
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    const card = await store.createCard(p, { title: 'Watched', list: 'todo' })
    const second = await store.createCard(p, { title: 'Second', list: 'todo' })
    run('add', '-A')
    run('commit', '-q', '-m', 'seed')
    const deltas: BoardDelta[] = []
    store.watch({ onDelta: d => deltas.push(d), onTreeChanged: () => {} })
    await sleep(100)

    // Another branch moves one card; main renames the other; rebase main onto the other branch.
    run('checkout', '-q', '-b', 'other')
    writeFileSync(store.cardFile(p, card.id), serializeCard({ ...card, list: 'done' }))
    run('commit', '-qam', 'move')
    run('checkout', '-q', 'main')
    writeFileSync(store.cardFile(p, second.id), serializeCard({ ...second, title: 'Renamed' }))
    run('commit', '-qam', 'rename')
    run('rebase', '-q', 'other')
    await until(() => store.board(p).cards.find(c => c.id === card.id && c.list === 'done'))
    await until(() => store.board(p).cards.find(c => c.id === second.id && c.title === 'Renamed'))

    // After all that .git churn, a plain edit still arrives.
    writeFileSync(store.cardFile(p, card.id), serializeCard({ ...card, title: 'Still watched', list: 'done' }))
    await until(() => deltas.find(d => d.cards.some(c => c.title === 'Still watched')))
    store.close()
  })

  it('reads a cards folder that appears with its first card', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Fresh', 'F')
    rmSync(path.join(root, p, 'cards'), { recursive: true })
    store.watch({ onDelta: () => {}, onTreeChanged: () => {} })
    await sleep(100)
    mkdirSync(path.join(root, p, 'cards'))
    writeFileSync(path.join(root, p, 'cards', 'F-1.md'), '---\nid: F-1\ntitle: First\nlist: todo\npos: 1\n---\n')
    await until(() => store.board(p).cards.find(c => c.id === 'F-1'))
    writeFileSync(path.join(root, p, 'cards', 'F-2.md'), '---\nid: F-2\ntitle: Second\nlist: todo\npos: 2\n---\n')
    await until(() => store.board(p).cards.find(c => c.id === 'F-2'))
    store.close()
  })

  it('sees a board written on disk after the only board was deleted', async () => {
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Spare', 'SP')
    await store.createCard(p, { title: 'Doomed', list: 'todo' })
    store.watch({ onDelta: () => {}, onTreeChanged: () => {} })
    await sleep(100)
    // On Windows the watches of the deleted folders went on reporting them, so fast that the
    // flush never ran again.
    await store.deleteBoard(p, true)
    await sleep(300)
    mkdirSync(path.join(root, 'retired', 'cards'), { recursive: true })
    writeFileSync(path.join(root, 'retired', 'cards', 'RET-1.md'), '---\nid: RET-1\ntitle: Kept\nlist: todo\npos: 1\n---\n')
    writeFileSync(path.join(root, 'retired', 'board.json'), JSON.stringify({ key: 'RET', title: 'Retired', lists: [] }))
    await until(() => store.tree().find(n => n.title === 'Retired'))
    await until(() => store.board('retired').cards.find(c => c.id === 'RET-1'))
    store.close()
  })
})

describe('git', () => {
  it('auto-commits the board with a message that says what moved', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    await store.createCard(p, { title: 'Ship it', list: 'todo' })
    const committed: string[] = []
    const committer = new AutoCommitter(root, 10, s => committed.push(s))
    expect(await committer.flush()).toBe('Board: 2 changes')

    await store.updateCard(p, 'G-1', { list: 'done' })
    expect(await committer.flush()).toBe('Move G-1: todo → done')
    await store.updateCard(p, 'G-1', { archived: true })
    expect(await committer.flush()).toBe('Archive G-1')
    expect(await committer.flush()).toBeUndefined()
    const shot = await store.addImage(p, 'G-1', PNG)
    expect(await committer.flush()).toBe('Add an image to G-1')
    rmSync(path.join(root, p, 'cards', shot))
    expect(await committer.flush()).toBe('Remove an image from G-1')
    // A card that does not parse (saved half-way by hand) is still committed, never stuck.
    writeFileSync(store.cardFile(p, 'G-1'), '---\nid: G-1\ntitle: [unclosed\n---\n')
    expect(await committer.flush()).toBe('Edit G-1')
    await store.saveTheme({ colors: { accent: '#d9a46c' } })
    expect(await committer.flush()).toBe("Add the project's theme")
    await store.saveTheme({ colors: { accent: '#5ec4d6' } })
    expect(await committer.flush()).toBe("Edit the project's theme")
    await store.saveTheme(null)
    expect(await committer.flush()).toBe("Remove the project's theme")
    await store.saveSettings({ work: true })
    expect(await committer.flush()).toBe('Turn work mode on')
    writeFileSync(path.join(root, 'project.json'), '{ "work": true, "jira": { "site": "https://x" } }\n')
    expect(await committer.flush()).toBe("Edit the project's settings")
    writeFileSync(path.join(root, 'project.json'), '{ "work": false, "jira": { "site": "https://x" } }\n')
    expect(await committer.flush()).toBe('Turn work mode off')
    writeFileSync(path.join(root, 'project.json'), '{ "ticketUrl": "https://x/browse/<ticket>", "jira": { "site": "https://x" } }\n')
    expect(await committer.flush()).toBe('Set the Jira ticket URL')
    writeFileSync(path.join(root, 'project.json'), '{ "jira": { "site": "https://x" } }\n')
    expect(await committer.flush()).toBe('Remove the Jira ticket URL')
    rmSync(path.join(root, 'project.json'))
    expect(await committer.flush()).toBe("Remove the project's settings")
    await store.updateMeta(p, { lists: [...store.board(p).meta.lists, { id: 'later', title: 'Later' }] })
    expect(await committer.flush()).toBe('Add list Later on game')
    const log = await git(root, ['log', '--format=%s'])
    expect(log.trim().split('\n').slice(-3)).toEqual(['Archive G-1', 'Move G-1: todo → done', 'Board: 2 changes'])
    expect(committed.length).toBe(16)
  })

  it('moves a board into another and back out, as renames, watched and committed as a move', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    const store = new BoardStore(root, { proto: '/somewhere/proto-code' })
    await store.init()
    const game = await store.createBoard('', 'Game', 'G')
    await store.createBoard(game, 'Story', 'ST')
    const proto = await store.createBoard('', 'Proto', 'P')
    const sub = await store.createBoard(proto, 'Sub', 'PS')
    await store.createCard(proto, { title: 'Keep me', list: 'todo' })
    await store.createCard(sub, { title: 'Me too', list: 'todo' })
    await store.saveMap(proto, { nodes: { 'P-1': { x: 4, y: 2 } } })
    const committer = new AutoCommitter(root, 10, () => {})
    await committer.flush()
    const moved: [string, string][] = []
    let treeChanges = 0
    store.watch({ onDelta: () => {}, onTreeChanged: () => treeChanges++, onMoved: (from, to) => moved.push([from, to]) })
    await sleep(100)

    expect(await store.moveBoard(proto, game, game).catch(e => e.message)).toBe('game/proto')
    expect(moved).toEqual([['proto', 'game/proto']])
    expect(existsSync(path.join(root, 'proto'))).toBe(false)
    expect(store.board('game/proto').cards.map(c => c.id)).toEqual(['P-1'])
    expect(store.board('game/proto/sub').cards.map(c => c.id)).toEqual(['PS-1'])
    expect(store.board('game/proto').map.nodes['P-1']).toEqual({ x: 4, y: 2 })
    expect(store.board('game/proto').codeRepo).toBe('/somewhere/proto-code')
    expect(() => store.board(proto)).toThrow()
    // At the end of the game's flow, after the child board it had, which a flow is written for.
    const gameMeta = JSON.parse(readFileSync(path.join(root, game, 'board.json'), 'utf8'))
    expect(gameMeta.children.slice(-2)).toEqual([{ board: 'story' }, { board: 'proto' }])
    expect(store.tree()[0].children.map(n => n.path)).toEqual(['game/proto', 'game/story'])

    // The watch sees the folders move and reads nothing as a board gone or a new one.
    await sleep(400)
    expect(store.allBoards().map(b => b.path).sort()).toEqual(['game', 'game/proto', 'game/proto/sub', 'game/story'])
    // And it watches the board where it is now.
    writeFileSync(store.cardFile('game/proto', 'P-9'), '---\nid: P-9\ntitle: By hand\nlist: todo\npos: 5\n---\n')
    await until(() => store.board('game/proto').cards.some(c => c.id === 'P-9'))
    rmSync(store.cardFile('game/proto', 'P-9'))
    await until(() => !store.board('game/proto').cards.some(c => c.id === 'P-9'))

    expect(await committer.flush()).toBe('Move board proto → game/proto')
    const renames = await git(root, ['show', '--name-status', '-M', '--format=', 'HEAD'])
    expect(renames).toMatch(/^R100\tproto\/cards\/P-1\.md\tgame\/proto\/cards\/P-1\.md$/m)

    // Refused into itself, a child board of its own, and for the main board.
    await expect(store.moveBoard('game/proto', 'game/proto/sub')).rejects.toThrow(/itself/)
    await expect(store.moveBoard(game, 'game/proto', game)).rejects.toThrow(/main board/)

    expect(await store.moveBoard('game/proto', null)).toBe('proto')
    expect(JSON.parse(readFileSync(path.join(root, game, 'board.json'), 'utf8')).children).toEqual(
      gameMeta.children.filter((e: { board?: string }) => e.board !== 'proto'),
    )
    expect(store.board('proto/sub').cards.map(c => c.id)).toEqual(['PS-1'])
    expect(await committer.flush()).toBe('Move board game/proto → proto')
    expect(treeChanges).toBeGreaterThan(1)
    store.close()
  })

  it('waits for a commit in flight, then commits what came after it', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    const store = new BoardStore(root)
    await store.init()
    const p = await store.createBoard('', 'Game', 'G')
    await store.createCard(p, { title: 'First', list: 'todo' })
    const committer = new AutoCommitter(root, 10_000, () => {})
    const first = committer.flush()
    await store.createCard(p, { title: 'Second', list: 'todo' })
    await committer.flush()
    // Whoever asked (the sync, before it rebases) finds nothing left to commit.
    expect(await git(root, ['status', '--porcelain'])).toBe('')
    await first
    const log = await git(root, ['log', '--format=%B'])
    expect(log).toContain('Add G-1: First')
    expect(log).toContain('Add G-2: Second')
  })

  it('reads Card trailers from every branch of a code repo', async () => {
    const run = (...args: string[]) => execFileSync('git', args, { cwd: root })
    run('init', '-q', '-b', 'main')
    run('config', 'user.email', 't@example.com')
    run('config', 'user.name', 'Test')
    run('commit', '-q', '--allow-empty', '-m', 'Unrelated')
    run('commit', '-q', '--allow-empty', '-m', 'Fix the eye attack\n\nCard: RS-12')
    run('checkout', '-q', '-b', 'card/rs-20')
    run('commit', '-q', '--allow-empty', '-m', 'Two at once\n\nCard: rs-20, RS-21\nCo-Authored-By: x <y@z>')
    const commits = await codeCommits(root)
    expect(commits.map(c => [c.subject, c.cards])).toEqual([
      ['Two at once', ['RS-20', 'RS-21']],
      ['Fix the eye attack', ['RS-12']],
    ])
    expect(commits.every(c => c.keys.length === 0)).toBe(true)
  })

  it('finds a work project\'s commits by the Jira keys their message names, whole', async () => {
    const run = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } })
    run('init', '-q', '-b', 'main')
    run('config', 'user.email', 't@example.com')
    run('config', 'user.name', 'Test')
    run('commit', '-q', '--allow-empty', '--date=2026-01-01T10:00:00Z', '-m', 'SPDI-123 Rename the login page')
    run('commit', '-q', '--allow-empty', '--date=2026-01-01T11:00:00Z', '-m', 'Fix the login (spdi-12)')
    run('commit', '-q', '--allow-empty', '--date=2026-01-01T12:00:00Z', '-m', 'Both at once\n\nSPDI-12 and SPDI-7, plus a trailer\n\nCard: RS-5')
    // A branch named after the key: its own commits don't count (the message is what is read), but
    // the merge commit's subject names the branch, and so the key.
    run('checkout', '-q', '-b', 'SPDI-7-cleanup')
    run('commit', '-q', '--allow-empty', '--date=2026-01-01T13:00:00Z', '-m', 'Tidy up')
    run('checkout', '-q', 'main')
    run('merge', '-q', '--no-ff', '-m', "Merge branch 'SPDI-7-cleanup'", 'SPDI-7-cleanup')
    const commits = await codeCommits(root, ['SPDI-12', 'spdi-7'])
    expect(commits.map(c => [c.subject, c.cards, c.keys])).toEqual([
      ["Merge branch 'SPDI-7-cleanup'", [], ['SPDI-7']],
      ['Both at once', ['RS-5'], ['SPDI-12', 'SPDI-7']],
      ['Fix the login (spdi-12)', [], ['SPDI-12']],
    ])
    // With no keys asked for, only the trailers count, as for a personal project.
    expect((await codeCommits(root)).map(c => c.subject)).toEqual(['Both at once'])
  })
})
