// What the app's MCP server lets a Claude session do to the boards: read them, and change cards
// through the store, as the window does. A session editing a card file by hand has to keep the
// format, name a list that exists and stamp `updated:` from a clock it has to look up; through
// these the change is checked here and stamped by the store, and the auto-commit and the sync
// take it from there like any change made in the window.
//
// Nothing here deletes a card (cards are archived), commits or syncs (the app does), or touches a
// code repo: a work project's sessions get the same tools, and they never reach its shared repo.
//
// A few tools are about the calling session itself: its status for its tab, and the cards it
// holds. The server is stateless and cannot tell who calls, so these take the session's id, and
// the app knows a session by the cards whose `sessions:` record it and by the tab that runs it.
// A session's cards live in those records (`cards:` on each entry), which is what a session that
// adopts or lets go of a card changes; its tab's card ids and title follow.

import { between, isDivider, sortCards } from '@shared/cardfile'
import { sessionName } from '@shared/prompts'
import { findCycle } from '@shared/tackleorder'
import type { BoardMeta, Card, CardPatch, LoadedBoard, PtyInfo, SessionRef } from '@shared/types'
import { boardKey, splitKey } from './projects'
import type { BoardStore } from './store'
import type { ReportedStatus } from './termstatus'

/** One open project, as the tools see it. */
export type ToolProject = { id: string; name: string; store: BoardStore }

/** The open projects, read on every call (one may open or close while the app runs). */
export type ToolProjects = () => Promise<ToolProject[]> | ToolProject[]

/**
 * Brings a card up in the window: its board in front and its drawer open. Absent when there is no
 * window to show it in, which is what `show_card` then says.
 */
export type ShowCard = (board: string, id: string) => void

/**
 * The Claude sessions running in the app's terminals, by the id each was started or resumed with:
 * what the companion mod's calls about its own session reach. Absent where there are none (tests
 * of the board tools alone).
 */
export type ToolSessions = {
  /** Puts a status the session reported on the tab that runs it; false when no tab does. */
  report(sessionId: string, status: ReportedStatus): boolean
  /** The tab that runs a session, when one does. */
  tab(sessionId: string): PtyInfo | undefined
  /** The session's cards changed: its tab's card ids and title follow. */
  retitle(sessionId: string, cardIds: string[], title: string): void
}

/** The cards a session holds, as the session tools answer them. */
export type SessionCards = { session: string; board: string; cards: string[] }

/** A session as the app knows it: its board, its cards, and an entry to record it on a card with. */
type SessionAt = {
  id: string
  board: { project: ToolProject; rel: string; board: LoadedBoard }
  cards: string[]
  /** The cards whose `sessions:` record it. */
  recorded: Found[]
  /** What a new entry copies: an existing one, or one made from the tab. */
  ref: SessionRef
}

/** A request the tools refuse: its message goes back to the session as the tool's error. */
export class ToolError extends Error {}

/** A card as the tools answer it: what a session needs to see, its board's key and list title included. */
export type CardView = {
  id: string
  board: string
  title: string
  list: string | null
  listTitle?: string
  description: string
  labels: string[]
  links: string[]
  after?: string[]
  due?: string
  complete?: boolean
  archived?: boolean
  jira?: string
  repos?: string[]
  created?: string
  updated?: string
}

type Found = { project: ToolProject; rel: string; board: LoadedBoard; card: Card }

const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/
const SEARCH_LIMIT = 50

export class BoardTools {
  constructor(
    private projects: ToolProjects,
    private show?: ShowCard,
    private sessions?: ToolSessions,
  ) {}

  /** Every project and board, with what a session needs to name them: keys, lists and flow. */
  async listBoards() {
    return (await this.projects()).map(p => ({
      project: p.id,
      name: p.name,
      work: !!p.store.settings.work,
      boards: p.store
        .allBoards()
        .sort((a, b) => a.path.localeCompare(b.path))
        .map(b => ({
          board: boardKey(p.id, b.path),
          title: b.meta.title,
          cardPrefix: b.meta.key,
          ...(p.store.isArchived(b.path) ? { archived: true } : {}),
          lists: b.meta.lists.map(l => ({ id: l.id, title: l.title, ...(l.archived ? { archived: true } : {}) })),
          ...(b.meta.flow ? { flow: b.meta.flow } : {}),
          cards: b.cards.filter(c => !c.archived && !isDivider(c)).length,
        })),
    }))
  }

  async getCard(id: string, board?: string): Promise<CardView> {
    const found = await this.find(id, board)
    return view(found)
  }

  /**
   * Brings a card up in the window, for a session that wants to show it to the person at the
   * keyboard (the companion mod's pane does). It changes nothing about the card.
   */
  async showCard(id: string, board?: string): Promise<CardView> {
    const found = await this.find(id, board)
    if (!this.show) throw new ToolError('This Corkboard has no window open to show the card in.')
    this.show(key(found), found.card.id)
    return view(found)
  }

  /**
   * The companion mod's report of what its session is doing, for the session's tab. A session the
   * app does not run in a terminal of its own is refused, so the mod knows nobody heard it.
   */
  async reportStatus(session: string, status: ReportedStatus): Promise<{ session: string; status: ReportedStatus }> {
    if (!this.sessions?.report(session, status)) throw new ToolError(`No terminal of Corkboard's runs the session ${session}.`)
    return { session, status }
  }

  /** The cards a session holds now, and the board they are on: the companion mod reads them after each turn. */
  async sessionCards(session: string): Promise<SessionCards> {
    return answer(await this.session(session))
  }

  /**
   * A card joins a session: an entry of the session's on the card, and its id in the `cards:` of
   * the session's entries on its other cards. A tackle's session takes it to the doing list, as the
   * tackle did its first cards. Only a card of the session's own board: its environment names one.
   */
  async adoptCard(opts: { session: string; id: string; board?: string }): Promise<SessionCards> {
    const at = await this.session(opts.session)
    const found = await this.find(opts.id, opts.board ?? key(at.board))
    if (key(found) !== key(at.board)) {
      throw new ToolError(`${found.card.id} is on ${key(found)}, and the session's cards are on ${key(at.board)}: a session holds cards of one board.`)
    }
    if (isDivider(found.card) || found.card.archived) throw new ToolError(`${found.card.id} is a divider or archived: there is no work on it to take.`)
    refuseArchived(found, 'take its cards into a session')
    if (at.cards.includes(found.card.id)) return answer(at)
    const cards = [...at.cards, found.card.id]
    await this.recordCards(at, cards)
    const patch: CardPatch = { sessions: [...found.card.sessions.filter(s => s.id !== at.id), { ...at.ref, cards }] }
    const doing = at.ref.purpose ? undefined : found.board.meta.flow?.doing
    if (doing && found.card.list !== doing && found.board.meta.lists.some(l => l.id === doing)) {
      const inList = sortCards(found.board.cards.filter(c => c.list === doing && !c.archived))
      patch.list = doing
      patch.pos = between(inList.at(-1)?.pos, undefined)
    }
    await this.patch(found, patch)
    return this.retitle({ ...at, cards })
  }

  /**
   * A card leaves a session, the reverse of an adopt: the session's entry comes off the card, and
   * its id out of the `cards:` of the entries on the others. The card stays in its list.
   */
  async releaseCard(opts: { session: string; id: string; board?: string }): Promise<SessionCards> {
    const at = await this.session(opts.session)
    const found = await this.find(opts.id, opts.board ?? key(at.board))
    if (key(found) !== key(at.board) || !at.cards.includes(found.card.id)) {
      throw new ToolError(`The session ${at.id} does not hold ${found.card.id}: it holds ${at.cards.join(', ') || 'no cards'}.`)
    }
    const cards = at.cards.filter(id => id !== found.card.id)
    const fresh = latest(found)
    await this.patch({ ...found, card: fresh }, { sessions: fresh.sessions.filter(s => s.id !== at.id) })
    await this.recordCards({ ...at, recorded: at.recorded.filter(f => f.card.id !== found.card.id) }, cards)
    return this.retitle({ ...at, cards })
  }

  /**
   * Cards whose id or title has the query in it, on one board or all, optionally in one list. Over
   * every board, an archived board's cards count as archived: they come only with `archived`. A
   * board named is searched as it is, archived or not.
   */
  async searchCards(opts: { query?: string; board?: string; list?: string; archived?: boolean }) {
    const query = opts.query?.trim().toLowerCase() ?? ''
    const boards = opts.board ? [await this.board(opts.board)] : await this.allBoards()
    const out: Omit<CardView, 'description'>[] = []
    let total = 0
    for (const b of boards) {
      const retired = !opts.board && b.project.store.isArchived(b.rel)
      for (const card of sortCards(b.board.cards)) {
        if (isDivider(card) || (!!card.archived || retired) !== !!opts.archived) continue
        if (opts.list !== undefined && card.list !== opts.list) continue
        if (query && !card.id.toLowerCase().includes(query) && !card.title.toLowerCase().includes(query)) continue
        total++
        if (out.length >= SEARCH_LIMIT) continue
        const { description: _, ...rest } = view({ ...b, card })
        out.push(rest)
      }
    }
    return { cards: out, total, ...(total > out.length ? { note: `Only the first ${SEARCH_LIMIT}: narrow the search.` } : {}) }
  }

  /** Moves a card to a list of its board, by id or by the board's flow (`doing`, `done`). */
  async moveCard(opts: { id: string; board?: string; list?: string; flow?: 'doing' | 'done' }): Promise<CardView> {
    const found = await this.find(opts.id, opts.board)
    if ((opts.list === undefined) === (opts.flow === undefined)) throw new ToolError('Give either list or flow.')
    refuseArchived(found, 'move cards on it')
    const meta = found.board.meta
    let list = opts.list
    if (opts.flow) {
      list = meta.flow?.[opts.flow]
      if (!list) throw new ToolError(`The board ${key(found)} has no ${opts.flow} list in its flow.`)
    }
    checkList(meta, list!, key(found))
    if (found.card.list === list) return view(found)
    const inList = sortCards(found.board.cards.filter(c => c.list === list && !c.archived))
    return this.patch(found, { list: list!, pos: between(inList.at(-1)?.pos, undefined) })
  }

  async updateCard(opts: {
    id: string
    board?: string
    title?: string
    description?: string
    labels?: string[]
    links?: string[]
    after?: string[]
    due?: string | null
    complete?: boolean
    jira?: string | null
    repos?: string[]
  }): Promise<CardView> {
    const found = await this.find(opts.id, opts.board)
    const patch: CardPatch = {}
    if (opts.title !== undefined) patch.title = cleanTitle(opts.title)
    if (opts.description !== undefined) patch.body = opts.description.replace(/\s+$/, '')
    if (opts.labels !== undefined) patch.labels = cleanLabels(opts.labels)
    if (opts.links !== undefined) patch.links = this.cleanLinks(found, opts.links)
    if (opts.after !== undefined) patch.after = cleanAfter(found, opts.after)
    if (opts.due !== undefined) patch.due = cleanDue(opts.due)
    if (opts.complete !== undefined) patch.complete = opts.complete || undefined
    if (opts.jira !== undefined) patch.jira = cleanJira(opts.jira)
    if (opts.repos !== undefined) patch.repos = cleanRepos(found.board, opts.repos)
    if (!Object.keys(patch).length) throw new ToolError('Nothing to change: give at least one field.')
    return this.patch(found, patch)
  }

  /** A new card on a board: in the list given, its flow's list, or the board's first list. */
  async createCard(opts: {
    board: string
    title: string
    list?: string
    flow?: 'doing' | 'done'
    description?: string
    labels?: string[]
    links?: string[]
    after?: string[]
    due?: string
    jira?: string
  }): Promise<CardView> {
    const b = await this.board(opts.board)
    if (opts.list !== undefined && opts.flow !== undefined) throw new ToolError('Give list or flow, not both.')
    refuseArchived(b, 'add cards to it')
    const meta = b.board.meta
    let list = opts.list
    if (opts.flow) {
      list = meta.flow?.[opts.flow]
      if (!list) throw new ToolError(`The board ${opts.board} has no ${opts.flow} list in its flow.`)
    }
    list ??= meta.lists.find(l => !l.archived)?.id
    if (!list) throw new ToolError(`The board ${opts.board} has no list to put a card in.`)
    checkList(meta, list, opts.board)
    const title = cleanTitle(opts.title)
    const links = opts.links ? this.cleanLinks({ ...b, card: undefined }, opts.links) : []
    // Checked before anything is written, so a refused card leaves nothing behind.
    const rest: CardPatch = {}
    if (opts.labels?.length) rest.labels = cleanLabels(opts.labels)
    if (opts.after?.length) rest.after = cleanAfter({ ...b, card: undefined }, opts.after)
    if (opts.due) rest.due = cleanDue(opts.due)
    if (opts.jira) rest.jira = cleanJira(opts.jira)
    const created = await b.project.store.createCard(b.rel, {
      title,
      list,
      body: opts.description?.replace(/\s+$/, '') ?? '',
      links,
    })
    const found = { ...b, card: created }
    return Object.keys(rest).length ? this.patch(found, rest) : view(found)
  }

  /** Archives a card (or brings it back): the board's way of taking a card away. */
  async archiveCard(opts: { id: string; board?: string; archived?: boolean }): Promise<CardView> {
    const found = await this.find(opts.id, opts.board)
    const archived = opts.archived ?? true
    if (!!found.card.archived === archived) return view(found)
    return this.patch(found, { archived: archived || undefined })
  }

  /** Links one card to another (the link is the first card's, as the map draws it), or unlinks them. */
  async linkCards(opts: { id: string; to: string; board?: string; unlink?: boolean }): Promise<CardView> {
    const found = await this.find(opts.id, opts.board)
    const links = found.card.links
    if (opts.unlink) {
      if (!links.includes(opts.to)) return view(found)
      return this.patch(found, { links: links.filter(l => l !== opts.to) })
    }
    const [to] = this.cleanLinks(found, [opts.to])
    if (links.includes(to)) return view(found)
    return this.patch(found, { links: [...links, to] })
  }

  // ---- finding -------------------------------------------------------------------------------

  /**
   * A session the app knows: recorded on cards (any project's), or run by one of its tabs. Its
   * board is its records' (or its tab's), its cards the `cards:` its records name.
   */
  private async session(id: string): Promise<SessionAt> {
    const wanted = id.trim()
    const recorded: Found[] = []
    for (const b of await this.allBoards()) {
      for (const card of b.board.cards) if (card.sessions.some(s => s.id === wanted)) recorded.push({ ...b, card })
    }
    const tab = wanted ? this.sessions?.tab(wanted) : undefined
    if (!wanted || (!recorded.length && !tab?.boardKey)) {
      throw new ToolError(`Corkboard knows no session ${wanted}: give the id it started this session with (CORKBOARD_SESSION).`)
    }
    if (recorded.length) {
      const ref = recorded[0].card.sessions.find(s => s.id === wanted)!
      const cards = ref.cards ?? recorded.map(f => f.card.id)
      return { id: wanted, board: recorded[0], cards, recorded, ref }
    }
    // Every card let go of: the tab is what is left of it.
    const ref: SessionRef = {
      id: wanted,
      kind: tab!.kind === 'local-worktree' ? 'local-worktree' : 'local',
      started: new Date().toISOString(),
      cwd: tab!.worktree ?? tab!.cwd,
      name: tab!.title,
    }
    return { id: wanted, board: await this.board(tab!.boardKey!), cards: tab!.cardIds ?? [], recorded, ref }
  }

  /** Writes a session's cards into its entries on the cards that record it. */
  private async recordCards(at: SessionAt, cards: string[]): Promise<void> {
    for (const found of at.recorded) {
      const card = latest(found)
      const sessions = card.sessions.map(s => (s.id === at.id ? { ...s, cards } : s))
      await this.patch({ ...found, card }, { sessions })
    }
  }

  /** The tab follows a session's new cards: their ids, and a title made from them as a tackle's is. */
  private retitle(at: SessionAt): SessionCards {
    const board = at.board.project.store.board(at.board.rel)
    const cards = at.cards.map(id => board.cards.find(c => c.id === id)).filter((c): c is Card => !!c)
    if (cards.length) this.sessions?.retitle(at.id, at.cards, sessionName(cards, undefined, at.ref.purpose))
    else this.sessions?.retitle(at.id, [], at.ref.name ?? 'session')
    return answer(at)
  }

  private async allBoards(): Promise<{ project: ToolProject; rel: string; board: LoadedBoard }[]> {
    return (await this.projects()).flatMap(project => project.store.allBoards().map(board => ({ project, rel: board.path, board })))
  }

  private async board(key: string): Promise<{ project: ToolProject; rel: string; board: LoadedBoard }> {
    let projectId: string
    let rel: string
    try {
      ;({ projectId, rel } = splitKey(key))
    } catch {
      throw new ToolError(`Not a board key: ${key}. list_boards gives them (<project>:<path>).`)
    }
    const project = (await this.projects()).find(p => p.id === projectId)
    if (!project) throw new ToolError(`No project ${projectId} is open.`)
    const board = project.store.allBoards().find(b => b.path === rel)
    if (!board) throw new ToolError(`No board ${key}.`)
    return { project, rel, board }
  }

  /**
   * A card by id. Ids are unique per board key, and a card keeps its id when it moves to another
   * board: the boards whose key the id starts with are looked at first, then every board. The same
   * key in two projects needs the board named.
   */
  private async find(id: string, board?: string): Promise<Found> {
    const wanted = id.trim()
    if (board) {
      const b = await this.board(board)
      const card = b.board.cards.find(c => c.id === wanted)
      if (!card) throw new ToolError(`No card ${wanted} on ${board}.`)
      return { ...b, card }
    }
    const prefix = wanted.slice(0, wanted.lastIndexOf('-'))
    const all = await this.allBoards()
    const byKey = all.filter(b => b.board.meta.key === prefix)
    for (const boards of [byKey, all]) {
      const hits = boards.flatMap(b => {
        const card = b.board.cards.find(c => c.id === wanted)
        return card ? [{ ...b, card }] : []
      })
      if (hits.length === 1) return hits[0]
      if (hits.length > 1) {
        throw new ToolError(`${wanted} is on more than one board (${hits.map(key).join(', ')}): name the board.`)
      }
    }
    throw new ToolError(`No card ${wanted}.`)
  }

  /** Link targets: cards of the same project, never the card itself; unknown ids are refused. */
  private cleanLinks(at: { project: ToolProject; card?: Card }, ids: string[]): string[] {
    const out: string[] = []
    for (const raw of ids) {
      const id = raw.trim()
      if (!id || out.includes(id)) continue
      if (at.card && id === at.card.id) throw new ToolError('A card cannot link to itself.')
      if (!at.project.store.findCard(id)) throw new ToolError(`No card ${id} in the project ${at.project.id} to link to.`)
      out.push(id)
    }
    return out
  }

  private async patch(found: Found, patch: CardPatch): Promise<CardView> {
    const card = await found.project.store.updateCard(found.rel, found.card.id, patch)
    return view({ ...found, board: found.project.store.board(found.rel), card })
  }
}

/** A card as its board holds it now: an earlier write of the same call may have changed it. */
function latest(found: Found): Card {
  return found.project.store.board(found.rel).cards.find(c => c.id === found.card.id) ?? found.card
}

function answer(at: SessionAt): SessionCards {
  return { session: at.id, board: key(at.board), cards: at.cards }
}

function key(found: { project: ToolProject; rel: string }): string {
  return boardKey(found.project.id, found.rel)
}

function view(found: Found): CardView {
  const { card, board } = found
  const list = board.meta.lists.find(l => l.id === card.list)
  return {
    id: card.id,
    board: key(found),
    title: card.title,
    list: card.list,
    ...(list ? { listTitle: list.title } : {}),
    description: card.body,
    labels: card.labels,
    links: card.links,
    ...(card.after.length ? { after: card.after } : {}),
    ...(card.due ? { due: card.due } : {}),
    ...(card.complete ? { complete: true } : {}),
    ...(card.archived ? { archived: true } : {}),
    ...(card.jira ? { jira: card.jira } : {}),
    ...(card.repos?.length ? { repos: card.repos } : {}),
    ...(card.created ? { created: card.created } : {}),
    ...(card.updated ? { updated: card.updated } : {}),
  }
}

/** The code repos a card touches: names of its board's repos, each once; none means all of them. */
function cleanRepos(board: LoadedBoard, names: string[]): string[] | undefined {
  const known = board.repos?.map(r => r.name) ?? []
  const out: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name || out.includes(name)) continue
    if (!known.includes(name)) {
      throw new ToolError(`The board ${board.meta.title} has no code repo ${name}${known.length ? ` (its repos: ${known.join(', ')})` : ''}.`)
    }
    out.push(name)
  }
  return out.length ? out : undefined
}

function checkList(meta: BoardMeta, list: string, board: string): void {
  if (meta.lists.some(l => l.id === list)) return
  const ids = meta.lists.map(l => l.id).join(', ')
  throw new ToolError(`The board ${board} has no list ${list}${ids ? ` (its lists: ${ids})` : ''}.`)
}

/**
 * The cards to do before a card: cards of its own board, since a tackle covers one board, never
 * the card itself, and never an order that loops back to it (no session could start the loop).
 */
function cleanAfter(at: { board: LoadedBoard; card?: Card }, ids: string[]): string[] {
  const out: string[] = []
  for (const raw of ids) {
    const id = raw.trim()
    if (!id || out.includes(id)) continue
    if (at.card && id === at.card.id) throw new ToolError('A card cannot come after itself.')
    if (!at.board.cards.some(c => c.id === id)) {
      throw new ToolError(`No card ${id} on the board ${at.board.meta.title}: a card can only come after cards of its own board.`)
    }
    out.push(id)
  }
  if (at.card) {
    const id = at.card.id
    const loop = findCycle(at.board.cards.map(c => (c.id === id ? { id, after: out } : c)))
    if (loop) throw new ToolError(`That order loops: ${[...loop, loop[0]].join(' → ')} (each after the next).`)
  }
  return out
}

function cleanTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (!clean) throw new ToolError('A card needs a title.')
  return clean
}

function cleanLabels(labels: string[]): string[] {
  return [...new Set(labels.map(l => l.trim()).filter(Boolean))]
}

/** A due date as a day (`2026-11-02`) or a moment (ISO); empty or null clears it. */
function cleanDue(due: string | null): string | undefined {
  const clean = due?.trim()
  if (!clean) return undefined
  if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(clean) || Number.isNaN(Date.parse(clean))) {
    throw new ToolError(`Not a date: ${due}. Give it as 2026-11-02 or an ISO time.`)
  }
  return clean
}

/** A Jira key, upper case as the drawer writes it; empty or null clears it. */
function cleanJira(jira: string | null): string | undefined {
  const clean = jira?.trim().toUpperCase()
  if (!clean) return undefined
  if (!JIRA_KEY.test(clean)) throw new ToolError(`Not a Jira key: ${jira}. A key looks like SPDI-42.`)
  return clean
}

/** Refuses a change to an archived board's cards (or a child board's of one): it is retired. */
function refuseArchived(at: { project: ToolProject; rel: string; board: LoadedBoard }, doing: string): void {
  if (!at.project.store.isArchived(at.rel)) return
  throw new ToolError(`The board ${boardKey(at.project.id, at.rel)} is archived: restore it in Corkboard to ${doing}.`)
}
