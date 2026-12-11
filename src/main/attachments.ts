// Images attached to a message in a session's Conversation view, on their way to its agent. An
// agent's TUI takes an image as a file path pasted into its prompt (Claude Code and Codex both turn
// the path into an `[Image #1]` of the message, and read the file there and then: tried with
// Claude Code 2.1.332 and codex-cli 0.176.0), so a pasted or dropped image is written to a file of
// its own first, and the composer pastes its path (`imagePaste` in src/shared/agents.ts).
//
// The files go to a folder of the OS's temporary one, which every agent can read (the app's own
// folder on macOS has a space in its path, which Codex only takes quoted). The name is a
// hash of the bytes, so the same picture twice is one file. The agent has read a file once the
// message is sent, so files older than a day are swept as new ones come.
//
// Test seam: `CORKBOARD_ATTACH_DIR` is the folder in place of the temporary one's.

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_IMAGE_BYTES, sniffImage } from '@shared/images'

/** How long an attached image is kept: long past its message, which the agent read it for. */
const KEEP_MS = 24 * 60 * 60 * 1000

/** The folder attached images are written to. */
export function attachDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CORKBOARD_ATTACH_DIR || path.join(os.tmpdir(), 'corkboard-attachments')
}

/**
 * Writes an image for a message and answers its path. Only an image of a type the app keeps, at
 * most MAX_IMAGE_BYTES (the window scales a bigger one down first), is written.
 */
export async function saveAttachment(bytes: Uint8Array, dir = attachDir()): Promise<string> {
  const type = bytes instanceof Uint8Array ? sniffImage(bytes) : undefined
  if (!type) throw new Error('Only a PNG, JPEG, GIF or WebP image can be attached.')
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('The image is too big to attach.')
  await fs.mkdir(dir, { recursive: true })
  await sweep(dir)
  const file = path.join(dir, `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${type}`)
  await fs.writeFile(file, bytes)
  return file
}

/** Removes the images older than KEEP_MS. */
async function sweep(dir: string, now = Date.now()): Promise<void> {
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name)
    const stat = await fs.stat(file).catch(() => undefined)
    if (stat?.isFile() && now - stat.mtimeMs > KEEP_MS) await fs.rm(file, { force: true }).catch(() => {})
  }
}
