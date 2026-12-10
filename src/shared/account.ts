// Who a Claude config folder is signed in as, read from `claude auth status`, and what in the app's
// environment would outrank every folder's login. Pure, so the window and the tests can use it; the
// main process runs the command (src/main/accounts.ts).

import type { ClaudeAccount } from './types'

/**
 * Variables that sign Claude Code in by themselves, ahead of a config folder's login: with one in
 * the app's environment, personal and work projects alike run under it.
 */
export const OVERRIDE_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] as const

/** The override variables an environment sets (to anything but an empty string). */
export function overrides(env: Record<string, string | undefined>): string[] {
  return OVERRIDE_VARS.filter(name => !!env[name])
}

/**
 * How a refused tackle's error starts when the work account's folder isn't signed in, which the
 * window recognises to offer the sign-in (an error crosses IPC as its message alone).
 */
export const NOT_SIGNED_IN = 'The work Claude account is not signed in'

/**
 * The account `claude auth status` printed (JSON, whatever its exit code: signed out, it exits 1),
 * or undefined when the output holds no such object.
 */
export function parseAuthStatus(stdout: string): ClaudeAccount | undefined {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start < 0 || end < start) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(stdout.slice(start, end + 1))
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object' || typeof (raw as { loggedIn?: unknown }).loggedIn !== 'boolean') return undefined
  const r = raw as Record<string, unknown>
  const text = (key: string) => (typeof r[key] === 'string' && r[key] ? { [key]: r[key] as string } : {})
  return { loggedIn: r.loggedIn as boolean, ...text('email'), ...text('orgName'), ...text('subscriptionType') }
}

/** One line naming an account, as the settings show it. */
export function describeAccount(account: ClaudeAccount): string {
  if (account.error) return `Couldn't ask Claude Code: ${account.error}`
  if (!account.loggedIn) return 'Not signed in'
  const who = account.email ?? 'Signed in'
  const plan = account.subscriptionType ? ` (${account.subscriptionType})` : ''
  // A personal plan's organisation is named after its email: nothing to add.
  const org = account.orgName && !(account.email && account.orgName.includes(account.email)) ? `, ${account.orgName}` : ''
  return `${who}${plan}${org}`
}
