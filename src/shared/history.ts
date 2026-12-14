// The History page of a project's Files tab and the status bar's branch picker: the commits of
// the branch a code repo's main checkout has checked out, and the branches it could switch to.
// What crosses from main is typed here, and git's output is parsed here, so the parsing is
// tested without a window (src/main/history.ts runs git). Fields are split on the ASCII unit and
// record separators, which no subject, name or ref holds.

/** A commit of the branch's history, newest first. */
export type HistoryCommit = {
  sha: string
  short: string
  author: string
  /** The author's date, ISO. */
  date: string
  subject: string
  /** The message after its subject, trimmed; empty for a one-line message. */
  body: string
  /** How many parents it has: 0 for the first commit, 2 or more for a merge. */
  parents: number
  /** The branches and tags pointing at it, as `git log --decorate` names them, HEAD left out. */
  refs: string[]
  /** The card ids its `Card:` trailers name. */
  cards: string[]
  /** On no remote branch yet (as of the last fetch): a push would take it there. */
  unpushed?: boolean
}

/** One page of a checkout's history, and whether older commits follow it. */
export type RepoHistory = {
  /** The branch checked out; none when HEAD is detached. */
  branch?: string
  commits: HistoryCommit[]
  more: boolean
}

/** A branch a checkout can switch to: one of its own, or a remote's it has no branch for yet. */
export type Branch = {
  /** `main`, or a remote's `origin/feature`. */
  name: string
  remote?: boolean
  /** The branch checked out in this checkout. */
  current?: boolean
  /** Checked out in another worktree (a session's): git won't check it out twice. */
  worktree?: string
  upstream?: string
  /** Its last commit's date, ISO: the branches are listed newest first. */
  date: string
}

/** How a branch is switched to: one of the checkout's, a remote's (a branch tracking it is made), or a new one at HEAD. */
export type SwitchHow = 'local' | 'remote' | 'create'

/** The commits a page of the history holds. */
export const HISTORY_PAGE = 100

/** `git log`'s format for parseHistory. */
export const HISTORY_FORMAT = '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%D%x1f%s%x1f%B%x1e'

const CARD_TRAILER = /^Card:\s*(.+)$/gim

/** Reads `git log` in HISTORY_FORMAT into commits; `unpushed` holds the shas no remote has. */
export function parseHistory(out: string, unpushed: Set<string> = new Set()): HistoryCommit[] {
  const commits: HistoryCommit[] = []
  for (const record of out.split('\x1e')) {
    const fields = record.replace(/^\n/, '').split('\x1f')
    if (fields.length < 8) continue
    const [sha, short, author, date, parents, decorations, subject, message] = fields
    const cards = new Set<string>()
    for (const m of message.matchAll(CARD_TRAILER)) {
      for (const id of m[1].split(/[,\s]+/)) if (id) cards.add(id.trim().toUpperCase())
    }
    // The body is the message less its subject's lines (a subject may wrap over several).
    const lines = message.replace(/\r\n/g, '\n').split('\n')
    const blank = lines.findIndex(l => !l.trim())
    const body = blank < 0 ? '' : lines.slice(blank + 1).join('\n').trim()
    commits.push({
      sha,
      short,
      author,
      date,
      subject,
      body,
      parents: parents.trim() ? parents.trim().split(/\s+/).length : 0,
      refs: parseRefs(decorations),
      cards: [...cards],
      ...(unpushed.has(sha) ? { unpushed: true } : {}),
    })
  }
  return commits
}

/** `%D`'s names: `HEAD -> main, origin/main, tag: v1` is main, origin/main and v1; HEAD itself is left out. */
export function parseRefs(decorations: string): string[] {
  return decorations
    .split(', ')
    .map(d => d.trim())
    .filter(Boolean)
    .map(d => d.replace(/^HEAD -> /, '').replace(/^tag: /, ''))
    .filter(d => d !== 'HEAD' && !d.endsWith('/HEAD'))
}

/** `git for-each-ref`'s format for parseBranches, over refs/heads and refs/remotes. */
export const BRANCH_FORMAT = '--format=%(refname)%1f%(HEAD)%1f%(worktreepath)%1f%(upstream:short)%1f%(committerdate:iso-strict)%1e'

/**
 * Reads `git for-each-ref` in BRANCH_FORMAT into the branches a checkout (`here`, its folder) can
 * switch to: its own, the one checked out first, then the newest; then the remotes' that no
 * branch of its own tracks or shares a name with (switching to one makes that branch), newest
 * first. A branch checked out in another worktree says where.
 */
export function parseBranches(out: string, here: string): Branch[] {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const local: Branch[] = []
  const remote: Branch[] = []
  for (const record of out.split('\x1e')) {
    const fields = record.replace(/^\n/, '').split('\x1f')
    if (fields.length < 5) continue
    const [ref, head, worktree, upstream, date] = fields
    if (ref.startsWith('refs/heads/')) {
      const elsewhere = worktree && norm(worktree) !== norm(here) ? worktree : undefined
      local.push({
        name: ref.slice('refs/heads/'.length),
        date,
        ...(head === '*' ? { current: true } : {}),
        ...(elsewhere ? { worktree: elsewhere } : {}),
        ...(upstream ? { upstream } : {}),
      })
    } else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
      remote.push({ name: ref.slice('refs/remotes/'.length), remote: true, date })
    }
  }
  const tracked = new Set(local.flatMap(b => (b.upstream ? [b.upstream] : [])))
  const names = new Set(local.map(b => b.name))
  const newest = (a: Branch, b: Branch) => b.date.localeCompare(a.date)
  local.sort((a, b) => Number(!!b.current) - Number(!!a.current) || newest(a, b))
  const untracked = remote.filter(r => !tracked.has(r.name) && !names.has(r.name.slice(r.name.indexOf('/') + 1))).sort(newest)
  return [...local, ...untracked]
}

/**
 * What is wrong with a name for a new branch, or nothing: git's own rules (`git check-ref-format
 * --branch`), less the rare ones, checked before git is asked so the picker can say so as it is
 * typed. Main asks git as well.
 */
export function branchNameProblem(name: string, existing: string[] = []): string | undefined {
  if (!name) return 'Type a name.'
  if (existing.includes(name)) return `${name} already exists.`
  if (/\s/.test(name)) return 'A branch name has no spaces.'
  if (name.startsWith('-')) return 'A branch name doesn’t start with a dash.'
  if (/[~^:?*[\\\x00-\x1f\x7f]/.test(name)) return 'A branch name has none of ~ ^ : ? * [ \\.'
  if (name.includes('..') || name.includes('@{') || name === '@') return 'A branch name has no .. or @{.'
  if (/(^|\/)\.|\.lock(\/|$)|\/\/|\/$|^\/|\.$/.test(name)) return 'Not a name git takes for a branch.'
  return undefined
}
