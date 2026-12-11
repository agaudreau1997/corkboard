// The Conversation view's reading of a session's events (src/shared/conversation.ts): which
// sessions have it, runs of reads folded into one line, an edit's diff numbered, the recent part of
// a long session, and what the tab's status adds (a turn running, a call waiting for an answer).

import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY, CLAUDE_CODE, CODEX } from '../src/shared/agents'
import {
  askingTool,
  conversationItems,
  hasConversation,
  readsTitle,
  recentItems,
  richViewCapability,
  toolDiffLines,
  toolOpens,
  toolVerb,
  turnRunning,
} from '../src/shared/conversation'
import type { ToolEvent, TranscriptEvent } from '../src/shared/transcript'

const read = (id: string, over: Partial<ToolEvent> = {}): ToolEvent => ({ id, t: 'tool', kind: 'read', name: 'Read', title: `${id}.ts`, ok: true, meta: '3 lines', ...over })
const text = (id: string): TranscriptEvent => ({ id, t: 'text', text: id })

describe('which sessions have a conversation', () => {
  it("is an agent's own session, run here, with an id its transcript is named by", () => {
    expect(hasConversation({ kind: 'local', sessionId: 's1' }, CLAUDE_CODE)).toBe(true)
    expect(hasConversation({ kind: 'local-worktree', sessionId: 's1' }, CLAUDE_CODE)).toBe(true)
    expect(hasConversation({ kind: 'local' }, CLAUDE_CODE)).toBe(false)
    expect(hasConversation({ kind: 'cloud', sessionId: 's1' }, CLAUDE_CODE)).toBe(false)
    expect(hasConversation({ kind: 'shell', sessionId: 's1' }, CLAUDE_CODE)).toBe(false)
    expect(hasConversation({ kind: 'run', sessionId: 's1' }, CLAUDE_CODE)).toBe(false)
    expect(hasConversation({ kind: 'local', sessionId: 's1' }, ANTIGRAVITY)).toBe(false)
    // Codex keeps one too, once its tab has learnt the session's id.
    expect(hasConversation({ kind: 'local', sessionId: 's1' }, CODEX)).toBe(true)
    expect(hasConversation({ kind: 'local' }, CODEX)).toBe(false)
  })

  it("names the rich view among the agent's capabilities, struck when it keeps no transcript", () => {
    expect(richViewCapability(CLAUDE_CODE)).toEqual({ key: 'transcript', label: 'Rich view', on: true })
    expect(richViewCapability(CODEX).on).toBe(true)
    expect(richViewCapability(ANTIGRAVITY)).toEqual({ key: 'transcript', label: 'No rich view', on: false })
  })
})

describe("the conversation's lines", () => {
  it('folds two reads or more in a row into one line, under the first one’s id', () => {
    const items = conversationItems([text('a'), read('r1'), read('r2'), read('r3'), text('b'), read('r4'), text('c')])
    expect(items.map(i => (i.t === 'reads' ? `${i.id}:${i.tools.length}` : i.event.id))).toEqual(['a', 'reads:r1:3', 'b', 'r4', 'c'])
  })

  it('leaves a read still running, or one that failed, on its own line, and draws no turn', () => {
    const items = conversationItems([read('r1'), read('r2', { pending: true, ok: undefined }), read('r3'), read('r4', { ok: false }), { id: 't', t: 'turn', ms: 10 }])
    expect(items.map(i => (i.t === 'reads' ? i.id : i.event.id))).toEqual(['r1', 'r2', 'r3', 'r4'])
  })

  it('says what a run of reads read', () => {
    expect(readsTitle([read('a'), read('b'), read('c')])).toBe('Read 3 files')
    expect(readsTitle([read('a'), read('b', { name: 'Grep' })])).toBe('2 reads and searches')
  })

  it("puts a command's $ and an edit's Edited before their titles", () => {
    expect(toolVerb({ kind: 'bash' })).toBe('$ ')
    expect(toolVerb({ kind: 'edit' })).toBe('Edited ')
    expect(toolVerb({ kind: 'mcp' })).toBe('')
    expect(toolVerb({ kind: 'read' })).toBe('')
  })

  it('opens a call only when it has a diff or an output', () => {
    expect(toolOpens(read('a'))).toBe(false)
    expect(toolOpens(read('a', { detail: ['x'] }))).toBe(true)
    expect(toolOpens(read('a', { diff: ['+x'] }))).toBe(true)
    expect(toolOpens(read('a', { detail: [] }))).toBe(false)
  })
})

describe("an edit's diff", () => {
  it('numbers its lines from each hunk header', () => {
    expect(toolDiffLines(['@@ -3,3 +3,3 @@', ' one', '-two', '+TWO', ' three', '\\ No newline at end of file', '@@ -10,1 +10,2 @@', ' ten', '+eleven'])).toEqual([
      { kind: 'hunk', text: '@@ -3,3 +3,3 @@' },
      { kind: 'ctx', text: 'one', old: 3, new: 3 },
      { kind: 'del', text: 'two', old: 4 },
      { kind: 'add', text: 'TWO', new: 4 },
      { kind: 'ctx', text: 'three', old: 5, new: 5 },
      { kind: 'note', text: 'No newline at end of file' },
      { kind: 'hunk', text: '@@ -10,1 +10,2 @@' },
      { kind: 'ctx', text: 'ten', old: 10, new: 10 },
      { kind: 'add', text: 'eleven', new: 11 },
    ])
  })

  it('leaves the numbers out of lines that came with no header', () => {
    expect(toolDiffLines(['-before', '+after'])).toEqual([
      { kind: 'del', text: 'before' },
      { kind: 'add', text: 'after' },
    ])
  })
})

describe('a long session', () => {
  it('draws its last lines, and counts the ones above', () => {
    const all = Array.from({ length: 10 }, (_, i) => i)
    expect(recentItems(all, 4)).toEqual({ items: [6, 7, 8, 9], hidden: 6 })
    expect(recentItems(all, 20)).toEqual({ items: all, hidden: 0 })
  })
})

describe("what the tab's status adds", () => {
  const events: TranscriptEvent[] = [
    text('a'),
    read('r1', { pending: true, ok: undefined }),
    { id: 'b1', t: 'tool', kind: 'bash', name: 'Bash', title: 'git push', pending: true },
    text('c'),
  ]

  it('marks the last pending call as waiting for an answer while a permission is asked', () => {
    expect(askingTool(events, 'permission')).toBe('b1')
    expect(askingTool(events, 'working')).toBeUndefined()
    expect(askingTool([text('a')], 'permission')).toBeUndefined()
  })

  it('runs a turn while the status says working, until a turn ends after it started saying so', () => {
    expect(turnRunning(events, 'working', 'a')).toBe(true)
    expect(turnRunning(events, 'waiting', 'a')).toBe(false)
    const ended: TranscriptEvent[] = [...events, { id: 't1', t: 'turn' }]
    expect(turnRunning(ended, 'working', 'c')).toBe(false)
    expect(turnRunning(ended, 'working', undefined)).toBe(false)
    // A turn that ended before the status said working is an earlier turn's.
    expect(turnRunning(ended, 'working', 't1')).toBe(true)
  })
})
