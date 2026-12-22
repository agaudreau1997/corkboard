import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  between,
  describeCardChange,
  isDivider,
  LIST_COLORS,
  listSort,
  newCard,
  nextCardId,
  orderList,
  parseCard,
  reorderLists,
  serializeCard,
  slugify,
  sortCards,
} from '@shared/cardfile'
import { discussPrompt, tacklePrompt, sessionName, untanglePrompt } from '@shared/prompts'
import type { BoardMeta, Card } from '@shared/types'

const base: Card = {
  id: 'RS-886',
  title: 'Add occlusion culling: take it from the gdvmf 2.3.0 PR?',
  list: 'todo',
  pos: 1024,
  labels: [],
  links: [],
  after: [],
  sessions: [],
  body: '',
  extra: {},
}

describe('card files', () => {
  it('round-trips every field, unknown keys included', () => {
    const card: Card = {
      ...base,
      created: '2026-09-20T12:28:50.000Z',
      complete: true,
      links: ['RS-12', 'IDEA-4'],
      after: ['RS-880', 'RS-881'],
      cover: 'RS-886/3f2a9c01d4e5b6a7.png',
      jira: 'SPDI-42',
      sessions: [{ id: 'abc', kind: 'local', started: '2026-10-03T10:00:00.000Z', cards: ['RS-886'] }],
      body: '# Notes\n\n- one\n- two',
      extra: { estimate: 3 },
    }
    const text = serializeCard(card)
    expect(parseCard(text)).toEqual(card)
    expect(serializeCard(parseCard(text))).toBe(text)
  })

  it("keeps the agent a session ran, and reads one an older build wrote as Claude Code's", () => {
    const ran = { id: 'abc', kind: 'local' as const, started: '2026-12-10T10:00:00.000Z', cards: ['RS-886'], agent: 'codex' }
    const older = { id: 'def', kind: 'local' as const, started: '2026-12-01T10:00:00.000Z', cards: ['RS-886'] }
    const card: Card = { ...base, sessions: [older, ran] }
    const text = serializeCard(card)
    expect(text).toContain('agent: codex')
    expect(parseCard(text)).toEqual(card)
    expect(serializeCard(parseCard(text))).toBe(text)
    expect(parseCard(text).sessions[0].agent).toBeUndefined()
  })

  it("keeps a session's bases, HEAD in each of its folders, and reads an older entry without them", () => {
    const ran = { id: 'abc', kind: 'local' as const, started: '2026-12-10T10:00:00.000Z', cwd: '/c', dirs: ['/e'], bases: { '/c': 'a'.repeat(40), '/e': 'b'.repeat(40) } }
    const older = { id: 'def', kind: 'local' as const, started: '2026-12-01T10:00:00.000Z', cwd: '/c' }
    const card: Card = { ...base, sessions: [older, ran], extra: { mine: 1 } }
    const text = serializeCard(card)
    expect(text).toContain(`bases:\n      /c: ${'a'.repeat(40)}`)
    expect(parseCard(text)).toEqual(card)
    expect(serializeCard(parseCard(text))).toBe(text)
    expect(parseCard(text).sessions[0].bases).toBeUndefined()
  })

  it('writes the known keys first and leaves empty ones out', () => {
    const text = serializeCard(base)
    expect(text).toBe(
      '---\nid: RS-886\ntitle: "Add occlusion culling: take it from the gdvmf 2.3.0 PR?"\nlist: todo\npos: 1024\n---\n',
    )
  })

  it('reads a card written by hand, and a null list as an idea', () => {
    const card = parseCard('---\nid: IDEA-3\ntitle: Turrets\nlist:\n---\nSome text\n')
    expect(card.list).toBeNull()
    expect(card.body).toBe('Some text')
    expect(card.pos).toBe(0)
  })

  it('falls back to the file name for the id', () => {
    expect(parseCard('---\ntitle: x\nlist: a\n---\n', 'RS-1').id).toBe('RS-1')
  })

  it('reads a cover written by hand, writes it after the links, and leaves none out', () => {
    const text = '---\nid: RS-1\ntitle: x\nlist: todo\npos: 1\nlinks:\n  - RS-2\ncover: RS-1/a b.png\nestimate: 3\n---\n\n![](<RS-1/a b.png>)\n'
    const card = parseCard(text)
    expect(card.cover).toBe('RS-1/a b.png')
    expect(card.extra).toEqual({ estimate: 3 })
    expect(serializeCard(card)).toBe(text)
    expect(serializeCard({ ...base, cover: 'RS-886/a.png', jira: 'SPDI-7' })).toContain('\ncover: RS-886/a.png\njira: SPDI-7\n')
    expect(serializeCard({ ...card, cover: undefined })).not.toContain('cover')
  })

  it('reads the cards to do first, written by hand, and writes them after the links', () => {
    const text = '---\nid: RS-3\ntitle: x\nlist: todo\npos: 1\nlinks:\n  - RS-9\nafter: [RS-1, RS-2]\n---\n'
    const card = parseCard(text)
    expect(card.after).toEqual(['RS-1', 'RS-2'])
    expect(card.extra).toEqual({})
    expect(serializeCard(card)).toContain('\nlinks:\n  - RS-9\nafter:\n  - RS-1\n  - RS-2\n')
    expect(serializeCard(parseCard(serializeCard(card)))).toBe(serializeCard(card))
    expect(serializeCard(base)).not.toContain('after')
  })

  it('reads a jira key written by hand and writes it among the known keys', () => {
    const card = parseCard('---\nid: RS-1\ntitle: x\nlist: todo\npos: 1\njira: spdi-7\n---\n')
    expect(card.jira).toBe('spdi-7')
    expect(card.extra).toEqual({})
    expect(serializeCard({ ...base, jira: 'SPDI-7', trello: 'https://t' })).toContain('\njira: SPDI-7\ntrello: https://t\n')
    expect(serializeCard(base)).not.toContain('jira')
  })

  it('round-trips a uid and the renumbers, written last of the known keys, as an older build keeps them', () => {
    const uid = '0f8e2c1a-5b7d-4e3f-9a6b-2c4d8e1f0a3b'
    const renumbered = [{ from: 'RS-7', at: '2026-11-01T10:00:00.000Z' }]
    const card = { ...base, sessions: [{ id: 's1', kind: 'local' as const, started: '2026-10-01T00:00:00.000Z' }], uid, renumbered, extra: { mine: 1 } }
    const text = serializeCard(card)
    expect(text).toContain(`\nuid: ${uid}\nrenumbered:\n  - from: RS-7\n    at: 2026-11-01T10:00:00.000Z\nmine: 1\n---\n`)
    expect(parseCard(text)).toEqual(card)
    expect(serializeCard(parseCard(text))).toBe(text)
    // A one-line diff when a card gets its uid.
    const before = serializeCard(base).split('\n')
    expect(serializeCard({ ...base, uid }).split('\n').filter(l => !before.includes(l))).toEqual([`uid: ${uid}`])
    expect(serializeCard(base)).not.toMatch(/uid|renumbered/)
  })

  it('round-trips the code repos a card touches, after the keys an older build knew', () => {
    const card = { ...base, uid: 'u1', renumbered: [{ from: 'RS-7', at: '2026-11-01T10:00:00.000Z' }], repos: ['game', 'engine'], extra: { mine: 1 } }
    const text = serializeCard(card)
    expect(text).toContain('\n    at: 2026-11-01T10:00:00.000Z\nrepos:\n  - game\n  - engine\nmine: 1\n---\n')
    expect(parseCard(text)).toEqual(card)
    expect(serializeCard(parseCard(text))).toBe(text)
    expect(serializeCard({ ...base, repos: [] })).not.toContain('repos')
    expect(parseCard(serializeCard(base)).repos).toBeUndefined()
  })

  it('keeps a move a one-line diff', () => {
    const before = serializeCard({ ...base, body: 'text' }).split('\n')
    const after = serializeCard({ ...base, body: 'text', list: 'done' }).split('\n')
    expect(before.filter((line, i) => line !== after[i])).toEqual(['list: todo'])
  })
})

describe('helpers', () => {
  it('says what changed on a card as a commit does', () => {
    const card = { ...base, id: 'C-1', list: 'todo' }
    expect(describeCardChange('C-1', card, { ...card, list: 'done' })).toEqual(['Move C-1: todo → done'])
    expect(describeCardChange('C-1', card, { ...card, list: null })).toEqual(['Move C-1: todo → map'])
    expect(describeCardChange('C-1', card, { ...card, archived: true })).toEqual(['Archive C-1'])
    expect(describeCardChange('C-1', { ...card, archived: true }, card)).toEqual(['Restore C-1'])
    expect(describeCardChange('C-1', { ...card, archived: true }, { ...card, list: null })).toEqual(['Restore C-1'])
    expect(describeCardChange('C-1', card, { ...card, title: 'New' })).toEqual(['Rename C-1: New'])
    expect(describeCardChange('C-1', card, { ...card, links: ['C-2'] })).toEqual(['Link C-1 to C-2'])
    expect(describeCardChange('C-1', { ...card, links: ['C-3'] }, { ...card, links: ['C-2'] })).toEqual([
      'Link C-1 to C-2',
      'Unlink C-1 from C-3',
    ])
    expect(describeCardChange('C-1', card, { ...card, labels: ['ui', 'bug'] })).toEqual(['Label C-1: ui, bug'])
    expect(describeCardChange('C-1', { ...card, labels: ['ui', 'bug'] }, { ...card, labels: ['bug', 'docs'] })).toEqual([
      'Label C-1: docs',
      'Unlabel C-1: ui',
    ])
    // Only their order changed (a hand edit): an edit like any other.
    expect(describeCardChange('C-1', { ...card, labels: ['a', 'b'] }, { ...card, labels: ['b', 'a'] })).toEqual(['Edit C-1'])
    expect(describeCardChange('C-1', card, { ...card, due: '2026-11-05' })).toEqual(['Make C-1 due 2026-11-05'])
    expect(describeCardChange('C-1', { ...card, due: '2026-11-05' }, card)).toEqual(['Clear the due date of C-1'])
    expect(describeCardChange('C-1', card, { ...card, pos: 99 })).toEqual(['Reorder C-1'])
    expect(describeCardChange('C-1', card, { ...card, body: 'x' })).toEqual(['Edit C-1'])
    expect(describeCardChange('C-1', undefined, card)).toEqual(['Edit C-1'])
  })

  it('numbers a new card after the board\'s highest, archived and other keys aside', () => {
    expect(nextCardId('CORK', [])).toBe('CORK-1')
    expect(nextCardId('CORK', ['CORK-3', 'CORK-12', 'CORK-7', 'OLD-40', 'CORK-x'])).toBe('CORK-13')
  })

  it('makes a new card at the end of its list, past archived cards', () => {
    const cards = [
      { ...base, id: 'C-1', list: 'todo', pos: 1024 },
      { ...base, id: 'C-2', list: 'todo', pos: 2048 },
      { ...base, id: 'C-3', list: 'todo', pos: 9000, archived: true },
      { ...base, id: 'C-4', list: 'done', pos: 5000 },
    ]
    const card = newCard(cards, { id: 'C-5', uid: 'u', created: '2026-11-01T00:00:00.000Z', title: '  Jot  ', list: 'todo' })
    expect(card).toMatchObject({ id: 'C-5', uid: 'u', title: 'Jot', list: 'todo', pos: 3072, created: '2026-11-01T00:00:00.000Z' })
    expect(card.updated).toBeUndefined()
    expect(newCard([], { id: 'C-1', uid: 'u', created: 'c', title: ' ', list: null }).title).toBe('Untitled')
  })

  it('positions between neighbours', () => {
    expect(between(undefined, undefined)).toBe(1024)
    expect(between(1024, undefined)).toBe(2048)
    expect(between(undefined, 1024)).toBe(512)
    expect(between(1024, 2048)).toBe(1536)
  })

  it('sorts by position, then by number', () => {
    const cards = [
      { ...base, id: 'RS-3', pos: 2 },
      { ...base, id: 'RS-2', pos: 1 },
      { ...base, id: 'RS-1', pos: 2 },
    ]
    expect(sortCards(cards).map(c => c.id)).toEqual(['RS-2', 'RS-1', 'RS-3'])
  })

  it('defaults the done list to last updated and every other list to manual', () => {
    const meta = { flow: { doing: 'doing', done: 'done' } }
    expect(listSort(meta, { id: 'done' })).toBe('updated')
    expect(listSort(meta, { id: 'todo' })).toBe('manual')
    expect(listSort(meta, { id: 'doing' })).toBe('manual')
    expect(listSort(meta, undefined)).toBe('manual')
    // A board with no done list has every list manual; a sort board.json names always wins.
    expect(listSort({}, { id: 'done' })).toBe('manual')
    expect(listSort(meta, { id: 'done', sort: 'manual' })).toBe('manual')
    expect(listSort(meta, { id: 'todo', sort: 'title' })).toBe('title')
  })

  it('orders a list by its sort', () => {
    const cards = [
      { ...base, id: 'RS-1', pos: 1, title: 'b', created: '2026-01-01', updated: '2026-03-01' },
      { ...base, id: 'RS-2', pos: 2, title: 'a', created: '2026-01-02', updated: '2026-03-03' },
      { ...base, id: 'RS-3', pos: 3, title: 'c', created: '2026-01-03', updated: '2026-03-02' },
    ]
    const ids = (sort: Parameters<typeof orderList>[1]) => orderList(cards, sort).map(c => c.id)
    expect(ids('updated')).toEqual(['RS-2', 'RS-3', 'RS-1'])
    expect(ids('manual')).toEqual(['RS-1', 'RS-2', 'RS-3'])
    expect(ids('newest')).toEqual(['RS-3', 'RS-2', 'RS-1'])
    expect(ids('oldest')).toEqual(['RS-1', 'RS-2', 'RS-3'])
    expect(ids('title')).toEqual(['RS-2', 'RS-1', 'RS-3'])
    // A card that changes takes its place with no write to pos.
    const touched = cards.map(c => (c.id === 'RS-1' ? { ...c, updated: '2026-04-01' } : c))
    expect(orderList(touched, 'updated').map(c => c.id)).toEqual(['RS-1', 'RS-2', 'RS-3'])
    // A card never changed since it was made counts from its creation.
    const fresh = [...cards, { ...base, id: 'RS-4', pos: 4, created: '2026-03-04' }]
    expect(orderList(fresh, 'updated')[0].id).toBe('RS-4')
  })

  it('sorts a list between its dividers, which stay put', () => {
    const cards = [
      { ...base, id: 'RS-1', pos: 1, updated: '2026-03-01' },
      { ...base, id: 'RS-2', pos: 2, updated: '2026-03-02' },
      { ...base, id: 'RS-3', pos: 3, title: '---', updated: '2026-03-09' },
      { ...base, id: 'RS-4', pos: 4, updated: '2026-03-03' },
      { ...base, id: 'RS-5', pos: 5, updated: '2026-03-04' },
    ]
    expect(orderList(cards, 'updated').map(c => c.id)).toEqual(['RS-2', 'RS-1', 'RS-3', 'RS-5', 'RS-4'])
  })

  it('reorders lists around the archived ones, which keep their places', () => {
    const lists = [
      { id: 'a', title: 'A' },
      { id: 'old', title: 'Old', archived: true },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
    ]
    const moved = reorderLists(lists, 'c', 'a')!
    expect(moved.map(l => l.id)).toEqual(['c', 'old', 'a', 'b'])
    // Each list keeps the colour it had at its old place.
    expect(moved.find(l => l.id === 'c')?.color).toBe(LIST_COLORS[3])
    expect(moved.find(l => l.id === 'a')?.color).toBe(LIST_COLORS[0])
    expect(reorderLists(moved, 'a', 'c')?.find(l => l.id === 'a')?.color).toBe(LIST_COLORS[0])
    expect(reorderLists(lists, 'a', 'c')?.map(l => l.id)).toEqual(['b', 'old', 'c', 'a'])
    expect(reorderLists(lists, 'b', 'b')).toBeNull()
    expect(reorderLists(lists, 'old', 'a')).toBeNull()
  })

  it('knows dividers and slugs', () => {
    expect(isDivider({ title: '---' })).toBe(true)
    expect(isDivider({ title: ' ------ ' })).toBe(true)
    expect(isDivider({ title: '-- not' })).toBe(false)
    expect(slugify('Tutorial 2 (the cattening)')).toBe('tutorial-2-the-cattening')
  })
})

describe('tackle prompts', () => {
  const meta: BoardMeta = {
    key: 'RS',
    title: 'Robot shooter',
    lists: [
      { id: 'todo', title: 'todo' },
      { id: 'done', title: 'Done' },
    ],
    flow: { done: 'done' },
  }
  const ctx = {
    meta,
    boardRoot: '/b',
    cardFile: (id: string) => `/b/robot-shooter/cards/${id}.md`,
    linkTitle: (id: string) => (id === 'RS-12' ? 'Turrets' : undefined),
    cloud: false,
  }

  it('one card, locally: the card, its file, the trailer and the move', () => {
    const prompt = tacklePrompt([{ ...base, body: 'Look at the PR.', links: ['RS-12'] }], ctx)
    expect(prompt).toContain('Tackle card RS-886 from the task board: Add occlusion culling')
    expect(prompt).toContain('Look at the PR.')
    expect(prompt).toContain('- RS-12: Turrets')
    expect(prompt).toContain('/b/robot-shooter/cards/RS-886.md')
    expect(prompt).toContain('`Card: RS-886`')
    expect(prompt).toContain('`list: done`')
    expect(prompt).toContain("Don't commit in the board repo")
  })

  it('a list: numbered, in order, moved one at a time', () => {
    const cards = [base, { ...base, id: 'RS-12', title: 'Turrets' }]
    const prompt = tacklePrompt(cards, { ...ctx, listTitle: 'ToDoing Prime' })
    expect(prompt).toContain('Tackle these 2 cards from the "ToDoing Prime" list')
    expect(prompt.indexOf('1. RS-886')).toBeLessThan(prompt.indexOf('2. RS-12'))
    expect(prompt).toContain('before starting the next')
    expect(sessionName(cards, 'ToDoing Prime')).toBe('ToDoing Prime (2 cards)')
  })

  it('in the cloud: no local paths and no board edits', () => {
    const prompt = tacklePrompt([base], { ...ctx, cloud: true })
    expect(prompt).not.toContain('/b/')
    expect(prompt).not.toContain('list: done')
    expect(prompt).toContain('`Card: RS-886`')
  })

  it('without a done list, says nothing about moving', () => {
    const prompt = tacklePrompt([base], { ...ctx, meta: { ...meta, flow: undefined } })
    expect(prompt).not.toContain('list:')
  })

  it('with the MCP server: the tools, never the file, and the move by flow', () => {
    const prompt = tacklePrompt([base], { ...ctx, mcp: true })
    expect(prompt).toContain('Change the cards with the corkboard tools')
    expect(prompt).toContain('never by editing their files')
    expect(prompt).toContain('move the card to "Done" with move_card (`flow: done`)')
    expect(prompt).not.toContain('`list: done`')
    expect(prompt).not.toContain('ISO UTC')
    expect(prompt).toContain('`Card: RS-886`')
    expect(prompt).toContain("Don't commit in the board repo")
    const list = tacklePrompt([base, { ...base, id: 'RS-12', title: 'Turrets' }], { ...ctx, mcp: true, listTitle: 'Next' })
    expect(list).toContain('move it to "Done" with move_card (`flow: done`) before starting the next')
    // Without the server, the file rules as before.
    expect(tacklePrompt([base], ctx)).not.toContain('corkboard tools')
  })

  it("names the session's id for adopt_card and release_card, when it has one", () => {
    const prompt = tacklePrompt([base], { ...ctx, mcp: true, sessionId: 'abc-123' })
    expect(prompt).toContain("This session's id is `abc-123`")
    expect(prompt).toContain('adopt_card')
    expect(prompt).toContain('release_card')
    expect(prompt).toContain("Commits for an adopted card carry its own `Card:` trailer")
    expect(tacklePrompt([base], { ...ctx, mcp: true })).not.toContain('adopt_card')
    expect(tacklePrompt([base], { ...ctx, sessionId: 'abc-123' })).not.toContain('adopt_card')
  })

  it('appends the board prompt notes', () => {
    const prompt = tacklePrompt([base], { ...ctx, meta: { ...meta, promptNotes: 'Use opus-xhigh.' } })
    expect(prompt.endsWith('Use opus-xhigh.')).toBe(true)
  })
})

describe('the known test failures rule of a tackle prompt', () => {
  const meta: BoardMeta = { key: 'RS', title: 'Robot shooter', lists: [{ id: 'todo', title: 'todo' }] }
  const failures = { list: 'known-failures', title: 'Known test failures', board: 'game:robot-shooter', prefix: 'RS', cardsDir: '/b/robot-shooter/cards' }
  const ctx = {
    meta,
    boardRoot: '/b',
    cardFile: (id: string) => `/b/robot-shooter/cards/${id}.md`,
    linkTitle: () => undefined,
    cloud: false,
    failures,
  }
  const heading = 'Known test failures: sessions share'

  it('is there only for a board with the list, and not in the cloud, which has no board', () => {
    expect(tacklePrompt([base], ctx)).toContain(heading)
    expect(tacklePrompt([base], { ...ctx, failures: undefined })).not.toContain('Known test failures')
    expect(tacklePrompt([base], { ...ctx, cloud: true })).not.toContain('Known test failures')
    expect(discussPrompt([base], ctx)).not.toContain(heading)
    // The board's own notes still come last.
    const noted = tacklePrompt([base], { ...ctx, meta: { ...meta, promptNotes: 'Use opus-xhigh.' } })
    expect(noted.endsWith('Use opus-xhigh.')).toBe(true)
  })

  it('with the MCP server: the list by its board key and id, through the tools', () => {
    const prompt = tacklePrompt([base], { ...ctx, mcp: true })
    expect(prompt).toContain('"Known test failures" list (`known-failures`, on the board `game:robot-shooter`)')
    expect(prompt).toContain('search_cards with `board: game:robot-shooter` and `list: known-failures`')
    expect(prompt).toContain('update_card replaces the whole description')
    expect(prompt).toContain('file it in that list, with create_card')
    expect(prompt).not.toContain('/b/robot-shooter/cards with')
  })

  it('without it: the card files of the board the list is on', () => {
    const prompt = tacklePrompt([base], ctx)
    expect(prompt).toContain('the cards in /b/robot-shooter/cards with `list: known-failures` in their front matter')
    expect(prompt).toContain('as RS-<n>.md in the same folder')
    expect(prompt).not.toContain('search_cards')
    expect(prompt).not.toContain('create_card')
    expect(prompt).not.toContain('update_card')
  })

  it("a personal project: a fix it had to make carries the failure card's trailer", () => {
    for (const mcp of [true, false]) {
      const prompt = tacklePrompt([base], { ...ctx, mcp })
      expect(prompt).toContain("give that commit the failure card's `Card:` trailer too")
      expect(prompt).not.toContain('Jira')
    }
  })

  it('a work project: its Jira key instead, never its card id, and the rule names no id', () => {
    const card = { ...base, jira: 'SPDI-42' }
    for (const mcp of [true, false]) {
      const prompt = tacklePrompt([card], { ...ctx, mcp, work: true })
      expect(prompt).toContain("name the failure card's Jira key in that commit (ask me for one if it has none), never its card id")
      expect(prompt).not.toContain("the failure card's `Card:` trailer")
      expect(prompt.replace('/b/robot-shooter/cards/RS-886.md', '')).not.toMatch(/\bRS-\d+\b/)
    }
  })
})

describe('prompts of a board with several code repos', () => {
  const meta: BoardMeta = { key: 'RS', title: 'Robot shooter', lists: [{ id: 'done', title: 'Done' }], flow: { done: 'done' } }
  const repos = [
    { name: 'game', path: '/c/game', about: 'the game' },
    { name: 'engine', path: '/c/godot', about: 'the Godot engine fork it builds on' },
  ]
  const ctx = {
    meta,
    boardRoot: '/b',
    cardFile: (id: string) => `/b/rs/cards/${id}.md`,
    linkTitle: () => undefined,
    cloud: false,
    repos,
  }

  it('names each repo, where it is, the one it starts in and what it is', () => {
    const prompt = tacklePrompt([base], ctx)
    expect(prompt).toContain(
      'This work spans 2 code repos:\n- game (/c/game; you start here): the game\n- engine (/c/godot): the Godot engine fork it builds on',
    )
    expect(tacklePrompt([base], { ...ctx, repos: undefined })).not.toContain('code repos')
  })

  it('a personal project: the trailer in every repo, the fork included', () => {
    const prompt = tacklePrompt([base], ctx)
    expect(prompt).toContain(
      "Put a `Card: RS-886` trailer on every commit you make for this card, in every one of the code repos above: a fork of another project's repo included, where the trailer stays in the fork's history.",
    )
    const two = tacklePrompt([base, { ...base, id: 'RS-12' }], ctx)
    expect(two).toContain('naming the card the commit is for, in every one of the code repos above')
  })

  it('a work project: no card id in any of them', () => {
    const prompt = tacklePrompt([{ ...base, jira: 'SPDI-4' }], { ...ctx, work: true })
    expect(prompt).toContain('That holds in every one of the code repos above.')
    expect(prompt).not.toContain('Card: RS-886')
    expect(prompt).not.toContain("fork's history")
  })

  it('in the cloud: the repos by name and what they are, no paths', () => {
    const prompt = tacklePrompt([base], { ...ctx, cloud: true })
    expect(prompt).toContain('- game: the game\n- engine: the Godot engine fork it builds on')
    expect(prompt).not.toContain('/c/')
  })

  it('one repo of several: says which', () => {
    const prompt = tacklePrompt([base], { ...ctx, repos: [repos[1]] })
    expect(prompt).toContain("This board's cards span several code repos; this work is in one of them:\n- engine (/c/godot; you start here)")
    expect(prompt).not.toContain('in every one of the code repos')
  })

  it('a discussion and an untangle name them too', () => {
    expect(discussPrompt([base], ctx)).toContain('These cards span 2 code repos:\n- game (/c/game; you start here)')
    const renumbered = { ...base, renumbered: [{ from: 'RS-7', at: '2026-11-01T10:00:00.000Z' }] }
    expect(untanglePrompt([renumbered], ctx)).toContain('In each of the code repos /c/game, /c/godot, find the commits')
    expect(untanglePrompt([renumbered], { ...ctx, repos: undefined, codeRepo: '/c/game' })).toContain('In the code repo /c/game, find')
  })
})

describe('tackle prompts of an ordered run', () => {
  const meta: BoardMeta = { key: 'RS', title: 'Game', lists: [{ id: 'todo', title: 'To do' }] }
  const ctx = { meta, boardRoot: '/b', cardFile: (id: string) => `/b/game/cards/${id}.md`, linkTitle: () => undefined, cloud: false }

  it('names the cards each one waits on, and says to stop before them when one fails', () => {
    const cards = [{ ...base, id: 'RS-1', title: 'Map' }, { ...base, id: 'RS-2', title: 'Fog', after: ['RS-1', 'RS-9'] }]
    const prompt = tacklePrompt(cards, ctx)
    expect(prompt).toContain('1. RS-1: Map\n   File: /b/game/cards/RS-1.md')
    // A card waited on outside the session isn't one of its numbers.
    expect(prompt).toContain('2. RS-2: Fog\n   Do it after 1.\n   File: /b/game/cards/RS-2.md')
    expect(prompt).toContain("don't start the cards that wait on it")
  })

  it('says nothing of an order when no card waits on another of the session', () => {
    const prompt = tacklePrompt([{ ...base, id: 'RS-1' }, { ...base, id: 'RS-2', after: ['RS-9'] }], ctx)
    expect(prompt).not.toContain('Do it after')
    expect(prompt).not.toContain('wait on')
  })
})

describe('work-mode tackle prompts', () => {
  const meta: BoardMeta = {
    key: 'RS',
    title: 'Client portal',
    lists: [
      { id: 'todo', title: 'todo' },
      { id: 'done', title: 'Done' },
    ],
    flow: { done: 'done' },
  }
  const ctx = {
    meta,
    boardRoot: '/b',
    cardFile: (id: string) => `/b/portal/cards/${id}.md`,
    linkTitle: (id: string) => (id === 'RS-12' ? 'Turrets' : id === 'RS-13' ? 'Traps' : undefined),
    linkKey: (id: string) => (id === 'RS-12' ? 'SPDI-12' : undefined),
    cloud: false,
    work: true,
  }
  const card: Card = { ...base, jira: 'SPDI-42', links: ['RS-12', 'RS-13', 'RS-99'] }
  /** Every card id of the board, wherever it is: the thing a work prompt must not spread. */
  const ids = (text: string) => text.match(/\bRS-\d+\b/g) ?? []
  const rule = 'Never write a card id of the task board'

  it('locally: the key opens it, the id is only in the file path and the related cards, next to the rule', () => {
    const prompt = tacklePrompt([card], ctx)
    expect(prompt.startsWith('Tackle SPDI-42 from the task board: Add occlusion culling')).toBe(true)
    expect(prompt).toContain('Name the Jira key SPDI-42 in every commit message, in the branch name and in the PR title.')
    expect(prompt).toContain(rule)
    expect(prompt).toContain("overrides the board repo's CLAUDE.md")
    expect(prompt).not.toContain('Card: RS-886')
    expect(prompt).toContain('/b/portal/cards/RS-886.md')
    expect(prompt).toContain('- RS-12: Turrets (SPDI-12)\n- RS-13: Traps\n- RS-99')
    // The only ids: the file path and the related cards.
    expect(ids(prompt.replace('/b/portal/cards/RS-886.md', '').replace(/^- RS-\d+.*$/gm, ''))).toEqual([])
    expect(prompt).toContain('`list: done`')
  })

  it('in the cloud: no card id at all, related cards by title and key', () => {
    const prompt = tacklePrompt([card], { ...ctx, cloud: true })
    expect(ids(prompt)).toEqual([])
    expect(prompt).toContain('Related cards:\n- Turrets (SPDI-12)\n- Traps')
    expect(prompt).not.toContain('RS-99')
    expect(prompt).toContain('Name the Jira key SPDI-42')
    expect(prompt).toContain(rule)
    expect(prompt).not.toContain('jira: <KEY>')
  })

  it('without a key: the title opens it, the session asks for the key and writes it into the card', () => {
    const local = tacklePrompt([{ ...base, links: [] }], ctx)
    expect(local.startsWith('Tackle this card from the task board: Add occlusion culling')).toBe(true)
    expect(local).toContain('This card has no Jira key yet: ask me for it before your first commit')
    expect(local).toContain('`jira: <KEY>`')
    expect(local).toContain(rule)
    expect(ids(local.replace('/b/portal/cards/RS-886.md', ''))).toEqual([])
    const cloud = tacklePrompt([{ ...base, links: [] }], { ...ctx, cloud: true })
    expect(ids(cloud)).toEqual([])
    expect(cloud).toContain('ask me for it before your first commit, then name it')
    expect(cloud).not.toContain('jira: <KEY>')
  })

  it('several cards: each by its key or title, the rule for all', () => {
    const cards = [card, { ...base, id: 'RS-12', title: 'Turrets', jira: 'SPDI-12' }, { ...base, id: 'RS-13', title: 'Traps' }]
    const local = tacklePrompt(cards, { ...ctx, listTitle: 'Sprint 4' })
    expect(local).toContain('1. SPDI-42: Add occlusion culling')
    expect(local).toContain('2. SPDI-12: Turrets')
    expect(local).toContain('3. Traps\n   File: /b/portal/cards/RS-13.md')
    expect(local).toContain("Name each card's Jira key in every commit message for it")
    expect(local).toContain('A card with no Jira key yet: ask me for it before its first commit')
    expect(local).not.toContain('Card: <ID>')
    const cloud = tacklePrompt(cards.map(c => ({ ...c, links: [] })), { ...ctx, cloud: true })
    expect(ids(cloud)).toEqual([])
  })

  it('an ordered run says what waits on what by number, so not by id', () => {
    const cards = [
      { ...base, id: 'RS-12', title: 'Turrets', jira: 'SPDI-12' },
      { ...base, id: 'RS-13', title: 'Traps', after: ['RS-12'] },
      { ...card, links: [], after: ['RS-12', 'RS-13', 'RS-1'] },
    ]
    const cloud = tacklePrompt(cards, { ...ctx, cloud: true })
    expect(cloud).toContain('2. Traps\n   Do it after 1.')
    expect(cloud).toContain('3. SPDI-42: Add occlusion culling: take it from the gdvmf 2.3.0 PR?\n   Do it after 1 and 2.')
    expect(cloud).toContain("if a card can't be finished, don't start the cards that wait on it")
    expect(ids(cloud)).toEqual([])
  })

  it('with the MCP server: the key goes on the card through the tools, ids still only where they were', () => {
    const prompt = tacklePrompt([card], { ...ctx, mcp: true })
    expect(prompt).toContain('Name the Jira key SPDI-42')
    expect(prompt).toContain(rule)
    expect(prompt).toContain('with move_card (`flow: done`)')
    expect(prompt).not.toContain('`list: done`')
    expect(ids(prompt.replace('/b/portal/cards/RS-886.md', '').replace(/^- RS-\d+.*$/gm, ''))).toEqual([])
    const unkeyed = tacklePrompt([{ ...base, links: [] }], { ...ctx, mcp: true })
    expect(unkeyed).toContain('ask me for it before your first commit and set it on the card with update_card (`jira`)')
    expect(unkeyed).not.toContain('jira: <KEY>')
    expect(ids(unkeyed.replace('/b/portal/cards/RS-886.md', ''))).toEqual([])
    const several = tacklePrompt([card, { ...base, id: 'RS-13', title: 'Traps' }], { ...ctx, mcp: true, listTitle: 'Sprint 4' })
    expect(several).toContain('ask me for it before its first commit and set it on that card with update_card (`jira`)')
  })

  // A board named after the client takes its Jira project's prefix: the prompt says which is which.
  it('says when the Jira keys share the board\'s prefix, and only then', () => {
    const shared = "The Jira keys share this board's prefix"
    const colliding = tacklePrompt([{ ...card, jira: 'RS-620', links: [] }], ctx)
    expect(colliding).toContain(`${shared}: RS-620 is a Jira key; the card ids are the names of the card files.`)
    expect(colliding).toContain('Name the Jira key RS-620')
    // Another card of the board having one is enough: the session's card has no key yet.
    const fromBoard = tacklePrompt([{ ...base, links: [] }], { ...ctx, boardKeys: ['SPDI-1', 'rs-548'] })
    expect(fromBoard).toContain(`${shared}: RS-548 is a Jira key`)
    // RS is not RSX: a longer prefix that starts the same is another project.
    expect(tacklePrompt([{ ...card, jira: 'RSX-4', links: [] }], ctx)).not.toContain(shared)
    expect(tacklePrompt([card], { ...ctx, boardKeys: ['SPDI-12'] })).not.toContain(shared)
  })

  it('names an adopted card by its Jira key, never its card id, and no trailer', () => {
    const prompt = tacklePrompt([card], { ...ctx, mcp: true, sessionId: 'abc-123' })
    expect(prompt).toContain('adopt_card')
    expect(prompt).toContain("An adopted card's Jira key is what you name for its work")
    expect(prompt).not.toContain('Commits for an adopted card')
    expect(ids(prompt.replace('/b/portal/cards/RS-886.md', '').replace(/^- RS-\d+.*$/gm, ''))).toEqual([])
  })

  it('a personal project is as before', () => {
    const prompt = tacklePrompt([card], { ...ctx, work: false })
    expect(prompt.startsWith('Tackle card RS-886 from the task board')).toBe(true)
    expect(prompt).toContain('`Card: RS-886`')
    expect(prompt).not.toContain('Jira')
    expect(prompt).toContain('- RS-12: Turrets\n- RS-13: Traps\n- RS-99')
  })
})

describe('worktree names', () => {
  it('a personal project: the card id, or the list', async () => {
    const { worktreeName } = await import('../src/main/tackle')
    expect(worktreeName([base])).toBe('card-rs-886')
    expect(worktreeName([base, { ...base, id: 'RS-12' }], 'Sprint 4')).toMatch(/^cards-sprint-4-\d{8}$/)
    expect(worktreeName([base, { ...base, id: 'RS-12' }])).toMatch(/^cards-rs-886-\d{8}$/)
  })

  it('a work project: the Jira key as written, else the title or the list, never a card id', async () => {
    const { worktreeName } = await import('../src/main/tackle')
    expect(worktreeName([{ ...base, jira: 'SPDI-42' }], undefined, true)).toBe('SPDI-42')
    expect(worktreeName([base], undefined, true)).toBe('add-occlusion-culling-take-it-from-the-gdvmf-2-3')
    const two = [{ ...base, jira: 'SPDI-42' }, { ...base, id: 'RS-12', jira: 'SPDI-12' }]
    expect(worktreeName(two, 'Sprint 4', true)).toBe('SPDI-42-SPDI-12')
    const mixed = [{ ...base, jira: 'SPDI-42' }, { ...base, id: 'RS-12', title: 'Turrets' }]
    expect(worktreeName(mixed, 'Sprint 4', true)).toMatch(/^cards-sprint-4-\d{8}$/)
    expect(worktreeName(mixed, undefined, true)).toMatch(/^cards-add-occlusion-culling-ta-\d{8}$/)
  })
})

describe('the local session command', () => {
  /** Claude Code's grammar for these flags: --add-dir and --mcp-config are variadic, the others take one value. */
  function parse(argv: string[]) {
    const out: { dirs: string[]; mcp: string[]; prompt?: string; opts: Record<string, string> } = { dirs: [], mcp: [], opts: {} }
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i]
      if (arg === '--add-dir') {
        while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) out.dirs.push(argv[++i])
      } else if (arg === '--mcp-config') {
        while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) out.mcp.push(argv[++i])
      } else if (['-n', '--session-id', '-w'].includes(arg)) {
        out.opts[arg] = argv[++i]
      } else {
        out.prompt = arg
      }
    }
    return out
  }

  it('keeps the prompt out of --add-dir, with and without a worktree', async () => {
    const { localCommand } = await import('../src/main/tackle')
    for (const worktree of [undefined, 'card-rs-961']) {
      const argv = localCommand({ claude: 'claude', boardDir: '/b', name: 'RS-961 x', sessionId: 'id', worktree, prompt: 'Tackle card RS-961' })
      const parsed = parse(argv)
      expect(parsed.prompt).toBe('Tackle card RS-961')
      expect(parsed.dirs).toEqual(['/b'])
      expect(parsed.opts['-w']).toBe(worktree)
    }
  })

  it('keeps the prompt out of --mcp-config, which is a list too', async () => {
    const { localCommand } = await import('../src/main/tackle')
    for (const worktree of [undefined, 'card-rs-961']) {
      const argv = localCommand({ claude: 'claude', boardDir: '/b', name: 'RS-961 x', sessionId: 'id', worktree, mcpConfig: '/p/mcp.json', prompt: 'Tackle card RS-961' })
      const parsed = parse(argv)
      expect(parsed.prompt).toBe('Tackle card RS-961')
      expect(parsed.dirs).toEqual(['/b'])
      expect(parsed.mcp).toEqual(['/p/mcp.json'])
      expect(parsed.opts['--session-id']).toBe('id')
    }
    expect(localCommand({ claude: 'claude', boardDir: '/b', name: 'n', sessionId: 'id', prompt: 'p' })).not.toContain('--mcp-config')
  })

  it("adds the other code repos' folders beside the board repo, and a resume adds them again", async () => {
    const { localCommand, resumeCommand } = await import('../src/main/tackle')
    const argv = localCommand({ claude: 'claude', boardDir: '/b', dirs: ['/c/godot/.claude/worktrees/w'], name: 'n', sessionId: 'id', worktree: 'w', mcpConfig: '/p/mcp.json', prompt: 'Tackle' })
    const parsed = parse(argv)
    expect(parsed.dirs).toEqual(['/b', '/c/godot/.claude/worktrees/w'])
    expect(parsed.prompt).toBe('Tackle')
    expect(resumeCommand({ claude: 'claude', sessionId: 'id', dirs: ['/c/godot'], mcpConfig: '/p/mcp.json' })).toEqual([
      'claude', '--add-dir', '/c/godot', '--mcp-config', '/p/mcp.json', '--resume', 'id',
    ])
    expect(resumeCommand({ claude: 'claude', sessionId: 'id' })).toEqual(['claude', '--resume', 'id'])
  })

  it("gives a resumed session its board's folder, then the code repos still here, ahead of the options", async () => {
    const { resumeAddDirs, resumeCommand } = await import('../src/main/tackle')
    const os = await import('node:os')
    const store = { root: '/b' } as import('../src/main/store').BoardStore
    const here = os.tmpdir()
    const ref = { id: 'id', kind: 'local' as const, started: '', dirs: [here, '/no/such/repo'] }
    const dirs = resumeAddDirs(store, 'game', ref)
    expect(dirs).toEqual([path.join('/b', 'game'), here])
    expect(resumeAddDirs(store, 'game', { ...ref, purpose: 'untangle' })[0]).toBe('/b')
    expect(resumeAddDirs(store, 'game', { ...ref, kind: 'cloud' })).toEqual([])
    const argv = resumeCommand({ claude: 'claude', sessionId: 'id', dirs, mcpConfig: '/p/mcp.json', pluginDir: '/p/mod' })
    const parsed = parse(argv)
    expect(parsed.dirs).toEqual(dirs)
    expect(argv.slice(-2)).toEqual(['--resume', 'id'])
  })
})
