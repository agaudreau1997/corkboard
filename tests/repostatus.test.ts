// The status bar's git: the status it reads, and push and pull against a scratch bare remote.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoStatus } from '@shared/types'
import { addWorktree, CodeRepoWatch, parseStatus, pullRepo, pushRepo, repoStatus } from '../src/main/git'

describe('parseStatus', () => {
  it('reads the branch, its upstream and how far apart they are', () => {
    const out = ['# branch.oid 0123456789abcdef', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', ''].join('\0')
    expect(parseStatus(out)).toEqual({ head: '0123456', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changed: 0 })
  })

  it('counts changed, unmerged and untracked files, a rename once', () => {
    const out = [
      '# branch.oid 0123456789abcdef',
      '# branch.head feature/x',
      '1 .M N... 100644 100644 100644 aaa bbb src/a.ts',
      '2 R. N... 100644 100644 100644 aaa bbb R100 src/new name.ts',
      'src/old name.ts',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/c.ts',
      '? notes.txt',
      '',
    ].join('\0')
    const status = parseStatus(out)
    expect(status.changed).toBe(4)
    expect(status.branch).toBe('feature/x')
    expect(status.upstream).toBeUndefined()
  })

  it('a detached HEAD has no branch; a repo with no commit no head', () => {
    expect(parseStatus('# branch.oid 0123456789\0# branch.head (detached)\0')).toEqual({ head: '0123456', ahead: 0, behind: 0, changed: 0 })
    expect(parseStatus('# branch.oid (initial)\0# branch.head main\0')).toEqual({ branch: 'main', ahead: 0, behind: 0, changed: 0 })
  })

  it('an upstream whose branch is gone counts as none', () => {
    const out = '# branch.oid 0123456789\0# branch.head main\0# branch.upstream origin/main\0'
    expect(parseStatus(out).upstream).toBeUndefined()
  })
})

describe('push and pull', () => {
  let dir: string
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd }).toString()
  const commit = (cwd: string, message: string) => run(cwd, '-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', message)

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-repo-'))
    run(dir, 'init', '-q', '--bare', '-b', 'main', 'remote.git')
    run(dir, 'init', '-q', '-b', 'main', 'code')
    commit(path.join(dir, 'code'), 'First')
    run(path.join(dir, 'code'), 'remote', 'add', 'origin', path.join(dir, 'remote.git'))
  })

  // A watch stopped mid-read can leave a `git status` running in the folder for a moment, and
  // Windows refuses to remove a folder a process still has open (EPERM): try again until it ends.
  // Not `rmSync`: it gives up on Windows's "access denied" at once, and would hold up the loop
  // that closes the watch's own handles on the folder.
  afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

  it('a missing folder or one that is not a repo has no status', async () => {
    expect(await repoStatus(path.join(dir, 'nowhere'))).toBeNull()
    expect(await repoStatus(path.join(dir, 'remote.git'))).toBeNull()
  })

  it('pushes a branch with no upstream to origin and sets it, then counts what is ahead', async () => {
    const code = path.join(dir, 'code')
    writeFileSync(path.join(code, 'new.txt'), 'x')
    const before = await repoStatus(code)
    expect(before).toMatchObject({ branch: 'main', remote: 'origin', changed: 1 })
    expect(before).not.toHaveProperty('upstream')
    const pushed = await pushRepo(code)
    expect(pushed).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0 })
    commit(code, 'Second')
    expect(await repoStatus(code)).toMatchObject({ ahead: 1 })
    expect(await pushRepo(code)).toMatchObject({ ahead: 0 })
    expect(run(dir, '--git-dir=remote.git', 'log', '--format=%s', 'main')).toBe('Second\nFirst\n')
    // Nothing was committed: the untracked file is still there, uncommitted.
    expect((await repoStatus(code))?.changed).toBe(1)
  })

  it('pulls fast-forward only, and says so when the branch diverged', async () => {
    const code = path.join(dir, 'code')
    await pushRepo(code)
    run(dir, 'clone', '-q', path.join(dir, 'remote.git'), 'other')
    const other = path.join(dir, 'other')
    commit(other, 'From the other machine')
    run(other, 'push', '-q')
    expect(await pullRepo(code)).toMatchObject({ pulled: 1, status: { ahead: 0, behind: 0 } })

    commit(other, 'There')
    run(other, 'push', '-q')
    commit(code, 'Here')
    await expect(pullRepo(code)).rejects.toThrow(/main and origin\/main have diverged \(1 here, 1 there\)/)
    expect(run(code, 'log', '-1', '--format=%s')).toBe('Here\n')
  })

  it('a branch with no upstream has nothing to pull', async () => {
    await expect(pullRepo(path.join(dir, 'code'))).rejects.toThrow(/no upstream/)
  })

  it('the watch sees a commit made in a worktree of the repo', async () => {
    const code = path.join(dir, 'code')
    await pushRepo(code)
    const tree = path.join(dir, 'tree')
    run(code, 'worktree', 'add', '-q', '-b', 'side', tree)
    const seen: (RepoStatus | undefined)[] = []
    const watch = new CodeRepoWatch((_key, statuses) => seen.push(statuses[0]), Infinity, 50)
    try {
      expect(await watch.watch('p:board', [{ name: 'code', path: tree }])).toMatchObject([{ name: 'code', branch: 'side', ahead: 0 }])
      run(tree, 'branch', '-q', '--set-upstream-to=origin/main')
      commit(tree, 'In the worktree')
      const end = Date.now() + 5000
      while (!seen.some(s => s?.ahead === 1) && Date.now() < end) await new Promise(r => setTimeout(r, 50))
      expect(seen.at(-1)).toMatchObject({ branch: 'side', upstream: 'origin/main', ahead: 1 })
    } finally {
      watch.stop()
    }
  })

  it('watches every code repo of a board, by its name there, and leaves out one that is not a repo', async () => {
    const code = path.join(dir, 'code')
    run(dir, 'init', '-q', '-b', 'master', 'engine')
    const engine = path.join(dir, 'engine')
    commit(engine, 'Engine')
    const seen: RepoStatus[][] = []
    const watch = new CodeRepoWatch((_key, statuses) => seen.push(statuses), Infinity, 50)
    try {
      const repos = [
        { name: 'game', path: code },
        { name: 'engine', path: engine },
        { name: 'docs', path: path.join(dir, 'nowhere') },
      ]
      expect(await watch.watch('p:board', repos)).toMatchObject([
        { name: 'game', branch: 'main' },
        { name: 'engine', branch: 'master' },
      ])
      // What a slow machine sent ahead of that answer (one repo before the other) is not the commit.
      seen.length = 0
      commit(engine, 'Engine fix')
      const end = Date.now() + 5000
      while (!seen.length && Date.now() < end) await new Promise(r => setTimeout(r, 50))
      expect(seen.at(-1)?.map(s => s.name)).toEqual(['game', 'engine'])
    } finally {
      watch.stop()
    }
  })

  it('a repo slow to answer does not hold the others back, and joins them when it has', async () => {
    const code = path.join(dir, 'code')
    run(dir, 'init', '-q', '-b', 'master', 'engine')
    const engine = path.join(dir, 'engine')
    commit(engine, 'Engine')
    // The engine's status, as a big tree's read for the first time: it answers when told to.
    let answerEngine = () => {}
    const engineRead = new Promise<void>(resolve => (answerEngine = resolve))
    const status: typeof repoStatus = async (repo, name) => {
      if (name === 'engine') await engineRead
      return repoStatus(repo, name)
    }
    const seen: string[][] = []
    const watch = new CodeRepoWatch((_key, statuses) => seen.push(statuses.map(s => s.name)), Infinity, 50, { earlyMs: 20, status })
    try {
      const answer = watch.watch('p:board', [
        { name: 'game', path: code },
        { name: 'engine', path: engine },
      ])
      const end = Date.now() + 5000
      while (!seen.length && Date.now() < end) await new Promise(r => setTimeout(r, 20))
      expect(seen).toEqual([['game']])
      answerEngine()
      expect((await answer).map(s => s.name)).toEqual(['game', 'engine'])
      // Sent on its own that once: what the watch may have sent since (a file read wakes it on
      // Windows) has them both.
      expect(seen.filter(names => names.join() === 'game')).toHaveLength(1)
    } finally {
      answerEngine()
      watch.stop()
    }
  })

  it('a watch replaced while a repo of its is slow sends no more for it', async () => {
    const code = path.join(dir, 'code')
    // Two repos that answer when told to, beside one that answers at once.
    const told: Record<string, () => void> = {}
    const reads: Record<string, Promise<void>> = {
      slow: new Promise(resolve => (told.slow = resolve)),
      slower: new Promise(resolve => (told.slower = resolve)),
    }
    const status: typeof repoStatus = async (repo, name) => {
      await reads[name ?? '']
      return repoStatus(repo, name)
    }
    const seen: string[] = []
    const sent = (key: string, statuses: RepoStatus[]) => seen.push(`${key}: ${statuses.map(s => s.name).join()}`)
    const watch = new CodeRepoWatch(sent, Infinity, 50, { earlyMs: 0, status })
    try {
      const first = watch.watch(
        'p:board',
        ['slow', 'slower', 'code'].map(name => ({ name, path: code })),
      )
      const end = Date.now() + 5000
      while (!seen.length && Date.now() < end) await new Promise(r => setTimeout(r, 20))
      expect(seen).toEqual(['p:board: code'])
      // Another board comes in front before the first one's repos have all answered.
      expect((await watch.watch('p:other', [{ name: 'code', path: code }])).map(s => s.name)).toEqual(['code'])
      told.slow()
      told.slower()
      expect(await first).toEqual([])
      expect(seen.filter(s => s.startsWith('p:board'))).toEqual(['p:board: code'])
    } finally {
      told.slow()
      told.slower()
      watch.stop()
    }
  })

  it('asked twice at once for the same repos, it still watches them', async () => {
    const code = path.join(dir, 'code')
    const seen: RepoStatus[][] = []
    const watch = new CodeRepoWatch((_key, statuses) => seen.push(statuses), Infinity, 50)
    try {
      const repos = [{ name: 'code', path: code }]
      const [first, second] = await Promise.all([watch.watch('p:board', repos), watch.watch('p:board', repos)])
      // The first, overtaken, answers nothing; the second answers, and its watch is in place.
      expect(first).toEqual([])
      expect(second).toMatchObject([{ name: 'code', branch: 'main' }])
      commit(code, 'Second')
      const moved = () => seen.some(statuses => statuses[0] && statuses[0].head !== second[0].head)
      const end = Date.now() + 5000
      while (!moved() && Date.now() < end) await new Promise(r => setTimeout(r, 50))
      expect(moved()).toBe(true)
    } finally {
      watch.stop()
    }
  })

  it("a session's worktree of another repo: Claude Code's place and branch, reused, and ignored", async () => {
    const code = path.join(dir, 'code')
    const tree = await addWorktree(code, 'card-g-1')
    expect(tree).toBe(path.join(code, '.claude', 'worktrees', 'card-g-1'))
    expect(run(tree, 'branch', '--show-current')).toBe('worktree-card-g-1\n')
    expect(await addWorktree(code, 'card-g-1')).toBe(tree)
    // The folder sits in the checkout, which doesn't show it as a change.
    expect((await repoStatus(code))?.changed).toBe(0)
    // A branch left from before (its worktree removed) is checked out again.
    run(code, 'worktree', 'remove', tree)
    expect(await addWorktree(code, 'card-g-1')).toBe(tree)
    expect(run(tree, 'branch', '--show-current')).toBe('worktree-card-g-1\n')
  })
})
