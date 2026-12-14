import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GrepRunner } from '../src/main/files'
import { MAX_GREP_MATCHES } from '../src/shared/files'

let dir: string

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-grep-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
  git('init', '-q')
  writeFileSync(path.join(dir, '.gitignore'), 'build/\n')
  writeFileSync(path.join(dir, 'tracked.ts'), 'const rover = 1\nconst Rover = 2\nconst rovers = 3\n')
  git('add', '.')
  git('-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '-m', 'start')
  writeFileSync(path.join(dir, 'new file.md'), 'the rover\n')
  execFileSync('mkdir', ['-p', path.join(dir, 'build')])
  writeFileSync(path.join(dir, 'build', 'out.js'), 'rover\n')
  writeFileSync(path.join(dir, 'many.txt'), 'hit\n'.repeat(MAX_GREP_MATCHES + 50))
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('GrepRunner', () => {
  it('finds lines in tracked and untracked files, never in ignored ones', async () => {
    const found = await new GrepRunner().run(dir, 'rover', {})
    expect(found?.more).toBe(false)
    expect(found?.matches.map(m => `${m.file}:${m.line}`).sort()).toEqual(['new file.md:1', 'tracked.ts:1', 'tracked.ts:2', 'tracked.ts:3'])
  })

  it('matches case and whole words when asked', async () => {
    const runner = new GrepRunner()
    expect((await runner.run(dir, 'Rover', { caseSensitive: true }))?.matches.map(m => m.line)).toEqual([2])
    expect((await runner.run(dir, 'rovers', { word: true }))?.matches.map(m => m.text)).toEqual(['const rovers = 3'])
    expect((await runner.run(dir, 'rover(s)? =', { regex: true, caseSensitive: true }))?.matches.map(m => m.line)).toEqual([1, 3])
  })

  it('answers nothing found with no lines', async () => {
    expect(await new GrepRunner().run(dir, 'nowhere-to-be-found', {})).toEqual({ matches: [], more: false })
  })

  it('stops at the most it lists, and says there are more', async () => {
    const found = await new GrepRunner().run(dir, 'hit', { word: true })
    expect(found?.matches.length).toBe(MAX_GREP_MATCHES)
    expect(found?.more).toBe(true)
  })

  it('drops a search a newer one overtook', async () => {
    const runner = new GrepRunner()
    const first = runner.run(dir, 'hit', {})
    const second = runner.run(dir, 'rover', {})
    expect(await first).toBeNull()
    expect((await second)?.matches.length).toBe(4)
  })

  it('says why git refused a pattern', async () => {
    await expect(new GrepRunner().run(dir, '(', { regex: true })).rejects.toThrow()
  })
})
