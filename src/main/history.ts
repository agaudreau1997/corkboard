// The history of a code repo's main checkout and the switch of its branch, for the History page of
// a project's Files tab and the status bar's branch picker. The checkout is the board's code repo as
// the status bar shows it; a session's worktree has its own branch and its Changes view.
//
// Reading takes `--no-optional-locks`, as the Changes view does: a read that refreshed the index
// would wake the status bar's watch, which reads the repo again. Switching is `git switch`, which
// keeps uncommitted changes that don't clash and refuses, saying why, when some would be lost; that
// refusal is what the window shows.

import { parseNumstat, type ChangedFile, type FileTexts } from '@shared/changes'
import {
  BRANCH_FORMAT,
  type Branch,
  branchNameProblem,
  HISTORY_FORMAT,
  HISTORY_PAGE,
  parseBranches,
  parseHistory,
  type RepoHistory,
  type SwitchHow,
} from '@shared/history'
import { diffFiles, headOf, scopeTexts } from './changes'
import { git, repoStatus } from './git'
import type { RepoStatus } from '@shared/types'

const run = (dir: string, args: string[]) => git(dir, ['--no-optional-locks', '-c', 'core.quotepath=off', ...args])

/** The most commits looked through for those no remote has (a repo whose remote is far behind). */
const MAX_UNPUSHED = 2000

const isSha = (sha: string) => /^[0-9a-f]{4,64}$/i.test(sha)

/** A page of the history of the branch checked out, `skip` commits in; empty before the first commit. */
export async function repoHistory(dir: string, skip = 0): Promise<RepoHistory> {
  const branch = await run(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).then(
    out => out.trim() || undefined,
    () => undefined,
  )
  if (!(await headOf(dir))) return { branch, commits: [], more: false }
  const [out, unpushed] = await Promise.all([
    run(dir, ['log', `--max-count=${HISTORY_PAGE + 1}`, `--skip=${Math.max(0, Math.floor(skip))}`, '--decorate=short', HISTORY_FORMAT, 'HEAD', '--']),
    unpushedOf(dir),
  ])
  const commits = parseHistory(out, unpushed)
  return { branch, commits: commits.slice(0, HISTORY_PAGE), more: commits.length > HISTORY_PAGE }
}

/** The commits of HEAD that are on no remote branch; none marked in a repo with no remote. */
async function unpushedOf(dir: string): Promise<Set<string>> {
  const remotes = (await run(dir, ['remote']).catch(() => '')).split('\n').filter(Boolean)
  if (!remotes.length) return new Set()
  const out = await run(dir, ['rev-list', `--max-count=${MAX_UNPUSHED}`, 'HEAD', '--not', '--remotes']).catch(() => '')
  return new Set(out.split('\n').filter(Boolean))
}

/**
 * The files a commit changed: against its first parent (a merge shows what it brought into the
 * branch), or, for the first commit, everything it added.
 */
export async function commitChanges(dir: string, sha: string): Promise<ChangedFile[]> {
  if (!isSha(sha)) throw new Error(`Not a commit: ${sha}`)
  const parents = (await run(dir, ['rev-list', '--parents', '-n', '1', sha])).trim().split(/\s+/).length - 1
  if (parents > 0) return diffFiles(dir, [`${sha}^`, sha])
  const args = ['diff-tree', '--no-commit-id', '--root', '-r', '-M', '-z']
  const [numstat, names] = await Promise.all([run(dir, [...args, '--numstat', sha]), run(dir, [...args, '--name-status', sha])])
  return parseNumstat(numstat, names)
}

/** One file of a commit, before it (its first parent) and after, for the diff editor. */
export function commitTexts(dir: string, sha: string, file: string, from?: string): Promise<FileTexts> {
  if (!isSha(sha)) throw new Error(`Not a commit: ${sha}`)
  return scopeTexts(dir, sha, file, undefined, from)
}

/** The branches the checkout can switch to (parseBranches). */
export async function branchesOf(dir: string): Promise<Branch[]> {
  const out = await run(dir, ['for-each-ref', BRANCH_FORMAT, 'refs/heads', 'refs/remotes'])
  return parseBranches(out, dir)
}

/**
 * Switches the checkout to a branch of its own, to a remote's (making a branch of the same name that
 * tracks it), or to a new branch made at HEAD; answers the status after. Uncommitted changes come
 * along where they don't clash; where they would, git refuses and its words are the error.
 */
export async function switchBranch(dir: string, name: string, how: SwitchHow): Promise<RepoStatus | null> {
  // Never an option: a name is checked before it reaches git's command line.
  if (!name || name.startsWith('-')) throw new Error(`Not a branch: ${name}`)
  const exists = (ref: string) =>
    run(dir, ['rev-parse', '--verify', '-q', ref]).then(
      () => true,
      () => false,
    )
  if (how === 'local') {
    if (!(await exists(`refs/heads/${name}`))) throw new Error(`There is no branch ${name}.`)
    await git(dir, ['switch', '--no-guess', name])
  } else if (how === 'remote') {
    if (!(await exists(`refs/remotes/${name}`))) throw new Error(`There is no remote branch ${name}.`)
    await git(dir, ['switch', '--track', name])
  } else {
    const local = (await run(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean)
    const problem = branchNameProblem(name, local)
    if (problem) throw new Error(problem)
    await git(dir, ['check-ref-format', '--branch', name])
    await git(dir, ['switch', '-c', name])
  }
  return repoStatus(dir)
}
