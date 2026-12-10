// Which Claude account a project's sessions run under. Claude Code has no account switcher: an
// account is a config folder (its login, settings, plugins, CLAUDE.md and transcripts), chosen with
// `CLAUDE_CONFIG_DIR`. The personal account is whatever the app's own environment gives (unset:
// `~/.claude`), so nothing changes for anyone who never sets a work folder. A work-mode project
// gets the work folder, this machine's setting (`AppConfig.workClaudeDir`), never the board repo's:
// paths and logins are per machine, and the repo is shared.
//
// A session id is only known inside the folder it was started in, so a resume looks for the
// transcript and uses the folder that holds it: a session started before the setting changed, or
// before the project's work mode did, still opens.

import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseAuthStatus } from '@shared/account'
import { type AgentDefinition, CLAUDE_CODE } from '@shared/agents'
import type { ClaudeAccount } from '@shared/types'
import { shellRun } from './shell'

/** The environment variable Claude Code reads its config folder from (its definition's `account`). */
export const CONFIG_VAR = CLAUDE_CODE.account!.configVar

/** The personal account's folder: the one a `claude` started with no variable of ours uses. */
export function personalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[CONFIG_VAR] || path.join(os.homedir(), '.claude')
}

/**
 * What a project's `claude` gets on top of the app's environment: the work folder for a work
 * project when one is set, else nothing (the personal account, as before). The work folder is a
 * Claude Code one: an agent without its `account` runs under its one login whatever the project.
 */
export function accountEnv(work: boolean, workDir?: string, agent: AgentDefinition = CLAUDE_CODE): Record<string, string> {
  const dir = workDir?.trim()
  return work && dir && agent.account?.configVar === CONFIG_VAR ? { [CONFIG_VAR]: dir } : {}
}

/** Whether a config folder holds the transcript of a session (under any project folder). */
export function hasTranscript(configDir: string, sessionId: string): boolean {
  const projects = path.join(configDir, 'projects')
  let folders: string[]
  try {
    folders = readdirSync(projects)
  } catch {
    return false
  }
  return folders.some(f => existsSync(path.join(projects, f, `${sessionId}.jsonl`)))
}

/**
 * The environment a resumed session gets: that of the folder holding its transcript, the one the
 * rule picks first and the other account's next; the rule's own when neither has it (a session
 * that never got to write one).
 */
export function resumeEnv(
  work: boolean,
  workDir: string | undefined,
  sessionId: string,
  agent: AgentDefinition = CLAUDE_CODE,
): Record<string, string> {
  const rule = accountEnv(work, workDir, agent)
  if (agent.account?.configVar !== CONFIG_VAR) return rule
  const dir = workDir?.trim()
  if (!dir) return rule
  const personal = personalConfigDir()
  const order: [string, Record<string, string>][] = rule[CONFIG_VAR]
    ? [[dir, rule], [personal, {}]]
    : [[personal, {}], [dir, { [CONFIG_VAR]: dir }]]
  return order.find(([folder]) => hasTranscript(folder, sessionId))?.[1] ?? rule
}

/**
 * Who the account an environment picks is signed in as: `claude auth status` (`claude` is the
 * executable, `CORKBOARD_CLAUDE_BIN`'s stand-in in the tests), through the terminals' shell so an
 * nvm `claude` is found. An answer that couldn't be had comes back with `error`.
 */
export function authStatus(claude: string, extra: Record<string, string>): Promise<ClaudeAccount> {
  const { file, args, env } = shellRun([claude, 'auth', 'status', '--json'], extra)
  return new Promise(resolve => {
    const child = execFile(file, args, { env, timeout: 20_000, windowsHide: true }, (error, stdout, stderr) => {
      // Signed out, it prints the same JSON and exits 1: the output decides, not the exit code.
      const account = parseAuthStatus(stdout)
      if (account) return resolve(account)
      resolve({ loggedIn: false, error: (stderr.trim().split('\n').at(-1) ?? '') || error?.message || 'no answer' })
    })
    child.stdin?.end()
  })
}
