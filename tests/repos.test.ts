// A board whose cards span several code repos: board.json's `repos`, as the settings write it,
// how the store finds each on this machine, and which a session for some cards works in.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boardRun, repoMeta, repoName, rowName, savedRun, sessionRepos } from '@shared/repos'
import type { CodeRepo } from '@shared/types'
import { BoardStore } from '../src/main/store'

describe('repoMeta', () => {
  it('one repo with nothing but a path is the plain codeRepo older builds read', () => {
    expect(repoMeta([{ name: '', path: '../game' }])).toEqual({ codeRepo: '../game', repos: undefined })
    expect(repoMeta([{ name: 'game', path: '../game/' }])).toEqual({ codeRepo: '../game/', repos: undefined })
    expect(repoMeta([{ name: '', path: ' ' }])).toEqual({ codeRepo: undefined, repos: undefined })
  })

  it('several, or one with a name or a word of its own, are repos, the main one also codeRepo', () => {
    expect(
      repoMeta([
        { name: 'game', path: '../game', about: ' the game ' },
        { name: '', path: '/src/godot', about: '' },
      ]),
    ).toEqual({
      codeRepo: '../game',
      repos: [
        { name: 'game', path: '../game', about: 'the game' },
        { name: 'godot', path: '/src/godot' },
      ],
    })
    expect(repoMeta([{ name: 'client', path: '../web' }])).toEqual({ codeRepo: '../web', repos: [{ name: 'client', path: '../web' }] })
    // A repo named and not placed yet is kept: another machine may have its path.
    expect(repoMeta([{ name: 'engine' }, { name: '', path: '' }])).toEqual({ codeRepo: undefined, repos: [{ name: 'engine' }] })
  })

  it("names a repo placed on this machine alone after its folder, so the main one isn't lost", () => {
    // A board whose repo is set here only, and an engine added beside it with no name typed for the
    // game: the game stays the main repo, named after its folder.
    expect(
      repoMeta([
        { name: '', path: '', local: '/home/me/game' },
        { name: 'engine', path: '', local: '/home/me/godot' },
      ]),
    ).toEqual({ codeRepo: undefined, repos: [{ name: 'game' }, { name: 'engine' }] })
    expect(rowName({ name: '', path: '', local: 'C:\\code\\game\\' })).toBe('game')
    expect(rowName({ name: '', path: '../web', local: '/home/me/site' })).toBe('web')
    // One repo with only this machine's path stays out of board.json, as before there were several.
    expect(repoMeta([{ name: '', path: '', local: '/home/me/game' }])).toEqual({ codeRepo: undefined, repos: undefined })
  })

  it("keeps the other repos' runs on their entries, never the main one's", () => {
    expect(
      repoMeta([
        { name: 'game', path: '../game', run: { command: 'godot' } },
        { name: 'engine', path: '../godot', run: { command: 'scons', close: true } },
        { name: 'docs', path: '../docs' },
      ]).repos,
    ).toEqual([
      { name: 'game', path: '../game' },
      { name: 'engine', path: '../godot', run: { command: 'scons', close: true } },
      { name: 'docs', path: '../docs' },
    ])
  })

  it('names a repo after its folder', () => {
    expect(repoName('/home/me/godot/')).toBe('godot')
    expect(repoName('C:\\code\\game')).toBe('game')
  })
})

describe('runs', () => {
  it('reads a run only with a command', () => {
    expect(boardRun({ command: 'npm run dev', close: true })).toEqual({ command: 'npm run dev', close: true })
    expect(boardRun({ command: ' ' })).toBeUndefined()
    expect(boardRun('npm run dev')).toBeUndefined()
    expect(boardRun({ close: true })).toBeUndefined()
  })

  it('saves what the dialog edited, and leaves a run it could not show as it was', () => {
    expect(savedRun({ command: ' npm start ', close: false, mood: 'kept' }, undefined)).toEqual({ command: 'npm start', close: undefined, mood: 'kept' })
    expect(savedRun({ command: '', close: true }, { command: 'x' })).toBeUndefined()
    expect(savedRun('npm run dev', 'npm run dev')).toBe('npm run dev')
    expect(savedRun({ command: '' }, 'npm run dev')).toBeUndefined()
  })
})

describe('sessionRepos', () => {
  const repos: CodeRepo[] = [
    { name: 'game', path: '/c/game' },
    { name: 'engine', path: '/c/godot' },
    { name: 'docs' },
  ]

  it('the repos the cards name, in the board order, those here only', () => {
    expect(sessionRepos(repos, [{ repos: ['engine'] }]).map(r => r.name)).toEqual(['engine'])
    expect(sessionRepos(repos, [{ repos: ['engine'] }, { repos: ['game'] }]).map(r => r.name)).toEqual(['game', 'engine'])
    expect(sessionRepos(repos, [{ repos: ['docs'] }])).toEqual([])
  })

  it('all of them for a card that names none, or none the board has', () => {
    expect(sessionRepos(repos, [{}]).map(r => r.name)).toEqual(['game', 'engine'])
    expect(sessionRepos(repos, [{ repos: ['engine'] }, { repos: [] }]).map(r => r.name)).toEqual(['game', 'engine'])
    expect(sessionRepos(repos, [{ repos: ['gone'] }]).map(r => r.name)).toEqual(['game', 'engine'])
    expect(sessionRepos(undefined, [{}])).toEqual([])
  })
})

describe('the store', () => {
  let root: string
  let code: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'corkboard-repos-'))
    code = mkdtempSync(path.join(os.tmpdir(), 'corkboard-code-'))
    mkdirSync(path.join(code, 'game'))
    mkdirSync(path.join(code, 'godot'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(code, { recursive: true, force: true })
  })

  it("finds each repo: this machine's path, else the shared one where it exists; children inherit the list", async () => {
    const store = new BoardStore(root)
    await store.init()
    const game = await store.createBoard('', 'Game', 'G')
    const ideas = await store.createBoard(game, 'Ideas', 'I')
    await store.updateMeta(game, {
      codeRepo: path.join(code, 'game'),
      repos: [
        { name: 'game', path: path.join(code, 'game'), about: 'the game' },
        { name: 'engine', path: path.relative(root, path.join(code, 'godot')), about: 'the engine fork' },
        { name: 'docs', path: '/not/here' },
      ],
    })
    const expected = [
      { name: 'game', path: path.join(code, 'game'), about: 'the game' },
      { name: 'engine', path: path.join(code, 'godot'), about: 'the engine fork' },
      { name: 'docs' },
    ]
    expect(store.board(game).repos).toEqual(expected)
    expect(store.board(game).codeRepo).toBe(path.join(code, 'game'))
    expect(store.board(ideas).repos).toEqual(expected)
    expect(store.board(ideas).codeRepoFrom).toBe('parent-shared')

    // This machine's paths: the main one's under the board, the others' beside it.
    store.setLocalRepos({ [game]: '/mine/game', [`${game}#docs`]: '/mine/docs' })
    expect(store.board(ideas).repos).toMatchObject([
      { name: 'game', path: '/mine/game', local: true },
      { name: 'engine', path: path.join(code, 'godot') },
      { name: 'docs', path: '/mine/docs', local: true },
    ])
    expect(store.board(ideas).codeRepoFrom).toBe('parent-local')

    // A main repo not here: the project's code folder stands in for it.
    await store.updateMeta(game, { codeRepo: undefined, repos: [{ name: 'game', path: '/not/here' }, { name: 'engine', path: path.join(code, 'godot') }] })
    store.setLocalRepos({}, '/project/code')
    expect(store.board(game).repos?.map(r => r.path)).toEqual(['/project/code', path.join(code, 'godot')])
    expect(store.board(game).codeRepoFrom).toBe('project')
  })

  it('keeps a main repo set on this machine only as the main one once another is added', async () => {
    const store = new BoardStore(root)
    await store.init()
    const game = await store.createBoard('', 'Game', 'G')
    // What the settings save: board.json from repoMeta, this machine's paths beside it.
    const rows = [
      { name: '', path: '', local: path.join(code, 'game') },
      { name: 'engine', path: '', local: path.join(code, 'godot') },
    ]
    await store.updateMeta(game, repoMeta(rows))
    store.setLocalRepos({ [game]: path.join(code, 'game'), [`${game}#engine`]: path.join(code, 'godot') })
    expect(store.board(game).repos).toMatchObject([
      { name: 'game', path: path.join(code, 'game'), local: true },
      { name: 'engine', path: path.join(code, 'godot'), local: true },
    ])
    expect(store.board(game).codeRepo).toBe(path.join(code, 'game'))
  })

  it("gives each repo its run: the board's (or a parent's) for the main one, its own for the others", async () => {
    const store = new BoardStore(root)
    await store.init()
    const game = await store.createBoard('', 'Game', 'G')
    const ideas = await store.createBoard(game, 'Ideas', 'I')
    await store.updateMeta(game, {
      run: { command: 'godot' },
      repos: [
        { name: 'game', path: path.join(code, 'game'), run: { command: 'ignored: the board names it' } },
        { name: 'engine', path: path.join(code, 'godot'), run: { command: 'scons', close: true } },
        { name: 'docs', path: '/not/here', run: { command: ' ' } },
      ],
    })
    const runs = (board: string) => store.board(board).repos?.map(r => r.run)
    expect(runs(game)).toEqual([{ command: 'godot' }, { command: 'scons', close: true }, undefined])
    expect(runs(ideas)).toEqual(runs(game))
    await store.updateMeta(ideas, { run: { command: 'godot --editor' } })
    expect(runs(ideas)).toEqual([{ command: 'godot --editor' }, { command: 'scons', close: true }, undefined])
    await store.updateMeta(game, { run: undefined })
    await store.updateMeta(ideas, { run: undefined })
    expect(runs(ideas)?.[0]).toBeUndefined()
    expect(store.board(game).run).toBeUndefined()
  })

  it('a board naming one repo has it as its only one, named after its folder', async () => {
    const store = new BoardStore(root)
    await store.init()
    const game = await store.createBoard('', 'Game', 'G')
    expect(store.board(game).repos).toBeUndefined()
    await store.updateMeta(game, { codeRepo: path.join(code, 'godot') })
    expect(store.board(game).repos).toEqual([{ name: 'godot', path: path.join(code, 'godot') }])
  })
})
