import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boardDirFor } from '../src/main/tackle'
import type { BoardStore } from '../src/main/store'
import { claudeJsonPath, trustTarget, untrustedDirs, untrustedIn } from '../src/main/trust'

describe('claudeJsonPath', () => {
  it("reads the work account's file inside its config folder", () => {
    expect(claudeJsonPath({ CLAUDE_CONFIG_DIR: '/home/someone/.claude-work' }, {})).toBe(path.join('/home/someone/.claude-work', '.claude.json'))
  })

  it("reads the personal account's file beside the home folder, or in the app's own config folder", () => {
    expect(claudeJsonPath({}, {})).toBe(path.join(os.homedir(), '.claude.json'))
    expect(claudeJsonPath({}, { CLAUDE_CONFIG_DIR: '/elsewhere' })).toBe(path.join('/elsewhere', '.claude.json'))
  })

  it("lets the tests stand in the personal account's file, not the work one's", () => {
    expect(claudeJsonPath({}, { CORKBOARD_CLAUDE_JSON: '/scratch/claude.json' })).toBe('/scratch/claude.json')
    expect(claudeJsonPath({ CLAUDE_CONFIG_DIR: '/work' }, { CORKBOARD_CLAUDE_JSON: '/scratch/claude.json' })).toBe(path.join('/work', '.claude.json'))
  })
})

describe('untrustedIn', () => {
  const board = path.resolve('/home/someone/boards')
  const code = path.resolve('/home/someone/game')

  it('passes a folder whose trust question was accepted', () => {
    const config = { projects: { [board]: { hasTrustDialogAccepted: true } } }
    expect(untrustedIn(config, [board])).toEqual([])
  })

  it('names a folder with no entry, or one whose question was never accepted', () => {
    const config = { projects: { [code]: { hasTrustDialogAccepted: false } } }
    expect(untrustedIn(config, [board, code])).toEqual([board, code])
  })

  it('passes a folder inside a trusted one', () => {
    const config = { projects: { [path.resolve('/home/someone')]: { hasTrustDialogAccepted: true } } }
    expect(untrustedIn(config, [board, path.join(code, '.claude', 'worktrees', 'card-gm-1')])).toEqual([])
  })

  it('reads keys written with forward slashes', () => {
    const config = { projects: { [board.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true } } }
    expect(untrustedIn(config, [board])).toEqual([])
  })

  it('names nothing when the file is not the shape it knows', () => {
    expect(untrustedIn(null, [board])).toEqual([])
    expect(untrustedIn({}, [board])).toEqual([])
    expect(untrustedIn({ projects: 'yes' }, [board])).toEqual([])
  })

  it('names a folder once', () => {
    expect(untrustedIn({ projects: {} }, [board, board])).toEqual([board])
  })
})

describe('untrustedDirs', () => {
  let dir: string
  const board = path.resolve('/home/someone/boards')

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-trust-'))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("reads the work account's file from its config folder", () => {
    const work = path.join(dir, 'work')
    mkdirSync(work)
    writeFileSync(path.join(work, '.claude.json'), JSON.stringify({ projects: { [board]: { hasTrustDialogAccepted: true } } }))
    // The personal account trusts nothing: only the work one's answer counts for a work session.
    const personal = path.join(dir, 'personal.json')
    writeFileSync(personal, JSON.stringify({ projects: {} }))
    expect(untrustedDirs([board], { CLAUDE_CONFIG_DIR: work }, { CORKBOARD_CLAUDE_JSON: personal })).toEqual([])
    expect(untrustedDirs([board], {}, { CORKBOARD_CLAUDE_JSON: personal })).toEqual([board])
  })

  it('names nothing when the file is missing or does not parse', () => {
    expect(untrustedDirs([board], {}, { CORKBOARD_CLAUDE_JSON: path.join(dir, 'missing.json') })).toEqual([])
    const broken = path.join(dir, 'broken.json')
    writeFileSync(broken, '{ "projects": ')
    expect(untrustedDirs([board], {}, { CORKBOARD_CLAUDE_JSON: broken })).toEqual([])
  })
})

describe('trustTarget', () => {
  const repo = path.resolve('/home/someone/boards')

  it('trusts a board folder where its board repo is', () => {
    expect(trustTarget(path.join(repo, 'game', 'engine'), [repo])).toBe(repo)
    expect(trustTarget(repo, [repo])).toBe(repo)
  })

  it('trusts another folder as it is', () => {
    const code = path.resolve('/home/someone/boards-code')
    expect(trustTarget(code, [repo])).toBe(code)
  })
})

describe('boardDirFor', () => {
  const store = { root: path.resolve('/home/someone/boards') } as BoardStore

  it("hands a tackle or a discussion its board's folder alone", () => {
    expect(boardDirFor(store, 'game/engine', 'tackle')).toBe(path.join(store.root, 'game', 'engine'))
    expect(boardDirFor(store, 'game', undefined)).toBe(path.join(store.root, 'game'))
    expect(boardDirFor(store, 'game', 'discuss')).toBe(path.join(store.root, 'game'))
  })

  it('hands an untangle the whole board repo, whose every board it searches', () => {
    expect(boardDirFor(store, 'game', 'untangle')).toBe(store.root)
  })
})
