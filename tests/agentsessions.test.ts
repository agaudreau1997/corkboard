import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Card } from '@shared/types'
import { BoardStore } from '../src/main/store'
import { resume, stopSessionWatches, tackle } from '../src/main/tackle'

// Sessions of agents other than Claude Code, as tackle.ts starts them: each agent's argv, the
// features it lacks turned off, and the id of an agent that takes none up front found once it starts.

let root: string
let home: string
const saved = { ...process.env }
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'corkboard-agents-'))
  home = mkdtempSync(path.join(os.tmpdir(), 'corkboard-agent-home-'))
  process.env.CORKBOARD_AGY_HOME = home
  process.env.CODEX_HOME = home
  process.env.CORKBOARD_SESSION_POLL_MS = '20'
  delete process.env.CORKBOARD_AGY_BIN
  delete process.env.CORKBOARD_CODEX_BIN
})
afterEach(() => {
  stopSessionWatches()
  process.env = { ...saved }
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

function fakePtys() {
  const runs: { command: string[]; env?: Record<string, string>; agent?: string; sessionId?: string; kind?: string }[] = []
  /** The ids found once a session started, by the tab that runs it. */
  const identified: Record<string, string> = {}
  return {
    runs,
    identified,
    ptys: {
      create: (opts: { command?: string[]; env?: Record<string, string>; title: string; cwd: string; agent?: string; sessionId?: string; kind?: string }) => {
        runs.push({ command: opts.command ?? [], env: opts.env, agent: opts.agent, sessionId: opts.sessionId, kind: opts.kind })
        return { id: String(runs.length), title: opts.title, cwd: opts.cwd }
      },
      identify: (id: string, sessionId: string) => (identified[id] = sessionId),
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
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys, 'game:x', '/profile/mcp.json', '/mod', '/work-claude')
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
    await fresh({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys)
    expect(runs[0].command[0]).toBe('/t/fake-agy')
  })

  it('finds the conversation agy writes as it starts, and resumes it with --conversation', async () => {
    const conversations = path.join(home, 'conversations')
    mkdirSync(conversations, { recursive: true })
    const old = '0bfdcffa-abe4-49d1-9526-844283fbd41a'
    writeFileSync(path.join(conversations, `${old}.db`), '')
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys)
    const id = '14bf8453-a943-4604-beb8-fb5bfda03cbe'
    writeFileSync(path.join(conversations, `${id}.db`), '')
    const found = await until(() => sessionsOf(store, p)[0].id)
    expect(found).toBe(id)
    await resume(store, ptys, p, sessionsOf(store, p)[0])
    const again = runs.at(-1)!
    expect(again.command).toEqual(['agy', '--add-dir', path.join(root, p), '--conversation', id])
    expect(again.agent).toBe('agy')
  })

  it("refuses Claude Code's cloud", async () => {
    const { store, p } = await boardWithCard()
    const { ptys } = fakePtys()
    await expect(tackle({ boardPath: p, cardIds: ['G-1'], mode: 'cloud', agent: 'agy' }, store, ptys)).rejects.toThrow(/Antigravity has no/)
  })

  it('keeps a work project\'s card ids out of the code repo, naming the Jira key', async () => {
    const { store, p } = await boardWithCard(true)
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'agy' }, store, ptys)
    const prompt = runs[0].command.at(-1)!
    expect(prompt.startsWith('Tackle SPDI-7 from the task board')).toBe(true)
    expect(prompt).toContain('Name the Jira key SPDI-7 in every commit message')
    expect(prompt).not.toContain('Card: G-1')
  })
})

describe('a Codex session', () => {
  const server = { file: '/profile/mcp.json', url: 'http://127.0.0.1:47823/mcp', token: 'f00d'.repeat(16) }

  it('starts codex with each folder, the server as -c overrides, and the prompt last', async () => {
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'codex' }, store, ptys, 'game:x', server, '/mod')
    const { command, env, agent } = runs[0]
    expect(command.slice(0, 5)).toEqual(['codex', '--sandbox', 'workspace-write', '--add-dir', path.join(root, p)])
    expect(command).toContain('mcp_servers.corkboard.url="http://127.0.0.1:47823/mcp"')
    expect(command).toContain('mcp_servers.corkboard.bearer_token_env_var="CORKBOARD_MCP_TOKEN"')
    // The token reaches the session through its environment, never its argv.
    expect(command.join(' ')).not.toContain(server.token)
    expect(env?.CORKBOARD_MCP_TOKEN).toBe(server.token)
    expect(command.at(-1)).toMatch(/^Tackle card G-1 from the task board/)
    expect(command.at(-1)).toContain('corkboard tools')
    // Its id is found later, so the prompt names none for adopt_card.
    expect(command.at(-1)).not.toContain("This session's id")
    for (const flag of ['--mcp-config', '--plugin-dir', '-n', '--session-id', '-w']) expect(command).not.toContain(flag)
    expect(env?.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS).toBeUndefined()
    expect(agent).toBe('codex')
    expect(sessionsOf(store, p)[0]).toMatchObject({ kind: 'local', agent: 'codex' })
  })

  it('finds the rollout codex writes in its folder, and resumes it with codex resume', async () => {
    const { store, p } = await boardWithCard()
    const { ptys, runs, identified } = fakePtys()
    const now = new Date()
    const day = path.join(home, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'))
    mkdirSync(day, { recursive: true })
    const rollout = (id: string, cwd: string) =>
      writeFileSync(
        path.join(day, `rollout-2026-12-10T18-33-59-${id}.jsonl`),
        `${JSON.stringify({ type: 'session_meta', payload: { id, cwd, base_instructions: { text: 'x'.repeat(40_000) } } })}\n`,
      )
    rollout('01a2624e-7724-7c43-a779-283e3b7a608a', root)
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'codex' }, store, ptys, undefined, server)
    // Another folder's session, started meanwhile, isn't this one.
    rollout('11111111-2222-4333-8444-555555555555', path.join(root, 'elsewhere'))
    const id = '01b3735f-8835-4d54-b88a-394ff6b7c19b'
    rollout(id, root)
    expect(await until(() => sessionsOf(store, p)[0].id)).toBe(id)
    // Its tab learns it too, which started with none: its conversation is read by it.
    expect(runs[0].sessionId).toBeUndefined()
    expect(identified).toEqual({ '1': id })
    await resume(store, ptys, p, sessionsOf(store, p)[0], undefined, server)
    const again = runs.at(-1)!
    expect(again.command.slice(0, 6)).toEqual(['codex', 'resume', '--sandbox', 'workspace-write', '--add-dir', path.join(root, p)])
    expect(again.command.at(-1)).toBe(id)
    expect(again.command).toContain('mcp_servers.corkboard.url="http://127.0.0.1:47823/mcp"')
    expect(again.env?.CORKBOARD_MCP_TOKEN).toBe(server.token)
  })

  it('keeps a work project\'s card ids out of the code repo, naming the Jira key', async () => {
    const { store, p } = await boardWithCard(true)
    const { ptys, runs } = fakePtys()
    await tackle({ boardPath: p, cardIds: ['G-1'], mode: 'local', agent: 'codex' }, store, ptys, undefined, server)
    const prompt = runs[0].command.at(-1)!
    expect(prompt.startsWith('Tackle SPDI-7 from the task board')).toBe(true)
    expect(prompt).toContain('Name the Jira key SPDI-7 in every commit message')
    expect(prompt).not.toContain('Card: G-1')
  })
})

describe('a session an older build opened in Claude desktop', () => {
  it('resumes in a terminal by the Claude Code id it found, and says when it found none', async () => {
    const { store, p } = await boardWithCard()
    const { ptys, runs } = fakePtys()
    const id = '0b6f6a3e-5b0e-4a7e-9c1d-2f3e4a5b6c7d'
    const ref = { kind: 'desktop' as const, id, desktopId: 'local_abc', started: '2026-11-01T10:00:00.000Z', cwd: root, cards: ['G-1'] }
    await resume(store, ptys, p, ref)
    const run = runs.at(-1)!
    expect(run.kind).toBe('local')
    expect(run.sessionId).toBe(id)
    expect(run.command).toContain('--resume')
    expect(run.command).toContain(id)
    expect(run.command).toContain(path.join(root, p))
    await expect(resume(store, ptys, p, { ...ref, id: undefined })).rejects.toThrow('never told this card its session id')
  })
})
