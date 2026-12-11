// How the composer's status row names a session's settings (`SessionSettings` in transcript.ts):
// its permission mode in the words Claude Code's own footer uses, so the row reads as the
// terminal does. Pure, for the renderer and the tests.

/** Each mode's words, by the mode's own name (Claude Code's, then Codex's collaboration modes). */
const MODE_NAMES: Record<string, string> = {
  default: 'default mode',
  manual: 'manual mode',
  acceptEdits: 'accept edits',
  plan: 'plan mode',
  auto: 'auto mode',
  bypassPermissions: 'bypass permissions',
  dontAsk: "don't ask",
}

/** A permission mode as the row says it: `acceptEdits` is `accept edits`; an unknown one in words. */
export function modeName(mode: string): string {
  return MODE_NAMES[mode] ?? mode.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
}
