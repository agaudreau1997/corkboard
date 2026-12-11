import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Card } from '@shared/types'
import { BoardStore } from '../src/main/store'
import { resume, stopDesktopWatches, tackle } from '../src/main/tackle'

// Sessions of agents other than Claude Code, as tackle.ts starts them: each agent's argv, the
// features it lacks turned off, and the id of an agent that takes none up front found once it starts.

let root: string
let home: string
const saved = { ...process.env }
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'corkboard-agents-'))
  home = mkdtempSync(path.join(os.tmpdir(), 'corkboard-agent-home-'))
  process.env.CORKBOARD_AGY_HOME = home
  process.env.CORKBOARD_SESSION_POLL_MS = '20'
  delete process.env.CORKBOARD_AGY_BIN
})
afterEach(() => {
  stopDesktopWatches()
  process.env = { ...saved }
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

function fakePtys() {
  const runs: { command: string[]; env?: Record<string, string>; agent?: string; sessionId?: string }[] = []
  return {
    runs,
    ptys: {
      create: (opts: { command?: string[]; env?: Record<string, string>; title: string; cwd: string; agent?: string; sessionId?: string }) => {
        runs.push({ command: opts.command ?? [], env: opts.env, agent: opts.agent, sessionId: opts.sessionId })
        return { id: String(runs.length), title: opts.title, cwd: opts.cwd }
      },
      listen: () => () => {},
    } as never,
  }
}

async function boardWithCard(work = false): Promise<{ store: BoardStore; p: string }> {
  const store = new BoardStore(root)
  await store.init()
  if (work) await store.saveSettings({ ...store.settings, work: true })
  const p = await store.createBoard('', 'Game', 'G')
  await store.createCard(p, { title: 'Turrets', list: 'todo' })
  if (work) await store.updateCard(p, 'G-1', { jira: 'SPDI-7' })
  return { store, p }
}

const until = async <T>(fn: () => T | undefined, ms = 3000): Promise<T | undefined> => {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v || Date.now() > end) return v
    await new Promise(r => setTimeout(r, 20))
  }
}

const sessionsOf = (store: BoardStore, p: string): Card['sessions'] => store.board(p).cards.find(c => c.id === 'G-1')!.sessions

describe('an Antigravity session', () => {
  it('starts agy with each folder, the prompt after -i, and no server, mod, name or id', async () => {
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys, async () => {}, 'game:x', '/profile/mcp.json', '/mod', '/work-claude')
    const { command, env, agent, sessionId } = runs[0]
    expect(command.slice(0, 3)).toEqual(['agy', '--add-dir', path.join(root, p)])
    expect(command.at(-2)).toBe('-i')
    expect(command.at(-1)).toMatch(/^Tackle card G-1 from the task board: Turrets/)
    for (const flag of ['--mcp-config', '--plugin-dir', '-n', '--session-id', '-w']) expect(command).not.toContain(flag)
    // No server: the prompt gives the file rules, and names no session id for tools it hasn't got.
    expect(command.at(-1)).not.toContain('corkboard tools')
    expect(command.at(-1)).toContain('set `list: done` and `updated:`')
    expect(command.at(-1)).not.toContain("This session's id")
    // Claude Code's own: no mod switch, no work account folder.
    expect(env?.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS).toBeUndefined()
    expect(env?.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(agent).toBe('agy')
    expect(sessionId).toBeUndefined()
    const [ref] = sessionsOf(store, p)
    expect(ref).toMatchObject({ kind: 'local', agent: 'agy', cards: ['G-1'] })
    expect(ref.id).toBeUndefined()
  })

  it('runs the test seam in place of agy', async () => {
    process.env.CORKBOARD_AGY_BIN = '/t/fake-agy'
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    const { tackle: fresh } = await import('../src/main/tackle')
    await fresh({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys, async () => {})
    expect(runs[0].command[0]).toBe('/t/fake-agy')
  })

  it('finds the conversation agy writes as it starts, and resumes it with --conversation', async () => {
    const conversations = path.join(home, 'conversations')
    mkdirSync(conversations, { recursive: true })
    const old = '0bfdcffa-abe4-49d1-9526-844283fbd41a'
    writeFileSync(path.join(conversations, `${old}.db`), '')
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys, async () => {})
    const id = '14bf8453-a943-4604-beb8-fb5bfda03cbe'
    writeFileSync(path.join(conversations, `${id}.db`), '')
    const found = await until(() => sessionsOf(store, p)[0].id)
    expect(found).toBe(id)
    await resume(store, ptys, p, sessionsOf(store, p)[0], async () => {})
    const again = runs.at(-1)!
    expect(again.command).toEqual(['agy', '--add-dir', path.join(root, p), '--conversation', id])
    expect(again.agent).toBe('agy')
  })

  it("refuses Claude Code's places: the cloud and the desktop app", async () => {
    const { store, p } = await boardWithCard()
    const { ptys } = fakePtys()
    for (const mode of ['cloud', 'desktop'] as const) {
      await expect(tackle({ boardPath: p, cardIds: ['G-1'], mode, agent: 'agy' }, store, ptys, async () => {})).rejects.toThrow(/Antigravity has no/)
    }
  })

  it('keeps a work project\'s card ids out of the code repo, naming the Jira key', async () => {
    const { store, p } = await boardWithCard(true)
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys, async () => {})
    const prompt = runs[0].command.at(-1)!
    expect(prompt.startsWith('Tackle SPDI-7 from the task board')).toBe(true)
    expect(prompt).toContain('Name the Jira key SPDI-7 in every commit message')
    expect(prompt).not.toContain('Card: G-1')
  })
})
