// The bridge the preload script exposes as `window.corkboard`.

import type { ChangedFile, ChangesScope, FileTexts, SessionChanges } from './changes'
import type { Branch, RepoHistory, SwitchHow } from './history'
import type { FileContent, FileRoot, FilesTarget, GrepOptions, GrepResult } from './files'
import type {
  AgentInfo,
  AppConfig,
  ClaudeAccounts,
  BoardDelta,
  BoardMap,
  BoardMeta,
  Card,
  CardPatch,
  ClaudeInfo,
  CodeCommit,
  LoadedBoard,
  NewProject,
  NotifyConfig,
  ProjectNode,
  ProjectPlace,
  BoardShow,
  ProjectSettingsPatch,
  ProjectTheme,
  PtyInfo,
  RepoStatus,
  SessionRef,
  SidebarOrder,
  SyncStatus,
  TackleRequest,
  TerminalStatus,
  ThemeSuggestion,
  UpdateStatus,
} from './types'
import type { ProjectArchive } from './archive'
import type { LayoutChange } from './layout'
import type { TranscriptSnapshot, TranscriptUpdate } from './transcript'

/** A card as the card index lists it (`boards.index`). */
export type CardIndexEntry = {
  id: string
  title: string
  boardPath: string
  boardTitle: string
  /** Its list's id; null for an idea, on the map only. */
  list: string | null
  jira?: string
  updated?: string
  archived?: boolean
}

export type CorkboardApi = {
  config: {
    get(): Promise<AppConfig>
    /**
     * This machine's path for a board's code repo (null clears it): its main one by the board's key,
     * another by `<board key>#<repo name>`. Answers the board as it now resolves.
     */
    setCodeRepo(boardPath: string, repo: string | null): Promise<LoadedBoard>
    pickFolder(title: string): Promise<string | null>
    pickFile(title: string): Promise<string | null>
    /** Desktop notifications and the program run when a terminal tab changes state; null: the defaults. */
    setNotify(notify: NotifyConfig | null): Promise<void>
    /** Runs a program as the notifications would, with a `test` event; answers the error, or null. */
    tryNotify(command: string): Promise<string | null>
    /** The work Claude account's config folder (this machine's); null or empty: none. */
    setWorkClaudeDir(dir: string | null): Promise<void>
    /** Replaces the parts of the side panel's order given (this machine's); an empty list clears one. */
    setOrder(patch: SidebarOrder): Promise<void>
    /** The agent CLI sessions run by default on this machine; null: Claude Code. */
    setDefaultAgent(id: string | null): Promise<void>
    /** A project's own agent on this machine; null: the default. */
    setProjectAgent(projectId: string, id: string | null): Promise<void>
  }
  /** The agent CLIs and whether this machine has each; `fresh` asks the programs again. */
  agents: {
    list(fresh?: boolean): Promise<AgentInfo[]>
    /** Runs an agent's own update (its definition's `update`) in a terminal tab. */
    update(id: string, boardPath?: string): Promise<PtyInfo>
  }
  /** One project per board repo; its boards are named `<project id>:<path>`. */
  projects: {
    list(): Promise<ProjectNode[]>
    /**
     * Adds a board repo (an empty or new folder becomes a git repo) and answers its id. One with no
     * board yet gets its main board, `opts.board`.
     */
    add(opts: NewProject): Promise<string>
    /** Whether a folder already holds a board, so *Add project* knows to ask for the main one. */
    hasBoards(boardRoot: string): Promise<boolean>
    update(id: string, patch: { name?: string; codeRepo?: string | null }): Promise<void>
    /** Writes the project's `theme.json` (shared through the repo); null removes it. */
    setTheme(id: string, theme: ProjectTheme | null): Promise<void>
    /**
     * Changes the project's `project.json` (work mode, icon; shared through the repo): the keys
     * given, `null` clearing one. Nothing left set removes the file.
     */
    setSettings(id: string, patch: ProjectSettingsPatch): Promise<void>
    /**
     * Asks a headless `claude -p` in the project's code repo for the colours and icon the repo
     * itself uses, for the settings to preview; nothing is written until it is accepted. Throws
     * when the project has no code repo here, or when no answer in the right shape comes back.
     */
    suggestTheme(id: string): Promise<ThemeSuggestion>
    /** Writes the board repo's CLAUDE.md (the card format) when it has none. */
    addGuide(id: string): Promise<void>
    /** What the project has archived (boards, lists, cards, from every board), for the Archive section of its settings. */
    archive(id: string): Promise<ProjectArchive>
    /** Takes the cards a sync renumbered off its sync status (the notice was read). */
    dismissRenumbered(id: string): Promise<void>
    /** Takes it out of the app; its folder stays. */
    remove(id: string): Promise<void>
    pickFolder(title: string): Promise<string | null>
  }
  boards: {
    load(path: string): Promise<LoadedBoard>
    /** `parent` is a board key, or `<project id>:` for a project's top level. */
    create(parent: string, title: string, key?: string): Promise<string>
    updateMeta(path: string, patch: Partial<BoardMeta>): Promise<BoardMeta>
    /** Archives a board or restores it; the main board can't be archived. */
    archive(path: string, archived: boolean): Promise<void>
    /** `force` removes a board with cards and child boards too. */
    remove(path: string, force?: boolean): Promise<void>
    /** Moves a board (its children with it) to the top of another project; answers its new key. */
    moveToProject(path: string, projectId: string): Promise<string>
    /**
     * Moves a board (its children with it) into another board of its project, at the end of that
     * board's flow; `into` null takes a child board out to the top level. Answers its new key.
     */
    moveInto(path: string, into: string | null): Promise<string>
    /**
     * Every card id of every project with its title and board, for link pickers and search
     * everywhere; `archived` for an archived card or one of an archived board, which a link shows
     * and a picker leaves out.
     */
    index(): Promise<CardIndexEntry[]>
  }
  cards: {
    create(
      boardPath: string,
      fields: { title: string; list: string | null; pos?: number; body?: string; links?: string[] },
    ): Promise<Card>
    update(boardPath: string, id: string, patch: CardPatch): Promise<Card>
    updateMany(boardPath: string, patches: { id: string; patch: CardPatch }[]): Promise<Card[]>
    /** To another list of the same board, or to another board (the id stays). */
    move(fromPath: string, id: string, toPath: string, list: string | null, pos?: number): Promise<Card>
    duplicate(boardPath: string, id: string): Promise<Card>
    filePath(boardPath: string, id: string): Promise<string>
    /** Saves an image beside the card (PNG, JPEG, GIF or WebP, at most 1 MB); answers its path for `![](…)`. */
    addImage(boardPath: string, id: string, bytes: Uint8Array): Promise<string>
  }
  lists: {
    /** Moves a list and its cards to the end of another board; answers the list's id there. */
    move(fromPath: string, listId: string, toPath: string): Promise<string>
  }
  sync: {
    /** One project, or all of them. */
    now(projectId?: string): Promise<SyncStatus>
  }
  claude: {
    info(): Promise<ClaudeInfo>
    /** Runs `claude update` in a terminal tab. */
    update(boardPath?: string): Promise<PtyInfo>
    /** Who the usual account and the work folder are signed in as (`claude auth status`), and what outranks them. */
    accounts(): Promise<ClaudeAccounts>
    /** Runs `claude auth login` for a config folder (the work account's) in a terminal tab. */
    signIn(dir: string): Promise<PtyInfo>
  }
  /** Corkboard's own updates, from its GitHub releases. */
  updates: {
    status(): Promise<UpdateStatus>
    /** Looks for a newer release now. */
    check(): Promise<void>
    /** Stops the terminals, commits and pushes the board repos, then installs and restarts. */
    install(): Promise<void>
  }
  clipboard: {
    write(text: string): void
    read(): Promise<string>
  }
  map: {
    save(boardPath: string, map: BoardMap): Promise<void>
  }
  git: {
    cardCommits(boardPath: string): Promise<CodeCommit[]>
    /** A commit's files; `repo` names the board's code repo it is in (none: the main one). */
    commitFiles(boardPath: string, sha: string, repo?: string): Promise<{ status: string; file: string }[]>
    commitBoardNow(): Promise<string | undefined>
    /**
     * Watches the code repos of a board (the one in front; null stops) for the status bar and
     * answers where each stands, main first; those not here or not git repos are left out.
     */
    watchRepo(boardPath: string | null): Promise<RepoStatus[]>
    /** Pushes a code repo's branch (setting its upstream when it has none); commits nothing. */
    push(boardPath: string, repo?: string): Promise<RepoStatus | null>
    /** Pulls a code repo's upstream, fast-forward only; answers how many commits came in. */
    pull(boardPath: string, repo?: string): Promise<{ status: RepoStatus | null; pulled: number }>
    /** A page of the history of the branch a code repo (by its name on the board) has checked out. */
    history(boardPath: string, repo: string, skip?: number): Promise<RepoHistory>
    /** The files a commit of that history changed, against its first parent. */
    commitChanges(boardPath: string, repo: string, sha: string): Promise<ChangedFile[]>
    /** One file of such a commit, before and after it; `from` is a rename's old path. */
    commitTexts(boardPath: string, repo: string, sha: string, file: string, from?: string): Promise<FileTexts>
    /** The branches a code repo's checkout can switch to. */
    branches(boardPath: string, repo: string): Promise<Branch[]>
    /** Switches a code repo's checkout to a branch (`git switch`); answers where it then stands. */
    switchBranch(boardPath: string, repo: string, branch: string, how: SwitchHow): Promise<RepoStatus | null>
  }
  changes: {
    /**
     * Follows a session's changes for its Changes view (null: stops), answering them as they are;
     * null for a shell or a run, which have none.
     */
    watch(info: PtyInfo | null): Promise<SessionChanges | null>
    /** One file's two texts in one scope of a folder of the session; `from` is a rename's old path. */
    texts(info: PtyInfo, dir: string, scope: ChangesScope, file: string, from?: string): Promise<FileTexts>
  }
  files: {
    /** The folders a Files view opens: a session's, or a board's code repos; the others are refused. */
    roots(target: FilesTarget): Promise<FileRoot[]>
    /** The files of one of those folders, as `git ls-files` lists them (ignored ones left out). */
    list(dir: string): Promise<string[]>
    read(dir: string, file: string): Promise<FileContent>
    write(dir: string, file: string, text: string): Promise<void>
    /**
     * Searches the text of a folder's files (`git grep`); a newer search of the window stops this
     * one, which then answers null.
     */
    grep(dir: string, query: string, opts: GrepOptions): Promise<GrepResult | null>
    /** Watches exactly these open files of the window; a change comes as `on.fileChanged`. */
    watch(files: { dir: string; file: string }[]): Promise<void>
    /** How many open files of the window have unsaved edits: a quit asks first while any do. */
    unsaved(count: number): void
  }
  pty: {
    create(opts: { title: string; boardPath?: string; cwd?: string }): Promise<PtyInfo>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    kill(id: string): void
    list(): Promise<PtyInfo[]>
    /** The program running in a terminal's foreground, when it is not the shell at its prompt. */
    running(id: string): Promise<string | null>
    /** Moves a tab into a window of its own, or brings that window up when it has one already. */
    popOut(info: PtyInfo): Promise<void>
    /** Closes a terminal's own window, which brings it back to the main window. */
    dock(id: string): Promise<void>
    /**
     * This window starts drawing a terminal (a pop-out, or the panel taking a tab back): what it
     * printed so far, its status, and its tab when this is its pop-out. Its output follows.
     */
    attach(id: string): Promise<{ info?: PtyInfo; status?: TerminalStatus; scrollback: string }>
    /** Brings a session to the front, in its own window or in the main window's main area. */
    show(id: string): Promise<void>
  }
  /** A session's conversation, read from its agent's transcript (src/main/transcripts.ts). */
  transcript: {
    /**
     * This window starts showing a session's conversation: its events so far (the last ones of a
     * long session, and how many came before), then `on.transcript` with what is new. Null for an
     * agent that keeps no transcript. A file not written yet gives no events, and its first ones
     * follow.
     */
    watch(sessionId: string, agent?: string): Promise<TranscriptSnapshot | null>
    /** This window stops showing it; the file is no longer followed once no window shows it. */
    unwatch(sessionId: string): Promise<void>
  }
  /** Images attached to a message to a session (src/main/attachments.ts). */
  attachments: {
    /** Writes an image (PNG, JPEG, GIF or WebP, at most 1 MB) where agents can read it; answers its path. */
    save(bytes: Uint8Array): Promise<string>
  }
  windows: {
    /** Moves a project into a window of its own, at a place; one already out has its window brought up. */
    popOutProject(place: ProjectPlace): Promise<void>
    /** Closes a project's own window, which brings its tab back to the main window. */
    dockProject(id: string): Promise<void>
    /** Brings a project's own window to the front; false when it has none. */
    raiseProject(id: string): Promise<boolean>
    /** The projects in windows of their own, and where each is. */
    projects(): Promise<ProjectPlace[]>
    /** A project window went to another board or view (its tab comes back there). */
    moved(place: ProjectPlace): void
    /**
     * Shows a board (a card on it, or its project's archive) in the window its project is in,
     * brought to the front.
     */
    show(boardPath: string, opts?: BoardShow): Promise<void>
    /**
     * A project window changed its boards' layout (a list collapsed, a preview folded, a view):
     * main passes it on to the other windows, and the main window saves it.
     */
    layout(change: LayoutChange): void
  }
  run: {
    /**
     * Starts the run command of one of the board's code repos (by name) in a terminal tab of its
     * own; the one running, if it is.
     */
    start(boardPath: string, repo: string): Promise<PtyInfo>
    /** Stops that run (Ctrl+C, then a kill), resolving once its terminal has ended. */
    stop(boardPath: string, repo: string): Promise<void>
  }
  tackle: {
    start(req: TackleRequest): Promise<PtyInfo[]>
    /** The prompt `start` would hand Claude, for copying; nothing is started or recorded. */
    prompt(req: TackleRequest): Promise<string>
    /** Opens a recorded session again, in a terminal tab. */
    resume(boardPath: string, ref: SessionRef): Promise<PtyInfo>
    /**
     * The folders `start` would hand its sessions with `--add-dir` that their Claude account doesn't
     * trust yet: Claude Code asks about each before the session runs.
     */
    untrusted(req: TackleRequest): Promise<string[]>
    /** The same for a resume of a recorded session. */
    resumeUntrusted(boardPath: string, ref: SessionRef): Promise<string[]>
    /**
     * Runs `claude` in a folder, in a terminal tab, under the board's account (or the one a resumed
     * session's transcript is in), for its trust question to be answered once and kept.
     */
    trust(boardPath: string, dir: string, sessionId?: string): Promise<PtyInfo>
  }
  shell: {
    openExternal(url: string): void
    openPath(path: string): void
  }
  on: {
    delta(cb: (delta: BoardDelta) => void): () => void
    treeChanged(cb: () => void): () => void
    /** A board moved within its project (`boards.moveInto`): its key, and those under it, changed. */
    boardMoved(cb: (from: string, to: string) => void): () => void
    boardCommitted(cb: (projectId: string, summary: string) => void): () => void
    syncStatus(cb: (projectId: string, status: SyncStatus) => void): () => void
    ptyCreated(cb: (info: PtyInfo) => void): () => void
    ptyData(cb: (id: string, data: string) => void): () => void
    ptyExit(cb: (id: string, code: number) => void): () => void
    /** A terminal's status changed (Claude started or stopped working, or left). */
    ptyStatus(cb: (id: string, status: TerminalStatus) => void): () => void
    /** A terminal's session took or let go of a card: its card ids and title changed. */
    ptyUpdated(cb: (info: PtyInfo) => void): () => void
    /** A desktop notification about a terminal was clicked: show that tab. */
    ptyShow(cb: (id: string) => void): () => void
    /** A popped-out tab came back (its window closed): the panel takes it in again. */
    ptyDocked(cb: (id: string) => void): () => void
    /** A popped-out tab was seen in its window: no mark for it in the panel. */
    ptySeen(cb: (id: string) => void): () => void
    /**
     * A board to show in this window, and a card on it: a session asked for one (the `show_card`
     * tool), or another window opened one of this window's project.
     */
    showCard(cb: (boardPath: string, opts: BoardShow) => void): () => void
    /** A project's own window closed: its tab comes back to the main window, at this place. */
    projectDocked(cb: (place: ProjectPlace) => void): () => void
    updateStatus(cb: (status: UpdateStatus) => void): () => void
    /** Mouse 4 or 5 on Windows, which reaches main as an app command rather than the page. */
    navigate(cb: (dir: 'back' | 'forward') => void): () => void
    /** Another window changed its boards' layout (`windows.layout`). */
    layoutChanged(cb: (change: LayoutChange) => void): () => void
    /** The watched code repo changed (a commit, a checkout, a fetch). */
    repoStatus(cb: (boardPath: string, statuses: RepoStatus[]) => void): () => void
    /**
     * New events of a conversation this window watches: upserts by id (`EventLog`), a fresh
     * snapshot with `reset`, or `ended` when the session's tab ended (watch again once it runs).
     */
    transcript(cb: (update: TranscriptUpdate) => void): () => void
    /** The followed session's changes changed (a file saved, a commit, a checkout). */
    changes(cb: (id: string, changes: SessionChanges) => void): () => void
    /** A file open in this window changed on disk (or went). */
    fileChanged(cb: (dir: string, file: string) => void): () => void
  }
}
