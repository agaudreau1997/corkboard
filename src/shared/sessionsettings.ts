// How the composer's status row names a session's settings (`SessionSettings` in transcript.ts):
// its permission mode in the words Claude Code's own footer uses, so the row reads as the
// terminal does, and its model as people name it, with the thinking effort. Pure, for the renderer
// and the tests.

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

const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/**
 * A model's id as people name it: `claude-opus-5-5` is `Opus 5.5`, `claude-sonnet-4-5-20250929`
 * `Sonnet 4.5`, the older `claude-3-5-haiku-20241022` `Haiku 3.5`, `gpt-6-luna` `GPT-6-Luna` (as
 * Codex shows it). A provider's prefix (`us.anthropic.`), a version suffix (`-v1:0`, `@20250929`)
 * and a context window (`[1m]`) are left out. An id of another shape is shown as it is.
 */
export function modelName(id: string): string {
  const bare = id
    .trim()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/^.*?(?=claude-)/, '')
    .replace(/(?:-v\d+(?::\d+)?|@\d+)$/, '')
    .replace(/-\d{8}$/, '')
  const latest = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(bare)
  if (latest) return `${title(latest[1])} ${latest[2]}${latest[3] ? '.' + latest[3] : ''}`
  const older = /^claude-(\d+)(?:-(\d))?-([a-z]+)$/.exec(bare)
  if (older) return `${title(older[3])} ${older[1]}${older[2] ? '.' + older[2] : ''}`
  if (/^gpt-/i.test(bare)) return bare.split('-').map((w, i) => (i ? title(w) : w.toUpperCase())).join('-')
  return id
}

/** The row's words for the model and its effort: `Opus 5.5 · high effort`; empty when neither is known. */
export function modelLine(settings: { model?: string; effort?: string } | undefined): string {
  const parts = [settings?.model ? modelName(settings.model) : '', settings?.effort ? `${settings.effort} effort` : '']
  return parts.filter(Boolean).join(' · ')
}
