import { describe, expect, it } from 'vitest'
import { agentBin, agentCapabilities, agyDirs, agentOf, AGENTS, ANTIGRAVITY, chosenAgent, CLAUDE_CODE, CODEX, instructionsFiles } from '../src/shared/agents'
import { statusFromTitle } from '../src/main/termstatus'

describe('agent definitions', () => {
  it('reads a session recorded without an agent, or with one this build lacks, as Claude Code', () => {
    expect(agentOf(undefined)).toBe(CLAUDE_CODE)
    expect(agentOf('someday')).toBe(CLAUDE_CODE)
  })

  it('runs the test seam when it is set, the program otherwise', () => {
    expect(agentBin(CLAUDE_CODE, {})).toBe('claude')
    expect(agentBin(CLAUDE_CODE, { CORKBOARD_CLAUDE_BIN: '/t/fake' })).toBe('/t/fake')
  })

  it('gives every agent its own program and seam', () => {
    expect(new Set(AGENTS.map(a => a.id)).size).toBe(AGENTS.length)
    expect(new Set(AGENTS.map(a => a.binVar)).size).toBe(AGENTS.length)
  })

  it('starts Claude Code with the prompt last, after the lists', () => {
    const argv = CLAUDE_CODE.start({
      bin: 'claude',
      boardDir: '/b',
      dirs: ['/r'],
      name: 'X-1 a',
      sessionId: 'id',
      mcp: { file: '/m.json', url: 'http://127.0.0.1:1/mcp', token: 'secret' },
      prompt: 'Tackle',
    })
    expect(argv).toEqual(['claude', '--add-dir', '/b', '/r', '--mcp-config', '/m.json', '-n', 'X-1 a', '--session-id', 'id', 'Tackle'])
    expect(argv.join(' ')).not.toContain('secret')
  })
})

describe('the agent a session runs', () => {
  it("is the menu's choice, else the project's, else the app's default, else Claude Code", () => {
    expect(chosenAgent(undefined, 'p')).toBe(CLAUDE_CODE)
    expect(chosenAgent({}, 'p')).toBe(CLAUDE_CODE)
    for (const other of AGENTS) {
      expect(chosenAgent({ defaultAgent: other.id }, 'p')).toBe(other)
      expect(chosenAgent({ defaultAgent: 'claude', projectAgents: { p: other.id } }, 'p')).toBe(other)
      expect(chosenAgent({ projectAgents: { q: other.id } }, 'p')).toBe(CLAUDE_CODE)
      expect(chosenAgent({ defaultAgent: other.id, projectAgents: { p: 'claude' } }, 'p', other.id)).toBe(other)
    }
  })
})

describe("an agent's terminal titles", () => {
  it("reads Codex's spinner as working, its plain title as waiting, and none as gone", () => {
    expect(statusFromTitle('⠋ corkboard', CODEX)).toBe('working')
    expect(statusFromTitle('⠸ Reply with ok | corkboard', CODEX)).toBe('working')
    expect(statusFromTitle('Reply with ok | corkboard', CODEX)).toBe('waiting')
    expect(statusFromTitle('', CODEX)).toBe('shell')
  })

  it("leaves an agent that sets no title at the tab's generic status", () => {
    expect(statusFromTitle('◐ Fix the tabs', ANTIGRAVITY)).toBe('shell')
  })

  it("reads a tab started for no agent (a shell) as Claude Code's", () => {
    expect(statusFromTitle('◐ Fix the tabs')).toBe('working')
    expect(statusFromTitle('⠋ corkboard')).toBe('shell')
  })
})

describe("the folders an agent is handed", () => {
  it('hands agy only folders that sort after the one it starts in, which would take its place', () => {
    // agy makes the first of its workspaces by path its primary one and its working directory.
    expect(agyDirs('/p/corkboard', ['/p/Cork-board/cork', '/p/corkboard/docs', '/p/deus-board'])).toEqual(['/p/corkboard/docs', '/p/deus-board'])
    const argv = ANTIGRAVITY.start({ bin: 'agy', cwd: '/p/godot-shooter', boardDir: '/p/deus-board/robot-shooter', name: 'x', prompt: 'Tackle' })
    expect(argv).toEqual(['agy', '-i', 'Tackle'])
    const resumed = ANTIGRAVITY.resume!({ bin: 'agy', cwd: '/p/a-game', sessionId: 'id', dirs: ['/p/boards/game'] })
    expect(resumed).toEqual(['agy', '--add-dir', '/p/boards/game', '--conversation', 'id'])
  })

  it("gives codex the sandbox its --add-dir needs in a folder it doesn't trust yet", () => {
    const argv = CODEX.start({ bin: 'codex', cwd: '/p/game', boardDir: '/p/boards/game', name: 'x', prompt: 'Tackle' })
    expect(argv).toEqual(['codex', '--sandbox', 'workspace-write', '--add-dir', '/p/boards/game', 'Tackle'])
    const resumed = CODEX.resume!({ bin: 'codex', sessionId: 'id', dirs: ['/p/boards/game'] })
    expect(resumed).toEqual(['codex', 'resume', '--sandbox', 'workspace-write', '--add-dir', '/p/boards/game', 'id'])
    expect(CODEX.resume!({ bin: 'codex', sessionId: 'id' })).toEqual(['codex', 'resume', 'id'])
  })
})

describe('agent capabilities', () => {
  const on = (agent: typeof CLAUDE_CODE) => agentCapabilities(agent).filter(c => c.on).map(c => c.key)

  it('reads every feature Claude Code fills in as on', () => {
    expect(agentCapabilities(CLAUDE_CODE).every(c => c.on)).toBe(true)
    expect(agentCapabilities(CLAUDE_CODE).find(c => c.key === 'status')?.label).toBe('Status from the companion mod')
  })

  it("turns off what an agent's definition leaves out", () => {
    expect(on(ANTIGRAVITY)).toEqual(['resume', 'headless'])
    expect(on(CODEX)).toEqual(['resume', 'status', 'mcp', 'headless', 'transcript'])
    expect(agentCapabilities(CODEX).find(c => c.key === 'status')?.label).toBe('Status from its terminal title')
    expect(agentCapabilities(ANTIGRAVITY).find(c => c.key === 'cloud')).toEqual({ key: 'cloud', label: 'No cloud sessions', on: false })
    expect(agentCapabilities(ANTIGRAVITY).find(c => c.key === 'transcript')).toEqual({ key: 'transcript', label: 'No rich view', on: false })
  })

  it('names each instructions file once, in the order of the agents', () => {
    expect(instructionsFiles(AGENTS)).toEqual(['CLAUDE.md', 'AGENTS.md'])
    expect(instructionsFiles([CODEX])).toEqual(['AGENTS.md'])
  })

  it('offers an update only for an agent that says how', () => {
    expect(CLAUDE_CODE.update).toEqual(['update'])
    expect(ANTIGRAVITY.update).toBeUndefined()
  })
})
