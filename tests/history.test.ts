// The History page and the branch picker: git's log and branch list parsed, a new branch's name
// checked, and a scratch repo (with a scratch bare remote) read and switched: its history in pages
// with the commits not pushed marked, a commit's files (the first commit's and a merge's
// included), and the switch to a branch of its own, a remote's, and a new one, with git's refusal
// when uncommitted changes would be lost.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { branchNameProblem, parseBranches, parseHistory, parseRefs } from '@shared/history'
import { branchesOf, commitChanges, commitTexts, repoHistory, switchBranch } from '../src/main/history'

describe('parsing git', () => {
  it('reads the log: refs, card trailers, the body less its subject, parents, and the commits not pushed', () => {
    const record = (fields: string[]) => fields.join('\x1f') + '\x1e'
    const out =
      record(['a'.repeat(40), 'aaaaaaa', 'Ada', '2026-12-14T10:00:00+01:00', 'p1 p2', 'HEAD -> main, origin/main, tag: v1', 'Merge it', 'Merge it\n\nWhy it was merged.\n\nCard: cork-3, CORK-4\n']) +
      '\n' +
      record(['b'.repeat(40), 'bbbbbbb', 'Bo', '2026-12-13T10:00:00Z', '', '', 'First', 'First\n'])
    expect(parseHistory(out, new Set(['a'.repeat(40)]))).toEqual([
      {
        sha: 'a'.repeat(40),
        short: 'aaaaaaa',
        author: 'Ada',
        date: '2026-12-14T10:00:00+01:00',
        subject: 'Merge it',
        body: 'Why it was merged.\n\nCard: cork-3, CORK-4',
        parents: 2,
        refs: ['main', 'origin/main', 'v1'],
        cards: ['CORK-3', 'CORK-4'],
        unpushed: true,
      },
      { sha: 'b'.repeat(40), short: 'bbbbbbb', author: 'Bo', date: '2026-12-13T10:00:00Z', subject: 'First', body: '', parents: 0, refs: [], cards: [] },
    ])
    expect(parseRefs('HEAD, origin/HEAD, origin/feature')).toEqual(['origin/feature'])
  })

  it('lists the branches: the current first, then the newest; then the remotes’ no branch tracks or shares a name with', () => {
    const ref = (fields: string[]) => fields.join('\x1f') + '\x1e\n'
    const out = [
      ref(['refs/heads/old', ' ', '', '', '2026-01-01T00:00:00Z']),
      ref(['refs/heads/new', ' ', '', 'origin/new', '2026-12-01T00:00:00Z']),
      ref(['refs/heads/main', '*', '/code/game', 'origin/main', '2026-06-01T00:00:00Z']),
      ref(['refs/heads/worktree-card-g-1', ' ', '/code/game/.claude/worktrees/card-g-1', '', '2026-11-01T00:00:00Z']),
      ref(['refs/remotes/origin/HEAD', ' ', '', '', '2026-06-01T00:00:00Z']),
      ref(['refs/remotes/origin/main', ' ', '', '', '2026-06-01T00:00:00Z']),
      ref(['refs/remotes/origin/new', ' ', '', '', '2026-12-01T00:00:00Z']),
      ref(['refs/remotes/origin/old', ' ', '', '', '2026-01-01T00:00:00Z']),
      ref(['refs/remotes/origin/theirs', ' ', '', '', '2026-10-01T00:00:00Z']),
      ref(['refs/remotes/fork/later', ' ', '', '', '2026-12-10T00:00:00Z']),
    ].join('')
    expect(parseBranches(out, '/code/game/')).toEqual([
      { name: 'main', current: true, upstream: 'origin/main', date: '2026-06-01T00:00:00Z' },
      { name: 'new', upstream: 'origin/new', date: '2026-12-01T00:00:00Z' },
      { name: 'worktree-card-g-1', worktree: '/code/game/.claude/worktrees/card-g-1', date: '2026-11-01T00:00:00Z' },
      { name: 'old', date: '2026-01-01T00:00:00Z' },
      { name: 'fork/later', remote: true, date: '2026-12-10T00:00:00Z' },
      { name: 'origin/theirs', remote: true, date: '2026-10-01T00:00:00Z' },
    ])
  })

  it('checks a new branch’s name', () => {
    expect(branchNameProblem('feature/moon-base')).toBeUndefined()
    expect(branchNameProblem('')).toBeTruthy()
    expect(branchNameProblem('main', ['main'])).toMatch(/already exists/)
    for (const bad of ['two words', '-f', 'a..b', 'a~1', 'a:b', 'x.lock', '.hidden', 'a/', 'a//b', '@', 'a@{1}', 'end.']) {
      expect(branchNameProblem(bad), bad).toBeTruthy()
    }
  })
})

describe('a repo’s history and branches', () => {
  let dir: string
  let repo: string
  let remote: string
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const id = ['-c', 'user.email=e@x', '-c', 'user.name=E']
  const commit = (message: string) => run(repo, ...id, 'commit', '-qam', message)
  const write = (file: string, text: string) => writeFileSync(path.join(repo, file), text)
  const branch = () => run(repo, 'branch', '--show-current').trim()

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-history-'))
    repo = path.join(dir, 'code')
    remote = path.join(dir, 'remote.git')
    run(dir, 'init', '-q', '--bare', '-b', 'main', 'remote.git')
    run(dir, 'init', '-q', '-b', 'main', 'code')
    write('a.txt', 'one\n')
    run(repo, 'add', '.')
    commit('First')
    run(repo, 'remote', 'add', 'origin', remote)
    run(repo, 'push', '-q', '-u', 'origin', 'main')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads the branch’s commits, newest first, marking those no remote has', async () => {
    write('a.txt', 'two\n')
    commit('Second\n\nCard: G-1')
    const history = await repoHistory(repo)
    expect(history.branch).toBe('main')
    expect(history.more).toBe(false)
    expect(history.commits.map(c => [c.subject, !!c.unpushed, c.cards])).toEqual([
      ['Second', true, ['G-1']],
      ['First', false, []],
    ])
    expect(history.commits[1].refs).toEqual(['origin/main'])
    expect((await repoHistory(repo, 1)).commits.map(c => c.subject)).toEqual(['First'])
  })

  it('reads a commit’s files: the first commit’s, and a merge’s against its first parent', async () => {
    const first = run(repo, 'rev-parse', 'HEAD').trim()
    expect(await commitChanges(repo, first)).toEqual([{ status: 'A', path: 'a.txt', add: 1, del: 0 }])
    expect(await commitTexts(repo, first, 'a.txt')).toEqual({ original: null, modified: 'one\n', workTree: false })
    run(repo, 'switch', '-q', '-c', 'side')
    write('b.txt', 'side\n')
    run(repo, 'add', '.')
    commit('Side')
    run(repo, 'switch', '-q', 'main')
    write('a.txt', 'main\n')
    commit('Main')
    run(repo, ...id, 'merge', '-q', '--no-edit', 'side')
    const merge = run(repo, 'rev-parse', 'HEAD').trim()
    expect(await commitChanges(repo, merge)).toEqual([{ status: 'A', path: 'b.txt', add: 1, del: 0 }])
    await expect(commitChanges(repo, '--all')).rejects.toThrow(/Not a commit/)
  })

  it('switches to a branch of its own, a remote’s, and a new one, keeping what is uncommitted', async () => {
    run(repo, 'branch', 'feature')
    // A branch only the remote has, pushed from a clone.
    run(dir, 'clone', '-q', remote, 'other')
    run(path.join(dir, 'other'), 'switch', '-q', '-c', 'theirs')
    run(path.join(dir, 'other'), 'push', '-q', '-u', 'origin', 'theirs')
    run(repo, 'fetch', '-q')
    expect((await branchesOf(repo)).map(b => [b.name, !!b.remote, !!b.current])).toEqual([
      ['main', false, true],
      ['feature', false, false],
      ['origin/theirs', true, false],
    ])
    write('a.txt', 'edited\n')
    expect((await switchBranch(repo, 'feature', 'local'))?.branch).toBe('feature')
    expect(run(repo, 'status', '--porcelain').trim()).toBe('M a.txt')
    expect((await switchBranch(repo, 'origin/theirs', 'remote'))?.upstream).toBe('origin/theirs')
    expect(branch()).toBe('theirs')
    expect((await switchBranch(repo, 'moon-base', 'create'))?.branch).toBe('moon-base')
    await expect(switchBranch(repo, 'main', 'create')).rejects.toThrow(/already exists/)
    await expect(switchBranch(repo, 'nowhere', 'local')).rejects.toThrow(/no branch/)
    await expect(switchBranch(repo, '--detach', 'local')).rejects.toThrow(/Not a branch/)
  })

  it('leaves the branch as it is when a switch would lose an uncommitted change, saying why', async () => {
    run(repo, 'switch', '-q', '-c', 'feature')
    write('a.txt', 'feature\n')
    commit('Feature')
    run(repo, 'switch', '-q', 'main')
    write('a.txt', 'not committed\n')
    await expect(switchBranch(repo, 'feature', 'local')).rejects.toThrow(/local changes/)
    expect(branch()).toBe('main')
  })
})
