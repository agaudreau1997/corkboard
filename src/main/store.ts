// The board repo on disk: every board (and the project's theme.json and project.json) is read into
// memory at start, kept current by a recursive watch on the repo (so a Claude session editing a
// card file moves it on screen), and every write goes through here. A card's images sit in a
// folder beside its file (`cards/<ID>/`, see src/shared/images.ts): the store writes them, moves
// them with the card and leaves them out of the card scan and the watch.

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, promises as fs, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { failuresList, metaText, moveListDefs, patchMeta, uniqueListId } from '@shared/boardmeta'
import { flowWith, flowWithout, isUnder, movedPath, planBoardMove } from '@shared/boardmove'
import {
  between,
  cardNumber,
  completeAfterMove,
  newCard,
  nextCardId,
  parseCard,
  serializeCard,
  slugify,
  sortCards,
  tryParseCard,
  withMoveComplete,
} from '@shared/cardfile'
import { MAX_IMAGE_BYTES, sniffImage } from '@shared/images'
import { jiraPrefixes, parseProjectSettings, PROJECT_FILE, projectSettingsText } from '@shared/project'
import { boardRun, localRepoKey, repoDefs, repoName } from '@shared/repos'
import { isEmptyTheme, parseTheme, THEME_FILE, themeText } from '@shared/theme'
import type {
  BoardDelta,
  BoardMap,
  BoardMeta,
  BoardNode,
  Card,
  CardPatch,
  CodeRepo,
  LoadedBoard,
  ProjectSettings,
  ProjectTheme,
  RepoDef,
} from '@shared/types'

const SKIP_DIRS = new Set(['.git', 'node_modules', 'cards'])
const DEFAULT_LISTS = [
  { id: 'todo', title: 'To do' },
  { id: 'doing', title: 'Doing' },
  { id: 'done', title: 'Done' },
]

export type StoreEvents = {
  onDelta: (delta: BoardDelta) => void
  onTreeChanged: () => void
  /** A board's folder moved within the repo (`moveBoard`), its child boards with it. */
  onMoved?: (from: string, to: string) => void
}

export class BoardStore {
  readonly root: string
  /** The project's colours (`theme.json` at the root), when it has any. */
  theme?: ProjectTheme
  /** The project's settings (`project.json` at the root); `{}` without the file. */
  settings: ProjectSettings = {}
  private boards = new Map<string, LoadedBoard>()
  /** Last text read or written per absolute file path: a watch event that changes nothing is dropped. */
  private texts = new Map<string, string>()
  /** One non-recursive watch per folder that matters: the root, each board and its cards. */
  private watchers = new Map<string, FSWatcher>()
  private pending = new Set<string>()
  private flushTimer?: NodeJS.Timeout
  private rewatchTimer?: NodeJS.Timeout
  private events?: StoreEvents
  /** This machine's own code repo paths, by board path (app config, never in the repo). */
  private localRepos: Record<string, string> = {}
  /** The project's code folder on this machine: every board's fallback. */
  private projectRepo?: string

  constructor(root: string, localRepos: Record<string, string> = {}, projectRepo?: string) {
    this.root = path.resolve(root)
    this.localRepos = localRepos
    this.projectRepo = projectRepo
  }

  setLocalRepos(localRepos: Record<string, string>, projectRepo?: string): void {
    this.localRepos = localRepos
    this.projectRepo = projectRepo
    this.resolveInheritance()
  }

  /** Reads everything again (a board folder copied in or taken out) and watches what is there now. */
  async reload(): Promise<void> {
    await this.init()
    if (this.events) this.rewatch()
    this.events?.onTreeChanged()
  }

  // ---- reading -------------------------------------------------------------------------------

  async init(): Promise<void> {
    // Boards are replaced as they are read, and the ones gone dropped at the end, rather than
    // cleared first: a tree asked for while a reload reads (a board moved in) never lacks the
    // boards it had, which the window would take as deleted and close their tabs.
    this.texts.clear()
    const read = new Set<string>()
    for (const boardPath of await this.findBoards('')) if (await this.readBoard(boardPath)) read.add(boardPath)
    for (const boardPath of [...this.boards.keys()]) if (!read.has(boardPath)) this.boards.delete(boardPath)
    this.resolveInheritance()
    const theme = await readOrUndefined(this.themeFile())
    if (theme !== undefined) this.texts.set(this.themeFile(), theme)
    this.theme = readTheme(theme) ?? undefined
    const settings = await readOrUndefined(this.settingsFile())
    if (settings !== undefined) this.texts.set(this.settingsFile(), settings)
    this.settings = (settings === undefined ? undefined : parseProjectSettings(settings)) ?? {}
  }

  private async findBoards(rel: string): Promise<string[]> {
    const abs = path.join(this.root, rel)
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(abs, { withFileTypes: true })
    } catch {
      return []
    }
    const found: string[] = []
    if (rel && entries.some(e => e.isFile() && e.name === 'board.json')) found.push(rel)
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      found.push(...(await this.findBoards(rel ? `${rel}/${entry.name}` : entry.name)))
    }
    return found
  }

  private async readBoard(boardPath: string): Promise<LoadedBoard | undefined> {
    const meta = await this.readJson<BoardMeta>(this.metaFile(boardPath))
    if (!meta) return undefined
    meta.lists ??= []
    const map = (await this.readJson<BoardMap>(this.mapFile(boardPath))) ?? { nodes: {} }
    map.nodes ??= {}
    const cards: Card[] = []
    const cardsDir = path.join(this.root, boardPath, 'cards')
    let names: string[] = []
    try {
      names = await fs.readdir(cardsDir)
    } catch {
      /* a board with no cards yet */
    }
    await Promise.all(
      names
        .filter(n => n.endsWith('.md'))
        .map(async name => {
          const card = await this.readCardFile(path.join(cardsDir, name))
          if (card) cards.push(card)
        }),
    )
    const board: LoadedBoard = { path: boardPath, meta, cards: sortCards(cards), map }
    this.boards.set(boardPath, board)
    return board
  }

  private async readCardFile(abs: string): Promise<Card | undefined> {
    try {
      const text = await fs.readFile(abs, 'utf8')
      this.texts.set(abs, text)
      return parseCard(text, path.basename(abs, '.md'))
    } catch {
      return undefined
    }
  }

  private async readJson<T>(abs: string): Promise<T | undefined> {
    try {
      const text = await fs.readFile(abs, 'utf8')
      this.texts.set(abs, text)
      return JSON.parse(text) as T
    } catch {
      return undefined
    }
  }

  /**
   * A board's code repos, from the nearest board that names any: the whole list a board.json's
   * `repos` names, each found by this machine's own path for it first (the same repo sits at
   * different paths on different machines), then the shared one (relative to the board repo, or
   * absolute) when that folder exists here; or the one `codeRepo` names, found the same way, where
   * a board without `repos` only counts when its repo is found. The main repo missing, the
   * project's code folder on this machine stands in for it.
   */
  private resolveInheritance(): void {
    for (const board of this.boards.values()) {
      let at: string | undefined = board.path
      board.codeRepo = undefined
      board.codeRepoLocal = undefined
      board.codeRepoFrom = undefined
      board.repos = undefined
      while (at !== undefined) {
        const from = at === board.path ? '' : 'parent-'
        const defs = repoDefs(this.boards.get(at)?.meta ?? {})
        if (defs) {
          board.repos = defs.map((def, i) => this.findRepo(at!, def, i === 0))
          const main = board.repos[0]
          if (main.path) {
            board.codeRepo = main.path
            board.codeRepoLocal = !!main.local
            board.codeRepoFrom = `${from}${main.local ? 'local' : 'shared'}`
          }
          break
        }
        const local = this.localRepos[at]
        const sharedRaw = this.boards.get(at)?.meta.codeRepo
        const shared = sharedRaw ? path.resolve(this.root, sharedRaw) : undefined
        if (local || (shared && existsSync(shared))) {
          board.codeRepo = local || shared
          board.codeRepoLocal = !!local
          board.codeRepoFrom = `${from}${local ? 'local' : 'shared'}`
          board.repos = [{ name: repoName(board.codeRepo!), path: board.codeRepo, ...(local ? { local: true } : {}) }]
          break
        }
        at = parentPath(at)
      }
      if (!board.codeRepo && this.projectRepo) {
        board.codeRepo = this.projectRepo
        board.codeRepoFrom = 'project'
        const main = board.repos?.[0]
        if (main) board.repos![0] = { ...main, path: this.projectRepo }
        else board.repos = [{ name: repoName(this.projectRepo), path: this.projectRepo }]
      }
      // The main repo's run command comes from the nearest board that names one, wherever its
      // repo is; the others' came with the list.
      board.run = undefined
      for (let at: string | undefined = board.path; at !== undefined && !board.run; at = parentPath(at)) {
        board.run = boardRun(this.boards.get(at)?.meta.run)
      }
      if (board.repos?.length) {
        const { run: _, ...main } = board.repos[0]
        board.repos[0] = board.run ? { ...main, run: board.run } : main
      }
      // A failing test belongs to the code it tests, so the list for them is inherited only as far
      // as the code repo is: a board that names a repo of its own answers for its own failures.
      board.failures = undefined
      for (let at: string | undefined = board.path; at !== undefined && !board.failures; at = parentPath(at)) {
        const meta = this.boards.get(at)?.meta
        if (!meta) continue
        board.failures = failuresList(at, meta)
        if (meta.codeRepo || repoDefs(meta)) break
      }
    }
  }

  /** One repo a board names, as this machine finds it. */
  private findRepo(at: string, def: RepoDef, main: boolean): CodeRepo {
    const local = this.localRepos[localRepoKey(at, def.name, false)] ?? (main ? this.localRepos[at] : undefined)
    const shared = def.path ? path.resolve(this.root, def.path) : undefined
    const repo: CodeRepo = { name: def.name }
    if (def.about) repo.about = def.about
    const run = boardRun(def.run)
    if (run && !main) repo.run = run
    if (local) {
      repo.path = local
      repo.local = true
    } else if (shared && existsSync(shared)) {
      repo.path = shared
    }
    return repo
  }

  tree(): BoardNode[] {
    const nodes = new Map<string, BoardNode>()
    const paths = [...this.boards.keys()].sort()
    for (const p of paths) {
      const b = this.boards.get(p)!
      nodes.set(p, {
        path: p,
        title: b.meta.title,
        key: b.meta.key,
        listCount: b.meta.lists.length,
        cardCount: b.cards.filter(c => !c.archived).length,
        jiraPrefixes: jiraPrefixes(b.cards.map(c => c.jira)),
        lists: b.meta.lists,
        ...(this.isArchived(p) ? { archived: true } : {}),
        ...(b.meta.archived === true ? { archivedSelf: true } : {}),
        children: [],
      })
    }
    const roots: BoardNode[] = []
    for (const p of paths) {
      let parent = parentPath(p)
      while (parent !== undefined && !nodes.has(parent)) parent = parentPath(parent)
      if (parent === undefined) roots.push(nodes.get(p)!)
      else nodes.get(parent)!.children.push(nodes.get(p)!)
    }
    const order = (list: BoardNode[]) => {
      list.sort((a, b) => a.title.localeCompare(b.title))
      list.forEach(n => order(n.children))
    }
    order(roots)
    return roots
  }

  board(boardPath: string): LoadedBoard {
    const board = this.boards.get(boardPath)
    if (!board) throw new Error(`No board at ${boardPath}`)
    return board
  }

  /**
   * Whether a board is archived: its own `board.json` says so, or a parent board's does (a child
   * board goes with its parent). An archived board is still read, so its key stays taken and links
   * to its cards resolve.
   */
  isArchived(boardPath: string): boolean {
    for (let at: string | undefined = boardPath; at !== undefined; at = parentPath(at)) {
      if (this.boards.get(at)?.meta.archived === true) return true
    }
    return false
  }

  allBoards(): LoadedBoard[] {
    return [...this.boards.values()]
  }

  /** The board and card for an id anywhere in the repo. */
  findCard(id: string): { board: LoadedBoard; card: Card } | undefined {
    for (const board of this.boards.values()) {
      const card = board.cards.find(c => c.id === id)
      if (card) return { board, card }
    }
    return undefined
  }

  cardFile(boardPath: string, id: string): string {
    return path.join(this.root, boardPath, 'cards', `${id}.md`)
  }

  /** The folder of a card's images, beside its file. */
  imagesDir(boardPath: string, id: string): string {
    return path.join(this.root, boardPath, 'cards', id)
  }

  private metaFile(boardPath: string): string {
    return path.join(this.root, boardPath, 'board.json')
  }

  private mapFile(boardPath: string): string {
    return path.join(this.root, boardPath, 'map.json')
  }

  private themeFile(): string {
    return path.join(this.root, THEME_FILE)
  }

  private settingsFile(): string {
    return path.join(this.root, PROJECT_FILE)
  }

  // ---- writing -------------------------------------------------------------------------------

  async createBoard(parent: string, title: string, key?: string): Promise<string> {
    const cleanTitle = title.trim() || 'Untitled board'
    const base = slugify(cleanTitle)
    let dir = parent ? `${parent}/${base}` : base
    for (let n = 2; this.boards.has(dir) || (await exists(path.join(this.root, dir))); n++) {
      dir = parent ? `${parent}/${base}-${n}` : `${base}-${n}`
    }
    const meta: BoardMeta = {
      key: this.uniqueKey(key?.trim().toUpperCase() || deriveKey(cleanTitle)),
      title: cleanTitle,
      lists: DEFAULT_LISTS.map(l => ({ ...l })),
      flow: { doing: 'doing', done: 'done' },
      created: new Date().toISOString(),
    }
    await fs.mkdir(path.join(this.root, dir, 'cards'), { recursive: true })
    await this.writeText(this.metaFile(dir), formatJson(meta))
    this.boards.set(dir, { path: dir, meta, cards: [], map: { nodes: {} } })
    this.resolveInheritance()
    this.events?.onTreeChanged()
    return dir
  }

  uniqueKey(wanted: string): string {
    const taken = new Set([...this.boards.values()].map(b => b.meta.key))
    const clean = wanted.replace(/[^A-Z0-9]/g, '') || 'B'
    if (!taken.has(clean)) return clean
    for (let n = 2; ; n++) if (!taken.has(`${clean}${n}`)) return `${clean}${n}`
  }

  async updateMeta(boardPath: string, patch: Partial<BoardMeta>): Promise<BoardMeta> {
    const board = this.board(boardPath)
    const meta = patchMeta(board.meta, patch)
    board.meta = meta
    await this.writeText(this.metaFile(boardPath), metaText(meta))
    this.resolveInheritance()
    this.events?.onTreeChanged()
    return meta
  }

  /**
   * Archives a board, or restores it: only its `board.json` changes, so its folder, its key and its
   * cards' own archived state stay as they are, and an older build just goes on showing it.
   */
  async archiveBoard(boardPath: string, archived: boolean): Promise<BoardMeta> {
    return this.updateMeta(boardPath, { archived: archived || undefined })
  }

  /**
   * Removes a board's folder. One with live cards or child boards goes only with `force`: its child
   * boards go with it (all of it stays in the repo's git history). Archived cards don't hold it
   * back, since archiving is how a board is emptied: they go with the folder.
   */
  async deleteBoard(boardPath: string, force = false): Promise<void> {
    const board = this.board(boardPath)
    const children = [...this.boards.keys()].filter(p => p.startsWith(`${boardPath}/`))
    const live = board.cards.filter(c => !c.archived)
    if (!force && live.length) throw new Error('The board still has cards; archive or move them first.')
    if (!force && children.length) throw new Error('The board still has child boards.')
    await fs.rm(path.join(this.root, boardPath), { recursive: true })
    for (const p of [boardPath, ...children]) this.boards.delete(p)
    this.resolveInheritance()
    this.events?.onTreeChanged()
  }

  /**
   * Moves a board's folder, child boards and all, into another board of this repo (`into`; null:
   * out to the top level), and returns where it went (see `planBoardMove` for what is refused).
   * Its entry leaves the flow of the board it was in and goes at the end of the new one's.
   *
   * The folder is renamed in one step, so git sees every file renamed, and the boards are moved in
   * memory before the watch reports it: the folders it reports then hold the boards already known,
   * and nothing is read as a board deleted and another made. `onMoved` hears the move before the
   * tree changes, so a window can carry what it keeps under the board's key over first.
   */
  async moveBoard(from: string, into: string | null, main?: string): Promise<string> {
    const plan = planBoardMove(from, into, {
      boards: [...this.boards.keys()],
      titleOf: p => this.boards.get(p)?.meta.title ?? p,
      main,
      taken: p => existsSync(path.join(this.root, p)),
    })
    const { to } = plan
    // A watched folder can't be renamed on Windows: the watches under the board go first.
    for (const [rel, watcher] of this.watchers) {
      if (!isUnder(rel, from)) continue
      watcher.close()
      this.watchers.delete(rel)
    }
    try {
      await renameOver(path.join(this.root, from), path.join(this.root, to))
    } catch (error) {
      this.rewatch()
      throw error
    }
    const fromAbs = path.join(this.root, from)
    const toAbs = path.join(this.root, to)
    for (const [p, board] of [...this.boards]) {
      if (!isUnder(p, from)) continue
      this.boards.delete(p)
      const moved = movedPath(p, from, to)
      board.path = moved
      this.boards.set(moved, board)
    }
    for (const [abs, text] of [...this.texts]) {
      if (abs !== fromAbs && !abs.startsWith(fromAbs + path.sep)) continue
      this.texts.delete(abs)
      this.texts.set(toAbs + abs.slice(fromAbs.length), text)
    }
    this.localRepos = Object.fromEntries(Object.entries(this.localRepos).map(([k, v]) => [movedPath(k, from, to), v]))
    this.rewatch()
    if (plan.oldParent) {
      const parent = this.board(plan.oldParent.path)
      const children = flowWithout(parent.meta, plan.oldParent.folder)
      if (children) await this.writeMeta(parent.path, patchMeta(parent.meta, { children }))
    }
    if (plan.newParent) {
      const parent = this.board(plan.newParent.path)
      // Its other child boards, in the order its board view lays them out (by title).
      const node = findTreeNode(this.tree(), parent.path)
      const folders = (node?.children ?? []).map(n => n.path.slice(parent.path.length + 1))
      const children = flowWith(parent.meta, plan.newParent.folder, folders)
      if (children) await this.writeMeta(parent.path, patchMeta(parent.meta, { children }))
    }
    this.resolveInheritance()
    this.events?.onMoved?.(from, to)
    this.events?.onTreeChanged()
    return to
  }

  /** Writes a board's meta as it stands, with no event: the caller says what changed. */
  private async writeMeta(boardPath: string, meta: BoardMeta): Promise<void> {
    this.board(boardPath).meta = meta
    await this.writeText(this.metaFile(boardPath), metaText(meta))
  }

  /** Card keys a board folder (its children included) uses, for a move between repos. */
  keysUnder(boardPath: string): string[] {
    return [...this.boards.entries()]
      .filter(([p]) => p === boardPath || p.startsWith(`${boardPath}/`))
      .map(([, b]) => b.meta.key)
  }

  /** Writes a card that comes from another repo, as it is (its id kept), and copies its images. */
  async adoptCard(boardPath: string, card: Card, imagesFrom?: string): Promise<Card> {
    const adopted = { ...card, updated: new Date().toISOString() }
    if (imagesFrom && (await exists(imagesFrom))) {
      await fs.cp(imagesFrom, this.imagesDir(boardPath, card.id), { recursive: true })
    }
    await this.writeCard(boardPath, adopted)
    return adopted
  }

  /** Takes a card's file away (it moved to another repo). */
  async dropCard(boardPath: string, id: string): Promise<void> {
    const board = this.board(boardPath)
    const file = this.cardFile(boardPath, id)
    this.texts.delete(file)
    await fs.rm(file, { force: true })
    await fs.rm(this.imagesDir(boardPath, id), { recursive: true, force: true })
    board.cards = board.cards.filter(c => c.id !== id)
    this.events?.onDelta({ path: boardPath, cards: [], removed: [id] })
    this.events?.onTreeChanged()
  }

  /**
   * Saves an image for a card, beside its file, and answers the path its description names it by
   * (`<ID>/<hash>.png`). The type comes from the bytes, the name from their hash: the same picture
   * saved twice, here or on another machine, is one file. Above MAX_IMAGE_BYTES it says no (the
   * window scales an image down before it gets here).
   */
  async addImage(boardPath: string, id: string, bytes: Uint8Array): Promise<string> {
    if (!this.board(boardPath).cards.some(c => c.id === id)) throw new Error(`No card ${id} on ${boardPath}`)
    const ext = sniffImage(bytes)
    if (!ext) throw new Error('That is not a PNG, JPEG, GIF or WebP image.')
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new Error(`The image is ${megabytes(bytes.length)}; a card's images stay under ${megabytes(MAX_IMAGE_BYTES)}.`)
    }
    const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${ext}`
    const dir = this.imagesDir(boardPath, id)
    const file = path.join(dir, name)
    if (!(await exists(file))) {
      await fs.mkdir(dir, { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      await fs.writeFile(tmp, bytes)
      await renameOver(tmp, file)
    }
    return `${id}/${name}`
  }

  async createCard(
    boardPath: string,
    fields: { title: string; list: string | null; pos?: number; body?: string; links?: string[] },
  ): Promise<Card> {
    const board = this.board(boardPath)
    const card = newCard(board.cards, {
      ...fields,
      id: nextCardId(board.meta.key, board.cards.map(c => c.id)),
      uid: randomUUID(),
      created: new Date().toISOString(),
    })
    await this.writeCard(boardPath, card)
    return card
  }

  /**
   * Gives every card without a `uid` one: cards made by hand, by an older build, or before cards
   * had uids. Each is read from its file as it is now (what a sync just pulled may not have reached
   * the watch yet), and `updated` is left as it is: a uid is no change to the card, and a stamp
   * would make it win every sync conflict it met. Answers how many it gave.
   */
  async backfillUids(): Promise<number> {
    let given = 0
    for (const board of this.boards.values()) {
      const cards: Card[] = []
      for (const known of board.cards.filter(c => !c.uid)) {
        const file = this.cardFile(board.path, known.id)
        const text = await readOrUndefined(file)
        const card = text === undefined ? undefined : tryParseCard(text, known.id)
        // Gone, saved half-way, or given one meanwhile: the watch brings it in.
        if (!card || card.uid || card.id !== known.id) continue
        card.uid = randomUUID()
        await this.writeText(file, serializeCard(card))
        cards.push(card)
      }
      if (!cards.length) continue
      const ids = new Set(cards.map(c => c.id))
      board.cards = sortCards([...board.cards.filter(c => !ids.has(c.id)), ...cards])
      this.events?.onDelta({ path: board.path, cards, removed: [] })
      given += cards.length
    }
    return given
  }

  async updateCard(boardPath: string, id: string, patch: CardPatch): Promise<Card> {
    const board = this.board(boardPath)
    const current = board.cards.find(c => c.id === id)
    if (!current) throw new Error(`No card ${id} on ${boardPath}`)
    const card: Card = { ...current, ...withMoveComplete(board.meta, current, patch), updated: new Date().toISOString() }
    await this.writeCard(boardPath, card)
    return card
  }

  /** One patch on several cards (archive a list's cards, re-sort a list). */
  async updateCards(boardPath: string, patches: { id: string; patch: CardPatch }[]): Promise<Card[]> {
    const out: Card[] = []
    for (const { id, patch } of patches) out.push(await this.updateCard(boardPath, id, patch))
    return out
  }

  /**
   * Moves a card to another board (or list). The card keeps its id, so its commits' `Card:`
   * trailers and other cards' links still find it; the file moves to the target's cards folder.
   * `keepComplete` leaves its tick as it is, for a card moving with its whole list.
   */
  async moveCard(
    fromPath: string,
    id: string,
    toPath: string,
    list: string | null,
    pos?: number,
    keepComplete = false,
  ): Promise<Card> {
    if (fromPath === toPath) return this.updateCard(fromPath, id, { list, ...(pos === undefined ? {} : { pos }) })
    const from = this.board(fromPath)
    const to = this.board(toPath)
    const current = from.cards.find(c => c.id === id)
    if (!current) throw new Error(`No card ${id} on ${fromPath}`)
    const inList = sortCards(to.cards.filter(c => c.list === list && !c.archived))
    const card: Card = {
      ...current,
      list,
      pos: pos ?? between(inList.at(-1)?.pos, undefined),
      complete: keepComplete ? current.complete : completeAfterMove(current, list, from.meta, to.meta),
      updated: new Date().toISOString(),
    }
    await this.moveImages(this.imagesDir(fromPath, id), this.imagesDir(toPath, id))
    await this.writeCard(toPath, card)
    const oldFile = this.cardFile(fromPath, id)
    this.texts.delete(oldFile)
    await fs.rm(oldFile, { force: true })
    from.cards = from.cards.filter(c => c.id !== id)
    this.events?.onDelta({ path: fromPath, cards: [], removed: [id] })
    this.events?.onTreeChanged()
    return card
  }

  /**
   * Moves a card's image folder along with it. Its description names the images relative to the
   * card file, so the paths stay right wherever the two land together.
   */
  private async moveImages(from: string, to: string): Promise<void> {
    if (!(await exists(from))) return
    await fs.mkdir(path.dirname(to), { recursive: true })
    try {
      await fs.rename(from, to)
    } catch {
      // A folder already there (an earlier copy) or Windows holding a file: merge, then remove.
      await fs.cp(from, to, { recursive: true })
      await fs.rm(from, { recursive: true, force: true })
    }
  }

  /**
   * Moves a list, with every card in it, to the end of another board's lists. The list completes
   * its cards there if it did here (`moveListDefs`), and its cards keep their ticks as they are:
   * the list is the same list, so none of them moved into or out of a complete one.
   */
  async moveList(fromPath: string, listId: string, toPath: string): Promise<string> {
    if (fromPath === toPath) return listId
    const from = this.board(fromPath)
    const to = this.board(toPath)
    if (!from.meta.lists.some(l => l.id === listId)) throw new Error(`No list ${listId} on ${fromPath}`)
    const id = uniqueListId(listId, to.meta.lists)
    const lists = moveListDefs(from.meta, listId, to.meta, id)
    await this.updateMeta(toPath, { lists: lists.to })
    for (const card of sortCards(from.cards.filter(c => c.list === listId))) {
      await this.moveCard(fromPath, card.id, toPath, id, card.pos, true)
    }
    await this.updateMeta(fromPath, { lists: lists.from })
    return id
  }

  async duplicateCard(boardPath: string, id: string): Promise<Card> {
    const board = this.board(boardPath)
    const source = board.cards.find(c => c.id === id)
    if (!source) throw new Error(`No card ${id} on ${boardPath}`)
    const inList = sortCards(board.cards.filter(c => c.list === source.list && !c.archived))
    const after = inList[inList.findIndex(c => c.id === id) + 1]
    return this.createCard(boardPath, {
      title: `${source.title} (copy)`,
      list: source.list,
      pos: between(source.pos, after?.pos),
      body: source.body,
      links: [...source.links],
    })
  }

  async saveMap(boardPath: string, map: BoardMap): Promise<void> {
    const board = this.board(boardPath)
    const nodes: BoardMap['nodes'] = {}
    for (const id of Object.keys(map.nodes).sort((a, b) => cardNumber(a) - cardNumber(b))) {
      nodes[id] = { x: Math.round(map.nodes[id].x), y: Math.round(map.nodes[id].y) }
    }
    const areas: NonNullable<BoardMap['areas']> = {}
    for (const [id, a] of Object.entries(map.areas ?? {})) {
      areas[id] = { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w), h: Math.round(a.h) }
    }
    board.map = { ...map, nodes, ...(map.areas ? { areas } : {}) }
    await this.writeText(this.mapFile(boardPath), formatJson(board.map))
  }

  /** Writes the project's theme; an empty one (or null) removes the file: the app's own colours. */
  async saveTheme(theme: ProjectTheme | null): Promise<void> {
    const file = this.themeFile()
    if (isEmptyTheme(theme)) {
      this.texts.delete(file)
      await fs.rm(file, { force: true })
      this.theme = undefined
    } else {
      const text = themeText(theme!, this.texts.get(file))
      await this.writeText(file, text)
      this.theme = readTheme(text) ?? undefined
    }
    this.events?.onTreeChanged()
  }

  /**
   * Writes the project's settings. With nothing set (and nothing in the file this app does not
   * know) the file goes: a project without one is a personal project, as every project was before.
   */
  async saveSettings(settings: ProjectSettings): Promise<void> {
    const file = this.settingsFile()
    const text = projectSettingsText(settings, this.texts.get(file))
    if (text === null) {
      this.texts.delete(file)
      await fs.rm(file, { force: true })
      this.settings = {}
    } else {
      await this.writeText(file, text)
      this.settings = parseProjectSettings(text) ?? {}
    }
    this.events?.onTreeChanged()
  }

  private async writeCard(boardPath: string, card: Card): Promise<void> {
    const board = this.board(boardPath)
    await fs.mkdir(path.join(this.root, boardPath, 'cards'), { recursive: true })
    await this.writeText(this.cardFile(boardPath, card.id), serializeCard(card))
    board.cards = sortCards([...board.cards.filter(c => c.id !== card.id), card])
    this.events?.onDelta({ path: boardPath, cards: [card], removed: [] })
  }

  /** Write-then-rename, so a reader (the watch, a Claude session) never sees half a file. */
  private async writeText(abs: string, text: string): Promise<void> {
    this.texts.set(abs, text)
    const tmp = `${abs}.${process.pid}.tmp`
    await fs.writeFile(tmp, text, 'utf8')
    await renameOver(tmp, abs)
  }

  // ---- watching ------------------------------------------------------------------------------

  /**
   * Watches the board folders, never `.git`: a recursive watch of the repo also watched `.git`,
   * and the folders a rebase makes and removes there ended the watch without a word, after which
   * no change on disk reached the screen.
   */
  watch(events: StoreEvents): void {
    this.events = events
    this.rewatch()
  }

  private rewatch(): void {
    const wanted = new Set<string>([''])
    for (const p of this.boards.keys()) {
      // The board, every folder above it (a board may sit in a plain folder) and its cards.
      const parts = p.split('/')
      for (let i = 1; i <= parts.length; i++) wanted.add(parts.slice(0, i).join('/'))
      wanted.add(`${p}/cards`)
    }
    for (const [rel, watcher] of this.watchers) {
      if (!wanted.has(rel)) {
        watcher.close()
        this.watchers.delete(rel)
      }
    }
    for (const rel of wanted) {
      if (this.watchers.has(rel)) continue
      try {
        const watcher = watch(path.join(this.root, rel), (_event, filename) => {
          if (!filename) return
          const name = filename.toString()
          // Windows names the watched folder itself, by its full path, once that folder is gone,
          // and names it again as fast as it can until the watch is closed: a stream of events
          // that put the flush below off for good, so nothing else on disk reached the screen.
          if (path.isAbsolute(name)) return this.dropWatch(rel, watcher)
          if (name === '.git' || name.endsWith('.tmp')) return
          this.pending.add(rel ? `${rel}/${name}` : name)
          clearTimeout(this.flushTimer)
          this.flushTimer = setTimeout(() => void this.flush(), 80)
        })
        watcher.on('error', () => this.dropWatch(rel, watcher))
        this.watchers.set(rel, watcher)
      } catch {
        /* not there (yet): a cards folder appears with its first card, and the board's watch sees it */
      }
    }
  }

  /**
   * Ends the watch of a folder that went away (a board deleted, a branch switched), once, and
   * watches again what is left in a moment.
   */
  private dropWatch(rel: string, watcher: FSWatcher): void {
    if (this.watchers.get(rel) !== watcher) return
    watcher.close()
    this.watchers.delete(rel)
    clearTimeout(this.rewatchTimer)
    this.rewatchTimer = setTimeout(() => this.rewatch(), 200)
  }

  close(): void {
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
    clearTimeout(this.flushTimer)
    clearTimeout(this.rewatchTimer)
  }

  private async flush(): Promise<void> {
    const changed = [...this.pending]
    this.pending.clear()
    const deltas = new Map<string, BoardDelta>()
    const delta = (p: string) => {
      let d = deltas.get(p)
      if (!d) deltas.set(p, (d = { path: p, cards: [], removed: [] }))
      return d
    }
    let treeChanged = false

    for (const rel of changed) {
      const abs = path.join(this.root, rel)
      const parts = rel.split('/')
      const name = parts.at(-1)!
      if (rel === THEME_FILE) {
        const text = await readOrUndefined(abs)
        if (this.texts.get(abs) === text) continue
        if (text === undefined) this.texts.delete(abs)
        else this.texts.set(abs, text)
        const theme = readTheme(text)
        // A half-saved hand edit keeps the colours on screen until the next save.
        if (theme === null) continue
        this.theme = theme
        treeChanged = true
      } else if (rel === PROJECT_FILE) {
        const text = await readOrUndefined(abs)
        if (this.texts.get(abs) === text) continue
        if (text === undefined) this.texts.delete(abs)
        else this.texts.set(abs, text)
        const settings = text === undefined ? {} : parseProjectSettings(text)
        // A half-saved hand edit keeps the settings until the next save.
        if (!settings) continue
        this.settings = settings
        treeChanged = true
      } else if (name === 'board.json') {
        const boardPath = parts.slice(0, -1).join('/')
        const text = await readOrUndefined(abs)
        if (text === undefined) {
          if (this.boards.delete(boardPath)) treeChanged = true
          continue
        }
        if (this.texts.get(abs) === text) continue
        this.texts.set(abs, text)
        if (!this.boards.has(boardPath)) {
          await this.readBoard(boardPath)
          treeChanged = true
          continue
        }
        try {
          const meta = JSON.parse(text) as BoardMeta
          meta.lists ??= []
          this.board(boardPath).meta = meta
          delta(boardPath).meta = meta
          treeChanged = true
        } catch {
          /* a half-saved hand edit: wait for the next save */
        }
      } else if (name === 'map.json') {
        const boardPath = parts.slice(0, -1).join('/')
        const board = this.boards.get(boardPath)
        const text = await readOrUndefined(abs)
        if (!board || text === undefined || this.texts.get(abs) === text) continue
        this.texts.set(abs, text)
        try {
          board.map = JSON.parse(text) as BoardMap
          board.map.nodes ??= {}
          delta(boardPath).map = board.map
        } catch {
          /* ignore until valid */
        }
      } else if (name.endsWith('.md') && parts.at(-2) === 'cards') {
        const boardPath = parts.slice(0, -2).join('/')
        const board = this.boards.get(boardPath)
        if (!board) continue
        const id = name.slice(0, -3)
        const text = await readOrUndefined(abs)
        if (text === undefined) {
          this.texts.delete(abs)
          if (board.cards.some(c => c.id === id)) {
            board.cards = board.cards.filter(c => c.id !== id)
            delta(boardPath).removed.push(id)
            treeChanged = true
          }
          continue
        }
        if (this.texts.get(abs) === text) continue
        this.texts.set(abs, text)
        const card = tryParseCard(text, id)
        // Saved half-way (front matter that does not parse): the card stays as it was until the next save.
        if (!card) continue
        const isNew = !board.cards.some(c => c.id === card.id)
        board.cards = sortCards([...board.cards.filter(c => c.id !== card.id), card])
        delta(boardPath).cards.push(card)
        if (isNew) treeChanged = true
      } else if (name === 'cards' && this.boards.has(parts.slice(0, -1).join('/'))) {
        // Windows also reports a watched folder's subfolder whenever a file in it changes: once the
        // cards folder has a watch of its own, that watch has the file.
        if (this.watchers.has(rel) && (await exists(abs))) continue
        // A board's cards folder appeared (its first card, written by a session): read it whole,
        // since the cards in it may have landed before its watch did.
        const boardPath = parts.slice(0, -1).join('/')
        const board = await this.readBoard(boardPath)
        if (board) {
          delta(boardPath).cards.push(...board.cards)
          treeChanged = true
        }
      } else if (parts.at(-2) === 'cards' && this.boards.has(parts.slice(0, -2).join('/'))) {
        // A card's image folder (or a stray file in the cards folder): nothing on screen reads it.
        continue
      } else if (!name.includes('.')) {
        // A folder appeared or went away: maybe a whole board (git checkout, a copy).
        const before = new Set(this.boards.keys())
        const now = new Set(await this.findBoards(''))
        for (const p of now) if (!before.has(p)) await this.readBoard(p)
        for (const p of before) if (!now.has(p)) this.boards.delete(p)
        if (now.size !== before.size || [...now].some(p => !before.has(p))) treeChanged = true
      }
    }

    if (treeChanged) this.resolveInheritance()
    if (treeChanged || changed.some(rel => !rel.split('/').at(-1)!.includes('.'))) this.rewatch()
    for (const d of deltas.values()) this.events?.onDelta(d)
    if (treeChanged) this.events?.onTreeChanged()
  }
}

/** A theme.json's text as the project's theme: undefined for none (or no colour), null when unreadable. */
function readTheme(text: string | undefined): ProjectTheme | undefined | null {
  if (text === undefined) return undefined
  const theme = parseTheme(text)
  if (!theme) return null
  return isEmptyTheme(theme) ? undefined : theme
}

/**
 * Moves a card from a board of one repo to a board of another: written there as it is (its id
 * kept), then taken away here. It is ticked or unticked as a move within one repo would be, unless
 * `keepComplete` (a card moving with its whole list).
 */
export async function moveCardBetween(
  from: BoardStore,
  fromPath: string,
  id: string,
  to: BoardStore,
  toPath: string,
  list: string | null,
  pos?: number,
  keepComplete = false,
): Promise<Card> {
  const source = from.board(fromPath)
  const card = source.cards.find(c => c.id === id)
  if (!card) throw new Error(`No card ${id} on ${fromPath}`)
  if (to.findCard(id)) throw new Error(`The target already has a card ${id}.`)
  const complete = keepComplete ? card.complete : completeAfterMove(card, list, source.meta, to.board(toPath).meta)
  const moved = { ...card, list, complete, ...(pos === undefined ? {} : { pos }) }
  const adopted = await to.adoptCard(toPath, moved, from.imagesDir(fromPath, id))
  await from.dropCard(fromPath, id)
  return adopted
}

/** Moves a list and its cards to a board of another repo, as `BoardStore.moveList` within one. */
export async function moveListBetween(from: BoardStore, fromPath: string, listId: string, to: BoardStore, toPath: string): Promise<string> {
  const source = from.board(fromPath)
  if (!source.meta.lists.some(l => l.id === listId)) throw new Error(`No list ${listId} on ${fromPath}`)
  const target = to.board(toPath)
  const id = uniqueListId(listId, target.meta.lists)
  const lists = moveListDefs(source.meta, listId, target.meta, id)
  await to.updateMeta(toPath, { lists: lists.to })
  for (const card of source.cards.filter(c => c.list === listId)) {
    await moveCardBetween(from, fromPath, card.id, to, toPath, id, card.pos, true)
  }
  await from.updateMeta(fromPath, { lists: lists.from })
  return id
}

/** A board's node in a tree of them. */
function findTreeNode(nodes: BoardNode[], p: string): BoardNode | undefined {
  for (const node of nodes) {
    if (node.path === p) return node
    const found = isUnder(p, node.path) ? findTreeNode(node.children, p) : undefined
    if (found) return found
  }
  return undefined
}

export function parentPath(p: string): string | undefined {
  if (!p) return undefined
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

export function deriveKey(title: string): string {
  const words = title
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length >= 2) return words.map(w => w[0]).join('').slice(0, 4)
  return (words[0] ?? 'B').slice(0, 4)
}

export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/**
 * fs.rename onto an existing file, retried for a few seconds on Windows: there it fails (EPERM,
 * EBUSY) while another process has the old file open, as the auto-commit's git or a virus scanner
 * does for a moment after a write.
 */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (process.platform !== 'win32' || attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error
      await new Promise(r => setTimeout(r, 25 * attempt))
    }
  }
}

function megabytes(n: number): string {
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

async function readOrUndefined(abs: string): Promise<string | undefined> {
  try {
    return await fs.readFile(abs, 'utf8')
  } catch {
    return undefined
  }
}

async function exists(abs: string): Promise<boolean> {
  try {
    await fs.access(abs)
    return true
  } catch {
    return false
  }
}
