// A board's code repos, when its cards span several: a game and the engine fork it builds on, a
// backend and a frontend. `board.json` names them in `repos` (each with a name, a path for every
// machine and what it is), the main one first: a session starts there and gets the others with
// `--add-dir`. `codeRepo` stays the main one's path, so an older build still finds it. A card
// names the ones its work touches in `repos:`; a card that names none touches them all.
//
// This machine's own path for a repo is in the app config, beside the board's: the main one's
// under the board key, as before there were several, the others' under `<board key>#<name>`.
//
// Each repo may have a run command (the code repo panel's Run, in that repo's checkout): the main
// one's is the board's `run`, as before there were several, and inherited by child boards with it;
// the others' sit on their entry in `repos`, and come with the list.

import type { BoardMeta, BoardRun, Card, CodeRepo, RepoDef } from './types'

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

/** A run as board.json holds it, which may be hand-written: one with a command, or none. */
export function boardRun(run: unknown): BoardRun | undefined {
  const r = run && typeof run === 'object' ? (run as BoardRun) : undefined
  return typeof r?.command === 'string' && r.command.trim() ? r : undefined
}

/**
 * The run to save from what a settings dialog edited, given what board.json held: none without a
 * command, whatever its flag says; and one hand-written in a shape the dialog can't show (a bare
 * string) left as it was, unless the dialog changed it.
 */
export function savedRun(run: unknown, was: unknown): BoardRun | undefined {
  const r = run && typeof run === 'object' ? (run as Record<string, unknown>) : undefined
  const command = typeof r?.command === 'string' ? r.command.trim() : ''
  if (command) return { ...r, command, close: r?.close === true || undefined }
  return run === was ? (was as BoardRun | undefined) : undefined
}

/** A repo as the board settings edit it: board.json's fields, and this machine's path for it. */
export type RepoRow = RepoDef & { local?: string }

/**
 * The name a settings row goes by: the one typed, else the last part of its shared path, else of
 * this machine's. A row placed on this machine alone still needs one when there are several, or
 * board.json would name only the others and one of them would become the main repo.
 */
export function rowName(row: Pick<RepoRow, 'name' | 'path' | 'local'>): string {
  const placed = row.path?.trim() || row.local?.trim()
  return row.name.trim() || (placed ? repoName(placed) : '')
}

/**
 * The board.json keys for the repos a board's settings hold, main first: one repo with nothing
 * but a path is the plain `codeRepo` older builds know (or nothing at all, when its only path is
 * this machine's); more, or one with a name or a word on what it is, are `repos`, with `codeRepo`
 * the main one's path beside them. A row's `run` is kept on the others; the main one's is the
 * board's `run`, which the caller saves.
 */
export function repoMeta(rows: RepoRow[]): Pick<BoardMeta, 'codeRepo' | 'repos'> {
  const clean = rows
    .map(d => ({
      typed: d.name.trim(),
      name: rowName(d),
      path: d.path?.trim() || undefined,
      about: d.about?.trim() || undefined,
      run: d.run,
    }))
    .filter(d => d.name)
  if (!clean.length) return { codeRepo: undefined, repos: undefined }
  const [main] = clean
  if (clean.length === 1 && !main.about && (main.path ? main.name === repoName(main.path) : !main.typed)) {
    return { codeRepo: main.path, repos: undefined }
  }
  const repos = clean.map((d, i) => {
    const def: RepoDef = { name: d.name }
    if (d.path) def.path = d.path
    if (d.about) def.about = d.about
    if (i > 0 && d.run) def.run = d.run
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
