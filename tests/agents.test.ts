import { describe, expect, it } from 'vitest'
import { agentBin, agentOf, AGENTS, chosenAgent, CLAUDE_CODE } from '../src/shared/agents'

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
