// Git, both ways: the board repo is committed by the app after every quiet spell, and a board's
// code repos are read for the commits whose `Card:` trailers name its cards or, for a work
// project, whose message names a card's Jira key (teammates' commits on the same issue included).
// The status bar reads each code repo's branch and where it stands against its upstream,
// pushes and pulls it (fast-forward only), and watches its git folder so what it shows follows
// commits made in a terminal. Nothing here commits in a code repo; a session spanning several
// gets a worktree of each but the one it starts in (`addWorktree`).

import { execFile } from 'node:child_process'
import { existsSync, type FSWatcher, promises as fs, watch } from 'node:fs'
import path from 'node:path'
import { describeBoardChange, parseMetaText } from '@shared/boardmeta'
import { describeCardChange, tryParseCard } from '@shared/cardfile'
import { cardImageOf } from '@shared/images'
import { namesKey, parseProjectSettings, PROJECT_FILE } from '@shared/project'
import { THEME_FILE } from '@shared/theme'
import type { CodeCommit, RepoStatus } from '@shared/types'

export function git(cwd: string, args: string[], timeoutMs = 0, env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs,
        // Never wait on a prompt or an editor: a credential the helper lacks or a rebase that
        // wants a message fails instead of hanging the app.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', ...env },
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message))
        else resolve(stdout)
      },
    )
  })
}

export async function isRepo(dir: string): Promise<boolean> {
  try {
    return (await git(dir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
  } catch {
    return false
  }
}

const CARD_TRAILER = /^Card:\s*(.+)$/gim
const LOG_FORMAT = '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%B%x1e'

/**
 * Every commit on any branch whose message names a card with a `Card:` line, or names one of
 * `keys` (a work project's Jira keys). Git finds the keys as plain substrings (`-F`, several
 * `--grep` match any of them); the message is then read again here for the key between
 * non-alphanumerics, so ABC-12 is not found in ABC-123. The message only: a merge commit names
 * its branch in its subject, and the sessions name the key in every commit anyway.
 */
export async function codeCommits(repo: string, keys: string[] = []): Promise<CodeCommit[]> {
  const commits = new Map<string, CodeCommit>()
  for (const record of parseLog(await git(repo, ['log', '--all', '-i', '--grep=^Card:', LOG_FORMAT]))) {
    const cards = new Set<string>()
    for (const m of record.body.matchAll(CARD_TRAILER)) {
      for (const id of m[1].split(/[,\s]+/)) if (id) cards.add(id.trim().toUpperCase())
    }
    if (cards.size) commits.set(record.sha, { ...record.commit, cards: [...cards], keys: [] })
  }
  const wanted = [...new Set(keys.map(k => k.trim().toUpperCase()).filter(Boolean))]
  if (wanted.length) {
    const greps = wanted.map(k => `--grep=${k}`)
    for (const record of parseLog(await git(repo, ['log', '--all', '-i', '-F', ...greps, LOG_FORMAT]))) {
      const named = wanted.filter(k => namesKey(record.body, k))
      if (!named.length) continue
      const known = commits.get(record.sha)
      if (known) known.keys = named
      else commits.set(record.sha, { ...record.commit, cards: [], keys: named })
    }
  }
  return [...commits.values()].sort((a, b) => b.date.localeCompare(a.date))
}

function parseLog(out: string): { sha: string; body: string; commit: Omit<CodeCommit, 'cards' | 'keys'> }[] {
  const records = []
  for (const record of out.split('\x1e')) {
    const fields = record.replace(/^\n/, '').split('\x1f')
    if (fields.length < 6) continue
    const [sha, short, author, date, subject, body] = fields
    records.push({ sha, body, commit: { sha, short, author, date, subject } })
  }
  return records
}

export async function commitFiles(repo: string, sha: string): Promise<{ status: string; file: string }[]> {
  const out = await git(repo, ['show', '--format=', '--name-status', '--no-renames', sha])
  return out
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [status, ...rest] = line.split('\t')
      return { status, file: rest.join('\t') }
    })
}

// ---- the status bar's code repos -------------------------------------------------------------

const NETWORK_TIMEOUT_MS = 60_000

/**
 * Reads `git status --porcelain=v2 --branch -z`: the branch, its upstream and the counts. An
 * upstream with no `branch.ab` line is one whose branch is gone from the remote: left out, as
 * though none were set, so Push sets it again.
 */
export function parseStatus(out: string): Omit<RepoStatus, 'repo' | 'name' | 'remote'> {
  const status: Omit<RepoStatus, 'repo' | 'name' | 'remote'> = { ahead: 0, behind: 0, changed: 0 }
  let upstream: string | undefined
  let counted = false
  const fields = out.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]
    if (field.startsWith('# ')) {
      const [name, ...rest] = field.slice(2).split(' ')
      const value = rest.join(' ')
      if (name === 'branch.oid' && value !== '(initial)') status.head = value.slice(0, 7)
      else if (name === 'branch.head' && value !== '(detached)') status.branch = value
      else if (name === 'branch.upstream') upstream = value
      else if (name === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value)
        if (m) {
          status.ahead = Number(m[1])
          status.behind = Number(m[2])
          counted = true
        }
      }
    } else if (/^[12u?] /.test(field)) {
      status.changed++
      // A rename or copy is followed by the path it came from, a field of its own.
      if (field.startsWith('2 ')) i++
    }
  }
  if (upstream && counted) status.upstream = upstream
  return status
}

const config = (repo: string, key: string) => git(repo, ['config', '--get', key]).then(out => out.trim(), () => '')

/**
 * Where the repo stands, or null when the folder is missing or not a git repo; `name` is what the
 * board calls it.
 */
export async function repoStatus(repo: string, name = path.basename(repo)): Promise<RepoStatus | null> {
  if (!existsSync(repo) || !(await isRepo(repo))) return null
  // No optional locks: a status that refreshed the index would wake the watch below, which reads
  // the status again.
  const out = await git(repo, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z'])
  const status: RepoStatus = { repo, name, ...parseStatus(out) }
  let remote = status.upstream && status.branch ? await config(repo, `branch.${status.branch}.remote`) : ''
  if (!remote) {
    const remotes = (await git(repo, ['remote'])).split('\n').filter(Boolean)
    remote = remotes.includes('origin') ? 'origin' : (remotes[0] ?? '')
  }
  if (remote) status.remote = remote
  return status
}

/**
 * The repo's main checkout: the folder of its first worktree, which is `repo` itself unless `repo`
 * is a worktree added to another. A board's run starts there, not in a session's worktree.
 */
export async function mainCheckout(repo: string): Promise<string> {
  try {
    const first = (await git(repo, ['worktree', 'list', '--porcelain'])).split('\n')[0]
    const dir = first.startsWith('worktree ') ? first.slice('worktree '.length) : ''
    return dir && existsSync(dir) ? path.normalize(dir) : repo
  } catch {
    return repo
  }
}

/**
 * Pushes the branch: to its upstream, or, with none, to the remote, setting it as the upstream
 * (`-u`). The window asks first.
 */
export async function pushRepo(repo: string): Promise<RepoStatus | null> {
  const status = await repoStatus(repo)
  if (!status) throw new Error(`${repo} is not a git repo.`)
  if (!status.branch) throw new Error('HEAD is detached: there is no branch to push.')
  if (!status.remote) throw new Error(`${path.basename(repo)} has no remote to push to.`)
  const merge = status.upstream ? await config(repo, `branch.${status.branch}.merge`) : ''
  const args = merge ? ['push', status.remote, `HEAD:${merge}`] : ['push', '-u', status.remote, status.branch]
  await git(repo, args, NETWORK_TIMEOUT_MS)
  return repoStatus(repo)
}

/**
 * Pulls the branch's upstream, fast-forward only; answers the status after and how many commits
 * came in. A branch that diverged is left as it is, and the error says so.
 */
export async function pullRepo(repo: string): Promise<{ status: RepoStatus | null; pulled: number }> {
  const before = await repoStatus(repo)
  if (!before) throw new Error(`${repo} is not a git repo.`)
  if (!before.branch) throw new Error('HEAD is detached: there is no branch to pull into.')
  if (!before.upstream) throw new Error(`${before.branch} has no upstream to pull from.`)
  const headBefore = before.head ? (await git(repo, ['rev-parse', 'HEAD'])).trim() : ''
  try {
    await git(repo, ['pull', '--no-rebase', '--ff-only'], NETWORK_TIMEOUT_MS)
  } catch (error) {
    const after = await repoStatus(repo).catch(() => null)
    if (after && after.ahead && after.behind) throw new Error(diverged(after))
    throw error
  }
  const range = headBefore ? `${headBefore}..HEAD` : 'HEAD'
  const pulled = Number((await git(repo, ['rev-list', '--count', range])).trim()) || 0
  return { status: await repoStatus(repo), pulled }
}

/** What a branch that diverged from its upstream says. */
export function diverged(status: Pick<RepoStatus, 'branch' | 'upstream' | 'ahead' | 'behind'>): string {
  return `${status.branch} and ${status.upstream} have diverged (${status.ahead} here, ${status.behind} there): merge or rebase it yourself.`
}

/**
 * The code repos of the board in the active tab, watched: each one's git folder (HEAD, the index,
 * the packed refs) and its refs, so a commit, a checkout or a fetch made anywhere shows within a
 * moment, with no polling. In a worktree `.git` is a file: HEAD lives in the worktree's own git
 * folder and the refs in the common one, so both are watched. One board at a time: a new tab
 * replaces it. A fetch now and then (when the tab opens and on focus, never more than every few
 * minutes) keeps *behind* meaningful; one that fails (offline, a credential the helper lacks) is
 * not tried again in the background, where it could only fail quietly or prompt.
 *
 * A repo can be slow to answer: a big tree's first status, its files not read since the machine
 * started, takes many seconds on a spinning disk. The others don't wait for it: past `earlyMs`,
 * those that answered are sent on their own, and the slow one joins them when it has.
 *
 * A session's Changes view follows its folders with one of its own (`workTree`): that one also
 * watches the folders its tracked files are in, since an edit touches no git file, and tells of
 * every change (`onChange`), not only one to the statuses: a file edited twice changes no count.
 * Those folders are watched one by one rather than the whole tree recursively, which would also
 * watch every folder of an ignored `node_modules`; a new folder shows once something else wakes it.
 */
export class CodeRepoWatch {
  private watchers: FSWatcher[] = []
  private key?: string
  private repos: WatchedRepo[] = []
  private last = ''
  private timer?: NodeJS.Timeout
  private generation = 0
  private fetchedAt = new Map<string, number>()
  private fetchFailed = new Set<string>()

  constructor(
    private onStatus: (key: string, statuses: RepoStatus[]) => void,
    private fetchEveryMs = 5 * 60_000,
    private debounceMs = 250,
    private options: {
      workTree?: boolean
      onChange?: (key: string) => void
      /** How long the first statuses wait for a slow repo before those that answered are sent. */
      earlyMs?: number
      /** Reads a repo's status: `repoStatus`, unless a test stands in for it. */
      status?: typeof repoStatus
    } = {},
  ) {}

  /**
   * Watches a board's code repos (none: stops watching); answers where those that are git repos
   * stand. A call overtaken by a later one answers nothing: the later one's answer is the one to
   * keep.
   */
  async watch(key: string | null, repos: WatchedRepo[]): Promise<RepoStatus[]> {
    const generation = ++this.generation
    if (!key || !repos.length) {
      this.stop()
      return []
    }
    if (JSON.stringify(repos) !== JSON.stringify(this.repos)) {
      this.stop()
      const dirs = (await Promise.all(repos.map(r => gitDirs(r.path)))).flat()
      if (this.options.workTree) dirs.push(...(await Promise.all(repos.map(r => workTreeDirs(r.path)))).flat())
      if (generation !== this.generation) return []
      // Named as watched only now that their watches are made: a call for the same repos that
      // came meanwhile then makes its own, rather than count on those of the call it overtook,
      // which has just returned without making any.
      this.repos = repos
      for (const [dir, recursive] of dirs) {
        try {
          // A worktree's root holds `.git`, which git's own writes would wake for nothing.
          const watcher = watch(dir, { recursive }, (_event, file) => file !== '.git' && this.changed())
          watcher.on('error', () => {})
          this.watchers.push(watcher)
        } catch {
          /* a folder gone since: the focus refresh still keeps it current */
        }
      }
    }
    this.key = key
    const early = (known: RepoStatus[]) => generation === this.generation && this.onStatus(key, known)
    const statuses = await statusesOf(repos, this.options.status, { afterMs: this.options.earlyMs ?? EARLY_MS, tell: early })
    if (generation !== this.generation) return []
    this.last = JSON.stringify(statuses)
    this.fetchIfStale()
    return statuses
  }

  /** Reads the statuses again and sends them when they changed; `fetch` first fetches when that's due. */
  refresh(fetch = false): void {
    if (fetch) this.fetchIfStale()
    this.changed()
  }

  stop(): void {
    clearTimeout(this.timer)
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []
    this.key = undefined
    this.repos = []
    this.last = ''
  }

  private changed(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.send(), this.debounceMs)
  }

  private async send(): Promise<void> {
    const { key, repos } = this
    if (!key || !repos.length) return
    this.options.onChange?.(key)
    const statuses = await statusesOf(repos, this.options.status)
    if (key !== this.key || repos !== this.repos) return
    const text = JSON.stringify(statuses)
    if (text === this.last) return
    this.last = text
    this.onStatus(key, statuses)
  }

  private fetchIfStale(): void {
    for (const { path: repo } of this.repos) {
      if (this.fetchFailed.has(repo)) continue
      if (Date.now() - (this.fetchedAt.get(repo) ?? 0) < this.fetchEveryMs) continue
      this.fetchedAt.set(repo, Date.now())
      void (async () => {
        const status = await repoStatus(repo).catch(() => null)
        if (!status?.upstream || !status.remote) return
        // The refs it brings wake the watch, which sends the statuses.
        await git(repo, ['fetch', '--quiet', status.remote], NETWORK_TIMEOUT_MS).catch(() => this.fetchFailed.add(repo))
      })()
    }
  }
}

/** A code repo the panel follows: its name on the board and its folder here. */
export type WatchedRepo = { name: string; path: string }

/** How long a board's first statuses wait for a slow repo before the others are sent without it. */
const EARLY_MS = 300

/**
 * Where the repos that are git repos stand, in their order. With `early`, a repo slow to answer
 * doesn't hold the others back: once `afterMs` have passed, `tell` hears of those that answered,
 * and again as each of the rest does, but for the last, whose answer completes what is returned.
 */
async function statusesOf(
  repos: WatchedRepo[],
  read = repoStatus,
  early?: { afterMs: number; tell: (known: RepoStatus[]) => void },
): Promise<RepoStatus[]> {
  const found: (RepoStatus | null)[] = []
  const known = () => repos.flatMap((_, i) => found[i] ?? [])
  let waiting = repos.length
  let late = false
  const tell = () => {
    const statuses = known()
    if (waiting && statuses.length) early?.tell(statuses)
  }
  const timer =
    early &&
    setTimeout(() => {
      late = true
      tell()
    }, early.afterMs)
  await Promise.all(
    repos.map(async (r, i) => {
      found[i] = await read(r.path, r.name).catch(() => null)
      waiting--
      if (late) tell()
    }),
  )
  clearTimeout(timer)
  return known()
}

/** The most working-tree folders a watch follows in one repo. */
const MAX_WORKTREE_DIRS = 2000

/** The folders of a repo's working tree that hold tracked files, the root first, none recursive. */
async function workTreeDirs(repo: string): Promise<[string, boolean][]> {
  try {
    const files = (await git(repo, ['--no-optional-locks', 'ls-files', '-z'])).split('\0').filter(Boolean)
    const dirs = new Set<string>([''])
    for (const file of files) {
      for (let dir = path.posix.dirname(file); dir !== '.' && !dirs.has(dir); dir = path.posix.dirname(dir)) dirs.add(dir)
      if (dirs.size >= MAX_WORKTREE_DIRS) break
    }
    return [...dirs].map(dir => [path.join(repo, dir), false])
  } catch {
    return []
  }
}

/**
 * A worktree of `repo` for a session that spans several repos, at the place and on the branch
 * Claude Code gives the repo it starts in (`claude -w <name>`): `.claude/worktrees/<name>`, on
 * `worktree-<name>`, so the session's repos share one branch name. An existing one is reused, as
 * is an existing branch; a new branch starts at HEAD. Git is told to ignore the folder, which sits
 * inside the repo's own checkout. Answers the worktree's folder.
 */
export async function addWorktree(repo: string, name: string): Promise<string> {
  const dir = path.join(repo, '.claude', 'worktrees', name)
  if (existsSync(dir)) return dir
  const branch = `worktree-${name}`
  const exists = await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  )
  await git(repo, exists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir])
  const common = (await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()
  const exclude = path.join(common, 'info', 'exclude')
  const text = await fs.readFile(exclude, 'utf8').catch(() => '')
  if (!text.split('\n').includes('.claude/worktrees/')) {
    await fs.mkdir(path.dirname(exclude), { recursive: true })
    await fs.appendFile(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}.claude/worktrees/\n`)
  }
  return dir
}

/** The folders a repo's HEAD and refs live in, each with whether it is watched recursively. */
async function gitDirs(repo: string): Promise<[string, boolean][]> {
  try {
    const out = await git(repo, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])
    const [own, common] = out.split('\n').map(l => l.trim())
    const dirs: [string, boolean][] = [[own, false]]
    if (common && common !== own) dirs.push([common, false])
    dirs.push([path.join(common || own, 'refs'), true])
    return dirs
  } catch {
    return []
  }
}

/**
 * Commits the board repo a few seconds after the last change, one commit per quiet spell,
 * with a message that says what moved.
 */
export class AutoCommitter {
  private timer?: NodeJS.Timeout
  /** The commit under way, which a flush waits for. */
  private current?: Promise<string | undefined>

  constructor(
    private root: string,
    private delayMs: number,
    private onCommitted: (summary: string) => void,
  ) {}

  touch(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.delayMs)
  }

  /**
   * Commits what is pending now. A commit already under way may have staged before the latest
   * writes, so this waits for it and then commits what is left: once it resolves, everything
   * written before the call is committed (or the commit failed, and a retry is scheduled). The
   * sync relies on that: it must not rebase over changes still waiting for a commit.
   */
  async flush(): Promise<string | undefined> {
    clearTimeout(this.timer)
    while (this.current) await this.current
    this.current = this.commit().finally(() => (this.current = undefined))
    return this.current
  }

  private async commit(): Promise<string | undefined> {
    try {
      if (!(await isRepo(this.root))) return undefined
      const status = await git(this.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
      if (!status) return undefined
      await git(this.root, ['add', '-A'])
      const lines = await this.describe()
      if (!lines.length) return undefined
      const subject = lines.length === 1 ? lines[0] : `Board: ${lines.length} changes`
      const args = ['commit', '-q', '-m', subject]
      if (lines.length > 1) {
        const shown = lines.slice(0, 40)
        if (lines.length > shown.length) shown.push(`… and ${lines.length - shown.length} more`)
        args.push('-m', shown.join('\n'))
      }
      await git(this.root, args)
      this.onCommitted(subject)
      return subject
    } catch (error) {
      // Another git process (a session that committed anyway) holds the lock: try again later.
      console.warn('[corkboard] board auto-commit failed:', (error as Error).message)
      this.touch()
      return undefined
    }
  }

  /** One line per staged file, read off the staged diff against HEAD. */
  private async describe(): Promise<string[]> {
    const out = await git(this.root, ['diff', '--cached', '--name-status', '--no-renames', '-z'])
    const parts = out.split('\0').filter(Boolean)
    // A board folder moved within the repo is one line, not a removal and an addition per file.
    const moves = movedBoards(await git(this.root, ['diff', '--cached', '--name-status', '-M', '--diff-filter=R', '-z']))
    const lines: string[] = moves.boards.map(([from, to]) => `Move board ${from} → ${to}`)
    const hasHead = await git(this.root, ['rev-parse', '--verify', '-q', 'HEAD']).then(
      () => true,
      () => false,
    )
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i]
      const file = parts[i + 1]
      if (moves.files.has(file)) continue
      const name = path.posix.basename(file)
      const dir = path.posix.dirname(file)
      const imageOf = cardImageOf(file)
      if (imageOf) {
        lines.push(status === 'A' ? `Add an image to ${imageOf}` : status === 'D' ? `Remove an image from ${imageOf}` : `Edit an image of ${imageOf}`)
      } else if (name.endsWith('.md') && path.posix.basename(dir) === 'cards') {
        const id = name.slice(0, -3)
        if (status === 'D') {
          lines.push(`Remove ${id}`)
          continue
        }
        const now = tryParseCard(await fs.readFile(path.join(this.root, file), 'utf8'), id)
        if (status === 'A' || !hasHead) {
          lines.push(now ? `Add ${id}: ${now.title}` : `Add ${id}`)
          continue
        }
        const before = tryParseCard(await git(this.root, ['show', `HEAD:${file}`]).catch(() => ''), id)
        // A card saved half-way is committed all the same: one unreadable file must not stop
        // every commit (and push) after it.
        lines.push(...describeCardChange(id, before, now))
      } else if (name === 'board.json') {
        if (status === 'A' || status === 'D' || !hasHead) {
          lines.push(`${status === 'A' || !hasHead ? 'Create' : 'Delete'} board ${dir}`)
          continue
        }
        // Say what changed: a list added, renamed, archived, sorted; the title; the flow.
        const before = parseMetaText(await git(this.root, ['show', `HEAD:${file}`]).catch(() => ''))
        const now = parseMetaText(await fs.readFile(path.join(this.root, file), 'utf8').catch(() => ''))
        const said = describeBoardChange(dir, before, now)
        // The flow of a board a moved board left or joined: the move's line says it.
        const flowOfMove = moves.boards.some(([from, to]) => [from, to].some(d => d.startsWith(`${dir}/`)))
        if (!(flowOfMove && said.length === 1 && said[0] === `Edit board ${dir}`)) lines.push(...said)
      } else if (name === 'map.json') {
        lines.push(`Arrange map of ${dir}`)
      } else if (file === THEME_FILE) {
        lines.push(`${status === 'A' ? 'Add' : status === 'D' ? 'Remove' : 'Edit'} the project's theme`)
      } else if (file === PROJECT_FILE) {
        // Say which setting changed, and which way, when it is one this app knows.
        const now = status === 'D' ? {} : parseProjectSettings(await fs.readFile(path.join(this.root, file), 'utf8'))
        const before = status === 'A' || !hasHead ? '{}' : await git(this.root, ['show', `HEAD:${file}`]).catch(() => '')
        const was = parseProjectSettings(before)
        const said = lines.length
        if (now && was && !!now.work !== !!was.work) lines.push(`Turn work mode ${now.work ? 'on' : 'off'}`)
        if (now && was && now.board !== was.board && now.board) lines.push(`Make ${now.board} the main board`)
        if (now && was && now.icon !== was.icon) lines.push(now.icon ? "Set the project's icon" : "Remove the project's icon")
        if (now && was && now.ticketUrl !== was.ticketUrl) lines.push(now.ticketUrl ? 'Set the Jira ticket URL' : 'Remove the Jira ticket URL')
        if (lines.length === said) lines.push(`${status === 'A' ? 'Add' : status === 'D' ? 'Remove' : 'Edit'} the project's settings`)
      } else {
        lines.push(`${status === 'A' ? 'Add' : status === 'D' ? 'Remove' : 'Edit'} ${file}`)
      }
    }
    return lines
  }
}

/**
 * The board folders a staged diff moved (`git diff --name-status -M --diff-filter=R -z`), each as
 * its old and new folder, outermost only (a child board moves with its parent), and the files
 * moved unchanged with them, whose own lines the move's says. A file changed as it moved is left
 * to say its change.
 */
export function movedBoards(out: string): { boards: [string, string][]; files: Set<string> } {
  const parts = out.split('\0').filter(Boolean)
  const renames: { score: number; from: string; to: string }[] = []
  for (let i = 0; i + 2 < parts.length; i += 3) renames.push({ score: Number(parts[i].slice(1)), from: parts[i + 1], to: parts[i + 2] })
  const dirs = renames
    .filter(r => path.posix.basename(r.from) === 'board.json' && path.posix.basename(r.to) === 'board.json')
    .map(r => [path.posix.dirname(r.from), path.posix.dirname(r.to)] as [string, string])
  const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`)
  const boards = dirs.filter(([from]) => !dirs.some(([other]) => other !== from && under(from, other)))
  const files = new Set<string>()
  for (const r of renames) {
    if (r.score !== 100) continue
    const board = boards.find(([from, to]) => under(r.from, from) && r.to === to + r.from.slice(from.length))
    if (board) files.add(r.from).add(r.to)
  }
  return { boards, files }
}
