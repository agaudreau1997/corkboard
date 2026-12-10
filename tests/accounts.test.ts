import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeAccount, overrides, parseAuthStatus } from '../src/shared/account'
import { accountEnv, authStatus, hasTranscript, resumeEnv } from '../src/main/accounts'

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

describe('parseAuthStatus', () => {
  it('reads a signed-in account', () => {
    const out = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'someone@example.com',
      orgName: 'Example Inc',
      subscriptionType: 'team',
      orgId: 'abc',
    })
    expect(parseAuthStatus(`${out}\n`)).toEqual({
      loggedIn: true,
      email: 'someone@example.com',
      orgName: 'Example Inc',
      subscriptionType: 'team',
    })
  })

  it('reads a signed-out one, and nothing from output that is not one', () => {
    expect(parseAuthStatus('{"loggedIn": false, "authMethod": "none", "email": null}')).toEqual({ loggedIn: false })
    expect(parseAuthStatus('command not found')).toBeUndefined()
    expect(parseAuthStatus('{"other": 1}')).toBeUndefined()
    expect(parseAuthStatus('{not json}')).toBeUndefined()
  })
})

describe('describeAccount', () => {
  it('names the email and plan, and an organisation not named after the email', () => {
    expect(describeAccount({ loggedIn: true, email: 'a@b.c', subscriptionType: 'max', orgName: "a@b.c's Organization" })).toBe('a@b.c (max)')
    expect(describeAccount({ loggedIn: true, email: 'a@b.c', orgName: 'Example Inc' })).toBe('a@b.c, Example Inc')
    expect(describeAccount({ loggedIn: false })).toBe('Not signed in')
    expect(describeAccount({ loggedIn: false, error: 'claude: not found' })).toBe("Couldn't ask Claude Code: claude: not found")
  })
})

describe('overrides', () => {
  it('names the variables that outrank a folder login, set to something', () => {
    expect(overrides({ ANTHROPIC_API_KEY: 'sk', CLAUDE_CODE_OAUTH_TOKEN: '', PATH: '/bin' })).toEqual(['ANTHROPIC_API_KEY'])
    expect(overrides({ ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CODE_OAUTH_TOKEN: 'o' })).toEqual(['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])
    expect(overrides({})).toEqual([])
  })
})

// A stand-in `claude` answering `auth status` as the real one does: signed in for the folder that
// has a marker, and signed out (JSON all the same, exit 1) otherwise.
describe.runIf(process.platform !== 'win32')('authStatus', () => {
  let dir: string
  let claude: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-auth-'))
    claude = path.join(dir, 'claude')
    writeFileSync(
      claude,
      [
        '#!/bin/bash',
        '[ "$1 $2" = "auth status" ] || exit 2',
        'if [ -e "$CLAUDE_CONFIG_DIR/in" ]; then echo \'{"loggedIn": true, "email": "work@example.com"}\'; exit 0; fi',
        'echo \'{"loggedIn": false, "authMethod": "none"}\'',
        'exit 1',
        '',
      ].join('\n'),
    )
    chmodSync(claude, 0o755)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads the account the environment picks, whatever the exit code', async () => {
    mkdirSync(path.join(dir, 'work'))
    expect(await authStatus(claude, { CLAUDE_CONFIG_DIR: path.join(dir, 'work') })).toEqual({ loggedIn: false })
    writeFileSync(path.join(dir, 'work', 'in'), '')
    expect(await authStatus(claude, { CLAUDE_CONFIG_DIR: path.join(dir, 'work') })).toEqual({ loggedIn: true, email: 'work@example.com' })
  })

  it('says it could not ask when there is no answer', async () => {
    const account = await authStatus(path.join(dir, 'missing'), {})
    expect(account.loggedIn).toBe(false)
    expect(account.error).toBeTruthy()
  })
})
