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
 * Whether a `tool.call` is the main loop asking the person a question (AskUserQuestion). Its
 * dialog is drawn while the call runs, and opens no permission request, so without a report of its
 * own the tab says working until the person has answered: no notification, and the app's
 * Conversation view doesn't look for the question.
 */
export function asksQuestion(e: { tool?: unknown; agentId?: unknown }): boolean {
  return e.tool === 'AskUserQuestion' && e.agentId === undefined
}

/**
 * Whether a `tool.check` verdict puts a real call to the mode's decider with a person behind it. A
 * query (no `tool_use_id`) opens nothing, and an ask nobody can answer is the mode's to settle.
 * Such an ask is not yet a dialog: in auto mode the classifier settles most of them unseen, so the
 * call is only noted here, and `classic.PermissionRequest` says when a dialog does open.
 */
export function asksPerson(e: { tool_use_id?: unknown; approver?: unknown }, verdict: unknown): boolean {
  if (typeof e.tool_use_id !== 'string' || e.approver !== 'person') return false
  return !!verdict && typeof verdict === 'object' && (verdict as { decision?: unknown }).decision === 'ask'
}

/**
 * Whether the hooks beneath a `classic.PermissionRequest` answered it (a settings hook's allow or
 * deny), in which case no dialog opens.
 */
export function requestAnswered(answer: unknown): boolean {
  return !!answer && typeof answer === 'object' && (answer as { decision?: unknown }).decision !== undefined
}

/**
 * Whether a `classic.Notification` says a permission dialog is open, waiting for the person. It
 * comes right after the dialog opens, and also for one no `classic.PermissionRequest` announced,
 * or whose request matched no asked call: then it alone tells the tab.
 */
export function notifiesPermission(e: { notification_type?: unknown }): boolean {
  return e.notification_type === 'permission_prompt'
}

/**
 * The asked call a permission dialog opens for. The request names the tool and its input but no
 * call id; it comes right after its call's `tool.check`, so the oldest asked call of that tool that
 * has no dialog yet is the one.
 */
export function dialogFor(asked: ReadonlyMap<string, string>, open: ReadonlySet<string>, tool: unknown): string | undefined {
  for (const [id, name] of asked) if (name === tool && !open.has(id)) return id
  return undefined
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
