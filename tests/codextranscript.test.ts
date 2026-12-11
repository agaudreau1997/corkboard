// The rich view's reading of a Codex session's rollout, pinned to lines captured from real runs of
// codex-cli 0.176.0 (tests/fixtures/codex-rollout.jsonl): a `codex exec` that listed a folder, ran a
// command that failed, read a file and patched it, then answered; an MCP tool call in the shape a
// TUI session wrote it (its result made up); and a second turn, from another `codex exec`, that
// died on a model Codex refused. The scratch folder those ran in reads `/work/notes-demo`, and the
// lines of no interest here (Codex's instructions and the context it injects) were left out.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CODEX } from '../src/shared/agents'
import { codexTranscriptParser } from '../src/shared/codextranscript'
import { EventLog, type TranscriptEvent } from '../src/shared/transcript'

const FIXTURE = readFileSync(path.join(__dirname, 'fixtures', 'codex-rollout.jsonl'), 'utf8')

function eventsOf(chunks: string[]): TranscriptEvent[] {
  const parser = codexTranscriptParser()
  const log = new EventLog()
  for (const chunk of chunks) log.apply(parser.push(chunk))
  return log.snapshot().events
}

const shape = ({ id: _id, at: _at, ...rest }: TranscriptEvent) => rest

describe("Codex's rollout", () => {
  const events = eventsOf([FIXTURE])

  it('reads the prompt, the commands with their output and exit code, the patch, the answer and the turn', () => {
    expect(events.map(shape)).toEqual([
      {
        t: 'prompt',
        text: "Run `ls` in this folder, then run `cat missing.txt` (it fails, that's fine), then change the word hello to goodbye in n…",
        full: "Run `ls` in this folder, then run `cat missing.txt` (it fails, that's fine), then change the word hello to goodbye in notes.txt, then say done in one word.",
      },
      { t: 'tool', kind: 'bash', name: 'exec_command', title: 'ls', ok: true, detail: ['notes.txt'], meta: 'notes.txt' },
      {
        t: 'tool',
        kind: 'bash',
        name: 'exec_command',
        title: 'cat missing.txt',
        ok: false,
        detail: ['cat: missing.txt: No such file or directory'],
        meta: 'cat: missing.txt: No such file or directory',
      },
      { t: 'tool', kind: 'bash', name: 'exec_command', title: 'cat notes.txt', ok: true, detail: ['hello'], meta: 'hello' },
      { t: 'tool', kind: 'edit', name: 'apply_patch', title: 'notes.txt', ok: true, diff: ['@@ -1 +1 @@', '-hello', '+goodbye'], add: 1, del: 1 },
      {
        t: 'tool',
        kind: 'mcp',
        name: 'mcp__corkboard__get_card',
        title: 'corkboard · get_card DEMO-1',
        ok: true,
        detail: ['{', '  "id": "DEMO-1",', '  "title": "Say goodbye"', '}'],
        meta: '}',
      },
      { t: 'text', text: 'done' },
      { t: 'turn', ms: 6642 },
      { t: 'user', text: 'Say hi.' },
      { t: 'error', text: "The 'no-such-model' model is not supported when using Codex with a ChatGPT account." },
      { t: 'turn', ms: 1762 },
    ])
  })

  it("keeps Codex's ids and times, a turn's under its turn's id", () => {
    expect(events[1]).toMatchObject({ id: 'exec-4b8f4415-4153-4945-ac49-9ae91e67c4a8', at: '2026-12-11T04:08:34.967Z' })
    expect(events[7].id).toBe('turn:01a26349-d5eb-70c3-b982-1f673f2e03a2')
    expect(new Set(events.map(e => e.id)).size).toBe(events.length)
  })

  it('reads the same events however the text is cut', () => {
    const cuts: string[] = []
    for (let i = 0; i < FIXTURE.length; i += 997) cuts.push(FIXTURE.slice(i, i + 997))
    expect(eventsOf(cuts)).toEqual(events)
    expect(eventsOf(FIXTURE.split(''))).toEqual(events)
  })

  it('skips what it cannot read, and lines of other kinds, without parsing them', () => {
    const parse = vi.spyOn(JSON, 'parse')
    try {
      const parser = codexTranscriptParser()
      const out = parser.push(
        [
          'not json',
          '{"timestamp":"t","ordinal":3,"type":"response_item","payload":{"type":"message","role":"user"}}',
          '{"timestamp":"t","ordinal":4,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"SomethingNew","id":"x"}}}',
          '{"timestamp":"t","ordinal":5,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"Reasoning","id":"r"}}}',
          '{"timestamp":"t","ordinal":6,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","command":7}}}',
          '{"timestamp":"t","ordinal":7,"type":"event_msg","payload":null}',
          '[]',
          '',
        ].join('\n'),
      )
      expect(out.map(shape)).toEqual([{ t: 'tool', kind: 'bash', name: 'exec_command', title: '', ok: false }])
      // The response_item line was told from its start: never parsed.
      expect(parse.mock.calls.some(([text]) => String(text).includes('response_item'))).toBe(false)
    } finally {
      parse.mockRestore()
    }
  })

  it('shows paths from the folder the session runs in, and every file a patch changed', () => {
    const parser = codexTranscriptParser()
    const out = parser.push(
      [
        JSON.stringify({ timestamp: 't', ordinal: 0, type: 'session_meta', payload: { id: 's', cwd: '/code', base_instructions: { text: '"cwd":"/elsewhere"' } } }),
        JSON.stringify({
          timestamp: 't',
          ordinal: 1,
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FileChange',
              id: 'p1',
              status: 'completed',
              changes: {
                '/code/src/a.ts': { type: 'update', unified_diff: '@@ -1,2 +1,2 @@\n a\n-b\n+c\n' },
                '/code/new.md': { type: 'add' },
                '/code/old.ts': { type: 'update', unified_diff: '', move_path: '/code/lib/old.ts' },
              },
            },
          },
        }),
        '',
      ].join('\n'),
    )
    expect(out.map(e => [e.id, e.t === 'tool' ? e.title : '', e.t === 'tool' ? e.diff : undefined])).toEqual([
      ['p1', 'src/a.ts', ['@@ -1,2 +1,2 @@', ' a', '-b', '+c']],
      // No diff given, none made up.
      ['p1:1', 'new.md', undefined],
      ['p1:2', 'old.ts → lib/old.ts', undefined],
    ])
  })

  it('reads an interrupted turn as an interrupt', () => {
    const out = codexTranscriptParser().push(JSON.stringify({ timestamp: 't', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'x', reason: 'interrupted' } }) + '\n')
    expect(out).toEqual([{ id: 'turn:x', at: 't', t: 'note', kind: 'interrupt', text: 'Interrupted' }])
  })

  it('caps a long output, counting what it left out', () => {
    const output = Array.from({ length: 450 }, (_, i) => `line ${i}`).join('\n')
    const [tool] = codexTranscriptParser().push(
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'e', command: ['seq', '450'], aggregated_output: output, exit_code: 0 } } }) + '\n',
    )
    expect(tool).toMatchObject({ title: 'seq 450', cut: 50, meta: 'line 449' })
    expect(tool.t === 'tool' && tool.detail?.length).toBe(400)
  })
})

describe("Codex's transcript capability", () => {
  it('is its rollout, three folders down in its sessions, named after the session at its end', () => {
    const source = CODEX.transcript!
    expect(source).toMatchObject({ home: { dir: '.codex', envVar: 'CODEX_HOME' }, folder: 'sessions', depth: 3 })
    const id = '01a26349-d36e-79f1-a3da-a090038aead3'
    expect(source.isFile(`rollout-2026-12-10T23-08-32-${id}.jsonl`, id)).toBe(true)
    expect(source.isFile(`rollout-2026-12-10T23-08-32-0${id}.jsonl`, id)).toBe(false)
    expect(source.isFile(`${id}.jsonl`, id)).toBe(false)
  })
})
