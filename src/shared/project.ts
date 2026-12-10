// A project's settings: `project.json` at the root of its board repo, so every machine that opens
// the project agrees on them. The `work` flag: the project's code repos are shared with teammates
// and clients, Jira tracks the work, and a card id of the board means nothing there, so sessions
// keep every card id out of the code repo and name the card's Jira key instead. The file is the
// project's, not a board's: a new board of a work project is work from its first tackle, where a
// flag in board.json would have started it personal and let an id through. The project's `icon`,
// a small image kept as a data URI, so it travels with the repo like the colours do. And its main
// `board`, the one a click on the project opens: named here so every machine opens the same one.
// And, in work mode, its `ticketUrl`: where the project's Jira issues live, so a card's key opens
// its issue.

import type { ProjectSettings, ProjectSettingsPatch } from './types'

export const PROJECT_FILE = 'project.json'

/** The keys this app knows, in the order it writes them. */
const KNOWN = ['work', 'board', 'icon', 'ticketUrl'] as const

/** Whether a value is an image the window can show as it is: a base64 `data:image/...` URI. */
export function isIcon(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(value)
}

/** A `project.json`'s text as settings: unknown keys are left out; broken JSON is undefined. */
export function parseProjectSettings(text: string): ProjectSettings | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObject(raw)) return undefined
  return cleanSettings(raw)
}

/** The settings with only what is set and valid: no `work: false`, no icon that isn't an image. */
function cleanSettings(raw: Record<string, unknown>): ProjectSettings {
  return {
    ...(raw.work === true ? { work: true } : {}),
    ...(isTopFolder(raw.board) ? { board: raw.board } : {}),
    ...(isIcon(raw.icon) ? { icon: raw.icon } : {}),
    ...(isTicketUrl(raw.ticketUrl) ? { ticketUrl: raw.ticketUrl.trim() } : {}),
  }
}

/** Whether a value can be a ticket URL template: a web address, nothing a click could run. */
export function isTicketUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value.trim())
}

/**
 * The web page of a card's Jira issue, from the project's ticket URL: `<ticket>` replaced by the
 * key, or the key added at the end when the template has no placeholder (a pasted `…/browse/`).
 * Undefined outside work mode, without a URL, or for a `jira:` that isn't a key (`N/A`, `NONE`).
 */
export function ticketLink(project: { work?: boolean; ticketUrl?: string } | undefined, jira: string | undefined): string | undefined {
  if (!project?.work || !isTicketUrl(project.ticketUrl)) return undefined
  const key = normalizeKey(jira)
  if (!key || !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return undefined
  const template = project.ticketUrl.trim()
  const encoded = encodeURIComponent(key)
  return template.includes('<ticket>') ? template.split('<ticket>').join(encoded) : `${template}${encoded}`
}

/** A folder name at the repo's root: a main board is one of the project's top-level boards. */
function isTopFolder(value: unknown): value is string {
  return typeof value === 'string' && /^[^/\\]+$/.test(value) && value !== '.' && value !== '..'
}

/**
 * The project's main board among its top-level boards (in the side panel's order, by title): the
 * one `project.json` names while it exists, else the only one, else the first. An archived board
 * is passed over (one archived by hand while it was the main one included), unless every board is.
 */
export function mainBoardOf(settings: ProjectSettings, topLevel: { path: string; archived?: boolean }[]): string | undefined {
  const live = topLevel.filter(b => !b.archived)
  return (live.find(b => b.path === settings.board) ?? live[0] ?? topLevel[0])?.path
}

/**
 * The boards listed under a project, as one sibling list: its main board's child boards, then its
 * other top-level boards, each with its own children under it. The project's row is the main board.
 */
export function sideBoards<T extends { path: string; children: T[] }>(topLevel: T[], main: string | undefined): T[] {
  const mainBoard = topLevel.find(b => b.path === main)
  return [...(mainBoard?.children ?? []), ...topLevel.filter(b => b !== mainBoard)]
}

/** The settings with a patch applied: a key given replaces it, `null` clears it. */
export function patchSettings(settings: ProjectSettings, patch: ProjectSettingsPatch): ProjectSettings {
  const next: Record<string, unknown> = { ...settings }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (value === null) delete next[key]
    else next[key] = value
  }
  return cleanSettings(next)
}

/**
 * The text of `project.json` for the settings, or null when there is nothing to write (the file
 * goes). Keys this app does not know are kept from the file's `previous` text, as a card keeps its
 * unknown front matter: a newer build's setting survives a toggle on an older one.
 */
export function projectSettingsText(settings: ProjectSettings, previous?: string): string | null {
  let rest: Record<string, unknown> = {}
  try {
    const parsed: unknown = previous ? JSON.parse(previous) : {}
    if (isObject(parsed)) rest = parsed
  } catch {
    /* a broken file is replaced whole */
  }
  const kept = Object.fromEntries(Object.entries(rest).filter(([key]) => !(KNOWN as readonly string[]).includes(key)))
  const out = { ...cleanSettings(settings), ...kept }
  return Object.keys(out).length ? `${JSON.stringify(out, null, 2)}\n` : null
}

/** Settings from both sides of a sync conflict: this machine's flags, every key either side has. */
export function mergeProjectSettings(remote: string, local: string): string | undefined {
  try {
    const r: unknown = JSON.parse(remote)
    const l: unknown = JSON.parse(local)
    if (!isObject(r) || !isObject(l)) return undefined
    return `${JSON.stringify({ ...r, ...l }, null, 2)}\n`
  } catch {
    return undefined
  }
}

/**
 * Whether a commit message names a Jira key: the key between non-alphanumerics, so ABC-12 is not
 * found in ABC-123 or in XABC-12. Case-insensitive, since a key typed by hand may be lower case.
 */
export function namesKey(message: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(message)
}

/** A Jira key as the card keeps it: trimmed and upper case (`spdi-42` is the same issue as `SPDI-42`). */
export function normalizeKey(value: string | undefined): string | undefined {
  const key = value?.trim().toUpperCase()
  return key || undefined
}

/** The Jira project of a key: `OGC` for `OGC-620`. */
export function jiraPrefix(key: string | undefined): string | undefined {
  return normalizeKey(key)?.match(/^(.+)-\d+$/)?.[1]
}

/** The distinct Jira projects of some keys, in the order they first come. */
export function jiraPrefixes(keys: (string | undefined)[]): string[] {
  return [...new Set(keys.map(jiraPrefix).filter((prefix): prefix is string => !!prefix))]
}

/**
 * The Jira keys among `keys` whose project prefix is the board's card prefix (`OGC-620` on a board
 * of `OGC-…` cards): then a card id and a Jira key look alike, and once the card numbers reach the
 * Jira numbers the same string can be both.
 */
export function sharedPrefixKeys(boardKey: string, keys: (string | undefined)[]): string[] {
  const prefix = boardKey.trim().toUpperCase()
  if (!prefix) return []
  return [...new Set(keys.map(normalizeKey).filter((key): key is string => !!key && jiraPrefix(key) === prefix))]
}

/**
 * A card prefix for a work board that no Jira project of the project uses: the one asked for when
 * it is free, else it with a `B` (for board) added, `OGCB` for `OGC`, then a number, within the
 * eight characters a key may have.
 */
export function freeBoardKey(key: string, jira: string[]): string {
  const taken = new Set(jira.map(prefix => prefix.toUpperCase()))
  const wanted = key.trim().toUpperCase()
  const fitted = (suffix: string) => `${wanted.slice(0, 8 - suffix.length)}${suffix}`
  return ['', 'B', 'B2', 'B3', 'B4'].map(fitted).find(candidate => !taken.has(candidate)) ?? fitted('B')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
