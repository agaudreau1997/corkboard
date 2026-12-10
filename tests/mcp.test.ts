import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseCard } from '@shared/cardfile'
import { McpHost, mcpConfig, mcpPort, mcpToken, MCP_DEV_PORT, MCP_PORT } from '../src/main/mcp'
import { BoardTools, type ToolProject } from '../src/main/mcptools'
import { BoardStore } from '../src/main/store'

let root: string
let other: string
let userData: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'corkboard-mcp-'))
  other = mkdtempSync(path.join(os.tmpdir(), 'corkboard-mcp-other-'))
  userData = mkdtempSync(path.join(os.tmpdir(), 'corkboard-mcp-profile-'))
})
afterEach(() => {
  for (const dir of [root, other, userData]) rmSync(dir, { recursive: true, force: true })
})

/** Two projects: a game (a board G and its child board), and a client project in work mode. */
async function setup() {
  const store = new BoardStore(root)
  await store.init()
  const game = await store.createBoard('', 'Game', 'G')
  const ideas = await store.createBoard(game, 'Ideas', 'ID')
  await store.updateMeta(game, { lists: [...store.board(game).meta.lists, { id: 'old', title: 'Old', archived: true }] })
  await store.createCard(game, { title: 'Turrets', list: 'todo' })
  await store.createCard(game, { title: 'Traps', list: 'todo' })
  await store.createCard(ideas, { title: 'Weather', list: 'todo' })
  const client = new BoardStore(other)
  await client.init()
  await client.saveSettings({ work: true })
  const portal = await client.createBoard('', 'Portal', 'G')
  await client.createCard(portal, { title: 'Login form', list: 'todo' })
  const projects: ToolProject[] = [
    { id: 'game', name: 'Game', store },
    { id: 'client', name: 'Client', store: client },
  ]
  return { store, client, game, ideas, portal, projects, tools: new BoardTools(() => projects) }
}

const fileOf = (store: BoardStore, board: string, id: string) => parseCard(readFileSync(store.cardFile(board, id), 'utf8'))

describe('the board tools', () => {
  it('lists the projects and boards with their keys, lists and flow', async () => {
    const { tools } = await setup()
    const out = await tools.listBoards()
    expect(out.map(p => [p.project, p.work])).toEqual([['game', false], ['client', true]])
    const game = out[0].boards.find(b => b.board === 'game:game')!
    expect(game).toMatchObject({ title: 'Game', cardPrefix: 'G', flow: { doing: 'doing', done: 'done' }, cards: 2 })
    expect(game.lists.map(l => l.id)).toEqual(['todo', 'doing', 'done', 'old'])
    expect(game.lists.at(-1)).toEqual({ id: 'old', title: 'Old', archived: true })
    expect(out[0].boards.map(b => b.board)).toEqual(['game:game', 'game:game/ideas'])
    // Nothing of a code repo: the tools never reach one.
    expect(JSON.stringify(out)).not.toContain('codeRepo')
  })

  it('finds a card by id on any board, and asks for the board when two projects share the key', async () => {
    const { tools, store, game, ideas } = await setup()
    expect(await tools.getCard('ID-1')).toMatchObject({ id: 'ID-1', board: 'game:game/ideas', title: 'Weather', listTitle: 'To do' })
    await expect(tools.getCard('G-1')).rejects.toThrow(/more than one board.*name the board/)
    expect(await tools.getCard('G-1', 'game:game')).toMatchObject({ title: 'Turrets' })
    expect(await tools.getCard('G-1', 'client:portal')).toMatchObject({ title: 'Login form' })
    await expect(tools.getCard('G-9', 'game:game')).rejects.toThrow('No card G-9 on game:game')
    await expect(tools.getCard('ZZ-1')).rejects.toThrow('No card ZZ-1')
    await expect(tools.getCard('G-1', 'nokey')).rejects.toThrow('Not a board key')
    // A card keeps its id when it moves to another board: still found.
    await store.moveCard(game, 'G-2', ideas, 'todo')
    expect(await tools.getCard('G-2')).toMatchObject({ board: 'game:game/ideas', title: 'Traps' })
  })

  it('searches by id and title, by board and list, archived cards apart', async () => {
    const { tools, store, game } = await setup()
    expect((await tools.searchCards({ query: 'tur' })).cards.map(c => c.id)).toEqual(['G-1'])
    expect((await tools.searchCards({ query: 'g-1' })).cards.map(c => c.board)).toEqual(['game:game', 'client:portal'])
    expect((await tools.searchCards({ board: 'game:game', list: 'todo' })).total).toBe(2)
    await store.updateCard(game, 'G-2', { archived: true })
    expect((await tools.searchCards({ board: 'game:game' })).cards.map(c => c.id)).toEqual(['G-1'])
    expect((await tools.searchCards({ board: 'game:game', archived: true })).cards.map(c => c.id)).toEqual(['G-2'])
  })

  it('moves a card by list id or by flow, stamped by the store, and refuses a list that is not there', async () => {
    const { tools, store, game } = await setup()
    const before = Date.now()
    const moved = await tools.moveCard({ id: 'G-1', board: 'game:game', flow: 'doing' })
    expect(moved).toMatchObject({ list: 'doing', listTitle: 'Doing' })
    expect(Date.parse(moved.updated!)).toBeGreaterThanOrEqual(before)
    // The file has it, as the app writes it.
    expect(fileOf(store, game, 'G-1')).toMatchObject({ list: 'doing', updated: moved.updated })
    expect((await tools.moveCard({ id: 'G-1', board: 'game:game', list: 'done' })).list).toBe('done')
    await expect(tools.moveCard({ id: 'G-1', board: 'game:game', list: 'nope' })).rejects.toThrow('has no list nope (its lists: todo, doing, done, old)')
    await expect(tools.moveCard({ id: 'G-1', board: 'game:game' })).rejects.toThrow('Give either list or flow')
    await store.updateMeta(game, { flow: undefined })
    await expect(tools.moveCard({ id: 'G-1', board: 'game:game', flow: 'done' })).rejects.toThrow('no done list')
    expect(fileOf(store, game, 'G-1').list).toBe('done')
  })

  it('updates only the fields given, checks them, and keeps what it does not know', async () => {
    const { tools, store, game } = await setup()
    // A key the app does not know, as a hand edit leaves it: it survives the tool's write.
    store.board(game).cards.find(c => c.id === 'G-1')!.extra = { estimate: 3 }
    const out = await tools.updateCard({
      id: 'G-1',
      board: 'game:game',
      title: '  Turrets   on walls ',
      description: 'Shoot things.\n\n',
      labels: ['combat', 'combat', ' '],
      links: ['ID-1'],
      due: '2026-11-02',
      complete: true,
      jira: 'spdi-4',
    })
    expect(out).toMatchObject({ title: 'Turrets on walls', description: 'Shoot things.', labels: ['combat'], links: ['ID-1'], due: '2026-11-02', complete: true, jira: 'SPDI-4' })
    const saved = fileOf(store, game, 'G-1')
    expect(saved).toMatchObject({ title: 'Turrets on walls', jira: 'SPDI-4', extra: { estimate: 3 } })
    // Cleared again.
    const cleared = await tools.updateCard({ id: 'G-1', board: 'game:game', due: null, jira: '', complete: false })
    expect(cleared.due).toBeUndefined()
    expect(cleared.jira).toBeUndefined()
    expect(cleared.complete).toBeUndefined()
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', title: ' ' })).rejects.toThrow('needs a title')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', due: 'next week' })).rejects.toThrow('Not a date')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', jira: 'not a key' })).rejects.toThrow('Not a Jira key')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', repos: ['engine'] })).rejects.toThrow('has no code repo engine')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', links: ['XX-9'] })).rejects.toThrow('No card XX-9')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', links: ['G-1'] })).rejects.toThrow('cannot link to itself')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game' })).rejects.toThrow('Nothing to change')
  })

  it("sets the code repos a card touches: the board's, each once; none is all of them", async () => {
    const { tools, store, game } = await setup()
    await store.updateMeta(game, { repos: [{ name: 'game' }, { name: 'engine' }] })
    const out = await tools.updateCard({ id: 'G-1', board: 'game:game', repos: ['engine', ' engine '] })
    expect(out.repos).toEqual(['engine'])
    expect(fileOf(store, game, 'G-1').repos).toEqual(['engine'])
    expect((await tools.getCard('G-1', 'game:game')).repos).toEqual(['engine'])
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', repos: ['docs'] })).rejects.toThrow('(its repos: game, engine)')
    expect((await tools.updateCard({ id: 'G-1', board: 'game:game', repos: [] })).repos).toBeUndefined()
    expect(fileOf(store, game, 'G-1').repos).toBeUndefined()
  })

  it('creates a card in a list, its flow or the first list, and refuses a bad one before writing', async () => {
    const { tools, store, game } = await setup()
    const made = await tools.createCard({ board: 'game:game', title: 'Mines', description: 'Boom', labels: ['combat'], links: ['G-1'], jira: 'spdi-8' })
    expect(made).toMatchObject({ id: 'G-3', list: 'todo', description: 'Boom', labels: ['combat'], links: ['G-1'], jira: 'SPDI-8' })
    expect(fileOf(store, game, 'G-3')).toMatchObject({ title: 'Mines', jira: 'SPDI-8' })
    expect((await tools.createCard({ board: 'game:game', title: 'Now', flow: 'doing' })).list).toBe('doing')
    await expect(tools.createCard({ board: 'game:game', title: 'Bad', list: 'nope' })).rejects.toThrow('has no list nope')
    await expect(tools.createCard({ board: 'game:game', title: 'Bad', due: 'soon' })).rejects.toThrow('Not a date')
    await expect(tools.createCard({ board: 'game:game', title: '' })).rejects.toThrow('needs a title')
    expect(store.board(game).cards.map(c => c.id).sort()).toEqual(['G-1', 'G-2', 'G-3', 'G-4'])
  })

  it('archives (never deletes) and brings a card back, and links and unlinks cards', async () => {
    const { tools, store, game } = await setup()
    expect((await tools.archiveCard({ id: 'G-2', board: 'game:game' })).archived).toBe(true)
    expect(fileOf(store, game, 'G-2').archived).toBe(true)
    expect((await tools.archiveCard({ id: 'G-2', board: 'game:game', archived: false })).archived).toBeUndefined()
    expect((await tools.linkCards({ id: 'G-1', to: 'G-2', board: 'game:game' })).links).toEqual(['G-2'])
    expect((await tools.linkCards({ id: 'G-1', to: 'G-2', board: 'game:game' })).links).toEqual(['G-2'])
    expect(fileOf(store, game, 'G-1').links).toEqual(['G-2'])
    expect((await tools.linkCards({ id: 'G-1', to: 'G-2', board: 'game:game', unlink: true })).links).toEqual([])
    await expect(tools.linkCards({ id: 'G-1', to: 'NO-1', board: 'game:game' })).rejects.toThrow('No card NO-1')
  })

  it('shows a card in the window, and says so when there is no window to show it in', async () => {
    const { projects, game } = await setup()
    const shown: [string, string][] = []
    const withWindow = new BoardTools(() => projects, (board, id) => shown.push([board, id]))
    const card = await withWindow.showCard('G-1', 'game:game')
    expect(shown).toEqual([['game:game', 'G-1']])
    expect(card).toMatchObject({ id: 'G-1', board: 'game:game' })
    // It only shows: the card is as it was.
    expect(fileOf(projects[0].store, game, 'G-1').list).toBe('todo')
    const noWindow = new BoardTools(() => projects)
    await expect(noWindow.showCard('G-1', 'game:game')).rejects.toThrow('no window open')
    await expect(withWindow.showCard('G-404', 'game:game')).rejects.toThrow('No card')
  })

  it("puts a session's status on its tab, and refuses a session no tab runs", async () => {
    const { projects } = await setup()
    const reports: [string, string][] = []
    const sessions = {
      report: (session: string, status: string) => {
        if (session !== 'abc') return false
        reports.push([session, status])
        return true
      },
      tab: () => undefined,
      retitle: () => {},
    }
    const tools = new BoardTools(() => projects, undefined, sessions)
    expect(await tools.reportStatus('abc', 'permission')).toEqual({ session: 'abc', status: 'permission' })
    expect(reports).toEqual([['abc', 'permission']])
    await expect(tools.reportStatus('xyz', 'working')).rejects.toThrow('runs the session xyz')
    await expect(new BoardTools(() => projects).reportStatus('abc', 'working')).rejects.toThrow('runs the session abc')
  })

  describe("a session's cards", () => {
    /** G-1 and G-2 held by session s1 (its tab titled after them), G-3 a card of the board it does not hold. */
    async function held() {
      const all = await setup()
      const { store, game } = all
      await store.createCard(game, { title: 'Doors', list: 'todo' })
      const ref = { id: 's1', kind: 'local' as const, started: '2026-12-01T10:00:00.000Z', cwd: '/code', cards: ['G-1', 'G-2'], name: 'Game (2 cards)' }
      for (const id of ['G-1', 'G-2']) await store.updateCard(game, id, { sessions: [ref], list: 'doing' })
      const tabs: Record<string, { cardIds: string[]; title: string }> = {}
      const sessions = {
        report: () => true,
        tab: () => undefined,
        retitle: (session: string, cardIds: string[], title: string) => {
          tabs[session] = { cardIds, title }
        },
      }
      return { ...all, tabs, tools: new BoardTools(() => all.projects, undefined, sessions) }
    }
    const entry = (store: BoardStore, board: string, id: string) => fileOf(store, board, id).sessions.find(s => s.id === 's1')

    it('names the cards a session holds and their board', async () => {
      const { tools } = await held()
      expect(await tools.sessionCards('s1')).toEqual({ session: 's1', board: 'game:game', cards: ['G-1', 'G-2'] })
    })

    it('adopts a card: an entry on it, its id on the others, the doing list, stamped, and the tab told', async () => {
      const { tools, store, game, tabs } = await held()
      const before = Date.now()
      expect(await tools.adoptCard({ session: 's1', id: 'G-3' })).toEqual({ session: 's1', board: 'game:game', cards: ['G-1', 'G-2', 'G-3'] })
      const adopted = fileOf(store, game, 'G-3')
      expect(adopted.list).toBe('doing')
      expect(Date.parse(adopted.updated!)).toBeGreaterThanOrEqual(before - 1000)
      expect(entry(store, game, 'G-3')).toMatchObject({ kind: 'local', cwd: '/code', name: 'Game (2 cards)', cards: ['G-1', 'G-2', 'G-3'] })
      for (const id of ['G-1', 'G-2']) expect(entry(store, game, id)?.cards).toEqual(['G-1', 'G-2', 'G-3'])
      expect(tabs.s1).toEqual({ cardIds: ['G-1', 'G-2', 'G-3'], title: 'G-1 G-2 G-3' })
      // Adopting it again changes nothing.
      expect((await tools.adoptCard({ session: 's1', id: 'G-3' })).cards).toEqual(['G-1', 'G-2', 'G-3'])
      expect(fileOf(store, game, 'G-3').sessions).toHaveLength(1)
    })

    it("refuses to adopt a card of an archived board, and leaves the session's own cards alone", async () => {
      const { tools, store, game } = await held()
      await store.archiveBoard(game, true)
      await expect(tools.adoptCard({ session: 's1', id: 'G-3' })).rejects.toThrow(/archived/)
      expect(fileOf(store, game, 'G-3').sessions).toEqual([])
      expect(await tools.sessionCards('s1')).toEqual({ session: 's1', board: 'game:game', cards: ['G-1', 'G-2'] })
    })

    it('releases a card: its entry comes off, the others stop naming it, and it stays in its list', async () => {
      const { tools, store, game, tabs } = await held()
      expect((await tools.releaseCard({ session: 's1', id: 'G-2' })).cards).toEqual(['G-1'])
      expect(fileOf(store, game, 'G-2').sessions).toEqual([])
      expect(fileOf(store, game, 'G-2').list).toBe('doing')
      expect(entry(store, game, 'G-1')?.cards).toEqual(['G-1'])
      expect(tabs.s1).toEqual({ cardIds: ['G-1'], title: 'G-1 Turrets' })
      await expect(tools.releaseCard({ session: 's1', id: 'G-3' })).rejects.toThrow('does not hold G-3')
    })

    it('refuses a session it does not know, and a card of another board', async () => {
      const { tools, ideas } = await held()
      await expect(tools.sessionCards('nope')).rejects.toThrow('knows no session nope')
      await expect(tools.adoptCard({ session: 'nope', id: 'G-3' })).rejects.toThrow('knows no session nope')
      await expect(tools.releaseCard({ session: 'nope', id: 'G-1' })).rejects.toThrow('knows no session nope')
      await expect(tools.adoptCard({ session: 's1', id: 'ID-1', board: `game:${ideas}` })).rejects.toThrow('a session holds cards of one board')
    })

    it('still knows a session that let go of every card, by its tab', async () => {
      const { projects, store, game } = await held()
      const tab = { id: 't1', title: 'G-1 Turrets', cwd: '/code', kind: 'local' as const, cardIds: [] as string[], boardKey: 'game:game', sessionId: 's1' }
      const tools = new BoardTools(() => projects, undefined, { report: () => true, tab: id => (id === 's1' ? tab : undefined), retitle: () => {} })
      await tools.releaseCard({ session: 's1', id: 'G-1' })
      await tools.releaseCard({ session: 's1', id: 'G-2' })
      expect(await tools.sessionCards('s1')).toEqual({ session: 's1', board: 'game:game', cards: [] })
      expect((await tools.adoptCard({ session: 's1', id: 'G-3' })).cards).toEqual(['G-3'])
      expect(entry(store, game, 'G-3')).toMatchObject({ kind: 'local', cwd: '/code', cards: ['G-3'] })
    })
  })

  it('marks an archived board, searches it only on request, and refuses new or moved cards on it', async () => {
    const { tools, store, ideas } = await setup()
    await store.archiveBoard(ideas, true)
    const boards = (await tools.listBoards())[0].boards
    expect(boards.find(b => b.board === 'game:game/ideas')).toMatchObject({ archived: true })
    expect(boards.find(b => b.board === 'game:game')!).not.toHaveProperty('archived')
    // Over every board its cards count as archived; named, it is searched as it is.
    expect((await tools.searchCards({ query: 'weather' })).cards).toEqual([])
    expect((await tools.searchCards({ query: 'weather', archived: true })).cards.map(c => c.id)).toEqual(['ID-1'])
    expect((await tools.searchCards({ query: 'weather', board: 'game:game/ideas' })).cards.map(c => c.id)).toEqual(['ID-1'])
    // Its cards still read, and links to them still resolve.
    expect(await tools.getCard('ID-1')).toMatchObject({ title: 'Weather' })
    await tools.linkCards({ id: 'G-1', to: 'ID-1', board: 'game:game' })
    await expect(tools.createCard({ board: 'game:game/ideas', title: 'Fog' })).rejects.toThrow(/archived/)
    await expect(tools.moveCard({ id: 'ID-1', flow: 'doing' })).rejects.toThrow(/archived/)
    expect(store.board(ideas).cards.map(c => c.id)).toEqual(['ID-1'])
    await store.archiveBoard(ideas, false)
    expect((await tools.moveCard({ id: 'ID-1', flow: 'doing' })).list).toBe('doing')
  })

  it('orders cards with after: same board only, never itself, never in a loop', async () => {
    const { tools, store, game } = await setup()
    expect((await tools.getCard('G-2', 'game:game')).after).toBeUndefined()
    expect((await tools.updateCard({ id: 'G-2', board: 'game:game', after: ['G-1', ' G-1 '] })).after).toEqual(['G-1'])
    expect(fileOf(store, game, 'G-2').after).toEqual(['G-1'])
    const made = await tools.createCard({ board: 'game:game', title: 'Mines', after: ['G-2'] })
    expect(made).toMatchObject({ id: 'G-3', after: ['G-2'] })
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', after: ['G-3'] })).rejects.toThrow('That order loops: G-1 → G-3 → G-2 → G-1')
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', after: ['G-1'] })).rejects.toThrow('cannot come after itself')
    // The child board's card is in the project, but a tackle covers one board.
    await expect(tools.updateCard({ id: 'G-1', board: 'game:game', after: ['ID-1'] })).rejects.toThrow('only come after cards of its own board')
    await expect(tools.createCard({ board: 'game:game', title: 'Bad', after: ['ID-1'] })).rejects.toThrow('own board')
    expect(fileOf(store, game, 'G-1').after).toEqual([])
    expect((await tools.updateCard({ id: 'G-2', board: 'game:game', after: [] })).after).toBeUndefined()
  })
})

describe('the MCP server', () => {
  it('picks the build default port, or CORKBOARD_MCP_PORT', () => {
    expect(mcpPort(true, {})).toBe(MCP_PORT)
    expect(mcpPort(false, {})).toBe(MCP_DEV_PORT)
    expect(MCP_PORT).not.toBe(MCP_DEV_PORT)
    expect(mcpPort(true, { CORKBOARD_MCP_PORT: '5123' })).toBe(5123)
    expect(mcpPort(false, { CORKBOARD_MCP_PORT: 'x' })).toBe(MCP_DEV_PORT)
  })

  it('makes its token once and keeps it, readable by the user only', async () => {
    const token = await mcpToken(userData)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(await mcpToken(userData)).toBe(token)
    if (process.platform !== 'win32') expect(statSync(path.join(userData, 'mcp-token')).mode & 0o077).toBe(0)
  })

  it('serves the tools over HTTP to a client with the token', async () => {
    const { projects, store, game } = await setup()
    const host = new McpHost(() => projects, 'secret')
    await host.start(0)
    try {
      const file = await host.writeConfig(userData)
      const config = JSON.parse(readFileSync(file, 'utf8'))
      expect(config).toEqual(mcpConfig(host.url, 'secret'))
      expect(config.mcpServers.corkboard).toEqual({ type: 'http', url: host.url, headers: { Authorization: 'Bearer secret' } })
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0)

      const client = new Client({ name: 'test', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(new URL(host.url), { requestInit: { headers: { Authorization: 'Bearer secret' } } }))
      const names = (await client.listTools()).tools.map(t => t.name).sort()
      expect(names).toEqual([
        'adopt_card',
        'archive_card',
        'create_card',
        'get_card',
        'link_cards',
        'list_boards',
        'move_card',
        'release_card',
        'report_status',
        'search_cards',
        'session_cards',
        'show_card',
        'update_card',
      ])
      const moved = await client.callTool({ name: 'move_card', arguments: { id: 'G-1', board: 'game:game', flow: 'done' } })
      expect(JSON.parse((moved.content as { text: string }[])[0].text)).toMatchObject({ id: 'G-1', list: 'done' })
      expect(fileOf(store, game, 'G-1').list).toBe('done')
      const refused = await client.callTool({ name: 'move_card', arguments: { id: 'G-1', board: 'game:game', list: 'nope' } })
      expect(refused.isError).toBe(true)
      expect((refused.content as { text: string }[])[0].text).toContain('has no list nope')
      await client.close()
    } finally {
      await host.stop()
    }
  })

  it('turns away a wrong token, a foreign host or origin, and other paths', async () => {
    const { projects } = await setup()
    const host = new McpHost(() => projects, 'secret')
    const port = await host.start(0)
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const post = (headers: Record<string, string>, urlPath = '/mcp') =>
      request(port, urlPath, { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body)
    try {
      expect((await post({})).status).toBe(401)
      expect((await post({ Authorization: 'Bearer wrong' })).status).toBe(401)
      expect((await post({ Authorization: 'Bearer secret' }, '/other')).status).toBe(404)
      // DNS rebinding: a page's own name for 127.0.0.1, and a page's origin.
      expect((await post({ Authorization: 'Bearer secret', Host: `evil.example:${port}` })).status).toBe(403)
      expect((await post({ Authorization: 'Bearer secret', Origin: 'http://evil.example' })).status).toBe(403)
      const ok = await post({ Authorization: 'Bearer secret', Origin: `http://localhost:${port}` })
      expect(ok.status).toBe(200)
      expect(ok.text).toContain('list_boards')
    } finally {
      await host.stop()
    }
  })

  it('takes a free port when its own is taken', async () => {
    const { projects } = await setup()
    const squatter = http.createServer()
    await new Promise<void>(r => squatter.listen(0, '127.0.0.1', () => r()))
    const taken = (squatter.address() as { port: number }).port
    const host = new McpHost(() => projects, 'secret')
    try {
      const port = await host.start(taken)
      expect(port).not.toBe(taken)
      expect(host.url).toBe(`http://127.0.0.1:${port}/mcp`)
    } finally {
      await host.stop()
      squatter.close()
    }
  })
})

/** A raw request, so the Host header can be anything (fetch won't let a test set it). */
function request(port: number, urlPath: string, headers: Record<string, string>, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers }, res => {
      let text = ''
      res.on('data', d => (text += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
