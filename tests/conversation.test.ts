// The Conversation view's reading of a session's events (src/shared/conversation.ts): which
// sessions have it, runs of reads folded into one line, an edit's diff numbered, the recent part of
// a long session, and what the tab's status adds (a turn running, a call waiting for an answer).

import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY, CLAUDE_CODE, CODEX } from '../src/shared/agents'
import {
  askingTool,
  cardLabel,
  cardMove,
  type CardMove,
  type ConversationItem,
  conversationItems,
  heldChange,
  listName,
  moveWords,
  hasConversation,
  readsTitle,
  recentItems,
  toolDiffLines,
  toolOpens,
  toolVerb,
  turnRunning,
} from '../src/shared/conversation'
import type { ToolEvent, TranscriptEvent } from '../src/shared/transcript'
import type { Card } from '../src/shared/types'

const read = (id: string, over: Partial<ToolEvent> = {}): ToolEvent => ({ id, t: 'tool', kind: 'read', name: 'Read', title: `${id}.ts`, ok: true, meta: '3 lines', ...over })
const text = (id: string): TranscriptEvent => ({ id, t: 'text', text: id })
const itemId = (i: ConversationItem) => (i.t === 'reads' ? i.id : i.t === 'move' ? i.move.id : i.event.id)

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
})

describe("the conversation's lines", () => {
  it('folds two reads or more in a row into one line, under the first one’s id', () => {
    const items = conversationItems([text('a'), read('r1'), read('r2'), read('r3'), text('b'), read('r4'), text('c')])
    expect(items.map(i => (i.t === 'reads' ? `${i.id}:${i.tools.length}` : itemId(i)))).toEqual(['a', 'reads:r1:3', 'b', 'r4', 'c'])
  })

  it('leaves a read still running, or one that failed, on its own line, and draws no turn', () => {
    const items = conversationItems([read('r1'), read('r2', { pending: true, ok: undefined }), read('r3'), read('r4', { ok: false }), { id: 't', t: 'turn', ms: 10 }])
    expect(items.map(itemId)).toEqual(['r1', 'r2', 'r3', 'r4'])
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

describe("the session's card moves", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()
  const timed = (id: string, s: number): TranscriptEvent => ({ id, t: 'text', text: id, at: at(s) })
  const move = (id: string, s: number): CardMove => ({ id, at: at(s), kind: 'move', card: 'CB-1', title: 'A card', from: 'Doing', to: 'Done' })
  const ids = (items: ConversationItem[]) => items.map(itemId)

  it('go in among the events by time, after an event of the same time', () => {
    const events = [timed('a', 1), timed('b', 3), timed('c', 5)]
    expect(ids(conversationItems(events, [move('m4', 4), move('m0', 0), move('m3', 3)]))).toEqual(['m0', 'a', 'b', 'm3', 'm4', 'c'])
    expect(ids(conversationItems(events, [move('m9', 9)]))).toEqual(['a', 'b', 'c', 'm9'])
    expect(ids(conversationItems([], [move('m1', 1), move('m2', 2)]))).toEqual(['m1', 'm2'])
  })

  it('take an event with no time as late as the one before it, and break a run of reads', () => {
    const events: TranscriptEvent[] = [timed('a', 1), text('b'), read('r1', { at: at(2) }), read('r2', { at: at(4) }), read('r3', { at: at(5) }), text('c')]
    expect(ids(conversationItems(events, [move('m', 1.5), move('n', 3)]))).toEqual(['a', 'b', 'm', 'r1', 'n', 'reads:r2', 'c'])
    // Moves the same moment keep the order they were seen in.
    expect(ids(conversationItems([], [move('x', 2), move('y', 2)]))).toEqual(['x', 'y'])
  })

  const card = (over: Partial<Card> = {}): Card => ({ id: 'CB-1', title: 'A card', list: 'doing', pos: 1, labels: [], links: [], sessions: [], body: '', ...over }) as Card
  const meta = { lists: [{ id: 'doing', title: 'Doing' }, { id: 'done', title: 'Done' }] } as Parameters<typeof cardMove>[0]

  it("say how a card moved: its lists by title, an archive, a restore; else nothing", () => {
    expect(cardMove(meta, card(), card({ list: 'done' }))).toEqual({ kind: 'move', card: 'CB-1', title: 'A card', from: 'Doing', to: 'Done' })
    expect(cardMove(meta, card(), card({ list: null, jira: 'PROJ-7' }))).toEqual({ kind: 'move', card: 'CB-1', title: 'A card', jira: 'PROJ-7', from: 'Doing', to: 'Map only' })
    expect(cardMove(meta, card(), card({ archived: true }))?.kind).toBe('archive')
    expect(cardMove(meta, card({ archived: true }), card({ list: 'done' }))).toMatchObject({ kind: 'restore', to: 'Done' })
    expect(cardMove(meta, card(), card({ title: 'Renamed', pos: 9 }))).toBeUndefined()
    expect(listName(meta, 'gone')).toBe('gone')
  })

  it('tell the cards a session took and let go of', () => {
    expect(heldChange(['A', 'B'], ['B', 'C'])).toEqual({ adopted: ['C'], released: ['A'] })
    expect(heldChange(undefined, ['A'])).toEqual({ adopted: ['A'], released: [] })
  })

  it('name a card by its id, with its Jira key after it in a work project', () => {
    expect(cardLabel({ id: 'CB-1', jira: 'PROJ-7' }, false)).toBe('CB-1')
    expect(cardLabel({ id: 'CB-1', jira: 'PROJ-7' }, true)).toBe('CB-1 (PROJ-7)')
    expect(cardLabel({ id: 'CB-1' }, true)).toBe('CB-1')
    expect(moveWords({ kind: 'adopt', to: 'Doing' })).toBe('joined the session, in')
    expect(moveWords({ kind: 'release' })).toBe('left the session')
  })
})
