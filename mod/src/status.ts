// What the mod tells the app its session is doing, for the session's terminal tab: the
// `report_status` tool on the app's MCP server. The app reads a tab's status from the title
// Claude Code sets, which says working or not and nothing finer; the hooks know exactly when a
// turn starts and ends, when a tool call waits for the person to allow it, and when an API error
// killed the turn. Everything here is pure: the hooks make the call with what it builds.

/** The tool, on the app's server (`BOARD_SERVER`). */
export const REPORT_TOOL = 'report_status'

/** What a report says; `ended` hands the tab back to its titles. Kept equal to `REPORTED` in `src/main/termstatus.ts`. */
export const REPORTED = ['working', 'waiting', 'permission', 'error', 'ended'] as const
export type Reported = (typeof REPORTED)[number]

/**
 * What a turn's start or end says of the session, or undefined for a subagent's turn: those run
 * inside the main loop's, which alone decides the tab.
 */
export function turnStatus(phase: 'start' | 'complete', e: { reason?: unknown; agentId?: unknown }): Reported | undefined {
  if (e.agentId !== undefined) return undefined
  if (phase === 'start') return 'working'
  return e.reason === 'error' ? 'error' : 'waiting'
}

/**
 * Whether a `tool.check` verdict puts a real call to the person: then a dialog waits for them
 * until the call's `tool.call` resolves. A query (no `tool_use_id`) opens nothing, and an ask
 * nobody can answer is the mode's to settle.
 */
export function asksPerson(e: { tool_use_id?: unknown; approver?: unknown }, verdict: unknown): boolean {
  if (typeof e.tool_use_id !== 'string' || e.approver !== 'person') return false
  return !!verdict && typeof verdict === 'object' && (verdict as { decision?: unknown }).decision === 'ask'
}

/**
 * The tool's arguments, or undefined when there is nothing to tell: no status, the one last told
 * (`told`), or a session with no id, whose tab the app cannot find.
 */
export function reportArgs(
  session: string,
  status: Reported | undefined,
  told?: Reported,
): { session: string; status: Reported } | undefined {
  return session && status && status !== told ? { session, status } : undefined
}
