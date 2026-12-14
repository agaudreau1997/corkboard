// What a session changed in its folders, read from git there, for the session's Changes view: so
// it works for every agent, and for changes made by hand in the same checkout. Three scopes:
// uncommitted (against HEAD, untracked files included), each commit since the base, and the whole
// branch (the working tree against the base). The base is HEAD as it was when the session started,
// recorded on its card (`bases` on the `sessions:` entry); an older session has none, and gets the
// point its branch forks from the remote's default branch, then from main or master.
//
// Every git call takes `--no-optional-locks`: one that refreshed the index would wake the watch
// that follows the folders, which would read them again, and so on.

import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  type ChangedFile,
  type ChangesBase,
  type ChangesScope,
  type FileTexts,
  fileTexts,
  type FolderChanges,
  MAX_COMMITS,
  MAX_DIFF_BYTES,
  parseLog,
  parseNumstat,
  type SessionChanges,
  type SessionFolder,
  untrackedFile,
} from '@shared/changes'
import { CodeRepoWatch, git, isRepo } from './git'

/** An untracked file bigger than this is not read: counted as binary, its diff not drawn. */
const MAX_UNTRACKED_BYTES = 1024 * 1024
/** Untracked files read for their line counts at most (a build folder nobody ignored has thousands). */
const MAX_UNTRACKED_READ = 300

const run = (dir: string, args: string[]) => git(dir, ['--no-optional-locks', '-c', 'core.quotepath=off', ...args])

/** HEAD's sha in a folder, or undefined when it is no repo or has no commit yet. */
export async function headOf(dir: string): Promise<string | undefined> {
  try {
    return (await run(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * The base of a folder's branch: the sha recorded when its session started, while the repo still
 * has that commit; else where HEAD forks from the remote's default branch, then from main or
 * master (locally, then on origin). A branch with no such ref has none.
 */
export async function findBase(dir: string, recorded?: string): Promise<ChangesBase | undefined> {
  if (recorded && (await run(dir, ['cat-file', '-e', `${recorded}^{commit}`]).then(() => true, () => false))) {
    return { sha: recorded, ref: recorded.slice(0, 7) }
  }
  const refs: string[] = []
  const remoteHead = await run(dir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']).then(
    out => out.trim(),
    () => '',
  )
  if (remoteHead) refs.push(remoteHead)
  refs.push('main', 'master', 'origin/main', 'origin/master')
  for (const ref of refs) {
    const sha = await run(dir, ['merge-base', 'HEAD', ref]).then(
      out => out.trim(),
      () => '',
    )
    if (sha) return { sha, ref }
  }
  return undefined
}

/** The files a `git diff` range changed. */
export async function diffFiles(dir: string, range: string[]): Promise<ChangedFile[]> {
  const [numstat, names] = await Promise.all([
    run(dir, ['diff', '--numstat', '-z', '-M', ...range, '--']),
    run(dir, ['diff', '--name-status', '-z', '-M', ...range, '--']),
  ])
  return parseNumstat(numstat, names)
}

/** The untracked files (ignored ones left out), each with its lines counted. */
async function untrackedFiles(dir: string): Promise<ChangedFile[]> {
  const paths = (await run(dir, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean)
  return Promise.all(paths.map((p, i) => (i < MAX_UNTRACKED_READ ? readSmall(dir, p) : Promise.resolve(null)).then(text => untrackedFile(p, text))))
}

/** A file's text, or null when it is too big, binary-sized or unreadable. */
async function readSmall(dir: string, file: string): Promise<string | null> {
  try {
    const full = path.join(dir, file)
    const stat = await fs.stat(full)
    if (!stat.isFile() || stat.size > MAX_UNTRACKED_BYTES) return null
    return await fs.readFile(full, 'utf8')
  } catch {
    return null
  }
}

/** What changed in one folder of a session, in each scope; `recorded` is its base from the card. */
export async function folderChanges(dir: string, name: string, recorded?: string): Promise<FolderChanges> {
  const empty: FolderChanges = { dir, name, uncommitted: [], commits: [], branchFiles: [] }
  if (!existsSync(dir) || !(await isRepo(dir))) return { ...empty, missing: true }
  const head = await headOf(dir)
  const branch = await run(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).then(
    out => out.trim() || undefined,
    () => undefined,
  )
  const untracked = await untrackedFiles(dir)
  // A repo with no commit yet: everything in it is untracked or staged, against nothing.
  if (!head) {
    const staged = await diffFiles(dir, ['--cached']).catch(() => [])
    const uncommitted = [...staged, ...untracked]
    return { ...empty, branch, uncommitted, branchFiles: uncommitted }
  }
  const base = await findBase(dir, recorded)
  const uncommitted = [...(await diffFiles(dir, ['HEAD'])), ...untracked]
  if (!base) return { ...empty, branch, uncommitted, branchFiles: uncommitted }
  const log = parseLog(await run(dir, ['log', '--no-merges', `--max-count=${MAX_COMMITS + 1}`, '--format=%H%x1f%h%x1f%s%x1e', `${base.sha}..HEAD`]))
  const commits = await Promise.all(log.slice(0, MAX_COMMITS).map(async c => ({ ...c, files: await diffFiles(dir, [`${c.sha}^`, c.sha]) })))
  const branchFiles = [...(await diffFiles(dir, [base.sha])), ...untracked]
  const more = log.length > MAX_COMMITS ? Number((await run(dir, ['rev-list', '--count', '--no-merges', `${base.sha}..HEAD`])).trim()) - MAX_COMMITS : 0
  return { dir, name, branch, base, uncommitted, commits, branchFiles, ...(more > 0 ? { moreCommits: more } : {}) }
}

/**
 * One file in one scope of a folder, both its texts, for the diff editor: uncommitted (HEAD against
 * the working tree; before the first commit, what is staged), the whole branch (the base against
 * the working tree) or a commit (its parent against it). `from` is a rename's old path, read on the
 * start's side.
 */
export async function scopeTexts(dir: string, scope: ChangesScope, file: string, recorded?: string, from?: string): Promise<FileTexts> {
  if (scope !== 'work' && scope !== 'branch' && !/^[0-9a-f]{4,64}$/i.test(scope)) throw new Error(`No such scope: ${scope}`)
  const old = from ?? file
  // A blob at a revision (none: the index); null where the file isn't.
  const show = (rev: string, p: string) => run(dir, ['show', `${rev}:${p}`]).catch(() => null)
  if (scope === 'work' || scope === 'branch') {
    const head = await headOf(dir)
    const start = scope === 'branch' && head ? (await findBase(dir, recorded))?.sha : head
    const [original, modified] = await Promise.all([show(start ?? '', old), workingText(dir, file)])
    return fileTexts(original, modified.text, true, modified.large)
  }
  const [original, modified] = await Promise.all([show(`${scope}^`, old), show(scope, file)])
  return fileTexts(original, modified, false)
}

/** A file of the working tree as text (null when it isn't there), or that it is too large to read. */
async function workingText(dir: string, file: string): Promise<{ text: string | null; large?: boolean }> {
  try {
    const full = path.join(dir, file)
    const stat = await fs.stat(full)
    if (!stat.isFile()) return { text: null }
    if (stat.size > MAX_DIFF_BYTES) return { text: null, large: true }
    return { text: await fs.readFile(full, 'utf8') }
  } catch {
    return { text: null }
  }
}

/**
 * Follows the session in front of a window: reads its folders' changes when asked, then again
 * whenever its watch (a CodeRepoWatch of the folders, their working trees included) sees one, and
 * sends them. Sent even when they read the same: a line edited in place changes no count, and
 * the view reads the file's diff again with them. One session at a time: following another stops
 * the last.
 */
export class ChangesWatch {
  private watch: CodeRepoWatch
  private id?: string
  private folders: SessionFolder[] = []
  private generation = 0

  constructor(
    private send: (id: string, changes: SessionChanges) => void,
    debounceMs = 300,
  ) {
    // No fetch: what a session changed is all here.
    this.watch = new CodeRepoWatch(() => {}, Infinity, debounceMs, { workTree: true, onChange: key => void this.changed(key) })
  }

  /** Follows a session (null: none), answering its changes; a cloud session's are not here. */
  async follow(id: string | null, session: { cloud?: boolean; folders: SessionFolder[] } | null): Promise<SessionChanges | null> {
    // A read under way for what was followed before is dropped.
    this.generation++
    if (!id || !session || session.cloud) {
      this.stop()
      return session?.cloud ? { cloud: true, folders: [] } : null
    }
    this.id = id
    this.folders = session.folders
    await this.watch.watch(id, session.folders.map(f => ({ name: f.name, path: f.dir })))
    return this.read()
  }

  stop(): void {
    this.generation++
    this.watch.stop()
    this.id = undefined
    this.folders = []
  }

  private async read(): Promise<SessionChanges> {
    return { folders: await Promise.all(this.folders.map(f => folderChanges(f.dir, f.name, f.base))) }
  }

  private async changed(key: string): Promise<void> {
    if (key !== this.id) return
    const generation = this.generation
    const changes = await this.read().catch(() => null)
    if (!changes || generation !== this.generation || key !== this.id) return
    this.send(key, changes)
  }
}
