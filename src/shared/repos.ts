// A board's code repos, when its cards span several: a game and the engine fork it builds on, a
// backend and a frontend. `board.json` names them in `repos` (each with a name, a path for every
// machine and what it is), the main one first: a session starts there and gets the others with
// `--add-dir`. `codeRepo` stays the main one's path, so an older build still finds it. A card
// names the ones its work touches in `repos:`; a card that names none touches them all.
//
// This machine's own path for a repo is in the app config, beside the board's: the main one's
// under the board key, as before there were several, the others' under `<board key>#<name>`.

import type { BoardMeta, Card, CodeRepo, RepoDef } from './types'

/** A repo's name from its folder: the last part of the path. */
export function repoName(dir: string): string {
  return dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'code'
}

/** The key of this machine's path for a board's repo: the board's own for the main one. */
export function localRepoKey(board: string, name: string, main: boolean): string {
  return main ? board : `${board}#${name}`
}

/** The repos a board.json names itself, when it names them in `repos`: those with a name. */
export function repoDefs(meta: Pick<BoardMeta, 'repos'>): RepoDef[] | undefined {
  const defs = Array.isArray(meta.repos) ? meta.repos.filter(r => r && typeof r.name === 'string' && r.name.trim()) : []
  return defs.length ? defs : undefined
}

/** A repo as the board settings edit it: board.json's fields, and this machine's path for it. */
export type RepoRow = RepoDef & { local?: string }

/**
 * The name a settings row goes by: the one typed, else the last part of its shared path, else of
 * this machine's. A row placed on this machine alone still needs one when there are several, or
 * board.json would name only the others and one of them would become the main repo.
 */
export function rowName(row: RepoRow): string {
  const placed = row.path?.trim() || row.local?.trim()
  return row.name.trim() || (placed ? repoName(placed) : '')
}

/**
 * The board.json keys for the repos a board's settings hold, main first: one repo with nothing
 * but a path is the plain `codeRepo` older builds know (or nothing at all, when its only path is
 * this machine's); more, or one with a name or a word on what it is, are `repos`, with `codeRepo`
 * the main one's path beside them.
 */
export function repoMeta(rows: RepoRow[]): Pick<BoardMeta, 'codeRepo' | 'repos'> {
  const clean = rows
    .map(d => ({ typed: d.name.trim(), name: rowName(d), path: d.path?.trim() || undefined, about: d.about?.trim() || undefined }))
    .filter(d => d.name)
  if (!clean.length) return { codeRepo: undefined, repos: undefined }
  const [main] = clean
  if (clean.length === 1 && !main.about && (main.path ? main.name === repoName(main.path) : !main.typed)) {
    return { codeRepo: main.path, repos: undefined }
  }
  const repos = clean.map(d => {
    const def: RepoDef = { name: d.name }
    if (d.path) def.path = d.path
    if (d.about) def.about = d.about
    return def
  })
  return { codeRepo: main.path, repos }
}

/**
 * The repos a session for `cards` works in, in the board's order, main first: those the cards
 * name, every one when a card names none (or only names that aren't the board's), and only those
 * on this machine.
 */
export function sessionRepos(repos: CodeRepo[] | undefined, cards: Pick<Card, 'repos'>[]): CodeRepo[] {
  const all = repos ?? []
  const names = new Set<string>()
  for (const card of cards) {
    const own = (card.repos ?? []).filter(n => all.some(r => r.name === n))
    if (!own.length) return all.filter(r => r.path)
    for (const n of own) names.add(n)
  }
  return all.filter(r => r.path && names.has(r.name))
}
