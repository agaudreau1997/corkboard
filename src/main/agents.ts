// Which agent CLIs this machine has, and which one a session runs. An agent is a program installed
// here, so what is found is this machine's alone: each definition's program (or its test seam's
// stand-in) is asked for its version through the terminals' shell, as a session would start it, so
// an nvm or `~/.local/bin` install is found the same way.
//
// The agent a session runs is the one asked for (a menu's choice), else the project's own on this
// machine, else the app's default, else Claude Code (`chosenAgent` in src/shared/agents.ts).

import { execFile } from 'node:child_process'
import { AGENTS, type AgentDefinition, agentBin } from '@shared/agents'
import type { AgentInfo } from '@shared/types'
import { shellRun } from './shell'

let found: Promise<AgentInfo[]> | undefined

/** The agents and whether each is installed here; asked once, again with `fresh`. */
export function installedAgents(fresh = false): Promise<AgentInfo[]> {
  if (!found || fresh) found = Promise.all(AGENTS.map(probe))
  return found
}

/** `<program> --version`: answered, it is installed. */
function probe(agent: AgentDefinition): Promise<AgentInfo> {
  const { file, args, env } = shellRun([agentBin(agent, process.env), '--version'])
  return new Promise(resolve => {
    const child = execFile(file, args, { env, timeout: 20_000, windowsHide: true }, (error, stdout) => {
      const version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1]
      const base = { id: agent.id, name: agent.name }
      resolve(error ? { ...base, installed: false } : { ...base, installed: true, ...(version ? { version } : {}) })
    })
    child.stdin?.end()
  })
}
