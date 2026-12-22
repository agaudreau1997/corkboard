// The board repo's data model, shared by the main process, the renderer and the importer.
//
// On disk a board is a folder holding `board.json`, a `cards/` folder of one Markdown file per
// card (`cards/<ID>.md`, YAML front matter + a Markdown body) and an optional `map.json` (the
// map view's node positions). Any other sub-folder holding a `board.json` is a child board.

export type ListDef = {
  /** Stable id a card's `list` field names (a slug of the first title). */
  id: string
  title: string
  /** Hidden from the board view; its cards keep their list. */
  archived?: boolean
  /** Its colour; unset, the colour of its place in the board's palette. */
  color?: string
  /** How its cards are ordered; unset, by hand, or by last update in the done list (`listSort`). */
  sort?: ListSort
  /**
   * Cards in it are complete: a move in ticks them, a move out to a list without it unticks them.
   * Unset on every list, the board's done list (`flow.done`) counts as having it.
   */
  complete?: boolean
}

/** A list's order: `manual` is the cards' `pos` (drag and drop), the others are kept as cards change. */
export type ListSort = 'manual' | 'updated' | 'newest' | 'oldest' | 'number' | 'title'

export type BoardMeta = {
  /** Card id prefix, unique in the repo: cards of this board are `<key>-<n>`. */
  key: string
  title: string
  lists: ListDef[]
  /**
   * Path of the code repo the cards' commits live in (relative to the board repo, or absolute);
   * inherited by child boards. With `repos`, the main one's path, kept for older builds.
   */
  codeRepo?: string
  /**
   * The board's code repos, when its cards span several (a game and its engine, a backend and a
   * frontend), the main one first: sessions start there. Inherited by child boards, whole.
   */
  repos?: RepoDef[]
  /**
   * The board's lists and child boards in the order the board view lays them out, left to right
   * (`src/shared/boardmeta.ts`, `boardFlow`). `lists` keeps each list's definition, written in the
   * order this gives, so an older build, which keeps this as a key it doesn't know, shows the same
   * order without the boards. Unset: the lists in their order, then the child boards.
   */
  children?: FlowEntry[]
  /**
   * The lists cards go to as they are worked: a tackle moves its cards to `doing` and a session a
   * finished one to `done` (unset: "leave the card where it is"). `failures` is where sessions share
   * the failing and flaky tests they didn't cause (unset: they aren't told to); child boards that
   * name no code repo of their own inherit it, resolved on `LoadedBoard.failures`.
   */
  flow?: { doing?: string; done?: string; failures?: string }
  /** Extra instructions appended to every prompt a tackle button sends. */
  promptNotes?: string
  /** What the status bar's Run button starts in the main code repo; inherited by child boards. */
  run?: BoardRun
  /**
   * Retired without being deleted: the board (its child boards with it) leaves the side panel and
   * the menus, its folder and key stay, and its cards keep their own `archived`, so a restore
   * brings it back as it was.
   */
  archived?: boolean
  created?: string
  trello?: { url: string; id?: string }
}

/** One place in a board's flow: a list by its id, or a child board by its folder (relative to the board's). */
export type FlowEntry = { list: string } | { board: string }

/**
 * The command that starts a board's project, or a preview of it (`npm run dev`, a Godot run): the
 * board's own is the main code repo's, and each other repo of `repos` may name one of its own.
 */
export type BoardRun = {
  /** A command line, run by the shell of the machine it runs on, in its code repo's checkout. */
  command: string
  /** Close its terminal tab when it ends; unset, the tab stays so its output can be read. */
  close?: boolean
}

/** One of a board's code repos, as `board.json` names it. */
export type RepoDef = {
  /** What cards and prompts call it (`game`, `engine`): unique on the board. */
  name: string
  /** Its path for every machine, relative to the board repo or absolute. */
  path?: string
  /** What it is, for the prompts: "the Godot engine fork the game builds on". */
  about?: string
  /** Its run command, in its own checkout; the main repo's is the board's `run`, not this. */
  run?: BoardRun
}

export type SessionRef = {
  /** Claude Code session id (a UUID we mint for local runs; cloud runs record the one it prints). */
  id?: string
  /** `desktop`: a session an older build opened in the Claude desktop app, kept on its cards. */
  kind: 'local' | 'local-worktree' | 'cloud' | 'desktop'
  started: string
  /** Where the session runs, needed to resume it (a worktree has its own folder). */
  cwd?: string
  /** claude.ai/code URL of a cloud session, when it printed one. */
  url?: string
  /** Every card the session was given (a list tackle shares one session). */
  cards?: string[]
  /**
   * The other code repos' folders it was given (`--add-dir`), worktrees of them for a worktree
   * session: a resume gives them again.
   */
  dirs?: string[]
  /** The name it was started under (`claude -n`), shown on the card. */
  name?: string
  /** The Claude desktop app's own id for a `desktop` session (`local_…`), from an older build. */
  desktopId?: string
  /**
   * A discussion (talk the card through, no implementing) or an untangle (fix what still names a
   * renumbered card's old id) rather than a tackle.
   */
  purpose?: 'discuss' | 'untangle'
  /** The agent CLI it ran (src/shared/agents.ts), so a resume starts the same one; none: Claude Code. */
  agent?: string
  /**
   * HEAD's sha in each of its folders (`cwd`, then `dirs`) when it started, by folder: where its
   * Changes view's commits and whole branch start. An older build recorded none.
   */
  bases?: Record<string, string>
}

export type Card = {
  id: string
  title: string
  /** A list id of the board, or null for a card that only lives on the map (an idea). */
  list: string | null
  /** Order inside its list, smaller first. */
  pos: number
  created?: string
  updated?: string
  due?: string
  complete?: boolean
  archived?: boolean
  labels: string[]
  /** Ids of related cards (any board): the map view's edges. */
  links: string[]
  /** Ids of cards of its board to be done before it: a tackle of several works them first. */
  after: string[]
  /** One of its description's images (`<ID>/<hash>.png`, relative to the card file) shown on its face. */
  cover?: string
  trello?: string
  /** The Jira issue the card is tracked as (`SPDI-42`): what a work project names in its code repo. */
  jira?: string
  sessions: SessionRef[]
  /**
   * Its own random identifier, set when it is made and never changed: unlike the id, which a sync
   * may renumber, it tells two cards made under one id on two machines apart. A card made by hand
   * or by an older build gets one when the app next sees it.
   */
  uid?: string
  /** The ids it had before a sync renumbered it, oldest first. */
  renumbered?: Renumbered[]
  /** The names of the board's code repos its work touches (`repos` in board.json); none, all of them. */
  repos?: string[]
  /** Markdown body: the description. */
  body: string
  /** Front-matter keys this app does not know, kept verbatim on write. */
  extra: Record<string, unknown>
}

/** One renumber of a card: the id it had, and when it lost it. */
export type Renumbered = { from: string; at: string }

export type MapNodePos = { x: number; y: number }

/** A list's backdrop on the map: its cards sit on it; dropping a card on it moves it there. */
export type MapArea = { x: number; y: number; w: number; h: number }

export type BoardMap = {
  nodes: Record<string, MapNodePos>
  /** Backdrops by list id. */
  areas?: Record<string, MapArea>
  /** List ids whose cards the map leaves out. */
  hiddenLists?: string[]
  /** Show cards with no list ("ideas"). Default true. */
  showUnlisted?: boolean
}

/** One node of the sidebar's tree. `path` is relative to the board root, '/'-separated. */
export type BoardNode = {
  path: string
  title: string
  key: string
  listCount: number
  cardCount: number
  /** The Jira projects its cards' keys belong to (`OGC` for `OGC-620`), archived cards included. */
  jiraPrefixes: string[]
  /** Its lists (archived ones included), for "move to" menus. */
  lists: ListDef[]
  /** Archived itself (`archivedSelf`) or under an archived parent: out of the side panel and the menus. */
  archived?: boolean
  /** Its own `board.json` says archived: the board a restore is for. */
  archivedSelf?: boolean
  children: BoardNode[]
}

/**
 * Which setting a board's code repo comes from: its own path on this machine or its shared one, a
 * parent board's (either), or the project's code folder.
 */
export type CodeRepoFrom = 'local' | 'shared' | 'parent-local' | 'parent-shared' | 'project'

/** A board's code repo as this machine finds it. */
export type CodeRepo = {
  name: string
  about?: string
  /** Its folder here, absolute; none when neither this machine's path nor the shared one exists. */
  path?: string
  /** True when the path is this machine's own setting rather than board.json's. */
  local?: boolean
  /** Its run command: the board's (or a parent's) for the main repo, its own for another. */
  run?: BoardRun
}

/** The list a board's sessions share known test failures in, and the board it is on. */
export type FailuresList = {
  /** The board that names it: the board itself, or one above it. */
  board: string
  boardTitle: string
  /** The list's id and title. */
  list: string
  title: string
}

export type LoadedBoard = {
  path: string
  meta: BoardMeta
  /** The main code repo's folder after this machine's override and inheritance, absolute. */
  codeRepo?: string
  /**
   * Every code repo of the board after inheritance, the main one first (its path is codeRepo).
   * One, named after its folder, for a board that names a single repo; none without any.
   */
  repos?: CodeRepo[]
  /** True when codeRepo is this machine's own setting rather than board.json's. */
  codeRepoLocal?: boolean
  /** Where codeRepo came from, for the board settings to say why it is the one in use. */
  codeRepoFrom?: CodeRepoFrom
  /** Its main code repo's run command, or the nearest parent board's; the others' are on `repos`. */
  run?: BoardRun
  /** Its known test failures list (`flow.failures`) after inheritance; none when no board names one. */
  failures?: FailuresList
  cards: Card[]
  map: BoardMap
}

export type CodeCommit = {
  sha: string
  short: string
  author: string
  date: string
  subject: string
  /** Card ids from the commit's `Card:` trailers. */
  cards: string[]
  /** The code repo it is in, by name, when the board has several. */
  repo?: string
  /** The Jira keys of the board the message names, for a work project's cards. */
  keys: string[]
}

/** Where a board's code repo stands, as the status bar shows it. */
export type RepoStatus = {
  /** The code repo's folder. */
  repo: string
  /** Its name on the board. */
  name: string
  /** The branch checked out; none when HEAD is detached. */
  branch?: string
  /** HEAD's short commit; none before the first commit. */
  head?: string
  /** The upstream branch, e.g. `origin/main`, when one is set and still exists. */
  upstream?: string
  /** The remote Push goes to: the upstream's, else `origin` or the only one; none without a remote. */
  remote?: string
  /** Commits here and not on the upstream, and there and not here (as of the last fetch). */
  ahead: number
  behind: number
  /** Files changed, staged or untracked, not yet committed. */
  changed: number
}

export type CardPatch = Partial<Omit<Card, 'id' | 'extra'>>

export type BoardDelta = {
  path: string
  /** Cards whose file changed (or appeared), parsed fresh. */
  cards: Card[]
  /** Ids whose file went away. */
  removed: string[]
  meta?: BoardMeta
  map?: BoardMap
}

export type TackleMode = 'local' | 'local-worktree' | 'cloud'

export type TackleRequest = {
  boardPath: string
  cardIds: string[]
  mode: TackleMode
  /** For several cards: one session for all, or one per card. */
  split?: 'together' | 'each'
  /** Title of the list, when the cards are a whole list. */
  listTitle?: string
  /** Title of the board, when the cards are a whole board. */
  boardTitle?: string
  /**
   * Talk the cards through (no implementing, the cards stay put), or untangle renumbered cards'
   * old ids, instead of working on them.
   */
  purpose?: 'tackle' | 'discuss' | 'untangle'
  /** The agent CLI to run (an `AgentId`); none: the project's, else the app's default. */
  agent?: string
}

/**
 * The size a terminal starts at, before its window lays it out: the pty is spawned at it, and an
 * xterm made while hidden takes it too, so what it draws of a session never shown (read by the
 * Conversation view) is laid out as the program drew it.
 */
export const TERMINAL_SIZE = { cols: 120, rows: 30 } as const

/**
 * What runs in a terminal tab: a plain shell (or a command, like `claude update`), or a Claude
 * session started from cards, in the code repo (`local`), in a worktree of it, or in the cloud; or
 * the run of a board's project (`run`), started from the status bar.
 */
export type PtyKind = 'shell' | 'local' | 'local-worktree' | 'cloud' | 'run'

export type PtyInfo = {
  id: string
  /** The session's name, or the shell's: the kind is shown apart from it, not in it. */
  title: string
  cwd: string
  cardIds?: string[]
  kind: PtyKind
  /** It resumes a session recorded on its cards rather than starting one. */
  resumed?: boolean
  /** A worktree session's folder. */
  worktree?: string
  /** The board (`<project id>:<path>`) it was opened for: its project's colours paint it. */
  boardKey?: string
  /** A run of the board's project that closes its tab when it ends. */
  closeOnExit?: boolean
  /** The code repo a run is in, by the board's name for it: a board has one run per repo. */
  repo?: string
  /**
   * The session it runs (`--session-id`, the id it resumes, or the id found once an agent that
   * takes none up front started): what the companion mod's status reports name, and how they find
   * their tab, and whose transcript is its conversation.
   */
  sessionId?: string
  /** The agent CLI a session tab runs (none: Claude Code): how its titles are read. */
  agent?: string
}

/**
 * What runs in a terminal tab: `working` while Claude works, `waiting` when it is at its prompt or
 * asking something (your turn), `shell` with no Claude in front (or one that sets no title). Read
 * from the title Claude Code sets, unless the companion mod reports it, which also tells
 * `permission` (a tool call waits for you to allow it, mid-turn) and `error` (the turn died on an
 * API error) apart from `waiting`.
 */
export type TerminalStatus = 'shell' | 'working' | 'waiting' | 'permission' | 'error'

/** One board repo the app shows, as this machine knows it (app config, never synced). */
export type ProjectConfig = {
  id: string
  name: string
  /** The board repo's folder. */
  boardRoot: string
  /** The code folder on this machine its boards' sessions start in, unless a board names its own. */
  codeRepo?: string
}

export type AppConfig = {
  projects: ProjectConfig[]
  /**
   * This machine's code repo paths, overriding board.json's: a board's main repo by its board key,
   * its other repos by `<board key>#<repo name>`.
   */
  codeRepos?: Record<string, string>
  /** Before projects: the one board repo. Read once, as the first project. */
  boardRoot?: string
  /** How this machine says a terminal tab changed state (none: desktop notifications only). */
  notify?: NotifyConfig
  /** This machine's order of the side panel's projects and boards, dragged by their handles. */
  order?: SidebarOrder
  /**
   * The work Claude account's config folder (`CLAUDE_CONFIG_DIR`), which every session of a
   * work-mode project runs under. Absent: every project uses the personal account.
   */
  workClaudeDir?: string
  /** The agent CLI sessions run by default on this machine (an `AgentId`); absent: Claude Code. */
  defaultAgent?: string
  /**
   * A project's own agent on this machine, by project id, over the default: an agent is a program
   * installed here, so the choice is never the board repo's.
   */
  projectAgents?: Record<string, string>
}

/** An agent CLI as this machine has it: whether its program is on the PATH, and its version. */
export type AgentInfo = { id: string; name: string; installed: boolean; version?: string }

/**
 * The side panel's order (`src/shared/sideorder.ts`): project ids, and board keys of any project
 * and depth, each sibling list sorted by it. Absent, projects come as added and boards by title.
 */
export type SidebarOrder = {
  projects?: string[]
  boards?: string[]
}

/**
 * How this machine hears from its terminal tabs. `desktop` is the system's own notification when
 * Claude finishes a turn while the window is in the background; absent means on, so a config
 * written before it gets them. `command` is a program run on every change: a path to an
 * executable, with no arguments (a script with a shebang, a `.ps1`, `.cmd` or `.bat`, or any
 * program). It gets the event as arguments and in `CORKBOARD_*` variables; `src/main/notify.ts`
 * says which.
 */
export type NotifyConfig = {
  desktop?: boolean
  command?: string
  /**
   * Tell of a session waiting for a permission too: a desktop notification, and the program's
   * `permission` event. Off unless chosen: the tab's own badge says it already.
   */
  permission?: boolean
}

/**
 * What a terminal tab did, for the notification program: `working`, `waiting`, `permission`,
 * `error` and `shell` as the tab's status turns to them, `exit` when the shell in it ends, `test` from the settings.
 */
export type TerminalEvent = {
  event: TerminalStatus | 'exit' | 'test'
  previous: TerminalStatus
  terminal: PtyInfo
  exitCode?: number
}

/** What *Add project* asks for: the board repo, and the main board when the repo has none. */
export type NewProject = {
  boardRoot: string
  name?: string
  codeRepo?: string
  /** The main board made in a repo with no board yet; its title defaults to the project's name. */
  board?: { title?: string; key?: string }
}

/** A project in the side panel: its boards' paths are board keys (`<project id>:<path>`). */
export type ProjectNode = {
  id: string
  name: string
  root: string
  codeRepo?: string
  sync: SyncStatus
  /** Its colours, from `theme.json` at the board repo's root; none means the app's own. */
  theme?: ProjectTheme
  /** Whether the repo has its CLAUDE.md (the card format, for sessions and hand edits). */
  guide: boolean
  /** Whether it has the AGENTS.md that points other agents to that CLAUDE.md. */
  agentsGuide?: boolean
  /** Work mode (`project.json`): its sessions keep card ids out of the code repo and name Jira keys. */
  work: boolean
  /** Its icon (`project.json`), a data URI; without one the project shows its colour swatch. */
  icon?: string
  /** Its Jira issue link template (`project.json`'s `ticketUrl`, see `ticketLink`). */
  ticketUrl?: string
  /**
   * The key of its main board (`project.json`'s `board`, or the first top-level one), which the
   * project's row opens; none only in a repo with no board at all.
   */
  mainBoard?: string
  boards: BoardNode[]
}

/**
 * A project's settings (`project.json` at the board repo's root, so every machine sees them);
 * `src/shared/project.ts` reads and writes the file.
 */
export type ProjectSettings = {
  /**
   * The code repos are shared with people who never see this board (teammates, clients) and Jira
   * tracks the work: every card id stays out of them, and the card's `jira` key is named instead.
   */
  work?: boolean
  /**
   * The folder of the project's main board, one of its top-level boards: a click on the project
   * opens it. Unset (or gone), the only top-level board, else the first by title.
   */
  board?: string
  /**
   * The project's icon, shown wherever the project is named in place of its colour swatch: a
   * `data:image/...;base64,` URI of an image scaled down to 64 px when it was picked.
   */
  icon?: string
  /**
   * Work mode's link to a card's Jira issue: `https://example.atlassian.net/browse/<ticket>`, its
   * `<ticket>` replaced by the card's key (or the key added at the end when it has none).
   */
  ticketUrl?: string
}

/** A change to the settings: a key given replaces it, `null` clears it, one left out stays. */
export type ProjectSettingsPatch = { [K in keyof ProjectSettings]?: ProjectSettings[K] | null }

export type ThemeColor = 'background' | 'surface' | 'line' | 'text' | 'accent' | 'link' | 'success' | 'danger'

/** A project's colours (`theme.json`); `src/shared/theme.ts` turns them into the stylesheet's. */
export type ProjectTheme = {
  /** What the settings call it, e.g. "Cork". */
  name?: string
  /** `#rrggbb` per base colour; an unset one keeps the app's own (or follows the others). */
  colors: Partial<Record<ThemeColor, string>>
  /** Stylesheet tokens set exactly (`"--panel": "#16161d"`), over what the colours make. */
  tokens?: Record<string, string>
}

/**
 * A project's colours and icon as a headless Claude session read them out of its code repo, for
 * the settings to preview before anything is written (`src/shared/suggest.ts`, `src/main/suggest.ts`).
 */
export type ThemeSuggestion = {
  theme: ProjectTheme
  /** Where the colours came from, in the session's own words. */
  notes?: string
  /** The image file it named, as a path in the code repo. */
  iconPath?: string
  /** That file as a data URI, when the app could read it; the window scales it down to an icon. */
  icon?: string
  /** Why the file it named could not be read, when it named one. */
  iconError?: string
}

export type SyncStatus = {
  /**
   * `offline`: the remote could not be reached; `error`: it refused the push (a hook, a protected
   * branch, a credential that may not write); `conflict`: a rebase it could not settle.
   */
  state: 'idle' | 'local' | 'syncing' | 'synced' | 'offline' | 'error' | 'conflict'
  /** When the last sync went through. */
  at?: number
  message?: string
  /** Commits the last sync brought in and sent out. */
  pulled?: number
  pushed?: number
  /** Cards this machine had made under an id the other side had used too, renumbered by a sync. */
  renumbered?: Renumber[]
}

/** A card a sync renumbered: its board (a path in the repo), its old and new id, its uid. */
export type Renumber = { board: string; from: string; to: string; uid?: string; at: string }

export type ClaudeInfo = { version?: string; path?: string; error?: string }

/**
 * Who a Claude config folder is signed in as (`claude auth status`); `error` when that couldn't be
 * asked (no `claude`, a timeout), which says nothing either way.
 */
export type ClaudeAccount = {
  loggedIn: boolean
  email?: string
  orgName?: string
  subscriptionType?: string
  error?: string
}

/** The settings' view of the accounts: the usual one, the work folder's when one is set, and overrides. */
export type ClaudeAccounts = {
  personal: ClaudeAccount
  work?: ClaudeAccount & { dir: string }
  /** The override variables the app's environment sets (`OVERRIDE_VARS`). */
  overrides: string[]
}

/** Corkboard's own updates, from the GitHub releases, as the side panel shows them. */
export type UpdateStatus = {
  /** The version running. */
  current: string
  state: 'off' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
  /** The newer version, once one is found. */
  version?: string
  /** Download progress, 0–100. */
  percent?: number
  /** Why updates are off, or what went wrong. */
  message?: string
  /** The release page of `version` (else `current`): its notes, and its packages. */
  page?: string
  /** This copy can't update itself (the portable exe): a newer version is only announced. */
  notifyOnly?: boolean
}

/**
 * A project in a window of its own: its id, the board that window shows and the board's view (a
 * `ViewMode` of the renderer). Where its tab comes back to in the main window.
 */
export type ProjectPlace = { project: string; board: string; view: string }

/** What a window is asked to show of a board: a view, a card on it, or its project's archive (in its settings). */
export type BoardShow = { view?: string; card?: string; archive?: boolean }
