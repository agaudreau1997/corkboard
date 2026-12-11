// A session's Changes view: git's output parsed into files and diffs, a scratch repo read in each
// scope (uncommitted, each commit since the base, the whole branch), the base found when the card
// recorded none, and the watch that follows a file being edited.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  changeCount,
  filesOf,
  folderName,
  parseDiff,
  parseNumstat,
  pickScope,
  recordedSession,
  sessionFolders,
  type SessionChanges,
  untrackedDiff,
} from '@shared/changes'
import type { Card, PtyInfo } from '@shared/types'
import { ChangesWatch, fileDiff, findBase, folderChanges } from '../src/main/changes'

describe('parsing git', () => {
  it('reads numstat and name-status into files, a rename with its old path and a binary file', () => {
    const numstat = ['3\t1\tsrc/a.ts', '0\t0\t', 'old name.ts', 'new name.ts', '-\t-\timg.png', '5\t0\tsrc/tab\there.ts', ''].join('\0')
    const names = ['M', 'src/a.ts', 'R096', 'old name.ts', 'new name.ts', 'A', 'img.png', 'A', 'src/tab\there.ts', ''].join('\0')
    expect(parseNumstat(numstat, names)).toEqual([
      { status: 'M', path: 'src/a.ts', add: 3, del: 1 },
      { status: 'R', path: 'new name.ts', from: 'old name.ts', add: 0, del: 0 },
      { status: 'A', path: 'img.png', add: 0, del: 0, binary: true },
      { status: 'A', path: 'src/tab\there.ts', add: 5, del: 0 },
    ])
    expect(parseNumstat('', '')).toEqual([])
  })

  it('numbers a diff’s lines in the old file and the new, hunk by hunk', () => {
    const text = [
      'diff --git a/a.ts b/a.ts',
      'index 1..2 100644',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,3 +1,3 @@ export',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '@@ -10,2 +10,3 @@',
      ' ten',
      '+ten and a half',
      ' eleven',
      '\\ No newline at end of file',
      '',
    ].join('\n')
    const diff = parseDiff('a.ts', text)
    expect(diff.lines).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,3 @@ export' },
      { kind: 'ctx', text: 'one', old: 1, new: 1 },
      { kind: 'del', text: 'two', old: 2 },
      { kind: 'add', text: 'TWO', new: 2 },
      { kind: 'ctx', text: 'three', old: 3, new: 3 },
      { kind: 'hunk', text: '@@ -10,2 +10,3 @@' },
      { kind: 'ctx', text: 'ten', old: 10, new: 10 },
      { kind: 'add', text: 'ten and a half', new: 11 },
      { kind: 'ctx', text: 'eleven', old: 11, new: 12 },
      { kind: 'note', text: 'No newline at end of file' },
    ])
    expect(parseDiff('b.png', 'diff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n')).toEqual({ path: 'b.png', lines: [], binary: true })
  })

  it('shows an untracked file as all added, and a binary one as no lines', () => {
    expect(untrackedDiff('n.txt', 'a\nb\n').lines).toEqual([
      { kind: 'hunk', text: '@@ -0,0 +1,2 @@' },
      { kind: 'add', text: 'a', new: 1 },
      { kind: 'add', text: 'b', new: 2 },
    ])
    expect(untrackedDiff('n.bin', 'a\0b')).toEqual({ path: 'n.bin', lines: [], binary: true })
    expect(untrackedDiff('empty', '').lines).toEqual([])
  })

  it('picks the scope a folder opens on, and keeps the one picked while it is there', () => {
    const folder = { dir: '/c', name: 'c', uncommitted: [], commits: [{ sha: 'abc', short: 'abc', subject: 's', files: [] }], branchFiles: [] }
    expect(pickScope(folder)).toBe('abc')
    expect(pickScope(folder, 'branch')).toBe('branch')
    expect(pickScope(folder, 'gone')).toBe('abc')
    expect(pickScope({ ...folder, uncommitted: [{ status: 'M', path: 'a', add: 1, del: 0 }] })).toBe('work')
    expect(pickScope({ ...folder, commits: [] })).toBe('work')
    expect(filesOf(folder, 'nope')).toEqual([])
    const changes: SessionChanges = { folders: [{ ...folder, uncommitted: [{ status: '?', path: 'x', add: 1, del: 0 }] }, folder] }
    expect(changeCount(changes)).toBe(3)
    expect(changeCount(null)).toBe(0)
  })
})

describe('the session a terminal runs, and its folders', () => {
  const card = (id: string, sessions: Card['sessions']): Card => ({ id, title: id, list: 'doing', pos: 0, labels: [], links: [], after: [], sessions, body: '', extra: {} })
  const info: PtyInfo = { id: 't1', title: 'x', cwd: '/code/game', kind: 'local', cardIds: ['G-1'], sessionId: 's2' }

  it('finds the entry by the session’s id, else the newest of its kind in its folder', () => {
    const cards = [
      card('G-1', [
        { id: 's1', kind: 'local', started: '2026-12-01T00:00:00.000Z', cwd: '/code/game' },
        { id: 's2', kind: 'local', started: '2026-12-02T00:00:00.000Z', cwd: '/code/game', bases: { '/code/game': 'aaa' } },
      ]),
      card('G-2', [{ id: 's9', kind: 'local', started: '2026-12-09T00:00:00.000Z', cwd: '/code/game' }]),
    ]
    expect(recordedSession(cards, info)?.id).toBe('s2')
    const found = { ...info, sessionId: undefined }
    expect(recordedSession(cards, found)?.id).toBe('s2')
    expect(recordedSession(cards, { ...info, kind: 'shell' })).toBeUndefined()
  })

  it('lists the folder it runs in, then the repos it was given, by the board’s names, with their bases', () => {
    const worktree = { ...info, kind: 'local-worktree' as const, worktree: '/code/game/.claude/worktrees/g-1' }
    const ref = {
      kind: 'local-worktree' as const,
      started: '',
      dirs: ['/code/engine/.claude/worktrees/g-1'],
      bases: { '/code/game/.claude/worktrees/g-1': 'aaa', '/code/engine/.claude/worktrees/g-1': 'bbb' },
    }
    const repos = [
      { name: 'Game', path: '/code/game' },
      { name: 'Engine', path: '/code/engine/' },
    ]
    expect(sessionFolders(worktree, ref, repos)).toEqual([
      { dir: '/code/game/.claude/worktrees/g-1', name: 'Game', base: 'aaa' },
      { dir: '/code/engine/.claude/worktrees/g-1', name: 'Engine', base: 'bbb' },
    ])
    expect(sessionFolders(info, undefined, [])).toEqual([{ dir: '/code/game', name: 'game' }])
    expect(folderName('C:\\code\\tools', [])).toBe('tools')
  })
})

describe('reading a repo', () => {
  let dir: string
  let repo: string
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const commit = (cwd: string, message: string) => run(cwd, '-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-qam', message)
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    writeFileSync(path.join(repo, file), text)
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-changes-'))
    repo = path.join(dir, 'code')
    run(dir, 'init', '-q', '-b', 'main', 'code')
    write('src/a.ts', 'one\ntwo\nthree\n')
    write('gone.txt', 'bye\n')
    run(repo, 'add', '-A')
    commit(repo, 'Start')
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads each scope: uncommitted with untracked files, each commit since the base, the whole branch', async () => {
    const base = run(repo, 'rev-parse', 'HEAD').trim()
    run(repo, 'checkout', '-q', '-b', 'feature')
    write('src/a.ts', 'one\nTWO\nthree\n')
    commit(repo, 'Shout two')
    run(repo, 'rm', '-q', 'gone.txt')
    write('src/b.ts', 'new\n')
    run(repo, 'add', 'src/b.ts')
    commit(repo, 'Add b, drop gone')
    write('src/a.ts', 'one\nTWO\nthree\nfour\n')
    write('notes/todo.md', 'a\nb\nc\n')

    const changes = await folderChanges(repo, 'code', base)
    expect(changes.branch).toBe('feature')
    expect(changes.base).toEqual({ sha: base, ref: base.slice(0, 7) })
    expect(changes.uncommitted).toEqual([
      { status: 'M', path: 'src/a.ts', add: 1, del: 0 },
      { status: '?', path: 'notes/todo.md', add: 3, del: 0 },
    ])
    expect(changes.commits.map(c => c.subject)).toEqual(['Add b, drop gone', 'Shout two'])
    expect(changes.commits[0].files).toEqual([
      { status: 'D', path: 'gone.txt', add: 0, del: 1 },
      { status: 'A', path: 'src/b.ts', add: 1, del: 0 },
    ])
    expect(changes.branchFiles).toEqual([
      { status: 'D', path: 'gone.txt', add: 0, del: 1 },
      { status: 'M', path: 'src/a.ts', add: 2, del: 1 },
      { status: 'A', path: 'src/b.ts', add: 1, del: 0 },
      { status: '?', path: 'notes/todo.md', add: 3, del: 0 },
    ])

    const work = await fileDiff(repo, 'work', 'src/a.ts', base)
    expect(work.lines.filter(l => l.kind === 'add')).toEqual([{ kind: 'add', text: 'four', new: 4 }])
    const untracked = await fileDiff(repo, 'work', 'notes/todo.md', base)
    expect(untracked.lines.map(l => l.kind)).toEqual(['hunk', 'add', 'add', 'add'])
    const shout = await fileDiff(repo, changes.commits[1].sha, 'src/a.ts', base)
    expect(shout.lines.filter(l => l.kind !== 'ctx')).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,3 @@' },
      { kind: 'del', text: 'two', old: 2 },
      { kind: 'add', text: 'TWO', new: 2 },
    ])
    const whole = await fileDiff(repo, 'branch', 'src/a.ts', base)
    expect(whole.lines.filter(l => l.kind === 'add').map(l => l.text)).toEqual(['TWO', 'four'])
    expect((await fileDiff(repo, 'branch', 'gone.txt', base)).lines.filter(l => l.kind === 'del')).toEqual([{ kind: 'del', text: 'bye', old: 1 }])
    await expect(fileDiff(repo, 'HEAD; rm -rf', 'src/a.ts')).rejects.toThrow(/No such scope/)
  })

  it('without a recorded base, starts the branch where it forks from main, or from the remote’s default branch', async () => {
    const start = run(repo, 'rev-parse', 'HEAD').trim()
    run(repo, 'checkout', '-q', '-b', 'feature')
    write('src/a.ts', 'changed\n')
    commit(repo, 'On the branch')
    expect(await findBase(repo)).toEqual({ sha: start, ref: 'main' })
    // A recorded base the repo no longer has falls back the same way.
    expect(await findBase(repo, 'f'.repeat(40))).toEqual({ sha: start, ref: 'main' })
    const changes = await folderChanges(repo, 'code')
    expect(changes.commits.map(c => c.subject)).toEqual(['On the branch'])

    // A clone: the remote's HEAD comes first.
    const clone = path.join(dir, 'clone')
    run(dir, 'clone', '-q', repo, 'clone')
    run(clone, 'checkout', '-q', '-b', 'mine')
    expect((await findBase(clone))?.ref).toBe('origin/feature')
  })

  it('a folder that is not a repo is missing; one before its first commit shows what is there', async () => {
    expect(await folderChanges(path.join(dir, 'nowhere'), 'x')).toMatchObject({ missing: true })
    run(dir, 'init', '-q', '-b', 'main', 'fresh')
    writeFileSync(path.join(dir, 'fresh', 'a.txt'), 'a\n')
    const fresh = await folderChanges(path.join(dir, 'fresh'), 'fresh')
    expect(fresh.uncommitted).toEqual([{ status: '?', path: 'a.txt', add: 1, del: 0 }])
    expect(fresh.commits).toEqual([])
  })

  it('follows a file being edited, with no commit and nothing staged', async () => {
    const seen: SessionChanges[] = []
    const watch = new ChangesWatch((_id, changes) => seen.push(changes), 50)
    try {
      const first = await watch.follow('t1', { folders: [{ dir: repo, name: 'code' }] })
      expect(first?.folders[0].uncommitted).toEqual([])
      write('src/a.ts', 'one\ntwo\nthree\nfour\n')
      const end = Date.now() + 5000
      while (!seen.some(c => c.folders[0].uncommitted.length) && Date.now() < end) await new Promise(r => setTimeout(r, 50))
      expect(seen.at(-1)?.folders[0].uncommitted).toEqual([{ status: 'M', path: 'src/a.ts', add: 1, del: 0 }])
      expect(await watch.follow('t2', { cloud: true, folders: [] })).toEqual({ cloud: true, folders: [] })
      expect(await watch.follow(null, null)).toBeNull()
    } finally {
      watch.stop()
    }
  })
})
