// PtyManager.stop, on a stand-in for node-pty: a restart replaces the run's tab only if the window
// learns the old run ended before the stop resolves, whether Ctrl+C ended it, the kill after it,
// or nothing did.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fake = {
  writes: string[]
  kills: number
  exit?: (e: { exitCode: number }) => void
  /** What the program does with a Ctrl+C, and with a kill. */
  onCtrlC: 'exit' | 'ignore'
  onKill: 'exit' | 'ignore'
}
const fakes: Fake[] = []
let next: Pick<Fake, 'onCtrlC' | 'onKill'> = { onCtrlC: 'exit', onKill: 'exit' }

vi.mock('node-pty', () => ({
  spawn: () => {
    const fake: Fake = { writes: [], kills: 0, ...next }
    fakes.push(fake)
    return {
      pid: 1,
      process: 'node',
      onData: () => {},
      onExit: (cb: Fake['exit']) => (fake.exit = cb),
      write: (data: string) => {
        fake.writes.push(data)
        if (data === '\x03' && fake.onCtrlC === 'exit') setTimeout(() => fake.exit?.({ exitCode: 130 }), 10)
      },
      kill: () => {
        fake.kills++
        if (fake.onKill === 'exit') setTimeout(() => fake.exit?.({ exitCode: 1 }), 10)
      },
      resize: () => {},
    }
  },
}))

const { PtyManager } = await import('../src/main/pty')

function manager() {
  const log: string[] = []
  const ptys = new PtyManager({
    created: () => {},
    data: () => {},
    exit: id => log.push(`exit ${id}`),
    status: () => {},
    updated: () => {},
  })
  return { ptys, log }
}

describe('PtyManager.stop', () => {
  beforeEach(() => {
    fakes.length = 0
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('resolves once Ctrl+C ended the program, after its exit event', async () => {
    next = { onCtrlC: 'exit', onKill: 'exit' }
    const { ptys, log } = manager()
    const { id } = ptys.create({ title: 'Run', cwd: '.', line: 'npm run dev', kind: 'run' })
    const stopped = ptys.stop(id, 4000).then(() => log.push('stopped'))
    await vi.advanceTimersByTimeAsync(20)
    await stopped
    expect(log).toEqual([`exit ${id}`, 'stopped'])
    expect(fakes[0].kills).toBe(0)
    expect(ptys.list()).toEqual([])
  })

  it('kills what ignores Ctrl+C, and still resolves only after its exit event', async () => {
    next = { onCtrlC: 'ignore', onKill: 'exit' }
    const { ptys, log } = manager()
    const { id } = ptys.create({ title: 'Run', cwd: '.', line: 'npm run dev', kind: 'run' })
    const stopped = ptys.stop(id, 4000).then(() => log.push('stopped'))
    await vi.advanceTimersByTimeAsync(4000)
    expect(log).toEqual([])
    await vi.advanceTimersByTimeAsync(20)
    await stopped
    expect(log).toEqual([`exit ${id}`, 'stopped'])
    expect(fakes[0].kills).toBe(1)
    expect(ptys.list()).toEqual([])
  })

  it('lets go of what outlives the kill too, telling the window it ended', async () => {
    next = { onCtrlC: 'ignore', onKill: 'ignore' }
    const { ptys, log } = manager()
    const { id } = ptys.create({ title: 'Run', cwd: '.', line: 'npm run dev', kind: 'run' })
    const stopped = ptys.stop(id, 4000).then(() => log.push('stopped'))
    await vi.advanceTimersByTimeAsync(8000)
    await stopped
    expect(log).toEqual([`exit ${id}`, 'stopped'])
    expect(ptys.list()).toEqual([])
  })
})

describe('PtyManager.identify', () => {
  it('gives a tab the id of the session found once it started, once, and tells the window', () => {
    const updates: (string | undefined)[] = []
    const ptys = new PtyManager({ created: () => {}, data: () => {}, exit: () => {}, status: () => {}, updated: info => updates.push(info.sessionId) })
    const { id } = ptys.create({ title: 'Codex', cwd: '.', command: ['codex', 'hi'], kind: 'local', agent: 'codex' })
    ptys.identify(id, 'found-1')
    expect(ptys.tab('found-1')?.id).toBe(id)
    // A tab that knows its session keeps it, and a tab that isn't there is no one's.
    ptys.identify(id, 'found-2')
    ptys.identify('gone', 'found-3')
    expect(updates).toEqual(['found-1'])
    expect(ptys.list().map(t => t.sessionId)).toEqual(['found-1'])
  })
})
