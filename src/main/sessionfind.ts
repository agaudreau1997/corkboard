// The session id of an agent that can't be given one up front (`sessionId: 'found'` in its
// definition), read from what it writes as it starts. Before the session starts, the app notes the
// sessions the agent already has (`known`); once it runs, the first new one is its session. Two
// sessions of the same agent started side by side are told apart by the folder a session records,
// where the agent writes one, and otherwise by which appeared first; an id taken by one session is
// never handed to another (`claimed`).
//
// Each agent's files are found under its own folder, with a test seam standing in for it:
// Antigravity's `~/.gemini/antigravity-cli` (`CORKBOARD_AGY_HOME`).

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type SessionFinder = {
  /** The ids of the sessions the agent has now. */
  known(): Promise<Set<string>>
  /** The id of a session started since `known`, in `cwd`, when one has appeared. */
  find(known: Set<string>, cwd: string): Promise<string | undefined>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Ids already handed to a session of this app run. */
const claimed = new Set<string>()

/** Antigravity's folder of its own, where its conversations are kept. */
export function agyHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CORKBOARD_AGY_HOME || path.join(os.homedir(), '.gemini', 'antigravity-cli')
}

/** The files of a folder whose names are `<uuid><ext>`, with when each was made, oldest first. */
async function idFiles(dir: string, ext: string): Promise<{ id: string; file: string; born: number }[]> {
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  const found = await Promise.all(
    names.map(async name => {
      const id = name.endsWith(ext) ? name.slice(0, -ext.length) : ''
      if (!UUID.test(id)) return undefined
      const file = path.join(dir, name)
      const stat = await fs.stat(file).catch(() => undefined)
      return stat ? { id, file, born: stat.birthtimeMs || stat.mtimeMs } : undefined
    }),
  )
  return found.filter((f): f is { id: string; file: string; born: number } => !!f).sort((a, b) => a.born - b.born)
}

/** Antigravity writes `conversations/<uuid>.db` as it starts, before its trust question even. */
const agy: SessionFinder = {
  async known() {
    return new Set((await idFiles(path.join(agyHome(), 'conversations'), '.db')).map(f => f.id))
  },
  async find(known) {
    const files = await idFiles(path.join(agyHome(), 'conversations'), '.db')
    return files.find(f => !known.has(f.id) && !claimed.has(f.id))?.id
  },
}

const FINDERS: Record<string, SessionFinder> = { agy }

/** How an agent's session id is found, when it is one whose id is (`sessionId: 'found'`). */
export function sessionFinder(agentId: string): SessionFinder | undefined {
  return FINDERS[agentId]
}

/**
 * Takes an id for a session, so no other session started meanwhile takes it too: false when one
 * already has. Called as soon as a find answers, with no wait between the check and the claim.
 */
export function claim(id: string): boolean {
  if (claimed.has(id)) return false
  claimed.add(id)
  return true
}
