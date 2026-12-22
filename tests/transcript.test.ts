// The rich view's reading of a session's transcript: Claude Code's parser, pinned to lines captured
// from a real run (tests/fixtures/claude-transcript.jsonl: a `claude -p` of 2.1.332 that read,
// edited and ran commands, then lines of the shapes real transcripts hold that a short run doesn't
// make), and the event log the tail and the view keep.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AGENTS, ANTIGRAVITY, CLAUDE_CODE, CODEX } from '../src/shared/agents'
import { claudeTranscriptParser } from '../src/shared/claudetranscript'
import { EventLog, LineSplitter, type TranscriptEvent } from '../src/shared/transcript'

const FIXTURE = readFileSync(path.join(__dirname, 'fixtures', 'claude-transcript.jsonl'), 'utf8')

/** The events a whole text makes, as a view keeps them: each id once, at its latest. */
function eventsOf(chunks: string[]): TranscriptEvent[] {
  const parser = claudeTranscriptParser()
  const log = new EventLog()
  for (const chunk of chunks) log.apply(parser.push(chunk))
  return log.snapshot().events
}

/** What a test compares: the event without its id and time. */
const shape = ({ id: _id, at: _at, ...rest }: TranscriptEvent) => rest

describe("Claude Code's transcript", () => {
  const events = eventsOf([FIXTURE])

  it('reads the first prompt as the folded prompt, and the run that followed', () => {
    expect(events.slice(0, 6).map(shape)).toEqual([
      {
        t: 'prompt',
        text: "In notes.txt, change the line 'two' to 'TWO'. Then run: wc -l notes.txt. Then try to run: rm notes.txt (it may be refus…",
        full: "In notes.txt, change the line 'two' to 'TWO'. Then run: wc -l notes.txt. Then try to run: rm notes.txt (it may be refused; that is fine). Reply with one short sentence.",
      },
      { t: 'tool', kind: 'read', name: 'Read', title: 'notes.txt', ok: true, meta: '4 lines', permission: { allowed: true, by: 'rule' } },
      {
        t: 'tool',
        kind: 'edit',
        name: 'Edit',
        title: 'notes.txt',
        ok: true,
        permission: { allowed: true, by: 'rule' },
        diff: ['@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'],
        add: 1,
        del: 1,
      },
      { t: 'tool', kind: 'bash', name: 'Bash', title: 'wc -l notes.txt', ok: true, permission: { allowed: true, by: 'rule' }, detail: ['3 notes.txt'], meta: '3 notes.txt' },
      { t: 'tool', kind: 'bash', name: 'Bash', title: 'rm notes.txt', ok: true, permission: { allowed: true, by: 'rule' } },
      {
        t: 'text',
        text: 'I changed `two` to `TWO` in notes.txt, `wc -l` reported 3 lines, and `rm notes.txt` succeeded without a refusal, so the file is now deleted.',
      },
    ])
  })

  it('keeps the ids and times the file gives, the tool call its own', () => {
    expect(events[0]).toMatchObject({ id: '53fc2bdb-27ec-4490-9296-5160032d5dcf:0', at: '2026-12-11T03:51:23.341Z' })
    expect(events[1].id).toBe('toolu_01Afv6Wz5UxxT9wZ36TanACe')
  })

  it('reads the end of a turn, a slash command, a compaction and what the person said next', () => {
    expect(events.slice(6, 10).map(shape)).toEqual([
      { t: 'turn', ms: 7012 },
      { t: 'user', text: '/compact keep the tests' },
      { t: 'note', kind: 'compact', text: 'The conversation was compacted' },
      // The file the editor had open, which Claude Code adds to the person's turn, isn't theirs.
      { t: 'user', text: 'Now add a file, and look at the card.' },
    ])
  })

  it('reads a new file as all added, and a board tool by its server, tool and card', () => {
    expect(events.slice(10, 12).map(shape)).toEqual([
      {
        t: 'tool',
        kind: 'edit',
        name: 'Write',
        title: 'hello.txt',
        ok: true,
        permission: { allowed: true, by: 'user' },
        diff: ['@@ -0,0 +1,2 @@', '+hello', '+world'],
        add: 2,
        del: 0,
      },
      {
        t: 'tool',
        kind: 'mcp',
        name: 'mcp__corkboard__get_card',
        title: 'corkboard · get_card CORK-1',
        ok: true,
        permission: { allowed: true, by: 'rule' },
        detail: ['CORK-1 "A card" in Doing'],
        meta: 'CORK-1 "A card" in Doing',
      },
    ])
  })

  it('reads a call the person refused, an interrupt, a failed command and an API error', () => {
    expect(events.slice(12, 16).map(shape)).toEqual([
      { t: 'tool', kind: 'bash', name: 'Bash', title: 'rm -rf build', ok: false, permission: { allowed: false, by: 'user' }, meta: 'Refused' },
      { t: 'note', kind: 'interrupt', text: 'Interrupted at a tool call' },
      {
        t: 'tool',
        kind: 'bash',
        name: 'Bash',
        title: 'npm test',
        ok: false,
        permission: { allowed: true, by: 'hook' },
        meta: 'Exit code 1',
        detail: ['Exit code 1', ' FAIL  tests/a.test.ts', ' Tests  1 failed (1)'],
      },
      { t: 'error', text: "You've hit your session limit · resets 3:10pm" },
    ])
  })

  it('leaves a call with no result yet pending, and skips everything else', () => {
    // Skipped: bookkeeping, thinking, a local command's output, the compaction's summary, a
    // subagent's lines, a background task's notification, a skill's text, a notice, a line of an
    // unknown type and one cut short.
    expect(events.slice(16).map(shape)).toEqual([{ t: 'tool', kind: 'bash', name: 'Bash', title: 'npm run e2e', pending: true }])
  })

  it('sends a tool call when it is made, then again, under the same id, with its result', () => {
    const parser = claudeTranscriptParser()
    const lines = FIXTURE.split('\n')
    const call = lines.findIndex(l => l.includes('"name":"Edit"'))
    expect(parser.push(lines.slice(0, call + 1).join('\n') + '\n').at(-1)).toMatchObject({ t: 'tool', name: 'Edit', pending: true })
    const [result] = parser.push(lines[call + 1] + '\n')
    expect(result).toMatchObject({ t: 'tool', name: 'Edit', ok: true, add: 1 })
    expect(result).not.toHaveProperty('pending')
  })

  it('gives the same events whatever the file was cut into as it was read', () => {
    const whole = eventsOf([FIXTURE])
    for (const size of [1, 7, 100, 4096]) {
      const chunks: string[] = []
      for (let i = 0; i < FIXTURE.length; i += size) chunks.push(FIXTURE.slice(i, i + size))
      expect(eventsOf(chunks)).toEqual(whole)
    }
  })

  it('shows the progress notes Claude Code writes as thinking, and no other thinking', () => {
    // The shapes 2.1.332 writes: an `updates` note (shown in the TUI with `· summary`), an empty
    // `updates` block (most of them), `summarized` reasoning and `omitted` thinking.
    const thinking = (uuid: string, display: string, text: string) => ({
      type: 'assistant',
      uuid,
      thinkingDisplay: display,
      message: { content: [{ type: 'thinking', thinking: text, signature: 'sig' }] },
    })
    const lines = [
      thinking('t1', 'updates', 'Latency rather than rate limits is the bottleneck, so I am checking chunk sizes.'),
      thinking('t2', 'updates', ''),
      thinking('t3', 'summarized', 'I notice the first entries came back as failed.'),
      thinking('t4', 'omitted', ''),
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'Design is settled.' }] } },
    ]
    expect(eventsOf([lines.map(l => JSON.stringify(l)).join('\n') + '\n']).map(shape)).toEqual([
      { t: 'text', text: 'Latency rather than rate limits is the bottleneck, so I am checking chunk sizes.' },
      { t: 'text', text: 'Design is settled.' },
    ])
  })

  it('reads an image read as an image, not as a file of no lines', () => {
    // The shape 2.1.332 writes for a Read of a PNG (its base64 cut short): no line count.
    const lines = [
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'toolu_img', name: 'Read', input: { file_path: '/repo/shot.png' } }] } },
      {
        type: 'user',
        uuid: 'u1',
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_img', content: [{ type: 'image', source: { type: 'base64', data: 'iVBORw0KGgo' } }] }] },
        toolUseResult: { type: 'image', file: { base64: 'iVBORw0KGgo', type: 'image/png', originalSize: 22322, dimensions: { originalWidth: 1280, originalHeight: 900 } } },
      },
    ]
    const [read] = eventsOf([lines.map(l => JSON.stringify(l)).join('\n') + '\n'])
    expect(shape(read)).toEqual({ t: 'tool', kind: 'read', name: 'Read', title: '/repo/shot.png', ok: true, meta: 'image' })
  })

  it('reads a question to the person as its questions and options, then the answers by question', () => {
    // The lines 2.1.332 wrote for an AskUserQuestion of two questions (both at once, once answered).
    const questions = [
      {
        question: 'Which colour should the button be?',
        header: 'Colour',
        multiSelect: false,
        options: [
          { label: 'Red', description: 'A bold, high-contrast red button.' },
          { label: 'Green', description: 'A calm, positive green button.' },
          { label: 'Blue', description: 'A neutral, classic blue button.' },
        ],
      },
      {
        question: 'Which sizes should it come in?',
        header: 'Sizes',
        multiSelect: true,
        options: [
          { label: 'Small', description: 'A compact button for tight layouts.' },
          { label: 'Medium', description: 'The default, general-purpose size.' },
          { label: 'Large', description: 'A prominent button for primary calls to action.' },
        ],
      },
    ]
    const call = { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions }, caller: { type: 'direct' } }] } }
    const answers = { 'Which colour should the button be?': 'Blue', 'Which sizes should it come in?': 'Small, Large' }
    const result = {
      type: 'user',
      uuid: 'u1',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_q',
            content:
              'Your questions have been answered: "Which colour should the button be?"="Blue", "Which sizes should it come in?"="Small, Large". You can now continue with these answers in mind.',
          },
        ],
      },
      toolUseResult: { questions, answers, annotations: {} },
      permissionDecision: { decision: 'accept', source: 'user_temporary', grantScope: 'once', reasonCode: 'unknown' },
    }
    const parser = claudeTranscriptParser()
    const [asked] = parser.push(JSON.stringify(call) + '\n')
    expect(asked).toMatchObject({ t: 'tool', kind: 'ask', name: 'AskUserQuestion', title: 'Which colour should the button be?', pending: true })
    expect(asked.t === 'tool' && asked.questions?.map(q => [q.header, q.multiSelect, q.options.length, q.answer])).toEqual([
      ['Colour', undefined, 3, undefined],
      ['Sizes', true, 3, undefined],
    ])
    const [answered] = parser.push(JSON.stringify(result) + '\n')
    expect(answered).toMatchObject({ kind: 'ask', ok: true, meta: 'Blue · Small, Large', permission: { allowed: true, by: 'user' } })
    expect(answered.t === 'tool' && answered.questions?.map(q => q.answer)).toEqual(['Blue', 'Small, Large'])
    expect(answered).not.toHaveProperty('detail')
    expect(answered.t === 'tool' && answered.questions?.[0].options[2]).toEqual({ label: 'Blue', description: 'A neutral, classic blue button.' })
  })

  it("shows the images pasted into a message, and pasted text out of Claude Code's tags", () => {
    // The shape of a message with three pasted images and pasted text (2.1.332), the data cut short.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const image = (media_type: string, data = png) => ({ type: 'image', source: { type: 'base64', media_type, data } })
    const prompt = { type: 'user', uuid: 'p', origin: { kind: 'human' }, message: { content: 'Tackle the card.' } }
    const line = {
      type: 'user',
      uuid: 'u',
      origin: { kind: 'human' },
      imagePasteIds: [1, 2, 3],
      message: {
        content: [
          { type: 'text', text: '[Image #1] [Image #2] [Image #3]\n\n<pasted_content id="d117">\n1. The icons stay.\n2. The models go.\n</pasted_content id="d117">\n' },
          image('image/png'),
          image('image/jpeg', '/9j/4AAQSkZJRgABAQAA'),
          image('image/svg+xml', 'PHN2Zz48L3N2Zz4='),
        ],
      },
    }
    const said = eventsOf([JSON.stringify(prompt) + '\n' + JSON.stringify(line) + '\n'])[1]
    // The SVG is left out (it can hold scripts): its name stays, as nothing shows in its place.
    expect(shape(said)).toEqual({
      t: 'user',
      text: '[Image #3]\n\n1. The icons stay.\n2. The models go.',
      images: [`data:image/png;base64,${png}`, 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAA'],
    })
  })

  it('names an image where it was pasted in the words, and shows a message of images alone', () => {
    const parser = claudeTranscriptParser()
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
    const lines = [
      { type: 'user', uuid: 'p', message: { content: 'Start.' } },
      { type: 'user', uuid: 'a', message: { content: [{ type: 'text', text: 'Put it to the side like this: [Image #1]\nWith fewer columns.' }, image] } },
      { type: 'user', uuid: 'b', message: { content: [{ type: 'text', text: '[Image #2]' }, image] } },
      { type: 'user', uuid: 'c', message: { content: [image, { type: 'image', source: { type: 'url', url: 'https://example.com/x.png' } }] } },
    ]
    const events = parser.push(lines.map(l => JSON.stringify(l)).join('\n') + '\n').map(shape)
    expect(events.slice(1)).toEqual([
      { t: 'user', text: 'Put it to the side like this:\nWith fewer columns.', images: ['data:image/png;base64,iVBORw0KGgo='] },
      { t: 'user', text: '', images: ['data:image/png;base64,iVBORw0KGgo='] },
      { t: 'user', text: '', images: ['data:image/png;base64,iVBORw0KGgo='] },
    ])
  })

  it('carries the images of the first prompt, and leaves a message with none as it was', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/gif', data: 'R0lGODlh' } }
    const lines = [
      { type: 'user', uuid: 'p', message: { content: [{ type: 'text', text: 'Make it look like [Image #1]' }, image] } },
      { type: 'user', uuid: 'q', message: { content: 'Keep [Image #4] as I typed it.' } },
    ]
    const events = eventsOf([lines.map(l => JSON.stringify(l)).join('\n') + '\n']).map(shape)
    expect(events).toEqual([
      { t: 'prompt', text: 'Make it look like', full: 'Make it look like', images: ['data:image/gif;base64,R0lGODlh'] },
      { t: 'user', text: 'Keep [Image #4] as I typed it.' },
    ])
  })

  it('never throws on lines of shapes it does not know', () => {
    const parser = claudeTranscriptParser()
    const odd = [
      'null',
      '[]',
      '"text"',
      '{"type":"assistant"}',
      '{"type":"assistant","message":{"content":"just a string"}}',
      '{"type":"assistant","message":{"content":[null,5,{"type":"tool_use"},{"type":"tool_use","id":"x","input":"no"}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"nobody"}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"x","content":7}]},"toolUseResult":{"structuredPatch":[null,{"lines":"no"}]}}',
      '{"type":"user","origin":"human","message":{"content":42}}',
      '{"type":"system","subtype":"turn_duration","durationMs":"soon"}',
      '{"type":"system","level":"error","content":{"no":"text"}}',
    ]
    expect(() => parser.push(odd.join('\n') + '\n')).not.toThrow()
  })

  it('reads a long transcript once: each line parsed one time, bookkeeping not at all', () => {
    // About 20 MB, the size of a long session's transcript, most of it api-request blobs.
    const blob = JSON.stringify({ type: 'api-request-blob', sessionId: 's', message: { content: 'x'.repeat(4000) } })
    const lines: string[] = []
    let turns = 0
    for (let i = 0; i < 2500; i++) {
      lines.push(JSON.stringify({ type: 'assistant', uuid: `a${i}`, message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `echo ${i}` } }] } }))
      lines.push(JSON.stringify({ type: 'user', uuid: `u${i}`, message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: String(i) }] }, toolUseResult: { stdout: String(i), stderr: '' } }))
      lines.push(blob, blob)
      if (i % 50 === 49) {
        lines.push(JSON.stringify({ type: 'system', subtype: 'turn_duration', uuid: `d${i}`, durationMs: 1 }))
        turns++
      }
    }
    const text = lines.join('\n') + '\n'
    expect(text.length).toBeGreaterThan(20_000_000)
    const parse = vi.spyOn(JSON, 'parse')
    try {
      const parser = claudeTranscriptParser()
      let sent = 0
      for (let i = 0; i < text.length; i += 1 << 20) sent += parser.push(text.slice(i, i + (1 << 20))).length
      // Each call once, its result once, each turn's end once: nothing sent twice.
      expect(sent).toBe(2500 * 2 + turns)
      expect(parse).toHaveBeenCalledTimes(2500 * 2 + turns)
    } finally {
      parse.mockRestore()
    }
  })
})

describe("Claude Code's queued messages", () => {
  // The lines as Claude Code 2.1.332 writes them (read from real transcripts).
  const at = '2026-12-11T21:10:16.247Z'
  const line = (o: object) => JSON.stringify(o) + '\n'
  const enqueue = (content: string) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: at, sessionId: 's', content })
  const removed = (content: string) =>
    line({ type: 'queue-operation', operation: 'remove', timestamp: at, sessionId: 's', content, reason: 'absorbed_mid_turn' })
  const dequeue = line({ type: 'queue-operation', operation: 'dequeue', timestamp: at, sessionId: 's' })
  const absorbed = (prompt: unknown, kind = 'human') =>
    line({
      parentUuid: 'p',
      isSidechain: false,
      attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind }, timestamp: at, humanTurn: true },
      type: 'attachment',
      uuid: 'a1',
      timestamp: at,
    })
  const user = (content: string, uuid = 'u1') => line({ type: 'user', uuid, timestamp: at, message: { role: 'user', content } })
  const said = (text: string, uuid = 'x') => line({ type: 'assistant', uuid, message: { content: [{ type: 'text', text }] } })
  const queuedOf = (events: TranscriptEvent[]) =>
    [...events].reverse().find((e): e is Extract<TranscriptEvent, { t: 'queued' }> => e.t === 'queued')?.messages.map(m => m.text)

  it('shows a message sent while a turn runs as queued, then as the person\'s line where the turn took it in', () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0') + said('Working on it'))
    expect(queuedOf(parser.push(enqueue("here's a message that will queue")))).toEqual(["here's a message that will queue"])
    const taken = parser.push(removed("here's a message that will queue") + absorbed("here's a message that will queue"))
    expect(queuedOf(taken)).toEqual([])
    expect(taken.filter(e => e.t === 'user').map(shape)).toEqual([{ t: 'user', text: "here's a message that will queue" }])
  })

  it('reads an absorbed message whose prompt is blocks, and leaves out one another session sent', () => {
    const events = eventsOf([user('Start', 'u0'), absorbed([{ type: 'text', text: 'With an image' }]), absorbed('<agent-message from="x">hi</agent-message>', 'peer')])
    expect(events.filter(e => e.t === 'user').map(shape)).toEqual([{ t: 'user', text: 'With an image' }])
  })

  it('keeps a message queued until the turn ends and the user line it becomes is written', () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0'))
    expect(queuedOf(parser.push(enqueue('First') + enqueue('Second')))).toEqual(['First', 'Second'])
    expect(parser.push(line({ type: 'system', subtype: 'turn_duration', uuid: 't', durationMs: 5 })).some(e => e.t === 'queued')).toBe(false)
    const next = parser.push(dequeue + user('First', 'u1'))
    expect(queuedOf(next)).toEqual(['Second'])
    expect(next.filter(e => e.t === 'user').map(shape)).toEqual([{ t: 'user', text: 'First' }])
  })

  it('drops the first in line when a dequeue is followed by a line that holds none of the texts', () => {
    // An enqueue with no content: Claude Code's before 2.1.2xx, never shown.
    const legacy = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at, sessionId: 's' })
    const events = eventsOf([user('Start', 'u0'), legacy + enqueue('Later'), dequeue + user('Something else', 'u1')])
    expect(events.map(shape).at(-1)).toEqual({ t: 'user', text: 'Something else' })
    const log = new EventLog()
    log.apply(claudeTranscriptParser().push(user('Start', 'u0') + legacy + enqueue('Later') + dequeue + user('Something else', 'u1')))
    expect(log.snapshot().queued?.messages.map(m => m.text)).toEqual(['Later'])
  })

  it('shows only what the person queued: a shell line as one, not a notification or another session\'s message', () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0'))
    const queued = parser.push(
      enqueue('<task-notification>\n<task-id>a</task-id>\n<status>completed</status>\n</task-notification>') +
        enqueue('<agent-message from="other">hello</agent-message>') +
        enqueue('<bash-input>ls</bash-input>'),
    )
    expect(queuedOf(queued)).toEqual(['! ls'])
  })

  // An event of a session whose tools are REPL and Poll, as 2.1.354 queues it (its text left out).
  const scriptEnd = (n: number) => `<event kind="repl-eval" at="2026-12-22T02:24:23.861Z" eval="${n}" ms="32356" status="settled"></event>`
  const poll = (id: string) => line({ type: 'assistant', uuid: id, message: { content: [{ type: 'tool_use', id, name: 'Poll', input: {} }] } })
  const polled = (id: string, text: string) =>
    line({ type: 'user', uuid: `${id}-r`, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })

  it("never shows the events of Claude Code's own scripts as queued, nor as the person's line", () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0'))
    const status = '<event kind="repl-status" at="2026-12-22T01:22:06.599Z" pending="1">1 eval still pending: #1 running for 30s</event>'
    expect(queuedOf(parser.push(enqueue(scriptEnd(1)) + enqueue(status)))).toBeUndefined()
    expect(queuedOf(parser.push(enqueue('And the docs') + enqueue(scriptEnd(2))))).toEqual(['And the docs'])
    const events = parser.push(absorbed(scriptEnd(1), '') + user('<event nonce="TLSvJWY9" kind="repl-eval" eval="3">done</event>', 'u1'))
    expect(events.filter(e => e.t === 'user')).toEqual([])
  })

  it("shows a message of the person's that starts with an event tag of their own", () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0'))
    expect(queuedOf(parser.push(enqueue('<event name="click"> is what I meant')))).toEqual(['<event name="click"> is what I meant'])
  })

  it("lets the events a Poll's result holds leave the queue, and the person's messages wait", () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0') + poll('p1') + enqueue(scriptEnd(1)) + enqueue(scriptEnd(2)))
    expect(queuedOf(parser.push(enqueue('Waiting')))).toEqual(['Waiting'])
    const result = polled('p1', '<event nonce="n" kind="repl-eval" eval="1">ok</event>\n<event nonce="n" kind="repl-eval" eval="2">ok</event>')
    expect(parser.push(dequeue + dequeue + result).some(e => e.t === 'queued')).toBe(false)
    // The events gone, the message is the first in line, for a dequeue whose line holds other words.
    expect(queuedOf(parser.push(dequeue + user('Said otherwise', 'u1')))).toEqual([])
  })

  it('empties the queue when the person takes it back into the input', () => {
    const parser = claudeTranscriptParser()
    parser.push(user('Start', 'u0'))
    parser.push(enqueue('One') + enqueue('Two'))
    expect(queuedOf(parser.push(line({ type: 'queue-operation', operation: 'popAll', timestamp: at, sessionId: 's', content: 'One\nTwo' })))).toEqual([])
  })

  it('is kept aside by the log, as the subagents are', () => {
    const log = new EventLog(1)
    const parser = claudeTranscriptParser()
    log.apply(parser.push(user('Start', 'u0') + enqueue('Waiting') + said('a', 'x1') + said('b', 'x2')))
    const snapshot = log.snapshot()
    expect(snapshot.events.map(e => e.t)).toEqual(['text'])
    expect(snapshot.queued?.messages).toEqual([{ text: 'Waiting', at }])
    expect(log.all().at(-1)).toEqual(snapshot.queued)
    log.reset()
    expect(log.snapshot().queued).toBeUndefined()
  })
})

describe('EventLog', () => {
  const text = (id: string, t = id): TranscriptEvent => ({ id, t: 'text', text: t })
  const tool = (id: string, pending: boolean): TranscriptEvent => ({ id, t: 'tool', kind: 'bash', name: 'Bash', title: id, ...(pending ? { pending } : { ok: true }) })

  it('replaces an event it has where it is, and adds a new one at the end', () => {
    const log = new EventLog()
    log.apply([text('a'), tool('b', true), text('c')])
    log.apply([tool('b', false), text('d')])
    expect(log.snapshot()).toEqual({ events: [text('a'), tool('b', false), text('c'), text('d')], earlier: 0 })
  })

  it('keeps the last ones past its cap, counting those let go of', () => {
    const log = new EventLog(2)
    log.apply([text('a'), text('b'), text('c')])
    expect(log.snapshot()).toEqual({ events: [text('b'), text('c')], earlier: 1 })
  })

  it('lets go of the result of a call it already let go of, rather than add it at the end', () => {
    const log = new EventLog(2)
    log.apply([tool('a', true), text('b'), text('c')])
    log.apply([tool('a', false), text('d')])
    expect(log.snapshot()).toEqual({ events: [text('c'), text('d')], earlier: 2 })
  })
})

describe('LineSplitter', () => {
  it('keeps a line with no newline yet for the next read', () => {
    const split = new LineSplitter()
    expect(split.push('one\ntw')).toEqual(['one'])
    expect(split.push('o')).toEqual([])
    expect(split.push('\nthree\n')).toEqual(['two', 'three'])
  })
})

describe('the transcript capability', () => {
  it("is Claude Code's and Codex's, and Claude Code's is a file named after the session in a project's folder", () => {
    expect(AGENTS.filter(a => a.transcript)).toEqual([CLAUDE_CODE, CODEX])
    expect(ANTIGRAVITY.transcript).toBeUndefined()
    const source = CLAUDE_CODE.transcript!
    expect(source).toMatchObject({ home: { dir: '.claude', envVar: 'CLAUDE_CONFIG_DIR' }, folder: 'projects', depth: 1 })
    expect(source.isFile('abc.jsonl', 'abc')).toBe(true)
    expect(source.isFile('abcd.jsonl', 'abc')).toBe(false)
    expect(source.home.envVar).toBe(CLAUDE_CODE.account?.configVar)
  })
})
