// Images attached to a message in the Conversation view: written where the agent can read them,
// and typed into its TUI the way each agent takes an image (tried with Claude Code 2.1.332 and
// codex-cli 0.176.0: Claude Code reads each line of a paste that is an image's path, Codex a paste
// that is one path, quoted when it has a space).

import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attachDir, saveAttachment } from '../src/main/attachments'
import { ANTIGRAVITY, CLAUDE_CODE, CODEX } from '../src/shared/agents'
import { pasteInput, pasteText } from '../src/shared/ptyinput'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

const dirs: string[] = []
const scratch = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'attach-test-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('saveAttachment', () => {
  it('writes an image under a name of its bytes, once however often it comes', async () => {
    const dir = path.join(scratch(), 'attachments')
    const file = await saveAttachment(new Uint8Array(PNG), dir)
    expect(path.dirname(file)).toBe(dir)
    expect(path.basename(file)).toMatch(/^[0-9a-f]{16}\.png$/)
    expect(readFileSync(file).equals(PNG)).toBe(true)
    expect(await saveAttachment(new Uint8Array(PNG), dir)).toBe(file)
    expect(readdirSync(dir)).toHaveLength(1)
  })

  it('refuses what is no image, or too big', async () => {
    const dir = scratch()
    await expect(saveAttachment(new TextEncoder().encode('#!/bin/sh'), dir)).rejects.toThrow(/image/)
    const big = new Uint8Array(2 * 1024 * 1024)
    big.set(PNG)
    await expect(saveAttachment(big, dir)).rejects.toThrow(/too big/)
    expect(readdirSync(dir)).toEqual([])
  })

  it('sweeps the images of days before', async () => {
    const dir = scratch()
    const old = path.join(dir, 'old.png')
    writeFileSync(old, PNG)
    const twoDaysAgo = (Date.now() - 2 * 24 * 3600 * 1000) / 1000
    utimesSync(old, twoDaysAgo, twoDaysAgo)
    const file = await saveAttachment(new Uint8Array(PNG), dir)
    expect(readdirSync(dir)).toEqual([path.basename(file)])
    expect(statSync(file).isFile()).toBe(true)
  })

  it('goes to the temporary folder, or the test seam', () => {
    expect(attachDir({ CORKBOARD_ATTACH_DIR: '/scratch/a' })).toBe('/scratch/a')
    expect(attachDir({})).toBe(path.join(os.tmpdir(), 'corkboard-attachments'))
  })
})

describe('imagePaste', () => {
  const paths = ['/tmp/corkboard-attachments/a1.png', '/Users/Jo Doe/b2.png']

  it("is one paste for Claude Code: the text, then each image's path on a line of its own", () => {
    expect(CLAUDE_CODE.imagePaste!('what are these?', paths)).toBe(pasteText(`what are these?\n${paths[0]}\n${paths[1]}`))
    expect(CLAUDE_CODE.imagePaste!('', paths.slice(0, 1))).toBe(pasteText(paths[0]))
  })

  it("is a paste a path for Codex, quoted when it has a space, then the text's", () => {
    expect(CODEX.imagePaste!('what are these?', paths)).toBe(pasteText(paths[0]) + pasteText(`"${paths[1]}"`) + pasteText('what are these?'))
    expect(CODEX.imagePaste!('', paths.slice(0, 1))).toBe(pasteText(paths[0]))
  })

  it('sends no Enter: the composer sends it once the TUI took the images', () => {
    for (const agent of [CLAUDE_CODE, CODEX]) expect(agent.imagePaste!('hi', paths).endsWith('\r')).toBe(false)
    expect(pasteInput('hi')).toBe(pasteText('hi') + '\r')
  })

  it('is not offered by an agent without a rich view', () => {
    expect(ANTIGRAVITY.imagePaste).toBeUndefined()
  })
})
