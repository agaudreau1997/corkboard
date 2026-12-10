import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountEnv, hasTranscript, resumeEnv } from '../src/main/accounts'

describe('accountEnv', () => {
  it('gives a work project the work folder when one is set', () => {
    expect(accountEnv(true, '/home/someone/.claude-work')).toEqual({ CLAUDE_CONFIG_DIR: '/home/someone/.claude-work' })
  })

  it('gives a work project nothing when no work folder is set', () => {
    expect(accountEnv(true, undefined)).toEqual({})
    expect(accountEnv(true, '  ')).toEqual({})
  })

  it('gives a personal project nothing, work folder set or not', () => {
    expect(accountEnv(false, '/home/someone/.claude-work')).toEqual({})
    expect(accountEnv(false, undefined)).toEqual({})
  })
})

describe('resumeEnv', () => {
  let dir: string
  let personal: string
  let work: string
  let saved: string | undefined
  const transcript = (folder: string, id: string) => {
    mkdirSync(path.join(folder, 'projects', '-home-someone-game'), { recursive: true })
    writeFileSync(path.join(folder, 'projects', '-home-someone-game', `${id}.jsonl`), '{}\n')
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-accounts-'))
    personal = path.join(dir, 'personal')
    work = path.join(dir, 'work')
    saved = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = personal
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds a transcript under any project folder', () => {
    transcript(work, 'abc')
    expect(hasTranscript(work, 'abc')).toBe(true)
    expect(hasTranscript(work, 'other')).toBe(false)
    expect(hasTranscript(path.join(dir, 'missing'), 'abc')).toBe(false)
  })

  it('opens a session in the folder that holds it', () => {
    transcript(work, 'w')
    transcript(personal, 'p')
    expect(resumeEnv(true, work, 'w')).toEqual({ CLAUDE_CONFIG_DIR: work })
    expect(resumeEnv(true, work, 'p')).toEqual({})
    expect(resumeEnv(false, work, 'w')).toEqual({ CLAUDE_CONFIG_DIR: work })
    expect(resumeEnv(false, work, 'p')).toEqual({})
  })

  it('falls back to the rule when neither folder has it, or no work folder is set', () => {
    expect(resumeEnv(true, work, 'nowhere')).toEqual({ CLAUDE_CONFIG_DIR: work })
    expect(resumeEnv(false, work, 'nowhere')).toEqual({})
    transcript(work, 'w')
    expect(resumeEnv(true, undefined, 'w')).toEqual({})
  })
})
