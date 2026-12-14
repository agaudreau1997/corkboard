// A session's code changes, as its Changes view shows them: what git says about the session's
// folders, read in the main process (src/main/changes.ts) and parsed here, so the parsing is tested
// without a window. A file's diff is drawn by Monaco's diff editor from its two whole texts. Git alone, so it works whatever agent made the changes. Every reading is
// `-z`, where a path with a tab, a quote or a non-ASCII letter comes through as it is, unquoted.

import type { Card, PtyInfo, SessionRef } from './types'

/** One file a scope changed: its status letter (`?` untracked), its path, and lines added and removed. */
export type ChangedFile = {
  /** `M`, `A`, `D`, `R` (renamed), `C` (copied), `T` (type changed), `U` (unmerged), `?` (untracked). */
  status: string
  path: string
  /** A rename's or a copy's old path. */
  from?: string
  add: number
  del: number
  /** Git counts no lines in it. */
  binary?: boolean
}

/** A commit made since the base, newest first, with what it changed. */
export type ChangeCommit = { sha: string; short: string; subject: string; files: ChangedFile[] }

/** Where a session's branch starts: a sha, and what to call it (the ref it forks from, or the sha). */
export type ChangesBase = { sha: string; ref: string }

/** One folder of a session (its checkout or worktree, then the other repos it was given). */
export type FolderChanges = {
  /** The folder: what a diff asks for. */
  dir: string
  /** Its repo's name, as the board calls it or as its folder is named. */
  name: string
  /** The branch checked out; none when HEAD is detached. */
  branch?: string
  base?: ChangesBase
  /** Against HEAD, untracked files included. */
  uncommitted: ChangedFile[]
  commits: ChangeCommit[]
  /** The working tree against the base, untracked files included. */
  branchFiles: ChangedFile[]
  /** Commits left out past the newest MAX_COMMITS. */
  moreCommits?: number
  /** Not a git repo (or gone): nothing else is set. */
  missing?: boolean
}

/** What the Changes view of a session shows: its folders, or that it runs in the cloud. */
export type SessionChanges = { cloud?: boolean; folders: FolderChanges[] }

/** Which changes a diff is of: uncommitted, the whole branch, or one commit (its sha). */
export type ChangesScope = 'work' | 'branch' | string

/**
 * A line of a diff as the Conversation view draws an edit (DiffLines.tsx), with its numbers in the
 * old and the new file.
 */
export type DiffLine = {
  kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'
  text: string
  old?: number
  new?: number
}

/**
 * One file in one scope, whole, for the diff editor: at the scope's start (`original`: the base,
 * HEAD, or the commit's parent) and at its end (`modified`: the working tree, or the commit). Null
 * where the file isn't (added, or deleted). `workTree`: the end is the file on disk, which the
 * view lets you edit. A binary file, or one too large to diff here, comes with no text.
 */
export type FileTexts = { original: string | null; modified: string | null; workTree?: boolean; binary?: boolean; large?: boolean }

/** The commits a folder lists at most; the view says how many more there are. */
export const MAX_COMMITS = 50
/** The biggest file the diff editor takes, either side. */
export const MAX_DIFF_BYTES = 4 * 1024 * 1024

/**
 * Reads `git diff --numstat -z` and `git diff --name-status -z` of the same range into its files.
 * A rename is `add del \0old\0new\0` in the first and `R100\0old\0new\0` in the second; a binary
 * file counts `-` lines.
 */
export function parseNumstat(numstat: string, nameStatus: string): ChangedFile[] {
  const status = new Map<string, string>()
  const names = nameStatus.split('\0')
  for (let i = 0; i < names.length; ) {
    const s = names[i]
    if (!s) {
      i++
      continue
    }
    const letter = s[0]
    if (letter === 'R' || letter === 'C') {
      status.set(names[i + 2], letter)
      i += 3
    } else {
      status.set(names[i + 1], letter)
      i += 2
    }
  }
  const files: ChangedFile[] = []
  const fields = numstat.split('\0')
  for (let i = 0; i < fields.length; ) {
    const field = fields[i]
    if (!field) {
      i++
      continue
    }
    const [a, d, ...rest] = field.split('\t')
    const binary = a === '-' && d === '-'
    const counts = { add: binary ? 0 : Number(a) || 0, del: binary ? 0 : Number(d) || 0, ...(binary ? { binary } : {}) }
    const inline = rest.join('\t')
    if (inline) {
      files.push({ status: status.get(inline) ?? 'M', path: inline, ...counts })
      i++
    } else {
      // A rename or a copy: its two paths follow, each a field of its own.
      const from = fields[i + 1]
      const to = fields[i + 2]
      files.push({ status: status.get(to) ?? 'R', path: to, from, ...counts })
      i += 3
    }
  }
  return files
}

/** An untracked file as a changed one: every line added, or a binary file of none. */
export function untrackedFile(path: string, text: string | null): ChangedFile {
  if (text === null || text.includes('\0')) return { status: '?', path, add: 0, del: 0, binary: true }
  return { status: '?', path, add: lineCount(text), del: 0 }
}

function lineCount(text: string): number {
  return text ? text.replace(/\n$/, '').split('\n').length : 0
}

/**
 * A file's two texts as the view takes them: none when either is binary (a NUL in it, as git
 * decides) or too large (`large`: the working tree's file was too big to read at all).
 */
export function fileTexts(original: string | null, modified: string | null, workTree: boolean, large = false): FileTexts {
  const both = [original, modified]
  if (both.some(t => t !== null && t.includes('\0'))) return { original: null, modified: null, workTree, binary: true }
  if (large || both.some(t => t !== null && t.length > MAX_DIFF_BYTES)) return { original: null, modified: null, workTree, large: true }
  return { original, modified, workTree }
}

/** Reads `git log --format=%H%x1f%h%x1f%s%x1e` into commits, their files left to fill. */
export function parseLog(out: string): ChangeCommit[] {
  return out
    .split('\x1e')
    .map(record => record.trim())
    .filter(Boolean)
    .map(record => {
      const [sha, short, subject] = record.split('\x1f')
      return { sha, short, subject: subject ?? '', files: [] }
    })
}

/** Lines added and removed across files. */
export function totals(files: ChangedFile[]): { add: number; del: number } {
  return files.reduce((t, f) => ({ add: t.add + f.add, del: t.del + f.del }), { add: 0, del: 0 })
}

/** The files of a scope of a folder: uncommitted, the whole branch, or a commit's (none for one it lacks). */
export function filesOf(folder: FolderChanges, scope: ChangesScope): ChangedFile[] {
  if (scope === 'work') return folder.uncommitted
  if (scope === 'branch') return folder.branchFiles
  return folder.commits.find(c => c.sha === scope)?.files ?? []
}

/**
 * The scope the view opens a folder on, or keeps: the one picked while the folder still has it,
 * else what is uncommitted, else the newest commit, else the uncommitted (empty) one.
 */
export function pickScope(folder: FolderChanges, picked?: ChangesScope): ChangesScope {
  if (picked === 'work' || picked === 'branch') return picked
  if (picked && folder.commits.some(c => c.sha === picked)) return picked
  if (folder.uncommitted.length) return 'work'
  return folder.commits[0]?.sha ?? 'work'
}

/** How many changes the view's switch counts: the uncommitted files and the commits, every folder's. */
export function changeCount(changes: SessionChanges | null | undefined): number {
  return (changes?.folders ?? []).reduce((n, f) => n + f.uncommitted.length + f.commits.length, 0)
}

/**
 * The repo a folder belongs to, for the picker: the board's name of the repo it is or a worktree
 * of (`<repo>/.claude/worktrees/<name>`), else that repo's folder name.
 */
export function folderName(dir: string, repos: { name: string; path: string }[]): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const repo = norm(dir).replace(/\/\.claude\/worktrees\/[^/]+$/, '')
  const named = repos.find(r => norm(r.path) === repo)
  return named?.name ?? repo.split('/').pop() ?? dir
}

/**
 * The entry a terminal's session has on its cards: by its id, else (an agent whose id is found
 * later, a cloud session) the newest of its kind in its folder. None for a shell or a run.
 */
export function recordedSession(cards: Card[], info: PtyInfo): SessionRef | undefined {
  if (info.kind === 'shell' || info.kind === 'run') return undefined
  const refs = cards.filter(c => info.cardIds?.includes(c.id)).flatMap(c => c.sessions)
  if (info.sessionId) {
    const byId = refs.find(r => r.id === info.sessionId)
    if (byId) return byId
  }
  const dir = info.worktree ?? info.cwd
  return refs
    .filter(r => r.kind === info.kind && r.cwd === dir)
    .sort((a, b) => b.started.localeCompare(a.started))[0]
}

/** A folder the Changes view follows: where it is, the repo's name, and its recorded base. */
export type SessionFolder = { dir: string; name: string; base?: string }

/**
 * The folders of a terminal's session, the one it runs in first, then the other repos it was
 * given (worktrees of them for a worktree session), each with the base its card recorded.
 */
export function sessionFolders(info: PtyInfo, ref: SessionRef | undefined, repos: { name: string; path: string }[]): SessionFolder[] {
  const dirs = [info.worktree ?? info.cwd, ...(ref?.dirs ?? [])].filter((d, i, all) => d && all.indexOf(d) === i)
  return dirs.map(dir => ({ dir, name: folderName(dir, repos), ...(ref?.bases?.[dir] ? { base: ref.bases[dir] } : {}) }))
}
