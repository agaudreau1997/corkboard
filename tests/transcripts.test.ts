// The main process's tail of a session's transcript, on real files in a scratch folder: where it
// looks, that it waits for the file, reads only what was added (a line cut in two, a character cut
// in two), and sends each window only what is new, the late one the last events.

import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY, CLAUDE_CODE, CODEX } from '../src/shared/agents'
import type { TranscriptSource, TranscriptUpdate } from '../src/shared/transcript'
import { findTranscript, TranscriptTails, transcriptDirs } from '../src/main/transcripts'

const SOURCE = CLAUDE_CODE.transcript!
const ID = '11111111-2222-4333-8444-555555555555'

const prompt = (text: string, n: number) => JSON.stringify({ type: 'user', uuid: `u${n}`, message: { content: text } }) + '\n'
const said = (text: string, n: number) =>
  JSON.stringify({ type: 'assistant', uuid: `a${n}`, message: { content: [{ type: 'text', text }] } }) + '\n'
const call = (id: string) =>
  JSON.stringify({ type: 'assistant', uuid: `c${id}`, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } }) + '\n'
const answer = (id: string) =>
  JSON.stringify({ type: 'user', uuid: `r${id}`, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'a.txt' }] }, toolUseResult: { stdout: 'a.txt', stderr: '' } }) + '\n'

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 10))
  }
}

describe('transcriptDirs', () => {
  it("looks in the personal account's folder, then the work one", () => {
    const j = path.join
    expect(transcriptDirs(CLAUDE_CODE, undefined, {}, j('/home', 'me'))).toEqual([j('/home', 'me', '.claude', 'projects')])
    expect(transcriptDirs(CLAUDE_CODE, ' /work ', { CLAUDE_CONFIG_DIR: '/mine' }, '/home')).toEqual([j('/mine', 'projects'), j('/work', 'projects')])
    // The work folder set to the personal one: looked in once.
    expect(transcriptDirs(CLAUDE_CODE, j('/home', '.claude'), {}, '/home')).toEqual([j('/home', '.claude', 'projects')])
  })

  it('looks in the test seam alone when it is set, and nowhere for an agent with no transcript', () => {
    expect(transcriptDirs(CLAUDE_CODE, '/work', { CORKBOARD_TRANSCRIPTS_DIR: '/t' }, '/home/me')).toEqual(['/t'])
    expect(transcriptDirs(ANTIGRAVITY, '/work', {}, '/home/me')).toEqual([])
  })

  it("looks in Codex's one folder, CODEX_HOME's when set, with no work account and no seam but that", () => {
    const j = path.join
    expect(transcriptDirs(CODEX, '/work', {}, j('/home', 'me'))).toEqual([j('/home', 'me', '.codex', 'sessions')])
    expect(transcriptDirs(CODEX, '/work', { CODEX_HOME: '/c', CORKBOARD_TRANSCRIPTS_DIR: '/t' }, '/home/me')).toEqual([j('/c', 'sessions')])
  })
})

describe("the tail of a Codex session's rollout", () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds it by the id the app read off it, in its day folder, and reads it as it grows', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-codex-tail-'))
    const sessions = path.join(dir, 'sessions')
    const id = '01a26349-d36e-79f1-a3da-a090038aead3'
    const day = path.join(sessions, '2026', '12', '10')
    mkdirSync(day, { recursive: true })
    // A file of the same day whose name ends in the id, without being that session's: not this one.
    writeFileSync(path.join(day, `rollout-2026-12-10T23-00-00-0${id}.jsonl`), '')
    const file = path.join(day, `rollout-2026-12-10T23-08-32-${id}.jsonl`)
    const line = (item: Record<string, unknown>) =>
      JSON.stringify({ timestamp: '2026-12-11T04:08:33.727Z', ordinal: 1, type: 'event_msg', payload: { type: 'item_completed', item } }) + '\n'
    writeFileSync(file, JSON.stringify({ timestamp: '2026-12-11T04:08:33.005Z', ordinal: 0, type: 'session_meta', payload: { id, cwd: '/code' } }) + '\n')
    expect(await findTranscript([sessions], CODEX.transcript!, id)).toBe(file)

    const sent: TranscriptUpdate[] = []
    const tails = new TranscriptTails<string>({ send: (_to, update) => sent.push(update), pollMs: 20 })
    try {
      const first = await tails.watch('w', { sessionId: id, source: CODEX.transcript!, dirs: transcriptDirs(CODEX, undefined, { CODEX_HOME: dir }) })
      expect(first.events).toEqual([])
      appendFileSync(file, line({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Run the tests' }] }))
      appendFileSync(file, line({ type: 'CommandExecution', id: 'e1', command: ['/bin/bash', '-lc', 'npm test'], status: 'completed', aggregated_output: 'ok\n', exit_code: 0 }))
      await until(() => sent.flatMap(u => u.events).length === 2)
      expect(sent.flatMap(u => u.events).map(e => (e.t === 'tool' ? `${e.title} ${e.ok}` : e.t))).toEqual(['prompt', 'npm test true'])
    } finally {
      tails.stopAll()
    }
  })
})

describe('the tail', () => {
  let dir: string
  let personal: string
  let work: string
  let file: string
  const sent: { to: string; update: TranscriptUpdate }[] = []
  let tails: TranscriptTails<string>

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-tail-'))
    personal = path.join(dir, 'personal', 'projects')
    work = path.join(dir, 'work', 'projects')
    mkdirSync(personal, { recursive: true })
    mkdirSync(path.join(work, '-code-repo'), { recursive: true })
    file = path.join(work, '-code-repo', `${ID}.jsonl`)
    sent.length = 0
    tails = new TranscriptTails<string>({ send: (to, update) => sent.push({ to, update }), pollMs: 20, cap: 3 })
  })
  afterEach(() => {
    tails.stopAll()
    rmSync(dir, { recursive: true, force: true })
  })

  const watch = (to: string) => tails.watch(to, { sessionId: ID, source: SOURCE, dirs: [personal, work] })
  const texts = (to: string) =>
    sent.filter(s => s.to === to).flatMap(s => s.update.events.map(e => (e.t === 'text' || e.t === 'prompt' ? e.text : e.t === 'tool' ? `${e.title}${e.pending ? '…' : ' ✓'}` : e.t)))

  it('finds the file a folder down in any account', async () => {
    writeFileSync(file, '')
    expect(await findTranscript([personal, work], SOURCE, ID)).toBe(file)
    expect(await findTranscript([personal], SOURCE, ID)).toBeUndefined()
  })

  it('waits for the file, then sends what is added and only that', async () => {
    expect(await watch('w1')).toEqual({ events: [], earlier: 0 })
    writeFileSync(file, prompt('Tackle it', 1))
    await until(() => texts('w1').length === 1)
    appendFileSync(file, said('Looking', 2) + call('t1'))
    await until(() => texts('w1').length === 3)
    appendFileSync(file, answer('t1'))
    await until(() => texts('w1').length === 4)
    expect(texts('w1')).toEqual(['Tackle it', 'Looking', 'ls…', 'ls ✓'])
  })

  it('reads a line written in two pieces, and a character cut in two, once whole', async () => {
    writeFileSync(file, '')
    await watch('w1')
    const line = Buffer.from(said('Café ☕ done', 1))
    const cut = line.indexOf(Buffer.from('☕')) + 1
    appendFileSync(file, line.subarray(0, cut))
    await new Promise(r => setTimeout(r, 100))
    expect(texts('w1')).toEqual([])
    appendFileSync(file, line.subarray(cut))
    await until(() => texts('w1').length === 1)
    expect(texts('w1')).toEqual(['Café ☕ done'])
  })

  it('gives a window that comes late the last events, how many came before, then what is new', async () => {
    writeFileSync(file, prompt('one', 1) + said('two', 2) + said('three', 3) + said('four', 4))
    const first = await watch('w1')
    expect(first.events.map(e => (e.t === 'text' ? e.text : e.t))).toEqual(['two', 'three', 'four'])
    expect(first.earlier).toBe(1)
    const late = await watch('w2')
    expect(late).toEqual(first)
    appendFileSync(file, said('five', 5))
    await until(() => texts('w1').length === 1 && texts('w2').length === 1)
    expect(texts('w2')).toEqual(['five'])
  })

  it('reads the file once, not again from its start, as it grows', async () => {
    let pushed = 0
    const counting: TranscriptSource = {
      ...SOURCE,
      parser: () => {
        const parser = SOURCE.parser()
        return { push: text => ((pushed += text.length), parser.push(text)) }
      },
    }
    const big = Array.from({ length: 2000 }, (_, i) => said(`line ${i} ${'x'.repeat(1000)}`, i)).join('')
    writeFileSync(file, big)
    await tails.watch('w1', { sessionId: ID, source: counting, dirs: [work] })
    expect(pushed).toBe(big.length)
    appendFileSync(file, said('more', 9999))
    await until(() => texts('w1').length === 1)
    expect(pushed).toBe(big.length + said('more', 9999).length)
  })

  it('stops following once no window shows the session, or a window closes', async () => {
    writeFileSync(file, '')
    await watch('w1')
    await watch('w2')
    tails.unwatch('w1', ID)
    expect(tails.following()).toEqual([ID])
    tails.drop('w2')
    expect(tails.following()).toEqual([])
    appendFileSync(file, said('unheard', 1))
    await new Promise(r => setTimeout(r, 100))
    expect(sent).toEqual([])
  })

  it("reads the last lines when the session's tab ends, tells the windows, and stops", async () => {
    writeFileSync(file, '')
    await watch('w1')
    appendFileSync(file, said('last words', 1))
    await tails.ended(ID)
    expect(texts('w1')).toEqual(['last words'])
    expect(sent.at(-1)?.update).toEqual({ sessionId: ID, events: [], ended: true })
    expect(tails.following()).toEqual([])
  })

  it('reads a file that was replaced from its start, and sends it whole', async () => {
    writeFileSync(file, prompt('old', 1) + said('old answer that is long', 2))
    await watch('w1')
    writeFileSync(file, prompt('new', 1))
    await until(() => sent.some(s => s.update.reset))
    const reset = sent.find(s => s.update.reset)!.update
    expect(reset.events.map(e => (e.t === 'prompt' ? e.text : e.t))).toEqual(['new'])
    expect(reset.earlier).toBe(0)
  })
})
