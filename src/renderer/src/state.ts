import { create } from 'zustand'
import { between, listColorAt, sortCards, withMoveComplete } from '@shared/cardfile'
import { patchMeta } from '@shared/boardmeta'
import { isUnder, movedPath, rekeyRecord } from '@shared/boardmove'
import { applyLayoutChange, layoutChange } from '@shared/layout'
import { emptyHistory, step, visit, type Place } from '@shared/navhistory'
import {
  afterClose,
  agentInFront,
  agentTabs,
  closeTabAction,
  modeAfterTabs,
  modeAtStart,
  otherMode,
  reorderWithin,
  savedMode,
  tabRows,
  type Mode,
  type TabRow,
} from '@shared/agenttabs'
import { linkSelection, pruneSelection, selectionUnder, selectRange as withRange, unlinkSelection } from '@shared/selection'
import { inOrder, reordered } from '@shared/sideorder'
import { nextWaiting, needsYou, sessionsByProject } from '@shared/sessions'
import { foldTabs, hasPlace, projectTab, showBoard } from '@shared/tabs'
import type { CorkboardApi } from '@shared/api'
import type { SessionChanges } from '@shared/changes'
import type { SwitchHow } from '@shared/history'
import type { ProjectArchive } from '@shared/archive'
import { type AgentDefinition, AGENTS, chosenAgent } from '@shared/agents'
import { cardMove, type CardMove, heldChange, KEPT_MOVES, listName } from '@shared/conversation'
import type {
  AgentInfo,
  AppConfig,
  BoardDelta,
  BoardShow,
  BoardNode,
  Card,
  ClaudeInfo,
  CodeCommit,
  FlowEntry,
  ListDef,
  ListSort,
  LoadedBoard,
  NewProject,
  ProjectNode,
  ProjectPlace,
  ProjectTheme,
  PtyInfo,
  RepoStatus,
  TerminalStatus,
  UpdateStatus,
} from '@shared/types'
import type { MenuItem } from './components/ContextMenu'

/**
 * What the confirmation of a tackle of several cards shows (`askTackle`): the sessions it starts,
 * each one's cards in their do-after order; the cards that wait on one it leaves out; what the
 * place it runs in means; and the folders the session's account hasn't trusted yet.
 */
export type TackleAsk = {
  title: string
  /** The agent and the place, beside the title. */
  sub: string
  lead: string
  /** Per session, its cards in order, as id and title; `label` names it ("Session 2", "In order"). */
  sessions: { label: string; cards: { id: string; title: string }[] }[]
  /** Per card that waits on one not done and not in the tackle, what it waits on. */
  waits: { id: string; needs: string[] }[]
  note?: string
  untrusted: string[]
  /** Whose trust it is: "your Claude account", "the work Claude account". */
  account: string
  start: string
}

/** A card of some board, where a selection that spans a board and its previews names one. */
export type CardAt = { path: string; id: string }

/** A button on a toast that undoes what it reports (or does what it offers): one click, then gone. */
export type ToastAction = { label: string; run: () => void }
export type Toast = { text: string; tone: 'info' | 'error'; action?: ToastAction }

export const api: CorkboardApi = (window as unknown as { corkboard: CorkboardApi }).corkboard

/**
 * The settings window's sections, in its three scopes: Corkboard's own on this machine, the
 * project's, and the board's.
 */
export type SettingsSection =
  | 'agents'
  | 'notifications'
  | 'project'
  | 'colours'
  | 'agent'
  | 'work'
  | 'archive'
  | 'board'
  | 'repos'
  | 'run'
  | 'lists'
  | 'flow'

export type ViewMode = 'board' | 'map' | 'table'
export type Tab = { path: string; view: ViewMode }

type UiPrefs = {
  /** What fills the main area, and so which tab of the bar is lit: a board's, or a session's. */
  mode: Mode
  /** The projects' tabs, one each: the board each shows, and its view. */
  tabs: Tab[]
  /** The board's tab in front: the one lit while a board fills the main area. */
  activeTab: string | null
  /**
   * The session's tab in front: the session last brought to the front. Sessions end with the app,
   * so after a restart it names none, and the latest one opened stands in for it.
   */
  activeTerminal: string | null
  /** The view each board was last shown in, for when it comes back into a tab. */
  views: Record<string, ViewMode>
  /** Board keys, the most recently active first: which board a project's tabs fold onto. */
  recent: string[]
  sidebarWidth: number
  /** The side panel folded to its rail of project marks. */
  sidebarCollapsed: boolean
  /** The file tree beside a Files view's editor is shown (every view's: it is one switch), and its width. */
  filesTree: boolean
  filesTreeWidth: number
  expanded: string[]
  /** Projects folded shut in the side panel. */
  foldedProjects: string[]
  /** Projects whose offer of a CLAUDE.md was turned down. */
  noGuide: string[]
  /** Collapsed list ids, per board path. */
  collapsed: Record<string, string[]>
  /**
   * The lists of a child board's preview folded or unfolded by hand, per board path; a list not
   * in it is folded when it completes its cards.
   */
  folds: Record<string, Record<string, boolean>>
}

const PREFS_KEY = 'corkboard.ui'

function loadPrefs(): UiPrefs {
  const fallback: UiPrefs = {
    mode: 'boards',
    tabs: [],
    activeTab: null,
    activeTerminal: null,
    views: {},
    recent: [],
    sidebarWidth: 260,
    sidebarCollapsed: false,
    filesTree: true,
    filesTreeWidth: 240,
    expanded: [],
    foldedProjects: [],
    noGuide: [],
    collapsed: {},
    folds: {},
  }
  try {
    // A layout saved by an older build may name the Archive page it had in front (`archiveFront`):
    // the archive is a settings section now, so that is left behind, and the next save drops it.
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<UiPrefs> & { archiveFront?: unknown }
    const { archiveFront: _, ...saved } = stored ?? {}
    // An older build saved no mode (it had project tabs only): it comes back on the boards.
    return { ...fallback, ...saved, mode: savedMode(saved.mode) }
  } catch {
    return fallback
  }
}

type Modal =
  /** `parent` is a board key, or `<project id>:` for a project's top level. */
  | { kind: 'newBoard'; parent: string }
  /** The settings window, on one section, for a project and a board (those in front, unless named). */
  | { kind: 'settings'; section: SettingsSection; project?: string; board?: string }
  | { kind: 'addProject' }
  | { kind: 'deleteBoard'; path: string }
  | { kind: 'confirm'; title: string; body: string; confirm: string; onConfirm: () => void; alt?: string; onAlt?: () => void }
  | ({ kind: 'tackle'; onStart: () => void; onTrust: () => void } & TackleAsk)

export type State = UiPrefs & {
  config: AppConfig | undefined
  /** One per board repo, with its boards. */
  projects: ProjectNode[]
  /** Every project's top-level boards, for lookups by board key. */
  tree: BoardNode[]
  boards: Record<string, LoadedBoard>
  commits: Record<string, CodeCommit[]>
  selected: Record<string, string[]>
  /** Per board, the text of its filter (`cardMatcher`): typed, or set by a click on a label. */
  filters: Record<string, string>
  /** Per board, the card last Ctrl- or Shift-clicked: where a Shift-click's range starts. */
  anchor: Record<string, string>
  openCard: { boardPath: string; id: string } | null
  terminals: PtyInfo[]
  exited: Record<string, number>
  /** Per terminal, once its first title came in; none means a plain shell. */
  terminalStatus: Record<string, TerminalStatus>
  /** Sessions whose turn ended while they were out of sight, until they are looked at. */
  attention: string[]
  /**
   * Sessions whose tab was closed while a program ran in them: they run on in the side panel, which
   * brings their tab back.
   */
  hiddenSessions: string[]
  /** The sessions' tabs as last dragged into an order, by session id; the rest follow as opened. */
  sessionOrder: string[]
  /** Sessions in windows of their own: still listed and counted here, drawn there. */
  poppedOut: string[]
  /**
   * Per session (its tab's id), whether its Conversation view's cards dropdown shows its list;
   * closed until opened.
   */
  cardsBarOpen: Record<string, boolean>
  /**
   * Projects in windows of their own, by id: their tab as it left the tab bar and where it was in
   * it, which it comes back to. Their boards are shown there, not here (`ownsBoard`).
   */
  projectsOut: Record<string, { tab?: Tab; index: number }>
  /** A project's tab dragged out of the tab bar over the main area, which a drop gives a window. */
  tabDragOut: boolean
  /** Per project, what it has archived (`projects.archive`), kept current as boards change. */
  archives: Record<string, ProjectArchive>
  modal: Modal | null
  toast: Toast | null
  lastCommit: { projectId: string; summary: string; at: number } | null
  claude: ClaudeInfo | null
  /** Corkboard's own version and its updates. */
  update: UpdateStatus | null
  /** The agent CLIs and which of them this machine has (none until asked). */
  agents: AgentInfo[]
  /** `above`: the menu opens upwards from the point, as from the selection's bar at the board's foot. */
  contextMenu: { x: number; y: number; items: MenuItem[]; above?: boolean } | null
  /** Bumped to open the card modal's link picker. */
  focusLinks: number
  /** A project's theme as its settings edit it, shown on the whole window until they close. */
  themePreview: { projectId: string; theme: ProjectTheme | null } | null
  /**
   * The status bar's: the board in front (a session's own, under a session), where each of its
   * code repos stands (main first), and a push or pull under way, in the repo it names.
   */
  repo: { path: string; statuses: RepoStatus[]; busy?: { repo: string; op: 'push' | 'pull' | 'switch' } } | null
  /** The session in front's changes, for its Changes view: its terminal's id, and them (none yet: null). */
  changes: { id: string; data: SessionChanges | null } | null
  /**
   * Per agent session (its terminal's id), how its cards moved since this window first knew it:
   * the lines its Conversation view puts among the transcript's (`recordMoves`, `withTerminal`).
   */
  cardMoves: Record<string, CardMove[]>
  /** Runs being stopped (or restarted), as `runKey`s, so their Run button waits. */
  runStopping: string[]
  /** Search everywhere (Ctrl+K) is open over the window. */
  searchOpen: boolean
  /**
   * The Files views' open files, by owner (`sessionOwner`, `projectOwner`): a session's, or a
   * project's Files tab. Their text lives in the editor's buffers (src/renderer/src/files.ts).
   */
  fileViews: Record<string, FileView>
  /** The open files with edits not saved, as `fileKey`s; and those that changed on disk meanwhile. */
  unsaved: string[]
  fileConflicts: string[]
  /** The projects whose Files tab is open in the tab bar, in the order opened. */
  filesTabs: string[]
  /** The project whose Files tab fills the main area while `mode` is `files`. */
  activeFiles: string | null
  /** The view each session shows (its header's switch); its first until one is picked. */
  sessionViews: Record<string, SessionViewId>
  /** The page each project's Files tab shows: its files (the default) or its branch's history. */
  projectPages: Record<string, 'files' | 'history'>
  /** The code repo (by its name on the board) each project's History page follows; the first until one is picked. */
  historyRepos: Record<string, string>
  /** The status bar's branch picker, while it is open: for a board's code repo, by its name on the board. */
  branchPicker: { path: string; repo: string } | null
  /** Ctrl+P's file picker (`files`) or Ctrl+Shift+F's search (`grep`), over the window, for an owner. */
  picker: { kind: 'files' | 'grep'; owner: string; seed?: string } | null
  /** An image file opened from a Files view, shown in the lightbox (a data URL). */
  fileImage: string | null
}

/** A view of a session, as its header's switch names it. */
export type SessionViewId = 'conversation' | 'changes' | 'files' | 'terminal'

/** A file open in a Files view: the folder it was opened from (a root main gave) and its path there. */
export type FileRef = { dir: string; file: string }

/**
 * A Files view: its folder (`root`, picked among its roots), its open files and the one shown, and
 * the folders open in its file tree, per root.
 */
export type FileView = { root?: string; open: FileRef[]; active: number; folders?: Record<string, string[]> }

// Which window this is. The same page serves three: the main window; a session's own window
// (`?popout=<id>`), which shows that terminal alone; and a project's own window
// (`?project=<id>&board=<key>&view=<view>`), which shows that project's boards. Each has a store of
// its own, filled from the main process (src/main/projectwindows.ts says what each hears), and
// only the main window does what is done once for the app: keeping the layout, fronting a new
// session, closing a run that ended.
const query = new URLSearchParams(location.search)

/** The terminal this window shows alone, when it is a tab's pop-out rather than the main window. */
export const POPOUT = query.get('popout')

/** The project this window shows, when it is that project's own window rather than the main one. */
export const PROJECT = POPOUT ? null : query.get('project')

/** Whether a board's project is shown in this window: its own window has it, the main one the rest. */
export function ownsBoard(s: Pick<State, 'projectsOut'>, path: string): boolean {
  const project = projectIdOf(path)
  return PROJECT ? project === PROJECT : !s.projectsOut[project]
}

export const useStore = create<State>(() => ({
  ...loadPrefs(),
  // A project's window starts with no tab (its own comes with its boot) and on its board.
  // It shows no sessions: whichever mode the main window was left in, it is on its boards.
  ...(PROJECT ? { tabs: [], activeTab: null, mode: 'boards' as Mode } : {}),
  config: undefined,
  projects: [],
  tree: [],
  boards: {},
  commits: {},
  selected: {},
  filters: {},
  anchor: {},
  openCard: null,
  terminals: [],
  exited: {},
  terminalStatus: {},
  attention: [],
  hiddenSessions: [],
  sessionOrder: [],
  runStopping: [],
  poppedOut: [],
  cardsBarOpen: {},
  projectsOut: {},
  tabDragOut: false,
  archives: {},
  modal: null,
  toast: null,
  lastCommit: null,
  claude: null,
  update: null,
  agents: [],
  contextMenu: null,
  focusLinks: 0,
  themePreview: null,
  repo: null,
  cardMoves: {},
  changes: null,
  searchOpen: false,
  fileViews: {},
  unsaved: [],
  fileConflicts: [],
  filesTabs: [],
  activeFiles: null,
  sessionViews: {},
  projectPages: {},
  historyRepos: {},
  branchPicker: null,
  picker: null,
  fileImage: null,
}))

const set = useStore.setState
const get = useStore.getState

useStore.subscribe(state => {
  // The other windows share the main window's storage, and keep none of the layout: a project
  // window's boards' layout comes to this one through main, and is saved here (bootProject).
  if (POPOUT || PROJECT) return
  // A project in a window of its own keeps its tab for the next start: the app may quit while it is out.
  const out = Object.values(state.projectsOut)
    .sort((a, b) => a.index - b.index)
    .reduce((tabs, { tab, index }) => (tab ? [...tabs.slice(0, index), tab, ...tabs.slice(index)] : tabs), state.tabs)
  const prefs: UiPrefs = {
    mode: state.mode,
    tabs: out,
    activeTab: state.activeTab,
    activeTerminal: state.activeTerminal,
    views: state.views,
    recent: state.recent,
    sidebarWidth: state.sidebarWidth,
    sidebarCollapsed: state.sidebarCollapsed,
    filesTree: state.filesTree,
    filesTreeWidth: state.filesTreeWidth,
    expanded: state.expanded,
    foldedProjects: state.foldedProjects,
    noGuide: state.noGuide,
    collapsed: state.collapsed,
    folds: state.folds,
  }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    /* private storage: the layout simply is not remembered */
  }
})

// The last session's tab leaving the bar takes the main window back to its board: a session in
// front with none to show is a dead end (modeAfterTabs).
useStore.subscribe((now, before) => {
  if (POPOUT || PROJECT || now.mode !== 'agents') return
  const mode = modeAfterTabs(now.mode, sessionTabs(before).length, sessionTabs(now).length)
  if (mode !== now.mode) set({ mode })
})

// A session on screen has been seen: its attention mark goes.
useStore.subscribe(state => {
  const shown = sessionInFront(state)
  if (shown && state.attention.includes(shown)) set({ attention: state.attention.filter(t => t !== shown) })
})

// The board in front and its view are remembered: its view for when it next comes into a tab, and
// that it was in front for when a project's tabs fold into one. `recent` keeps the latest 50.
const RECENT_LIMIT = 50

useStore.subscribe(state => {
  const tab = state.tabs.find(t => t.path === state.activeTab)
  if (!tab || (state.views[tab.path] === tab.view && state.recent[0] === tab.path)) return
  set({
    views: { ...state.views, [tab.path]: tab.view },
    recent: [tab.path, ...state.recent.filter(p => p !== tab.path)].slice(0, RECENT_LIMIT),
  })
})

/** Claude is in the middle of a turn: working, or holding a tool call for a permission. */
function midTurn(status: TerminalStatus | undefined): boolean {
  return status === 'working' || status === 'permission'
}

/**
 * The tabs and the tab in front once `path` is shown in its project's tab (`showBoard`), in `view`
 * when given. A board shown takes the main area from a session.
 */
function shown(s: State, path: string, view?: ViewMode): Pick<State, 'tabs' | 'activeTab' | 'mode'> {
  // An archived board is only ever shown in the table view, the way in to what is archived.
  if (isArchivedBoard(s, path)) view = 'table'
  const tabs = showBoard(s.tabs, path, { view, views: s.views, fallback: 'board' })
  return { tabs, activeTab: path, mode: 'boards' }
}

/** A session brought to the front: it fills the main area, its tab lit (back in the bar if it was hidden). */
function fronted(s: State, id: string): Partial<State> {
  return { mode: 'agents', activeTerminal: id, hiddenSessions: s.hiddenSessions.filter(t => t !== id) }
}

type TabsOf = Pick<State, 'terminals' | 'sessionOrder' | 'hiddenSessions' | 'poppedOut'>

/** The sessions with a tab in the bar, in its order (`agentTabs`). */
export function sessionTabs(s: TabsOf): string[] {
  return agentTabs(s.terminals, s.sessionOrder, s.hiddenSessions, s.poppedOut)
}

/** The tab bar's rows of sessions (`tabRows`): a row per project, in the side panel's order. */
export function sessionRows(s: TabsOf & Pick<State, 'projects' | 'config'> & Partial<Pick<State, 'filesTabs'>>): TabRow[] {
  const known = new Map(s.terminals.map(t => [t.id, t]))
  const inBar = sessionTabs(s).flatMap(id => known.get(id) ?? [])
  const projects = inOrder(s.projects, p => p.id, s.config?.order?.projects).map(p => p.id)
  return tabRows(inBar, projects, s.filesTabs)
}

/** The session's tab in front, whether or not a session fills the main area: the one that was, else the latest. */
export function agentTabInFront(s: TabsOf & Pick<State, 'activeTerminal'>): string | null {
  return agentInFront(sessionTabs(s), s.activeTerminal)
}

/** The session filling the main area, if one does: the session's tab in front, while it is lit. */
export function sessionInFront(s: TabsOf & Pick<State, 'mode' | 'activeTerminal'>): string | null {
  return s.mode === 'agents' ? agentTabInFront(s) : null
}

/**
 * What is in front once the session `id` leaves the bar (closed, hidden, popped out): the tab
 * beside it on its row, and after the row's last one its project's board (`afterClose`). The board
 * takes the main area only from the session itself: with a board in front already, that one stays.
 */
function frontWithout(s: State, id: string): Pick<State, 'activeTerminal'> & Partial<Pick<State, 'mode' | 'activeTab'>> {
  const next = afterClose(sessionRows(s), id, agentTabInFront(s), project => !!projectTab(s.tabs, project))
  const tab = next.board ? projectTab(s.tabs, next.board) : undefined
  if (!tab || s.mode !== 'agents') return { activeTerminal: next.session }
  return { activeTerminal: null, mode: 'boards', activeTab: tab.path }
}

/** The sessions in the side panel's order: by project, in this machine's order, then the rest. */
export function sessionsInOrder(s: Pick<State, 'terminals' | 'projects' | 'config'>): PtyInfo[] {
  const projects = inOrder(s.projects, p => p.id, s.config?.order?.projects).map(p => p.id)
  return [...sessionsByProject(s.terminals, projects).values()].flat()
}

/** The sessions waiting for the person (your turn, a permission, an error), in the side panel's order. */
export function waitingSessions(s: Pick<State, 'terminals' | 'projects' | 'config' | 'terminalStatus' | 'exited'>): string[] {
  return sessionsInOrder(s)
    .filter(t => needsYou(s.terminalStatus[t.id], s.exited[t.id] !== undefined))
    .map(t => t.id)
}

// ---- back and forward through the tabs ----------------------------------------------------------

// Every way of showing a tab or a view (the tab bar, the side panel, a link, a menu) ends in the
// store, so the history is kept here rather than at each of them.
let history = emptyHistory()

function placeOf(state: State): Place | undefined {
  const tab = state.tabs.find(t => t.path === state.activeTab)
  return tab ? { path: tab.path, view: tab.view } : undefined
}

useStore.subscribe(state => {
  const place = placeOf(state)
  if (place) history = visit(history, place)
})

/** Mouse 4 (back) and 5 (forward), on Linux; on Windows they come as app commands from main. */
function navButtons(e: MouseEvent) {
  if (e.button !== 3 && e.button !== 4) return
  // Nothing else reacts to them: not the page's own history, not a terminal.
  e.preventDefault()
  e.stopPropagation()
  if (e.type === 'mouseup') actions.navigate(e.button === 3 ? -1 : 1)
}

// ---- terminal output: buffered until its xterm mounts -----------------------------------------

const ptyBuffers = new Map<string, string[]>()
const ptySinks = new Map<string, (data: string) => void>()

/**
 * Terminals this window takes over part-way (a pop-out's, or one docked back in the panel): their
 * xterm starts from what main kept of the output, and main sends the rest once it has asked.
 */
const reattach = new Set<string>()

export function attachTerminalSink(id: string, sink: (data: string) => void): () => void {
  let attached = true
  const start = () => {
    for (const chunk of ptyBuffers.get(id) ?? []) sink(chunk)
    ptyBuffers.delete(id)
    ptySinks.set(id, sink)
  }
  if (reattach.delete(id)) {
    void api.pty.attach(id).then(({ scrollback }) => {
      if (!attached) return
      // What came in before the answer is in the scrollback; what comes after, it was sent first.
      ptyBuffers.delete(id)
      sink(scrollback)
      start()
    })
  } else start()
  return () => {
    attached = false
    if (ptySinks.get(id) === sink) ptySinks.delete(id)
  }
}

/** Every terminal's output, to its xterm, or held until that mounts. */
function followTerminalOutput() {
  api.on.ptyData((id, data) => {
    const sink = ptySinks.get(id)
    if (sink) sink(data)
    else {
      const buffer = ptyBuffers.get(id) ?? []
      buffer.push(data)
      ptyBuffers.set(id, buffer)
    }
  })
}

/** A main process error as it reads on screen: Electron prefixes it with where it came from. */
/** A terminal running the run of a board's code repo (by its name on the board). */
export function sameRun(t: PtyInfo, boardKey: string, repo: string | undefined): boolean {
  return t.kind === 'run' && t.boardKey === boardKey && t.repo === repo
}

/** One run of a board's code repo, as `runStopping` names it. */
export function runKey(boardKey: string, repo: string): string {
  return `${boardKey}#${repo}`
}

export function errorText(error: unknown): string {
  return (error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

// ---- actions -----------------------------------------------------------------------------------

/**
 * What is asked before a session is ended from the window (its unsaved files, src/renderer/src/files.ts):
 * false keeps it.
 */
export const endingChecks: ((id: string) => Promise<boolean>)[] = []

export const actions = {
  async boot() {
    api.on.delta(applyDelta)
    api.on.boardMoved(carryBoardOver)
    api.on.treeChanged(() => void actions.refreshTree())
    api.on.boardCommitted((projectId, summary) => set({ lastCommit: { projectId, summary, at: Date.now() } }))
    api.on.ptyCreated(info => {
      set(s => ({ terminals: s.terminals.some(t => t.id === info.id) ? s.terminals : [...s.terminals, info] }))
      followSessionBoard(info)
      // A session just started (a tackle, a discussion, a shell, a run) comes to the front. A run's
      // Stop and Restart stay in reach: the status bar shows under a session too.
      set(s => fronted(s, info.id))
    })
    api.on.ptyUpdated(info => {
      set(s => withTerminal(s, info))
      followSessionBoard(info)
    })
    followTerminalOutput()
    api.on.ptyStatus((id, status) => {
      set(s => {
        const finished = s.terminalStatus[id] === 'working' && (status === 'waiting' || status === 'error')
        const unseen = sessionInFront(s) !== id
        const attention = s.attention.filter(t => t !== id)
        if (finished && unseen) attention.push(id)
        return { terminalStatus: { ...s.terminalStatus, [id]: status }, attention }
      })
    })
    api.on.ptyShow(id => {
      if (get().terminals.some(t => t.id === id)) set(s => fronted(s, id))
    })
    api.on.ptySeen(id => set(s => ({ attention: s.attention.filter(t => t !== id) })))
    api.on.ptyDocked(id => {
      // Output that was on its way before it left is in main's scrollback, which the xterm starts from.
      ptyBuffers.delete(id)
      reattach.add(id)
      set(s => {
        if (!s.terminals.some(t => t.id === id)) return s
        const back = { ...s, poppedOut: s.poppedOut.filter(t => t !== id) }
        return { poppedOut: back.poppedOut, ...fronted(back, id) }
      })
    })
    api.on.showCard(showCardHere)
    api.on.projectDocked(place => actions.projectBack(place))
    api.on.ptyExit((id, code) => {
      set(s => ({ exited: { ...s.exited, [id]: code }, attention: s.attention.filter(t => t !== id) }))
      // A run that was set to close when it ends, or one a newer run of its repo replaced already
      // (its end came late): a board keeps one run tab per repo.
      const ended = get().terminals.find(t => t.id === id)
      const replaced = (t: PtyInfo) => !!ended?.boardKey && sameRun(t, ended.boardKey, ended.repo) && t.id !== id
      if (ended?.closeOnExit || (ended?.kind === 'run' && get().terminals.some(replaced))) actions.closeTerminal(id)
      // An agent's update (`claude update`) finished: show the version it left.
      const title = get().terminals.find(t => t.id === id)?.title
      if (AGENTS.some(a => a.update && title === [a.bin, ...a.update].join(' '))) {
        void actions.refreshClaude()
        void actions.refreshAgents(true)
      }
    })
    api.on.syncStatus((projectId, sync) =>
      set(s => ({ projects: s.projects.map(p => (p.id === projectId ? { ...p, sync } : p)) })),
    )
    api.on.updateStatus(update => set({ update }))
    // A project window's layout: taken in here, and so saved with the rest.
    api.on.layoutChanged(change => set(s => applyLayoutChange(s, change)))
    api.on.navigate(dir => actions.navigate(dir === 'back' ? -1 : 1))
    if (!navigator.userAgent.includes('Windows')) {
      for (const type of ['mousedown', 'mouseup', 'auxclick']) window.addEventListener(type, navButtons as EventListener, true)
    }
    api.on.repoStatus((path, statuses) => set(s => (s.repo?.path === path ? { repo: { ...s.repo, statuses } } : s)))
    api.on.changes((id, data) => set(s => (s.changes?.id === id ? { changes: { id, data } } : s)))
    void actions.refreshClaude()
    void api.updates.status().then(update => set({ update }))
    void actions.refreshAgents()
    const config = await api.config.get()
    set({ config })
    await actions.afterProjectsLoaded()
    // A main window loaded again while projects were out (a reload) leaves their tabs out.
    for (const place of await api.windows.projects()) actions.projectLeft(place.project)
    // Sessions don't outlive the app: left on a session, it starts on its board unless one is there.
    set(s => ({ mode: modeAtStart(s.mode, sessionTabs(s).length) }))
  },

  async afterProjectsLoaded() {
    await actions.refreshTree()
    // Tabs saved before projects named boards by their path alone: they were the first project's.
    const first = get().projects[0]?.id
    const migrate = (p: string) => (p.includes(':') || !first ? p : `${first}:${p}`)
    set(s => ({
      tabs: s.tabs.map(t => ({ ...t, path: migrate(t.path) })),
      activeTab: s.activeTab ? migrate(s.activeTab) : null,
      expanded: s.expanded.map(migrate),
      collapsed: Object.fromEntries(Object.entries(s.collapsed).map(([k, v]) => [migrate(k), v])),
    }))
    const known = new Set(flatten(get().tree).map(n => n.path))
    const tabs = get().tabs.filter(t => known.has(t.path))
    let activeTab = get().activeTab
    if (!activeTab || !known.has(activeTab)) activeTab = tabs[0]?.path ?? null
    // A build that had a tab per board saved several of a project's: they fold into its one.
    set({ tabs: foldTabs(tabs, activeTab, get().recent), activeTab })
    for (const tab of get().tabs) await actions.loadBoard(tab.path)
  },

  /** Adds a project and opens its main board (made with it when the repo had none). */
  async addProject(opts: NewProject) {
    const id = await api.projects.add(opts)
    set({ config: await api.config.get() })
    await actions.refreshTree()
    set(s => ({ foldedProjects: s.foldedProjects.filter(p => p !== id) }))
    const main = get().projects.find(p => p.id === id)?.mainBoard
    if (main) await actions.openBoard(main)
    return id
  },

  /** Desktop notifications, and the program run when a terminal tab changes state (app settings). */
  async setNotify(notify: { desktop: boolean; command: string; permission: boolean }) {
    await api.config.setNotify({ desktop: notify.desktop, command: notify.command.trim() || undefined, permission: notify.permission })
    set({ config: await api.config.get() })
  },

  /** The work Claude account's config folder (app settings); empty: none. */
  async setWorkClaudeDir(dir: string) {
    await api.config.setWorkClaudeDir(dir.trim() || null)
    set({ config: await api.config.get() })
  },

  /** Where the card's Discuss opens (app settings). */
  /** Asks again which agent CLIs this machine has (`fresh`: the programs themselves, not the last answer). */
  async refreshAgents(fresh = false) {
    set({ agents: await api.agents.list(fresh) })
  },

  async setDefaultAgent(id: string | null) {
    await api.config.setDefaultAgent(id)
    set({ config: await api.config.get() })
  },

  async setProjectAgent(projectId: string, id: string | null) {
    await api.config.setProjectAgent(projectId, id)
    set({ config: await api.config.get() })
  },

  /**
   * A sibling list of the side panel dragged into a new order: saved in this machine's config and
   * shown at once. The keys of boards since gone drop out with it.
   */
  async reorder(kind: 'projects' | 'boards', siblings: string[]) {
    const config = get().config
    if (!config) return
    const known = new Set(kind === 'projects' ? get().projects.map(p => p.id) : flatten(get().tree).map(n => n.path))
    const list = reordered(config.order?.[kind], siblings, known)
    set({ config: { ...config, order: { ...config.order, [kind]: list } } })
    await api.config.setOrder({ [kind]: list })
  },

  async removeProject(id: string) {
    await api.projects.remove(id)
    set(s => ({
      projectsOut: Object.fromEntries(Object.entries(s.projectsOut).filter(([p]) => p !== id)),
      tabs: s.tabs.filter(t => !t.path.startsWith(`${id}:`)),
      activeTab: s.activeTab?.startsWith(`${id}:`) ? null : s.activeTab,
      openCard: s.openCard?.boardPath.startsWith(`${id}:`) ? null : s.openCard,
    }))
    set({ config: await api.config.get() })
    await actions.refreshTree()
  },

  async refreshTree() {
    const projects = await api.projects.list()
    const tree = projects.flatMap(p => p.boards)
    set({ projects, tree })
    for (const p of projects) void actions.loadArchive(p.id)
    // A board archived (here, or on another machine) leaves its tab, unless that tab is the table
    // view it is still shown in.
    for (const tab of get().tabs) if (tab.view !== 'table' && findNode(tree, tab.path)?.archived) actions.closeTab(tab.path)
    // A board renamed or edited on disk: reload the open ones.
    for (const path of Object.keys(get().boards)) {
      if (!flatten(tree).some(n => n.path === path)) {
        set(s => {
          const boards = { ...s.boards }
          delete boards[path]
          return { boards, tabs: s.tabs.filter(t => t.path !== path) }
        })
      }
    }
  },

  async loadBoard(path: string) {
    const board = await api.boards.load(path)
    set(s => withBoards(s, { ...s.boards, [path]: board }, [path]))
    void actions.loadCommits(path)
  },

  async loadCommits(path: string) {
    const commits = await api.git.cardCommits(path)
    set(s => ({ commits: { ...s.commits, [path]: commits } }))
  },

  /**
   * Shows a board in its project's tab (a new one when the project has none), in front of any
   * session. A board of a project in a window of its own (or, from a project's window, of another
   * project) is shown in that window instead, which comes to the front.
   */
  async openBoard(path: string, view?: ViewMode) {
    if (!ownsBoard(get(), path)) {
      await api.windows.show(path, { view })
      return
    }
    set(s => shown(s, path, view))
    if (!get().boards[path]) await actions.loadBoard(path)
    else void actions.loadCommits(path)
  },

  /**
   * Moves a board, its child boards with it, into another board of its project, at the end of
   * that board's flow (`into` null: out to the top level), and shows it there. What this window
   * kept under its key has followed it by then (`carryBoardOver`).
   */
  async moveBoardInto(path: string, into: string | null) {
    try {
      const key = await api.boards.moveInto(path, into)
      await actions.refreshTree()
      await actions.openBoard(key)
      const where = into ? `into “${findNode(get().tree, into)?.title ?? into}”` : 'out to the top level'
      actions.toast(`Moved “${findNode(get().tree, key)?.title ?? key}” ${where}`)
    } catch (e) {
      actions.toast(errorText(e), 'error')
    }
  },

  /**
   * Archives a board (its tab closes: it goes to the project's archive), or restores one,
   * which stays in front in the table it was restored from.
   */
  async archiveBoard(path: string, archived: boolean) {
    try {
      await api.boards.archive(path, archived)
      if (archived) actions.closeTab(path)
      await actions.refreshTree()
      if (get().boards[path]) await actions.loadBoard(path)
      const title = findNode(get().tree, path)?.title ?? path
      actions.toast(archived ? `Archived “${title}”: it is in the project's archive, in its settings.` : `Restored “${title}”`)
    } catch (e) {
      actions.toast((e as Error).message, 'error')
    }
  },

  closeTab(path: string) {
    set(s => {
      const index = s.tabs.findIndex(t => t.path === path)
      const tabs = s.tabs.filter(t => t.path !== path)
      const activeTab = s.activeTab === path ? (tabs[Math.max(0, index - 1)]?.path ?? null) : s.activeTab
      const openCard = s.openCard?.boardPath === path ? null : s.openCard
      return { tabs, activeTab, openCard }
    })
  },

  /** A project's tab clicked: its board comes to the front. */
  showTab(path: string) {
    set({ activeTab: path, mode: 'boards' })
  },

  /**
   * Opens a project's archive, the *Archive* section of its settings. A project in a window of its
   * own opens it there, over its boards.
   */
  async showArchive(projectId: string) {
    const s = get()
    if (!ownsBoard(s, `${projectId}:`)) {
      const main = s.projects.find(p => p.id === projectId)?.mainBoard
      if (main) await api.windows.show(main, { archive: true })
      return
    }
    void actions.loadArchive(projectId)
    await actions.openSettings('archive', { project: projectId })
  },

  /** Reads what a project has archived again; an answer overtaken by a later one is dropped. */
  async loadArchive(projectId: string) {
    const ticket = (archiveTickets.get(projectId) ?? 0) + 1
    archiveTickets.set(projectId, ticket)
    try {
      const archive = await api.projects.archive(projectId)
      if (archiveTickets.get(projectId) !== ticket) return
      set(s => ({ archives: { ...s.archives, [projectId]: archive } }))
    } catch {
      // A project removed meanwhile: it leaves the archives with it.
      set(s => {
        const { [projectId]: _, ...archives } = s.archives
        return { archives }
      })
    }
  },

  /** Takes a card out of the archive, back into the list it was in. */
  async restoreCard(boardPath: string, id: string) {
    const card = await actions.updateCard(boardPath, id, { archived: undefined })
    if (card) actions.toast(`Restored ${id}`)
  },

  /** Takes a list out of the archive, back into its board's flow with its cards (the board settings' Restore). */
  async restoreList(boardPath: string, listId: string) {
    try {
      if (!get().boards[boardPath]) await actions.loadBoard(boardPath)
      const board = get().boards[boardPath]
      const list = board?.meta.lists.find(l => l.id === listId)
      if (!board || !list) return
      await api.boards.updateMeta(boardPath, { lists: board.meta.lists.map(l => (l.id === listId ? { ...l, archived: undefined } : l)) })
      actions.toast(`Restored “${list.title}” to ${board.meta.title}`)
    } catch (error) {
      actions.toast(errorText(error), 'error')
    }
  },

  /**
   * Brings a session to the front of the main area, its tab lit, back in the bar if it was closed;
   * one in a window of its own has that window brought up instead.
   */
  showSession(id: string) {
    const s = get()
    const info = s.terminals.find(t => t.id === id)
    if (!info) return
    // A project's window draws no sessions: the main window (or the session's own) shows it.
    if (PROJECT) void api.pty.show(id)
    else if (s.poppedOut.includes(id)) void api.pty.popOut(info)
    else set(fronted(s, id))
  },

  /** *n waiting for you*: the next session waiting for the person, down the side panel. */
  showNextWaiting() {
    const s = get()
    const next = nextWaiting(waitingSessions(s), sessionInFront(s))
    if (next) actions.showSession(next)
  },

  /** Ctrl+`: from the board in front to the session shown last, and back (`otherMode`). */
  switchFront() {
    set(s => ({ mode: otherMode(s.mode, sessionTabs(s).length) }))
  },

  /** Puts a row's sessions' tabs in the order of `ids` (a tab dragged along its row). */
  reorderSessionTabs(ids: string[]) {
    set(s => ({ sessionOrder: reorderWithin(sessionTabs(s), ids) }))
  },

  /**
   * A session's tab closed (its ×): it hides while a program runs in it, which runs
   * on in the side panel; an idle shell, or one that ended, is ended.
   */
  async closeSessionTab(id: string) {
    const s = get()
    const exited = s.exited[id] !== undefined
    const status = s.terminalStatus[id]
    const running = exited || (status && status !== 'shell') ? null : await api.pty.running(id)
    if (closeTabAction({ exited, status, running }) !== 'end') return actions.hideSession(id)
    for (const check of endingChecks) if (!(await check(id))) return
    actions.closeTerminal(id)
  },

  /** Takes a session's tab out of the bar; the session runs on, listed in the side panel. */
  hideSession(id: string) {
    set(s => ({
      ...frontWithout(s, id),
      hiddenSessions: s.hiddenSessions.includes(id) ? s.hiddenSessions : [...s.hiddenSessions, id],
    }))
  },

  /**
   * Puts the project tabs named in the order of `paths` (a tab dragged along the last row, which
   * holds only the projects with no session): the others keep their places.
   */
  reorderTabs(paths: string[]) {
    set(s => {
      const all = s.tabs.map(t => t.path)
      return { tabs: inOrder(s.tabs, t => t.path, reorderWithin(all, paths)) }
    })
  },

  setView(path: string, view: ViewMode) {
    if (view !== 'table' && isArchivedBoard(get(), path)) return
    set(s => ({ tabs: s.tabs.map(t => (t.path === path ? { ...t, view } : t)) }))
  },

  /**
   * Back (-1) or forward (1) to the board and view shown before, passing over closed tabs: a board
   * shown before in its project's tab comes back into it.
   */
  navigate(dir: -1 | 1) {
    const s = get()
    const known = new Set(flatten(s.tree).map(n => n.path))
    const open = (path: string) => known.has(path) && hasPlace(s.tabs, path)
    const moved = step(history, dir, placeOf(s), open)
    if (!moved) return
    history = moved.history
    const { path, view } = moved.place
    set(shown(s, path, view as ViewMode))
    if (!s.boards[path]) void actions.loadBoard(path)
  },

  toggleExpanded(path: string) {
    set(s => ({
      expanded: s.expanded.includes(path) ? s.expanded.filter(p => p !== path) : [...s.expanded, path],
    }))
  },

  /**
   * Adds a card to the board's selection or takes it out. A selection started while one of the
   * board's cards is open starts from that card, so Ctrl+click on a second picks both.
   */
  toggleSelected(boardPath: string, id: string) {
    set(s => {
      let current = s.selected[boardPath] ?? []
      const open = openOn(s, boardPath)
      if (!current.length && open && open !== id) current = [open]
      const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id]
      return { selected: { ...s.selected, [boardPath]: next }, anchor: { ...s.anchor, [boardPath]: id } }
    })
  },

  /**
   * A Shift-click on a card: adds every card from the anchor to it, in the view's `order`, to the
   * board's selection. A selection started this way while a card is open runs from that card, as
   * a Ctrl+click's starts with it.
   */
  selectRange(boardPath: string, order: string[], id: string) {
    set(s => {
      const current = s.selected[boardPath] ?? []
      const anchor = (!current.length && openOn(s, boardPath)) || s.anchor[boardPath] || null
      const next = withRange(current, order, anchor, id)
      return { selected: { ...s.selected, [boardPath]: next }, anchor: { ...s.anchor, [boardPath]: id } }
    })
  },

  /** Links every two of the cards to each other, or with `unlink` takes every link between them away. */
  async linkSelected(boardPath: string, ids: string[], unlink = false) {
    const board = get().boards[boardPath]
    if (!board) return
    const patches = (unlink ? unlinkSelection : linkSelection)(board.cards, ids)
    await Promise.all(patches.map(p => actions.updateCard(boardPath, p.id, { links: p.links })))
  },

  clearSelection(boardPath: string) {
    set(s => {
      const { [boardPath]: _, ...anchor } = s.anchor
      return { selected: { ...s.selected, [boardPath]: [] }, anchor }
    })
  },

  /**
   * Clears the selection a board shows: its own and the one of every board under it, as a card
   * Ctrl-clicked in a child board's preview is on the child's.
   */
  clearSelectionUnder(boardPath: string) {
    for (const part of selectionUnder(get().selected, boardPath)) actions.clearSelection(part.path)
  },

  /**
   * Moves cards, each from its own board, to the end of a list of one board (`null`: onto its map
   * only), in the order given; the ones already there stay. One toast says where they went.
   */
  async moveCards(cards: CardAt[], toPath: string, list: string | null) {
    const target = get().boards[toPath]
    const ends = target && list !== null ? sortCards(target.cards.filter(c => c.list === list && !c.archived)) : []
    let pos = list !== null && target ? between(ends.at(-1)?.pos, undefined) : undefined
    let moved = 0
    let away = false
    for (const { path, id } of cards) {
      const card = get().boards[path]?.cards.find(c => c.id === id)
      if (!card || (path === toPath && card.list === list)) continue
      const at = pos
      if (pos !== undefined) pos = between(pos, undefined)
      if (path === toPath) {
        if (!(await actions.updateCard(path, id, at === undefined ? { list } : { list, pos: at }))) return
      } else {
        try {
          await api.cards.move(path, id, toPath, list, at)
        } catch (error) {
          actions.toast(errorText(error), 'error')
          break
        }
        if (get().openCard?.id === id) set({ openCard: null })
        away = true
      }
      moved++
    }
    if (away && get().boards[toPath]) await actions.loadBoard(toPath)
    if (!moved) return
    const board = findNode(get().tree, toPath)?.title ?? target?.meta.title ?? toPath
    const where = list === null ? `${board}'s map (ideas)` : `${board} › ${target?.meta.lists.find(l => l.id === list)?.title ?? list}`
    actions.toast(`Moved ${moved === 1 ? 'a card' : `${moved} cards`} to ${where}`)
  },

  /** Adds a label to every card given that hasn't it yet, each on its own board. */
  async labelCards(cards: CardAt[], label: string) {
    let changed = 0
    for (const { path, id } of cards) {
      const card = get().boards[path]?.cards.find(c => c.id === id)
      if (!card || card.labels.some(l => l.toLowerCase() === label.toLowerCase())) continue
      if (!(await actions.updateCard(path, id, { labels: [...card.labels, label] }))) return
      changed++
    }
    actions.toast(changed ? `Labelled ${changed === 1 ? 'a card' : `${changed} cards`} ${label}` : `Every card has ${label} already`)
  },

  /**
   * Archives every card given, each on its own board (the selection bar's Archive, the drag tray's),
   * with *Undo* on its toast: those cards and no others come back.
   */
  async archiveCards(cards: CardAt[]) {
    const archived: CardAt[] = []
    for (const { path, id } of cards) {
      const card = get().boards[path]?.cards.find(c => c.id === id)
      if (!card || card.archived) continue
      if (!(await actions.updateCard(path, id, { archived: true }))) break
      archived.push({ path, id })
    }
    if (!archived.length) return
    const text = archived.length === 1 ? `Archived ${archived[0].id}` : `Archived ${archived.length} cards`
    actions.toast(text, 'info', { label: 'Undo', run: () => void actions.unarchiveCards(archived) })
  },

  /**
   * Takes cards out of the archive, as the archive's Restore does each: an archived card keeps
   * its list and its place there, so it comes back where it was.
   */
  async unarchiveCards(cards: CardAt[]) {
    const restored: string[] = []
    for (const { path, id } of cards) {
      if (!get().boards[path]?.cards.find(c => c.id === id)?.archived) continue
      if (!(await actions.updateCard(path, id, { archived: undefined }))) break
      restored.push(id)
    }
    if (restored.length) actions.toast(restored.length === 1 ? `Restored ${restored[0]}` : `Restored ${restored.length} cards`)
  },

  setFilter(boardPath: string, text: string) {
    set(s => ({ filters: { ...s.filters, [boardPath]: text } }))
  },

  openCard(boardPath: string, id: string) {
    set({ openCard: { boardPath, id } })
  },

  /** Shows a card on its board, in the window its project is in. */
  async showCard(boardPath: string, id: string) {
    if (!ownsBoard(get(), boardPath)) {
      await api.windows.show(boardPath, { card: id })
      return
    }
    await actions.openBoard(boardPath)
    actions.openCard(boardPath, id)
  },

  closeCard() {
    set({ openCard: null })
  },

  /** Applies a card change at once, before the file write comes back as a delta. */
  patchLocal(boardPath: string, card: Card) {
    set(s => {
      const board = s.boards[boardPath]
      if (!board) return s
      const cards = sortCards([...board.cards.filter(c => c.id !== card.id), card])
      return withBoards(s, { ...s.boards, [boardPath]: { ...board, cards } }, [boardPath])
    })
  },

  setMapLocal(boardPath: string, map: LoadedBoard['map']) {
    set(s => {
      const board = s.boards[boardPath]
      return board ? { boards: { ...s.boards, [boardPath]: { ...board, map } } } : s
    })
  },

  async updateCard(boardPath: string, id: string, patch: Partial<Card>) {
    const board = get().boards[boardPath]
    const current = board?.cards.find(c => c.id === id)
    // The store ticks or unticks a card moved in or out of a complete list; shown here at once.
    if (current) actions.patchLocal(boardPath, { ...current, ...withMoveComplete(board.meta, current, patch) })
    try {
      return await api.cards.update(boardPath, id, patch)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      await actions.loadBoard(boardPath)
      return undefined
    }
  },

  /** Opens or closes a session's cards dropdown, or sets it to `open`. */
  toggleCardsBar(terminalId: string, open?: boolean) {
    set(s => ({ cardsBarOpen: { ...s.cardsBarOpen, [terminalId]: open ?? !s.cardsBarOpen[terminalId] } }))
  },

  async refreshClaude() {
    set({ claude: await api.claude.info() })
  },

  async updateClaude() {
    await api.claude.update(get().activeTab ?? undefined)
  },

  /** Runs an agent's own update in a terminal tab (the settings' Agents page). */
  async updateAgent(id: string) {
    try {
      await api.agents.update(id, get().activeTab ?? undefined)
      actions.toast(`Updating ${AGENTS.find(a => a.id === id)?.name ?? id} in a terminal tab`)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  },

  /**
   * Opens the settings window on a section. Its project and board scopes are the ones named, else
   * those of the board in front (a project named alone: its board in front, else its main board).
   * The board is loaded first, its settings being its board.json.
   */
  async openSettings(section: SettingsSection, where: { project?: string; board?: string } = {}) {
    const front = get().activeTab ?? undefined
    const board =
      where.board ??
      (!where.project || (front && projectIdOf(front) === where.project)
        ? front
        : get().projects.find(p => p.id === where.project)?.mainBoard)
    const project = where.project ?? (board ? projectIdOf(board) : undefined)
    if (board && !get().boards[board]) await actions.loadBoard(board).catch(() => undefined)
    // A config changed meanwhile (by another window) shows as it is.
    set({ config: await api.config.get(), modal: { kind: 'settings', section, project, board } })
  },

  /**
   * Installs the downloaded update and starts it again. A restart stops the terminals, Claude
   * sessions with them (each can be resumed from its card): with any running, it asks first.
   */
  async restartToUpdate() {
    const s = get()
    const running = s.terminals.filter(t => s.exited[t.id] === undefined)
    if (running.length) {
      const working = running.filter(t => midTurn(s.terminalStatus[t.id])).length
      const ok = await actions.confirm(
        'Restart to update?',
        `${running.length === 1 ? 'A terminal is' : `${running.length} terminals are`} still running${working ? `, Claude working in ${working}` : ''}. Restarting stops ${running.length === 1 ? 'it' : 'them'}: a Claude session can be resumed from its card afterwards.`,
        'Restart and update',
      )
      if (!ok) return
    }
    await api.updates.install()
  },

  async syncNow(projectId: string) {
    set(s => ({
      projects: s.projects.map(p => (p.id === projectId ? { ...p, sync: { ...p.sync, state: 'syncing' } } : p)),
    }))
    const status = await api.sync.now(projectId)
    if (status.state === 'conflict' || status.state === 'offline' || status.state === 'error') {
      actions.toast(status.message ?? status.state, 'error')
    }
  },

  /** A sync that stopped, looked at: a shell in the board repo, as one of the project's sessions. */
  async lookAtSync(projectId: string) {
    const project = get().projects.find(p => p.id === projectId)
    if (!project) return
    try {
      await api.pty.create({ title: `${project.name}: board repo`, boardPath: project.mainBoard ?? project.boards[0]?.path, cwd: project.root })
    } catch (error) {
      actions.toast(errorText(error), 'error')
    }
  },

  /** Follows a session's changes for its Changes view (null: none shown). */
  async watchChanges(info: PtyInfo | null) {
    set({ changes: info ? { id: info.id, data: get().changes?.id === info.id ? get().changes!.data : null } : null })
    const data = await api.changes.watch(info).catch(() => null)
    if (info && get().changes?.id === info.id) set({ changes: { id: info.id, data } })
  },

  /**
   * Follows a board's code repos in the status bar (null: none shown). Asked again for the board
   * it follows (its repos changed), it keeps what the bar shows until the answer. Only the latest
   * call's answer is kept: main answers an overtaken one with nothing, which may come last.
   */
  async watchRepo(path: string | null) {
    const ticket = ++repoTicket
    if ((get().repo?.path ?? null) !== path) set({ repo: path ? { path, statuses: [] } : null })
    const statuses = await api.git.watchRepo(path).catch(() => [])
    if (path && ticket === repoTicket && get().repo?.path === path) set(s => ({ repo: { ...s.repo!, statuses } }))
  },

  /** Pushes a code repo's branch (by its name on the board), once the person agrees to where it goes. */
  async pushRepo(path: string, name: string) {
    const statuses = get().repo?.path === path ? get().repo!.statuses : []
    const status = statuses.find(s => s.name === name)
    if (!status?.branch || !status.remote) return
    const what = status.upstream
      ? `${status.ahead} commit${status.ahead === 1 ? '' : 's'} go${status.ahead === 1 ? 'es' : ''} to ${status.upstream}.`
      : `${status.branch} has no upstream yet: it goes to ${status.remote} as ${status.remote}/${status.branch}, which becomes its upstream.`
    // Several repos: the question names the one it is about.
    const where = statuses.length > 1 ? ` (${name})` : ''
    const ok = await actions.confirm(`Push ${status.branch} to ${status.remote}${where}?`, `${what} Nothing is committed.`, 'Push')
    if (!ok) return
    await actions.repoOperation(path, name, 'push', async () => {
      const after = await api.git.push(path, name)
      actions.toast(`Pushed ${status.branch} to ${status.remote}${where}`)
      return after
    })
  },

  /** Pulls a code repo's upstream (by its name on the board), fast-forward only. */
  async pullRepo(path: string, name: string) {
    await actions.repoOperation(path, name, 'pull', async () => {
      const { status, pulled } = await api.git.pull(path, name)
      actions.toast(pulled ? `Pulled ${pulled} commit${pulled === 1 ? '' : 's'}` : 'Already up to date')
      void actions.loadCommits(path)
      return status
    })
  },

  /**
   * Switches a code repo's checkout (by its name on the board) to a branch: one of its own, a
   * remote's, or a new one at HEAD. An agent's session working in that checkout (not in a worktree
   * of its own) would find its files changed under it: that asks first.
   */
  async switchBranch(path: string, name: string, branch: string, how: SwitchHow) {
    const s = get()
    const status = s.repo?.path === path ? s.repo.statuses.find(r => r.name === name) : undefined
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
    const inside = status
      ? s.terminals.filter(
          t => !t.worktree && t.kind !== 'shell' && t.kind !== 'run' && t.kind !== 'cloud' && s.exited[t.id] === undefined && norm(t.cwd) === norm(status.repo),
        )
      : []
    const target = how === 'remote' ? branch.slice(branch.indexOf('/') + 1) : branch
    if (inside.length) {
      const which = inside.length === 1 ? `A session (${inside[0].title}) works` : `${inside.length} sessions work`
      const ok = await actions.confirm(
        `Switch ${name} to ${target}?`,
        `${which} in this checkout, not in a worktree of its own: its files change under it.`,
        'Switch',
      )
      if (!ok) return
    }
    const where = (s.repo?.statuses.length ?? 0) > 1 ? ` (${name})` : ''
    await actions.repoOperation(path, name, 'switch', async () => {
      const after = await api.git.switchBranch(path, name, branch, how)
      actions.toast(how === 'create' ? `Made ${target} and switched to it${where}` : `Switched to ${target}${where}`)
      void actions.loadCommits(path)
      return after
    })
  },

  /** Opens the status bar's branch picker for a code repo of a board, by its name on the board. */
  openBranchPicker(path: string, repo: string) {
    set({ branchPicker: { path, repo }, picker: null, searchOpen: false, contextMenu: null })
  },

  /** Shows a project's Files tab on its History page, following one of its board's code repos. */
  showHistory(projectId: string, repo?: string) {
    // As showFilesTab (files.ts) opens it.
    set(s => ({
      filesTabs: s.filesTabs.includes(projectId) ? s.filesTabs : [...s.filesTabs, projectId],
      activeFiles: projectId,
      mode: 'files',
      projectPages: { ...s.projectPages, [projectId]: 'history' },
      ...(repo ? { historyRepos: { ...s.historyRepos, [projectId]: repo } } : {}),
    }))
  },

  /** Shows a project's Files tab on one of its pages. */
  showProjectPage(projectId: string, page: 'files' | 'history') {
    set(s => ({ projectPages: { ...s.projectPages, [projectId]: page } }))
  },

  /** A push or pull in one repo: the status bar's buttons wait for it, and what went wrong is a toast. */
  async repoOperation(path: string, name: string, op: 'push' | 'pull' | 'switch', run: () => Promise<RepoStatus | null>) {
    const mark = (next: Partial<NonNullable<State['repo']>>) =>
      set(s => (s.repo?.path === path ? { repo: { ...s.repo, ...next } } : s))
    mark({ busy: { repo: name, op } })
    try {
      const status = await run()
      // The status as read after it, in the repo's place under the board's name for it.
      const statuses = get().repo?.statuses ?? []
      mark({ statuses: statuses.map(s => (status && s.name === name ? { ...status, name } : s)), busy: undefined })
    } catch (error) {
      mark({ busy: undefined })
      actions.toast(errorText(error), 'error')
    }
  },

  /**
   * Runs the run command of one of the board's code repos, in place of the tab its last run left:
   * there is one run per repo, and a run that ended keeps its tab only until the next one.
   */
  async runProject(path: string, repo: string) {
    const s = get()
    for (const t of s.terminals) if (sameRun(t, path, repo) && s.exited[t.id] !== undefined) actions.closeTerminal(t.id)
    try {
      await api.run.start(path, repo)
    } catch (error) {
      actions.toast(errorText(error), 'error')
    }
  },

  /** Stops the run of one of the board's code repos; with `again`, starts it once it has ended. */
  async stopProject(path: string, repo: string, again = false) {
    const key = runKey(path, repo)
    set(s => ({ runStopping: [...s.runStopping, key] }))
    try {
      await api.run.stop(path, repo)
    } finally {
      set(s => ({ runStopping: s.runStopping.filter(k => k !== key) }))
    }
    if (again) await actions.runProject(path, repo)
  },

  dismissRenumbered(projectId: string) {
    void api.projects.dismissRenumbered(projectId)
  },

  async addGuide(projectId: string) {
    try {
      await api.projects.addGuide(projectId)
      await actions.refreshTree()
      actions.toast('Added CLAUDE.md to the board repo')
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  },

  copy(text: string, what = text) {
    api.clipboard.write(text)
    actions.toast(`Copied ${what}`)
  },

  selectMany(boardPath: string, ids: string[]) {
    set(s => ({ selected: { ...s.selected, [boardPath]: ids } }))
  },

  toggleCollapsed(boardPath: string, listId: string) {
    set(s => {
      const current = s.collapsed[boardPath] ?? []
      const next = current.includes(listId) ? current.filter(x => x !== listId) : [...current, listId]
      return { collapsed: { ...s.collapsed, [boardPath]: next } }
    })
  },

  /** Folds a list of a child board's preview, or unfolds it. */
  setFold(boardPath: string, listId: string, folded: boolean) {
    set(s => ({ folds: { ...s.folds, [boardPath]: { ...s.folds[boardPath], [listId]: folded } } }))
  },

  /** A new order of a board's lists and child boards: on screen at once, then written. */
  async setFlow(boardPath: string, children: FlowEntry[]) {
    set(s => {
      const board = s.boards[boardPath]
      return board ? { boards: { ...s.boards, [boardPath]: { ...board, meta: patchMeta(board.meta, { children }) } } } : s
    })
    try {
      await api.boards.updateMeta(boardPath, { children })
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      await actions.loadBoard(boardPath)
    }
  },

  /** The order a list keeps its cards in, from now on. */
  async setListSort(boardPath: string, listId: string, sort: ListSort) {
    const board = get().boards[boardPath]
    if (!board) return
    await actions.setLists(boardPath, board.meta.lists.map(l => (l.id === listId ? { ...l, sort } : l)))
  },

  /** New list order (or titles) for a board: on screen at once, then written. */
  async setLists(boardPath: string, lists: ListDef[]) {
    set(s => {
      const board = s.boards[boardPath]
      return board ? { boards: { ...s.boards, [boardPath]: { ...board, meta: { ...board.meta, lists } } } } : s
    })
    try {
      await api.boards.updateMeta(boardPath, { lists })
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      await actions.loadBoard(boardPath)
    }
  },

  /** Moves a card to a list on this board or another one; follows it to its new board. */
  async moveCard(fromPath: string, id: string, toPath: string, list: string | null, pos?: number) {
    try {
      if (fromPath === toPath) {
        await actions.updateCard(fromPath, id, pos === undefined ? { list } : { list, pos })
        return
      }
      // Shown on its new board at once (a drag into a child board's preview lands there), then written.
      set(s => {
        const from = s.boards[fromPath]
        const to = s.boards[toPath]
        const card = from?.cards.find(c => c.id === id)
        if (!from || !to || !card) return s
        const moved = { ...card, list, ...(pos === undefined ? {} : { pos }) }
        return withBoards(
          s,
          {
            ...s.boards,
            [fromPath]: { ...from, cards: from.cards.filter(c => c.id !== id) },
            [toPath]: { ...to, cards: sortCards([...to.cards.filter(c => c.id !== id), moved]) },
          },
          [fromPath, toPath],
        )
      })
      await api.cards.move(fromPath, id, toPath, list, pos)
      if (get().openCard?.id === id) set({ openCard: null })
      if (get().boards[toPath]) await actions.loadBoard(toPath)
      const target = findNode(get().tree, toPath)
      actions.toast(`Moved ${id} to ${target?.title ?? toPath}`)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      if (get().boards[fromPath]) await actions.loadBoard(fromPath)
      if (get().boards[toPath]) await actions.loadBoard(toPath)
    }
  },

  /** A message at the window's foot for a few seconds; one with an action stays longer, to reach it. */
  toast(text: string, tone: 'info' | 'error' = 'info', action?: ToastAction) {
    set({ toast: { text, tone, ...(action ? { action } : {}) } })
    const shown = get().toast
    setTimeout(() => {
      if (get().toast === shown) set({ toast: null })
    }, tone === 'error' || action ? 7000 : 3500)
  },

  /** A toast's action clicked: it runs once, and the toast goes. */
  toastAction() {
    const action = get().toast?.action
    set({ toast: null })
    action?.run()
  },

  /** Search everywhere: opened from the side panel's field or Ctrl+K, over every project. */
  openSearch(open = true) {
    set({ searchOpen: open, contextMenu: null })
  },

  setModal(modal: Modal | null) {
    set({ modal })
  },

  confirm(title: string, body: string, confirm: string): Promise<boolean> {
    return new Promise(resolve => {
      set({
        modal: {
          kind: 'confirm',
          title,
          body,
          confirm,
          onConfirm: () => resolve(true),
        },
      })
      const unsub = useStore.subscribe(state => {
        if (state.modal?.kind !== 'confirm') {
          unsub()
          resolve(false)
        }
      })
    })
  },

  /**
   * The confirmation of a tackle of several cards: Start, Trust it (the folders untrusted, which
   * starts nothing), or null for Cancel.
   */
  askTackle(ask: TackleAsk): Promise<'start' | 'trust' | null> {
    return new Promise(resolve => {
      set({ modal: { kind: 'tackle', ...ask, onStart: () => resolve('start'), onTrust: () => resolve('trust') } })
      const unsub = useStore.subscribe(state => {
        if (state.modal?.kind !== 'tackle') {
          unsub()
          resolve(null)
        }
      })
    })
  },

  /** A question with two answers besides Cancel: which one was picked, or null for Cancel. */
  choose(title: string, body: string, confirm: string, alt: string): Promise<'confirm' | 'alt' | null> {
    return new Promise(resolve => {
      set({
        modal: {
          kind: 'confirm',
          title,
          body,
          confirm,
          onConfirm: () => resolve('confirm'),
          alt,
          onAlt: () => resolve('alt'),
        },
      })
      const unsub = useStore.subscribe(state => {
        if (state.modal?.kind !== 'confirm') {
          unsub()
          resolve(null)
        }
      })
    })
  },

  async newTerminal(boardPath?: string) {
    await api.pty.create({ title: 'shell', boardPath })
  },

  /** A shell in one of a board's code repos, from its box in the status bar. */
  async repoTerminal(boardPath: string, dir: string, title: string) {
    try {
      await api.pty.create({ title, boardPath, cwd: dir })
    } catch (error) {
      actions.toast(errorText(error), 'error')
    }
  },

  /**
   * Ends a session on request (its menu, a middle click on its row or its tab), asking first when
   * that would stop something running in it; with `always`, asking first whatever runs in it, short
   * of a session that already ended. A middle click on a tab asks always: it lands on the bar by
   * slip more easily than a menu item does, and the × beside it only hides a running session.
   */
  async requestCloseTerminal(id: string, always = false) {
    const s = get()
    const title = s.terminals.find(t => t.id === id)?.title ?? 'terminal'
    let busy: string | null = null
    if (s.exited[id] === undefined) {
      const status = s.terminalStatus[id]
      // Claude at its prompt is not stopped mid-way: its session resumes later.
      if (midTurn(status)) busy = 'Claude is working in it. Closing stops its turn part-way.'
      else if (status !== 'waiting' && status !== 'error') {
        const running = await api.pty.running(id)
        if (running) busy = `${running} is still running in it. Closing stops it.`
      }
    }
    if (always && !busy && s.exited[id] === undefined) busy = 'The session ends, and its tab and its row in the side panel go.'
    if (busy && !(await actions.confirm(`Close “${title}”?`, busy, 'Close terminal'))) return
    for (const check of endingChecks) if (!(await check(id))) return
    actions.closeTerminal(id)
  },

  /** Ends a session at once; when its tab was in front, the one beside it takes its place (`frontWithout`). */
  closeTerminal(id: string) {
    api.pty.kill(id)
    set(s => {
      const { [id]: _, ...terminalStatus } = s.terminalStatus
      const { [id]: __, ...cardMoves } = s.cardMoves
      return {
        terminals: s.terminals.filter(t => t.id !== id),
        terminalStatus,
        cardMoves,
        poppedOut: s.poppedOut.filter(t => t !== id),
        attention: s.attention.filter(t => t !== id),
        hiddenSessions: s.hiddenSessions.filter(t => t !== id),
        sessionOrder: s.sessionOrder.filter(t => t !== id),
        ...frontWithout(s, id),
      }
    })
    ptyBuffers.delete(id)
    ptySinks.delete(id)
    reattach.delete(id)
  },

  /**
   * Moves a session into a window of its own; its program runs on, and it stays listed in the side
   * panel. Closing that window, or *Back in the window*, brings it back to the front here. A
   * session already out has its window brought up.
   */
  popOutTerminal(id: string) {
    const info = get().terminals.find(t => t.id === id)
    if (!info) return
    set(s => ({
      poppedOut: s.poppedOut.includes(id) ? s.poppedOut : [...s.poppedOut, id],
      attention: s.attention.filter(t => t !== id),
      // It leaves the bar: the tab beside it comes to the front.
      ...frontWithout(s, id),
    }))
    void api.pty.popOut(info)
  },

  /** *Back in the window*: closes a session's own window, which brings the session back here. */
  dockTerminal(id: string) {
    void api.pty.dock(id)
  },

  /**
   * Moves a project into a window of its own, on the board and view its tab shows (its main board
   * when it has no tab): its tab leaves the tab bar until the window closes. A project already out
   * has its window brought up.
   */
  popOutProject(id: string) {
    const s = get()
    if (s.projectsOut[id]) {
      void api.windows.raiseProject(id)
      return
    }
    const tab = projectTab(s.tabs, id)
    const board = tab?.path ?? s.projects.find(p => p.id === id)?.mainBoard
    if (!board) return
    const view = tab?.view ?? s.views[board] ?? 'board'
    actions.projectLeft(id)
    void api.windows.popOutProject({ project: id, board, view })
  },

  /** A project went into a window of its own: its tab leaves the bar, the tab beside it in front. */
  projectLeft(id: string) {
    const s = get()
    const index = s.tabs.findIndex(t => projectIdOf(t.path) === id)
    const tab = s.tabs[index]
    if (tab) actions.closeTab(tab.path)
    set(s => ({
      projectsOut: { ...s.projectsOut, [id]: { tab, index: index < 0 ? s.tabs.length : index } },
      openCard: s.openCard && projectIdOf(s.openCard.boardPath) === id ? null : s.openCard,
    }))
  },

  /**
   * A project's window closed (its *Back in the window*, or its close button): its tab comes back
   * where it was in the bar, in front, on the board and view the window was left on.
   */
  async projectBack(place: ProjectPlace) {
    const left = get().projectsOut[place.project]
    const view = (['board', 'map', 'table'].includes(place.view) ? place.view : 'board') as ViewMode
    set(s => {
      const projectsOut = { ...s.projectsOut }
      delete projectsOut[place.project]
      const tabs = s.tabs.filter(t => projectIdOf(t.path) !== place.project)
      const at = Math.min(left?.index ?? tabs.length, tabs.length)
      tabs.splice(at, 0, { path: place.board, view })
      return { projectsOut, tabs, activeTab: place.board, mode: 'boards' as Mode }
    })
    if (!get().boards[place.board]) await actions.loadBoard(place.board)
    else void actions.loadCommits(place.board)
  },

  /**
   * A project's row in the side panel clicked: its own window comes to the front when it has one,
   * else its main board is shown here.
   */
  async showProject(id: string) {
    if (get().projectsOut[id]) {
      await api.windows.raiseProject(id)
      return
    }
    const main = get().projects.find(p => p.id === id)?.mainBoard
    if (main) await actions.openBoard(main)
  },

  /** *Back in the window*, from the main window: closes the project's own window. */
  dockProject(id: string) {
    void api.windows.dockProject(id)
  },

  /**
   * A project's own window: the project's boards, on the board and view its tab was showing, kept
   * current by the same events as the main window's. None of the main window's once-only reactions
   * are taken here (fronting a new session, closing a run that ended, seen marks, the layout).
   */
  async bootProject(id: string, board: string, view: ViewMode) {
    api.on.delta(applyDelta)
    api.on.boardMoved(carryBoardOver)
    api.on.treeChanged(() => void actions.refreshTree())
    api.on.boardCommitted((projectId, summary) => set({ lastCommit: { projectId, summary, at: Date.now() } }))
    api.on.syncStatus((projectId, sync) =>
      set(s => ({ projects: s.projects.map(p => (p.id === projectId ? { ...p, sync } : p)) })),
    )
    // The sessions, for what the cards say of theirs (one still running, a run's Stop).
    api.on.ptyCreated(info => {
      set(s => ({ terminals: s.terminals.some(t => t.id === info.id) ? s.terminals : [...s.terminals, info] }))
      // A session started from here (a Tackle, a Discuss or a Run in this window, the one in front)
      // comes to the front where sessions are shown: the main window, which comes up with it.
      if (document.hasFocus()) void api.pty.show(info.id)
    })
    api.on.ptyUpdated(info => set(s => withTerminal(s, info)))
    api.on.ptyStatus((t, status) => set(s => ({ terminalStatus: { ...s.terminalStatus, [t]: status } })))
    api.on.ptyExit((t, code) => set(s => ({ exited: { ...s.exited, [t]: code } })))
    api.on.showCard(showCardHere)
    api.on.navigate(dir => actions.navigate(dir === 'back' ? -1 : 1))
    if (!navigator.userAgent.includes('Windows')) {
      for (const type of ['mousedown', 'mouseup', 'auxclick']) window.addEventListener(type, navButtons as EventListener, true)
    }
    api.on.repoStatus((path, statuses) => set(s => (s.repo?.path === path ? { repo: { ...s.repo, statuses } } : s)))
    api.on.changes((id, data) => set(s => (s.changes?.id === id ? { changes: { id, data } } : s)))
    void actions.refreshClaude()
    void actions.refreshAgents()
    void api.pty.list().then(terminals => set({ terminals }))
    set({ config: await api.config.get(), tabs: [{ path: board, view }], activeTab: board })
    await actions.refreshTree()
    await actions.loadBoard(board)
    // Where it is goes to main as it changes, for its tab to come back there.
    let reported = ''
    const report = (s: State) => {
      const tab = s.tabs.find(t => t.path === s.activeTab)
      const key = tab ? `${tab.path}\n${tab.view}` : ''
      if (!tab || key === reported) return
      reported = key
      api.windows.moved({ project: id, board: tab.path, view: tab.view })
    }
    report(get())
    useStore.subscribe(report)
    // Its boards' layout (a list collapsed, a preview folded, a view) goes to main, which the main
    // window saves: this window doesn't write the layout itself, as it holds none of the tabs.
    // Another window's change, taken in here, is not sent back.
    let taking = false
    api.on.layoutChanged(change => {
      taking = true
      try {
        set(s => applyLayoutChange(s, change))
      } finally {
        taking = false
      }
    })
    useStore.subscribe((now, before) => {
      if (taking) return
      const change = layoutChange(before, now, path => projectIdOf(path) === id)
      if (change) api.windows.layout(change)
    })
  },

  /** A pop-out's window: the one terminal it shows, and the projects for that terminal's colours. */
  async bootPopout(id: string) {
    followTerminalOutput()
    api.on.ptyStatus((t, status) => t === id && set(s => ({ terminalStatus: { ...s.terminalStatus, [t]: status } })))
    api.on.ptyExit((t, code) => t === id && set(s => ({ exited: { ...s.exited, [t]: code } })))
    // Its Changes view, switched to in its header as in the main window.
    api.on.changes((t, data) => set(s => (s.changes?.id === t ? { changes: { id: t, data } } : s)))
    // Its Conversation's cards bar and card moves: the session's board, kept current, from now on.
    api.on.delta(applyDelta)
    api.on.ptyUpdated(info => {
      if (info.id !== id) return
      set(s => withTerminal(s, info))
      followSessionBoard(info)
    })
    void api.projects.list().then(projects => set({ projects }))
    // The xterm mounts once the tab is known, and attaching answers it: so the attach is its own.
    const { info, status } = await api.pty.attach(id)
    if (!info) return
    reattach.add(id)
    followSessionBoard(info)
    document.title = info.title
    set(s => ({
      terminals: [info],
      activeTerminal: id,
      mode: 'agents',
      terminalStatus: status ? { ...s.terminalStatus, [id]: status } : s.terminalStatus,
    }))
  },
}

/** A board (a card on it, or its project's archive) another window or a session asked this window to show. */
async function showCardHere(boardPath: string, opts: BoardShow): Promise<void> {
  if (opts.archive) {
    await actions.showArchive(projectIdOf(boardPath))
    return
  }
  await actions.openBoard(boardPath, opts.view as ViewMode | undefined)
  if (opts.card && ownsBoard(get(), boardPath)) actions.openCard(boardPath, opts.card)
}

/**
 * Deltas that came in since the last render. A burst (a whole board's cards written at once, by a
 * triage or a sync) arrives as hundreds of deltas; applied one by one, each re-rendered every board
 * and re-sorted its lists, and React gave up on the chain of renders. Batched, a burst is a few.
 */
let pendingDeltas: BoardDelta[] = []
const DELTA_BATCH_MS = 20

function applyDelta(delta: BoardDelta): void {
  if (!pendingDeltas.length) setTimeout(flushDeltas, DELTA_BATCH_MS)
  pendingDeltas.push(delta)
}

function flushDeltas(): void {
  const deltas = pendingDeltas
  pendingDeltas = []
  set(s => {
    const boards = { ...s.boards }
    for (const delta of deltas) {
      const board = boards[delta.path]
      if (!board) continue
      const changed = new Set(delta.cards.map(c => c.id))
      const removed = new Set(delta.removed)
      const cards = [...board.cards.filter(c => !changed.has(c.id) && !removed.has(c.id)), ...delta.cards]
      boards[delta.path] = { ...board, cards, meta: delta.meta ?? board.meta, map: delta.map ?? board.map }
    }
    const paths = new Set(deltas.map(d => d.path))
    for (const path of paths) {
      if (boards[path]) boards[path] = { ...boards[path], cards: sortCards(boards[path].cards) }
    }
    return withBoards(s, boards, paths)
  })
  for (const path of new Set(deltas.filter(d => d.meta).map(d => d.path))) void actions.loadBoard(path)
  // A card or list archived or restored anywhere (here, a session, a sync) shows in the project's
  // archive and its count; every board's changes come here, loaded or not.
  for (const project of new Set(deltas.map(d => projectIdOf(d.path)))) void actions.loadArchive(project)
}

/** The latest `watchRepo` asked for: only its answer is kept. */
let repoTicket = 0

/** Per project, the latest `loadArchive` asked for: only its answer is kept. */
const archiveTickets = new Map<string, number>()

/**
 * The store's boards replaced by `boards`, whose `paths` changed, and those boards' selections
 * pruned of the cards that left them or were archived. Every change of a board's cards (a load, a
 * delta from main, a change applied ahead of its write) lands through here, so a card archived or
 * moved away from anywhere (a menu, the drag tray, a session) leaves the selection with it.
 */
/**
 * A board moved within its project (`moveBoardInto`, from this window or another), its child
 * boards with it: everything this window keeps under their keys follows them to the new ones (the
 * tab and its history, the views, folds and collapsed lists, the recent boards, the selection and
 * filters, the open card, a dialog on it), so the board is where it was left, under its new key.
 * It comes before the tree that no longer has the old keys, which would otherwise close the tab.
 * The sessions started on it keep the key they were started with, as after a move to another
 * project. The boards are read again, as their code repos may come from their new parent.
 */
function carryBoardOver(from: string, to: string) {
  const move = (p: string) => movedPath(p, from, to)
  const modal = (m: Modal | null): Modal | null => {
    if (m?.kind === 'newBoard') return { ...m, parent: move(m.parent) }
    if (m?.kind === 'deleteBoard') return { ...m, path: move(m.path) }
    if (m?.kind === 'settings' && m.board) return { ...m, board: move(m.board) }
    return m
  }
  set(s => ({
    tabs: s.tabs.map(t => (isUnder(t.path, from) ? { ...t, path: move(t.path) } : t)),
    activeTab: s.activeTab && move(s.activeTab),
    projectsOut: Object.fromEntries(
      Object.entries(s.projectsOut).map(([id, out]) => [id, out.tab ? { ...out, tab: { ...out.tab, path: move(out.tab.path) } } : out]),
    ),
    views: rekeyRecord(s.views, from, to),
    recent: s.recent.map(move),
    expanded: s.expanded.map(move),
    collapsed: rekeyRecord(s.collapsed, from, to),
    folds: rekeyRecord(s.folds, from, to),
    boards: Object.fromEntries(Object.entries(s.boards).map(([k, b]) => (isUnder(k, from) ? [move(k), { ...b, path: move(k) }] : [k, b]))),
    commits: rekeyRecord(s.commits, from, to),
    selected: rekeyRecord(s.selected, from, to),
    filters: rekeyRecord(s.filters, from, to),
    anchor: rekeyRecord(s.anchor, from, to),
    openCard: s.openCard && { ...s.openCard, boardPath: move(s.openCard.boardPath) },
    modal: modal(s.modal),
    repo: s.repo && { ...s.repo, path: move(s.repo.path) },
  }))
  history = { ...history, places: history.places.map(p => ({ ...p, path: move(p.path) })) }
  for (const path of Object.keys(get().boards)) if (isUnder(path, to)) void actions.loadBoard(path).catch(() => {})
}

function withBoards(
  s: State,
  boards: Record<string, LoadedBoard>,
  changed: Iterable<string>,
): Pick<State, 'boards' | 'selected'> & Partial<Pick<State, 'cardMoves'>> {
  const paths = [...changed]
  let selected = s.selected
  const cardMoves = recordMoves(s, boards, paths)
  for (const path of paths) {
    const current = s.selected[path]
    if (!current?.length) continue
    const next = pruneSelection(current, s.boards[path]?.cards, boards[path]?.cards ?? [])
    if (next !== current) selected = { ...selected, [path]: next }
  }
  return cardMoves ? { boards, selected, cardMoves } : { boards, selected }
}

/** Whether a terminal runs an agent's session here, whose cards' moves its Conversation view shows. */
const holdsCards = (t: PtyInfo) => (t.kind === 'local' || t.kind === 'local-worktree') && !!t.boardKey && !!t.cardIds?.length

let moveCount = 0

/** A session's moves with more added, the oldest dropped past what is kept. */
function addMoves(all: Record<string, CardMove[]>, terminal: string, moves: Omit<CardMove, 'id' | 'at'>[]): Record<string, CardMove[]> {
  const at = new Date().toISOString()
  const added = moves.map(m => ({ ...m, id: `move:${++moveCount}`, at }))
  return { ...all, [terminal]: [...(all[terminal] ?? []), ...added].slice(-KEPT_MOVES) }
}

/**
 * The card moves a change of boards makes, for each session holding a card that moved: its list
 * changed, or it was archived or restored. A board seen for the first time moves nothing. Every
 * change of a board's cards comes through `withBoards`, whoever made it (the window ahead of its
 * write, a delta from main for a board tool's or a hand edit's), so each move is seen once: the
 * delta that follows the window's own change finds the card already there.
 */
function recordMoves(s: State, boards: Record<string, LoadedBoard>, paths: string[]): Record<string, CardMove[]> | undefined {
  let all: Record<string, CardMove[]> | undefined
  for (const path of paths) {
    const before = s.boards[path]
    const after = boards[path]
    if (!before || !after || before.cards === after.cards) continue
    for (const t of s.terminals) {
      if (t.boardKey !== path || !holdsCards(t)) continue
      const moves: Omit<CardMove, 'id' | 'at'>[] = []
      for (const id of t.cardIds!) {
        const was = before.cards.find(c => c.id === id)
        const now = after.cards.find(c => c.id === id)
        const move = was && now && cardMove(after.meta, was, now)
        if (move) moves.push(move)
      }
      if (moves.length) all = addMoves(all ?? s.cardMoves, t.id, moves)
    }
  }
  return all
}

/**
 * A terminal's tab updated, and the cards its session took or let go of since (a board tool's
 * `adopt_card` or `release_card`), each as a line of its conversation.
 */
function withTerminal(s: State, info: PtyInfo): Pick<State, 'terminals'> & Partial<Pick<State, 'cardMoves'>> {
  const terminals = s.terminals.map(t => (t.id === info.id ? info : t))
  const old = s.terminals.find(t => t.id === info.id)
  if (!old || !info.boardKey || (info.kind !== 'local' && info.kind !== 'local-worktree')) return { terminals }
  const { adopted, released } = heldChange(old.cardIds, info.cardIds)
  if (!adopted.length && !released.length) return { terminals }
  const board = s.boards[info.boardKey]
  const line = (kind: 'adopt' | 'release', id: string): Omit<CardMove, 'id' | 'at'> => {
    const card = board?.cards.find(c => c.id === id)
    return {
      kind,
      card: id,
      title: card?.title ?? '',
      ...(card?.jira ? { jira: card.jira } : {}),
      ...(card && board ? { to: listName(board.meta, card.list) } : {}),
    }
  }
  const moves = [...adopted.map(id => line('adopt', id)), ...released.map(id => line('release', id))]
  return { terminals, cardMoves: addMoves(s.cardMoves, info.id, moves) }
}

/** Loads the board of a session holding cards, for its moves and its Conversation's cards bar. */
function followSessionBoard(info: PtyInfo): void {
  if (holdsCards(info) && !get().boards[info.boardKey!]) void actions.loadBoard(info.boardKey!).catch(() => {})
}

/** The card open in the card modal, when it is one of this board's. */
function openOn(s: State, boardPath: string): string | null {
  const open = s.openCard?.boardPath === boardPath ? s.openCard.id : null
  return open && s.boards[boardPath]?.cards.some(c => c.id === open) ? open : null
}

export function flatten(nodes: BoardNode[]): BoardNode[] {
  return nodes.flatMap(n => [n, ...flatten(n.children)])
}

export function findNode(nodes: BoardNode[], path: string): BoardNode | undefined {
  return flatten(nodes).find(n => n.path === path)
}

/** A child board's folder, relative to its parent board's (the name `children` gives it). */
export function folderOf(parentPath: string, childPath: string): string {
  return childPath.slice(parentPath.length + 1)
}

/** Whether a board is archived, itself or with a parent board. */
export function isArchivedBoard(s: Pick<State, 'tree'>, path: string): boolean {
  return !!findNode(s.tree, path)?.archived
}

/** A list's colour (its own once lists have been moved, else its place's); ideas are gold. */
export function listColor(board: LoadedBoard, listId: string | null): string {
  if (listId === null) return '#c9b458'
  const index = board.meta.lists.findIndex(l => l.id === listId)
  return index < 0 ? '#6b7280' : listColorAt(board.meta.lists, index)
}

/** A card's commits: those whose trailer names its id, and those whose message names its Jira key. */
export function commitsFor(commits: CodeCommit[] | undefined, card: Pick<Card, 'id' | 'jira'>): CodeCommit[] {
  const id = card.id.toUpperCase()
  const key = card.jira?.trim().toUpperCase()
  return (commits ?? []).filter(c => c.cards.includes(id) || (!!key && c.keys.includes(key)))
}

/** Whether a board's project is in work mode (card ids stay out of its code repo; Jira keys are named). */
/** The agent a board's sessions run unless a menu picks another: its project's, else the app's default. */
export function boardAgent(boardPath: string): AgentDefinition {
  return chosenAgent(useStore.getState().config, projectIdOf(boardPath))
}

/** Whether this machine has an agent's program (asked at start; Claude Code until the answer comes). */
export function agentInstalled(id: string): boolean {
  const agents = useStore.getState().agents
  return agents.length ? !!agents.find(a => a.id === id)?.installed : id === 'claude'
}

export function isWork(boardPath: string): boolean {
  return !!useStore.getState().projects.find(p => p.id === projectIdOf(boardPath))?.work
}

/** A shared empty list for selectors: a fresh `[]` per call would re-render forever. */
export const NONE: string[] = []

/** An ISO time in the viewer's own zone, e.g. "Oct 3, 2026, 3:50 PM". */
export function localTime(iso: string | undefined, withTime = true): string {
  if (!iso) return '?'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return withTime
    ? date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : date.toLocaleDateString([], { dateStyle: 'medium' })
}

/** The project a board key belongs to. */
export function projectIdOf(key: string): string {
  return key.slice(0, key.indexOf(':'))
}
