import { describe, expect, it } from 'vitest'
import { fileTree, foldersOf, fuzzyScore, grepArgs, groupMatches, looksLikeText, matchFiles, matchRanges, mention, parseGrepLine, treeRows } from '../src/shared/files'

describe('fuzzyScore', () => {
  it('matches letters in order, in any case, spaces left out', () => {
    expect(fuzzyScore('ssv', 'SessionView.tsx')).not.toBeNull()
    expect(fuzzyScore('session view', 'SessionView.tsx')).not.toBeNull()
    expect(fuzzyScore('vss', 'SessionView.tsx')).toBeNull()
    expect(fuzzyScore('', 'anything')).toEqual({ score: 0, at: [] })
  })

  it('says where each letter matched', () => {
    expect(fuzzyScore('sv', 'SessionView')?.at).toEqual([0, 7])
  })

  it('finds the best places, not the first ones', () => {
    // A greedy pass takes the first `a` and the first `b`; the word starts score more.
    expect(fuzzyScore('ab', 'xa_xb_ab')?.at).toEqual([6, 7])
  })

  it('scores letters in a row and word starts above scattered ones', () => {
    const run = fuzzyScore('state', 'src/state.ts')!.score
    const scattered = fuzzyScore('state', 'src/s_t_a_t_e.ts')!.score
    expect(run).toBeGreaterThan(scattered)
  })
})

describe('matchFiles', () => {
  const files = ['src/renderer/src/state.ts', 'src/main/store.ts', 'docs/using.md', 'src/shared/types.ts', 'tests/state.test.ts']

  it('lists the first files for an empty query', () => {
    expect(matchFiles(files, '', 2).map(m => m.path)).toEqual(files.slice(0, 2))
  })

  it("puts a match in the file's name before one across its folders", () => {
    const found = matchFiles(['src/state/x.ts', 'src/renderer/src/state.ts'], 'state')
    expect(found[0].path).toBe('src/renderer/src/state.ts')
  })

  it('then the shorter path', () => {
    const found = matchFiles(files, 'state')
    expect(found.map(m => m.path)).toEqual(['tests/state.test.ts', 'src/renderer/src/state.ts'])
  })

  it('matches across folders when the name alone does not', () => {
    const found = matchFiles(files, 'docsusing')
    expect(found.map(m => m.path)).toEqual(['docs/using.md'])
    expect(found[0].at[0]).toBe(0)
  })

  it('stays quick on a big repo', () => {
    const many = Array.from({ length: 30000 }, (_, i) => `packages/pkg${i % 50}/src/components/deeply/nested/Component${i}.tsx`)
    const start = performance.now()
    matchFiles(many, 'pkg1comp99')
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('mention', () => {
  it('names a file of the session folder relative to it', () => {
    expect(mention('/code/app', '/code/app', 'src/a.ts')).toBe('@src/a.ts')
    expect(mention('/code/app/', '/code/app', 'src/a.ts')).toBe('@src/a.ts')
  })

  it('names a file of another folder by its whole path', () => {
    expect(mention('/code/app', '/code/lib', 'b.ts')).toBe('@/code/lib/b.ts')
    expect(mention(undefined, '/code/lib', 'b.ts')).toBe('@/code/lib/b.ts')
  })

  it('quotes a path with a space', () => {
    expect(mention('/code', '/code', 'my notes.md')).toBe('@"my notes.md"')
  })

  it('adds a line or a range of lines', () => {
    expect(mention('/c', '/c', 'a.ts', { from: 12 })).toBe('@a.ts#L12')
    expect(mention('/c', '/c', 'a.ts', { from: 12, to: 12 })).toBe('@a.ts#L12')
    expect(mention('/c', '/c', 'a.ts', { from: 12, to: 20 })).toBe('@a.ts#L12-20')
  })

  it('reads Windows paths', () => {
    expect(mention('C:\\code\\app', 'C:\\code\\app', 'src/a.ts')).toBe('@src/a.ts')
  })
})

describe('looksLikeText', () => {
  it('takes a NUL for binary', () => {
    expect(looksLikeText(new TextEncoder().encode('plain text\n'))).toBe(true)
    expect(looksLikeText(new Uint8Array([0x89, 0x50, 0x00, 0x47]))).toBe(false)
  })
})

describe('find in files', () => {
  it("asks git for a fixed string, any case, untracked files in, unless told otherwise", () => {
    const args = grepArgs('a.b', {})
    expect(args).toEqual(expect.arrayContaining(['grep', '-n', '-z', '-I', '--untracked', '-i', '-F', '-e', 'a.b']))
    expect(args.slice(-2)).toEqual(['-e', 'a.b'])
    const strict = grepArgs('a.b', { caseSensitive: true, word: true, regex: true })
    expect(strict).not.toContain('-i')
    expect(strict).toEqual(expect.arrayContaining(['-w', '-E']))
    expect(strict).not.toContain('-F')
  })

  it("passes a query that starts with a dash as the pattern, not an option", () => {
    expect(grepArgs('-n', {}).slice(-2)).toEqual(['-e', '-n'])
  })

  it('reads a line of git grep -n -z', () => {
    expect(parseGrepLine('src/a b.ts\x0012\x00  const x = 1')).toEqual({ file: 'src/a b.ts', line: 12, text: '  const x = 1' })
    expect(parseGrepLine('a.ts\x003\x00with\x00nul')).toEqual({ file: 'a.ts', line: 3, text: 'with\x00nul' })
    expect(parseGrepLine('')).toBeNull()
    expect(parseGrepLine('Binary file x matches')).toBeNull()
  })

  it('cuts a very long line short', () => {
    const m = parseGrepLine(`min.js\x001\x00${'x'.repeat(5000)}`)!
    expect(m.text.length).toBe(401)
    expect(m.text.endsWith('…')).toBe(true)
  })

  it('finds where the query matches in a line', () => {
    expect(matchRanges('State state STATE', 'state', {})).toEqual([
      [0, 5],
      [6, 11],
      [12, 17],
    ])
    expect(matchRanges('State state', 'state', { caseSensitive: true })).toEqual([[6, 11]])
    expect(matchRanges('a.b axb', 'a.b', {})).toEqual([[0, 3]])
    expect(matchRanges('a.b axb', 'a.b', { regex: true })).toEqual([
      [0, 3],
      [4, 7],
    ])
    expect(matchRanges('state states restate', 'state', { word: true })).toEqual([[0, 5]])
    expect(matchRanges('anything', '(', { regex: true })).toEqual([])
  })

  it('groups the lines by file, in the order found', () => {
    const groups = groupMatches([
      { file: 'b.ts', line: 1, text: 'x' },
      { file: 'a.ts', line: 4, text: 'x' },
      { file: 'b.ts', line: 9, text: 'x' },
    ])
    expect(groups.map(g => [g.file, g.matches.map(m => m.line)])).toEqual([
      ['b.ts', [1, 9]],
      ['a.ts', [4]],
    ])
  })
})

describe('the file tree', () => {
  const files = ['src/b.ts', 'README.md', 'src/a/z.ts', 'docs/file10.md', 'docs/file2.md', 'src/A.ts', 'build/x', 'Makefile']

  it('puts each folder first, then its files, by name in any case and numbers as numbers', () => {
    const tree = fileTree(files)
    expect(tree.folders.map(f => f.path)).toEqual(['build', 'docs', 'src'])
    expect(tree.files).toEqual(['Makefile', 'README.md'])
    expect(tree.folders[1].files).toEqual(['docs/file2.md', 'docs/file10.md'])
    const src = tree.folders[2]
    expect(src.folders.map(f => f.path)).toEqual(['src/a'])
    expect(src.files).toEqual(['src/A.ts', 'src/b.ts'])
  })

  it('makes the folders on the way to a deep file, and lists a file once', () => {
    const tree = fileTree(['a/b/c/d.txt', 'a/b/c/d.txt'])
    expect(tree.folders[0].folders[0].folders[0]).toEqual({ path: 'a/b/c', folders: [], files: ['a/b/c/d.txt'] })
  })

  it("draws a folder's contents only while it is open", () => {
    const tree = fileTree(files)
    expect(treeRows(tree, new Set()).map(r => r.name)).toEqual(['build', 'docs', 'src', 'Makefile', 'README.md'])
    const rows = treeRows(tree, new Set(['src', 'src/a']))
    expect(rows.map(r => `${'  '.repeat(r.depth)}${r.name}`)).toEqual(['build', 'docs', 'src', '  a', '    z.ts', '  A.ts', '  b.ts', 'Makefile', 'README.md'])
    expect(rows.find(r => r.path === 'src')).toMatchObject({ kind: 'folder', open: true })
    expect(rows.find(r => r.path === 'docs')).toMatchObject({ kind: 'folder', open: false })
  })

  it("keeps a shut folder's open sub-folders out of sight", () => {
    expect(treeRows(fileTree(files), new Set(['src/a'])).some(r => r.path === 'src/a/z.ts')).toBe(false)
  })

  it('names the folders a file is in, outermost first', () => {
    expect(foldersOf('src/a/z.ts')).toEqual(['src', 'src/a'])
    expect(foldersOf('README.md')).toEqual([])
  })
})
