// Which of a session's `--add-dir` folders Claude Code would ask about before it starts. Claude Code
// asks of any folder it is handed that isn't workspace-trusted: a folder can run code of its own
// (its `.claude/` skills, hooks and agents, its git config), and its answer to that question holds
// for one session only. Trust that lasts is kept per folder in the account's `.claude.json`
// (`projects[<folder>].hasTrustDialogAccepted`), set when `claude` is started in the folder and its
// own trust question is accepted, and a folder inside a trusted one is trusted too.
//
// This only reads that file, and never writes it: trusting a folder is Claude Code's question for
// the person to answer, in a terminal Corkboard opens there. A file that is missing or doesn't
// parse makes no folder untrusted, so a change to Claude Code's format costs only the warning, and
// the session asks as it would have anyway.

import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type AgentDefinition, CLAUDE_CODE } from '@shared/agents'
import { CONFIG_VAR } from './accounts'

/**
 * The `.claude.json` of the account an environment picks (`accountEnv`, `resumeEnv`): inside the
 * config folder it names, else the personal account's. `CORKBOARD_CLAUDE_JSON` stands in for the
 * personal one in the tests, so they never read the real file.
 */
export function claudeJsonPath(account: Record<string, string>, env: NodeJS.ProcessEnv = process.env): string {
  const dir = account[CONFIG_VAR]
  if (dir) return path.join(dir, '.claude.json')
  if (env.CORKBOARD_CLAUDE_JSON) return env.CORKBOARD_CLAUDE_JSON
  return path.join(env[CONFIG_VAR] || os.homedir(), '.claude.json')
}

/**
 * The folders of `dirs` that a config (a parsed `.claude.json`) doesn't trust, or none when it
 * isn't the shape this expects. Claude Code keys its projects by absolute path, with forward
 * slashes on Windows, and a folder inherits the trust of any folder above it.
 */
export function untrustedIn(config: unknown, dirs: string[]): string[] {
  if (!config || typeof config !== 'object') return []
  const projects = (config as { projects?: unknown }).projects
  if (!projects || typeof projects !== 'object') return []
  const entries = projects as Record<string, { hasTrustDialogAccepted?: unknown } | undefined>
  const trusted = (key: string) => entries[key]?.hasTrustDialogAccepted === true
  return [...new Set(dirs)].filter(dir => {
    let current = path.resolve(dir)
    for (;;) {
      if (trusted(current) || trusted(current.replace(/\\/g, '/'))) return false
      const parent = path.dirname(current)
      if (parent === current) return true
      current = parent
    }
  })
}

/**
 * The folders of `dirs` the account `account` picks doesn't trust yet; none when its file can't be
 * read, or for an agent the app doesn't check (its definition has no `trust`): that one asks on its own.
 */
export function untrustedDirs(
  dirs: string[],
  account: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
  agent: AgentDefinition = CLAUDE_CODE,
): string[] {
  if (!dirs.length || !agent.trust) return []
  let config: unknown
  try {
    config = JSON.parse(readFileSync(claudeJsonPath(account, env), 'utf8'))
  } catch {
    return []
  }
  return untrustedIn(config, dirs)
}

/**
 * Where to answer the trust question for a folder: the repo it is inside of, among `repos`, when
 * there is one, so trusting the board repo once covers every board a session may be handed (a
 * session gets one board's folder); the folder itself otherwise.
 */
export function trustTarget(dir: string, repos: string[]): string {
  const inside = repos.find(repo => {
    const rel = path.relative(repo, dir)
    return !rel.startsWith('..') && !path.isAbsolute(rel)
  })
  return inside ?? dir
}
