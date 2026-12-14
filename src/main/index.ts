import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, protocol, shell, type WebContents } from 'electron'
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { movedPath } from '@shared/boardmove'
import { editMenuItems } from '@shared/editmenu'
import { patchSettings } from '@shared/project'
import { patchOrder } from '@shared/sideorder'
import type {
  AppConfig,
  BoardMap,
  BoardMeta,
  Card,
  CardPatch,
  ClaudeAccounts,
  ClaudeInfo,
  NewProject,
  NotifyConfig,
  BoardShow,
  ProjectConfig,
  ProjectSettingsPatch,
  ProjectPlace,
  ProjectTheme,
  PtyInfo,
  SessionRef,
  SidebarOrder,
  SyncStatus,
  TackleRequest,
  TerminalEvent,
  UpdateStatus,
} from '@shared/types'
import { type ChangesScope, recordedSession, type SessionFolder, sessionFolders } from '@shared/changes'
import type { SwitchHow } from '@shared/history'
import type { FileRoot, FilesTarget, GrepOptions } from '@shared/files'
import { autoUpdater } from 'electron-updater'
import { IMAGE_SCHEME } from '@shared/images'
import { NOT_SIGNED_IN, overrides } from '@shared/account'
import { type AgentDefinition, agentBin, agentOf, chosenAgent, type SessionMcp } from '@shared/agents'
import type { LayoutChange } from '@shared/layout'
import { installedAgents } from './agents'
import { accountEnv, authStatus, CONFIG_VAR, resumeEnv } from './accounts'
import { openUrl } from './openurl'
import { ChangesWatch, scopeTexts } from './changes'
import { FileRoots, GrepRunner, listFiles, OpenFilesWatch, readFile, writeFile } from './files'
import { codeCommits, CodeRepoWatch, commitFiles, mainCheckout, pullRepo, pushRepo, type WatchedRepo } from './git'
import { branchesOf, commitChanges, commitTexts, repoHistory, switchBranch } from './history'
import { serveImage } from './images'
import { McpHost, mcpPort, mcpToken } from './mcp'
import { modDir } from './mod'
import { desktopNotice, heardEvent, notify } from './notify'
import { boardKey, hasBoards, prepareBoardRepo, Project, projectId, splitKey } from './projects'
import { Popouts } from './popout'
import { ProjectWindows } from './projectwindows'
import { PtyManager } from './pty'
import { shellProbe } from './shell'
import { moveCardBetween, moveListBetween } from './store'
import { suggestTheme } from './suggest'
import { addDirsFor, CLAUDE, promptFor, resume, resumeAddDirs, stopSessionWatches, tackle } from './tackle'
import { transcriptDirs, TranscriptTails } from './transcripts'
import { saveAttachment } from './attachments'
import { trustTarget, untrustedDirs } from './trust'
import { releasesPage, updateMode, Updates } from './updates'

// Test seams: a scratch profile, a board root, a hidden window, short delays, a folder picker.
if (process.env.CORKBOARD_USER_DATA) app.setPath('userData', process.env.CORKBOARD_USER_DATA)
const HIDDEN = process.env.CORKBOARD_HIDDEN === '1'
const TIMING = {
  commitDelayMs: Number(process.env.CORKBOARD_COMMIT_DELAY_MS ?? 8000),
  syncIntervalMs: Number(process.env.CORKBOARD_SYNC_INTERVAL_MS ?? 60_000),
}
const UPDATE_CHECK_MS = 4 * 60 * 60_000

// The cards' images reach the window on a protocol of their own (src/main/images.ts), never `file:`.
// It has to be named before the app is ready; `standard` gives its URLs a host (the project) and a
// path, `secure` keeps them from counting as mixed content.
protocol.registerSchemesAsPrivileged([{ scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true } }])

let win: BrowserWindow | undefined
const projects = new Map<string, Project>()
const commitCache = new Map<string, { at: number; commits: Awaited<ReturnType<typeof codeCommits>> }>()

/** To the main window alone: what only it shows (the sessions' panel marks, its history). */
const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// Projects in windows of their own (src/main/projectwindows.ts): each is a renderer of its own,
// which hears the store's events as the main window does.
const projectWindows = new ProjectWindows({
  main: () => win,
  open: place => openProjectWindow(place),
  docked: place => {
    send('project:docked', place)
    if (win && !win.isDestroyed()) win.focus()
  },
})

/** To every window drawing boards (the main one and the project windows): the store's events. */
const broadcast = (channel: string, ...args: unknown[]) => {
  send(channel, ...args)
  for (const w of projectWindows.all()) w.webContents.send(channel, ...args)
}

/** The window that shows a project's boards: its own window while it is out, else the main one. */
const windowFor = (projectId: string) => projectWindows.windowOf(projectId) ?? (win && !win.isDestroyed() ? win : undefined)

// The status bar's repos: the code repos of the board in front (a session's own, under a
// session), watched while it is shown. One watch per window, each window having a board in front
// of its own.
const repoWatches = new Map<WebContents, CodeRepoWatch>()
function repoWatchOf(contents: WebContents): CodeRepoWatch {
  let watch = repoWatches.get(contents)
  if (!watch) {
    const made = new CodeRepoWatch((key, statuses) => !contents.isDestroyed() && contents.send('git:repoStatus', key, statuses))
    repoWatches.set(contents, made)
    contents.once('destroyed', () => {
      made.stop()
      repoWatches.delete(contents)
    })
    watch = made
  }
  return watch
}
// The Changes view of the session in front of each window: its folders, watched while it is shown.
const changesWatches = new Map<WebContents, ChangesWatch>()
function changesWatchOf(contents: WebContents): ChangesWatch {
  let watch = changesWatches.get(contents)
  if (!watch) {
    const made = new ChangesWatch((id, changes) => !contents.isDestroyed() && contents.send('changes:changed', id, changes))
    changesWatches.set(contents, made)
    contents.once('destroyed', () => {
      made.stop()
      changesWatches.delete(contents)
    })
    watch = made
  }
  return watch
}

/**
 * What a terminal's Changes view follows: a cloud session's nothing (its changes are on claude.ai),
 * a shell's or a run's nothing at all, an agent's session its folders with the bases its cards
 * recorded.
 */
function changesSessionOf(info: PtyInfo): { cloud?: boolean; folders: SessionFolder[] } | null {
  if (info.kind === 'shell' || info.kind === 'run') return null
  if (info.kind === 'cloud') return { cloud: true, folders: [] }
  let cards: Card[] = []
  let repos: WatchedRepo[] = []
  if (info.boardKey) {
    try {
      const { project } = projectOf(info.boardKey)
      cards = (info.cardIds ?? []).flatMap(id => project.store.findCard(id)?.card ?? [])
      repos = reposOf(info.boardKey)
    } catch {
      // its project closed: the folders alone, from the session
    }
  }
  return { folders: sessionFolders(info, recordedSession(cards, info), repos) }
}

// The Files view's folders, and the files each window has open, watched for the agent's writes.
const fileRoots = new FileRoots()
const fileWatches = new Map<WebContents, OpenFilesWatch>()
function fileWatchOf(contents: WebContents): OpenFilesWatch {
  let watch = fileWatches.get(contents)
  if (!watch) {
    const made = new OpenFilesWatch((dir, file) => !contents.isDestroyed() && contents.send('files:changed', dir, file))
    fileWatches.set(contents, made)
    contents.once('destroyed', () => {
      made.stop()
      fileWatches.delete(contents)
    })
    watch = made
  }
  return watch
}

const greps = new Map<WebContents, GrepRunner>()
function grepOf(contents: WebContents): GrepRunner {
  let runner = greps.get(contents)
  if (!runner) {
    const made = new GrepRunner()
    greps.set(contents, made)
    contents.once('destroyed', () => {
      made.stop()
      greps.delete(contents)
    })
    runner = made
  }
  return runner
}

/**
 * The folders a Files view opens: a session's own folder first, then the other repos it was given
 * (none for a cloud session, whose files are not here); a board's code repos on this machine.
 */
function fileRootsOf(target: FilesTarget): FileRoot[] {
  if ('board' in target) return reposOf(target.board).map(r => ({ dir: r.path, name: r.name }))
  const info = ptys.info(target.session)?.info
  if (!info || info.kind === 'cloud') return []
  const folders = changesSessionOf(info)?.folders ?? [{ dir: info.worktree ?? info.cwd, name: path.basename(info.worktree ?? info.cwd) }]
  return folders.filter(f => existsSync(f.dir)).map(f => ({ dir: f.dir, name: f.name }))
}

const repoWatch = {
  refresh: (fetch = false) => repoWatches.forEach(w => w.refresh(fetch)),
  stop: () => repoWatches.forEach(w => w.stop()),
}

// Terminal tabs in windows of their own (src/main/popout.ts). The main window still hears every
// tab's status and end, for the panel's marks; a pop-out hears its own tab's, to draw its header.
const popouts = new Popouts({
  main: () => win,
  open: info => openPopout(info),
  docked: id => send('pty:docked', id),
  seen: id => send('pty:seen', id),
})
const sendPopout = (id: string, channel: string, ...args: unknown[]) =>
  popouts.windowOf(id)?.webContents.send(channel, id, ...args)

// The sessions' transcripts some window shows the conversation of (src/main/transcripts.ts): each
// window hears only the sessions it asked for, and only what is new.
const transcripts = new TranscriptTails<WebContents>({
  send: (contents, update) => !contents.isDestroyed() && contents.send('transcript:update', update),
})
const transcriptWindows = new WeakSet<WebContents>()

const ptys = new PtyManager({
  created: info => broadcast('pty:created', info),
  data: (id, data) => popouts.target(id)?.send('pty:data', id, data),
  exit: (id, code, info, status) => {
    broadcast('pty:exit', id, code)
    sendPopout(id, 'pty:exit', code)
    if (info.sessionId) void transcripts.ended(info.sessionId)
    notices.get(id)?.close()
    void notifyTerminal({ event: 'exit', previous: status, terminal: info, exitCode: code })
  },
  updated: info => broadcast('pty:updated', info),
  status: (id, status, previous, info) => {
    broadcast('pty:status', id, status)
    sendPopout(id, 'pty:status', status)
    // A turn that ends in a pop-out in front was seen there: the panel need not count it.
    if (popouts.windowOf(id)?.isFocused()) send('pty:seen', id)
    // A tab that moved on (the person answered, or Claude left) no longer waits for them.
    notices.get(id)?.close()
    void notifyTerminal({ event: status, previous, terminal: info })
  },
})

/**
 * Says a terminal tab changed state: the desktop notification, unless the settings turned it off,
 * and the notification program, when one is set. A program's failure goes to the log and not to
 * the window: the event is already shown there, and the settings' *Try it* is where the person
 * finds out what the program does.
 */
async function notifyTerminal(told: TerminalEvent): Promise<void> {
  const config = (await readSavedConfig()).notify
  const event = heardEvent(told, !!config?.permission)
  if (!event) return
  if (config?.desktop !== false) showDesktopNotice(event)
  const command = config?.command?.trim()
  if (!command) return
  try {
    await notify(command, event)
  } catch (error) {
    console.error(`Notification program (${event.event}):`, (error as Error).message)
  }
}

// One per tab, held so it is not collected (its click would be lost), closed once the tab moves on.
const notices = new Map<string, Notification>()

/**
 * Shows the system's notification for an event that asks for one, while the window is not the one
 * in front (there, the tab's mark says it). Clicking it brings the window up on that tab.
 * CORKBOARD_NOTIFY_LOG writes it to that file instead, for the tests. An offscreen window
 * (CORKBOARD_HIDDEN) is a test's too, so with no log it shows none: its sessions are stand-ins the
 * person at this machine never started, and a notice would point them at a tab they cannot see.
 */
function showDesktopNotice(event: TerminalEvent): void {
  const notice = desktopNotice(event)
  const id = event.terminal.id
  const inFront = (w: BrowserWindow | undefined) => !!w && !w.isDestroyed() && w.isFocused()
  if (!notice || inFront(win) || inFront(popouts.windowOf(id))) return
  const log = process.env.CORKBOARD_NOTIFY_LOG
  if (log) {
    appendFileSync(log, `${notice.title}\t${notice.body}\n`)
    return
  }
  if (HIDDEN || !Notification.isSupported()) return
  const shown = new Notification({ ...notice, icon: path.join(__dirname, '../../build/icon.png') })
  const forget = () => {
    if (notices.get(id) === shown) notices.delete(id)
  }
  shown.on('click', () => {
    forget()
    showTerminal(id)
  })
  shown.on('close', forget)
  notices.set(id, shown)
  shown.show()
}

/** Brings a session to the front: its own window, else the main window with it in front there. */
function showTerminal(id: string): void {
  if (popouts.raise(id)) return
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  send('pty:show', id)
}

// ---- config ----------------------------------------------------------------------------------

const configFile = () => path.join(app.getPath('userData'), 'config.json')

async function readSavedConfig(): Promise<AppConfig> {
  let saved: Partial<AppConfig> = {}
  try {
    saved = JSON.parse(await fs.readFile(configFile(), 'utf8')) as AppConfig
  } catch {
    /* first run */
  }
  let list = saved.projects ?? []
  let codeRepos = saved.codeRepos ?? {}
  // The single board repo of earlier versions becomes the first project; its per-board code
  // repos were keyed by the board path alone.
  if (!saved.projects && saved.boardRoot) {
    const id = projectId(path.basename(saved.boardRoot), new Set())
    list = [{ id, name: path.basename(saved.boardRoot), boardRoot: saved.boardRoot }]
    codeRepos = Object.fromEntries(Object.entries(codeRepos).map(([k, v]) => [k.includes(':') ? k : boardKey(id, k), v]))
  }
  return {
    projects: list,
    codeRepos,
    ...(saved.notify ? { notify: saved.notify } : {}),
    ...(saved.order ? { order: saved.order } : {}),
    // A key retired since (`oneTabPerProject`: a project has one tab now; `discussIn`: Discuss
    // opens in a terminal only) is read past, and dropped at the next write.
    ...(saved.workClaudeDir ? { workClaudeDir: saved.workClaudeDir } : {}),
    ...(typeof saved.defaultAgent === 'string' ? { defaultAgent: saved.defaultAgent } : {}),
    ...(saved.projectAgents && typeof saved.projectAgents === 'object' ? { projectAgents: saved.projectAgents } : {}),
  }
}

/**
 * What the app opens: the saved projects, with CORKBOARD_ROOT (tests) first when set. With
 * nothing saved there is none, and the window asks for one (*Add project…*).
 */
async function readConfig(): Promise<AppConfig> {
  const saved = await readSavedConfig()
  const env = process.env.CORKBOARD_ROOT
  if (!env) return saved
  const others = saved.projects.filter(p => path.resolve(p.boardRoot) !== path.resolve(env))
  const id = projectId(path.basename(env), new Set(others.map(p => p.id)))
  return { ...saved, projects: [{ id, name: path.basename(env), boardRoot: env }, ...others] }
}

async function writeConfig(update: (config: AppConfig) => AppConfig): Promise<AppConfig> {
  // Starts from what the app has open, the test's project included (left out of the file below).
  const next = update(await readConfig())
  const env = process.env.CORKBOARD_ROOT
  // The test's project is not saved: it comes from the environment every time.
  const toSave = env ? { ...next, projects: next.projects.filter(p => path.resolve(p.boardRoot) !== path.resolve(env)) } : next
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(configFile(), `${JSON.stringify(toSave, null, 2)}\n`)
  return next
}

/** The agent a project's session runs: the one asked for, else the project's, else the default (agents.ts). */
async function agentFor(project: Project, asked?: string): Promise<AgentDefinition> {
  return chosenAgent(await readSavedConfig(), project.id, asked)
}

/** The work account's config folder, when this machine has one (accounts.ts). */
async function workClaudeDir(): Promise<string | undefined> {
  return (await readSavedConfig()).workClaudeDir
}

/** The account a project's `claude` runs under, as environment (accounts.ts). */
async function accountOf(project: Project): Promise<Record<string, string>> {
  return accountEnv(!!project.store.settings.work, await workClaudeDir())
}

/** Who the personal account and the work folder (when set) are signed in as, and what outranks both. */
async function claudeAccounts(): Promise<ClaudeAccounts> {
  const dir = await workClaudeDir()
  const [personal, work] = await Promise.all([
    authStatus(CLAUDE, {}),
    dir ? authStatus(CLAUDE, { [CONFIG_VAR]: dir }) : undefined,
  ])
  return { personal, ...(dir && work ? { work: { ...work, dir } } : {}), overrides: overrides(process.env) }
}

/**
 * Refuses to start a session under the work account while its folder is signed out: Claude would
 * stop at its login screen. An answer that couldn't be had lets it through, to fail on its own.
 */
async function ensureSignedIn(env: Record<string, string>): Promise<void> {
  const dir = env[CONFIG_VAR]
  if (!dir) return
  const account = await authStatus(CLAUDE, { [CONFIG_VAR]: dir })
  if (account.loggedIn || account.error) return
  throw new Error(`${NOT_SIGNED_IN} (${dir}): sign in to it from Corkboard settings, then try again.`)
}

function localReposFor(config: AppConfig, id: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, repo] of Object.entries(config.codeRepos ?? {})) {
    if (!key.includes(':')) continue
    const { projectId: pid, rel } = splitKey(key)
    if (pid === id) out[rel] = repo
  }
  return out
}

let opened: Promise<void> | undefined

/** Opens every configured project once; later calls wait for the same opening. */
function openProjects(): Promise<void> {
  opened ??= (async () => {
    const config = await readConfig()
    for (const pc of config.projects) await openProject(pc, config)
  })()
  return opened
}

async function openProject(pc: ProjectConfig, config: AppConfig): Promise<Project | undefined> {
  if (projects.has(pc.id)) return projects.get(pc.id)
  if (!existsSync(pc.boardRoot)) return undefined
  const project = new Project(
    pc,
    localReposFor(config, pc.id),
    {
      delta: delta => broadcast('board:delta', delta),
      treeChanged: () => broadcast('boards:treeChanged'),
      // Before the tree that no longer has the old key: the windows carry their state over first.
      boardMoved: (from, to) => {
        projectWindows.rekey(from, to)
        broadcast('boards:moved', from, to)
      },
      committed: (id, summary) => broadcast('git:boardCommitted', id, summary),
      syncStatus: (id, status) => broadcast('sync:status', id, status),
    },
    TIMING,
  )
  projects.set(pc.id, project)
  await project.open()
  return project
}

function projectOf(key: string): { project: Project; rel: string } {
  const { projectId: id, rel } = splitKey(key)
  const project = projects.get(id)
  if (!project) throw new Error(`No project ${id} is open.`)
  return { project, rel }
}

function store(key: string) {
  const { project, rel } = projectOf(key)
  return { store: project.store, rel, project }
}

function codeRepoOf(key: string): string | undefined {
  const { project, rel } = projectOf(key)
  return project.store.board(rel).codeRepo
}

/** A board's code repos that are on this machine, main first. */
function reposOf(key: string): WatchedRepo[] {
  const { project, rel } = projectOf(key)
  return (project.store.board(rel).repos ?? []).flatMap(r => (r.path && existsSync(r.path) ? [{ name: r.name, path: r.path }] : []))
}

/** One of a board's code repos by name (none: the main one), or an error when it isn't here. */
function repoOf(key: string, name?: string): string {
  const repos = reposOf(key)
  const repo = name ? repos.find(r => r.name === name) : repos[0]
  if (!repo) throw new Error(name ? `This board has no code repo ${name} here.` : 'This board has no code repo here.')
  return repo.path
}

async function pickFolder(title: string): Promise<string | null> {
  if (process.env.CORKBOARD_PICK_FOLDER) return process.env.CORKBOARD_PICK_FOLDER
  const result = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

async function pickFile(title: string): Promise<string | null> {
  if (process.env.CORKBOARD_PICK_FILE) return process.env.CORKBOARD_PICK_FILE
  const result = await dialog.showOpenDialog(win!, { title, properties: ['openFile'] })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

// ---- moves between projects --------------------------------------------------------------------

/** Moves a card to a board of any open project (`moveCardBetween` across two). */
async function moveCard(fromKey: string, id: string, toKey: string, list: string | null, pos?: number): Promise<Card> {
  const from = projectOf(fromKey)
  const to = projectOf(toKey)
  if (from.project === to.project) return from.project.store.moveCard(from.rel, id, to.rel, list, pos)
  if (to.project.store.findCard(id)) throw new Error(`${to.project.name} already has a card ${id}.`)
  return moveCardBetween(from.project.store, from.rel, id, to.project.store, to.rel, list, pos)
}

async function moveList(fromKey: string, listId: string, toKey: string): Promise<string> {
  const from = projectOf(fromKey)
  const to = projectOf(toKey)
  if (from.project === to.project) return from.project.store.moveList(from.rel, listId, to.rel)
  for (const card of from.project.store.board(from.rel).cards.filter(c => c.list === listId)) {
    if (to.project.store.findCard(card.id)) throw new Error(`${to.project.name} already has a card ${card.id}.`)
  }
  return moveListBetween(from.project.store, from.rel, listId, to.project.store, to.rel)
}

/**
 * Moves a board folder (its child boards with it) to the top of another project's repo. Card ids
 * travel with it, so its keys must be free there.
 */
async function moveBoardToProject(key: string, targetId: string): Promise<string> {
  const from = projectOf(key)
  const target = projects.get(targetId)
  if (!target) throw new Error(`No project ${targetId}`)
  if (target === from.project) throw new Error('The board is already in that project.')
  from.project.keepMainBoard(from.rel, 'moved')
  const keys = from.project.store.keysUnder(from.rel)
  const taken = new Set(target.store.allBoards().map(b => b.meta.key))
  const clash = keys.filter(k => taken.has(k))
  if (clash.length) throw new Error(`${target.name} already uses the key${clash.length > 1 ? 's' : ''} ${clash.join(', ')}.`)
  const name = path.basename(from.rel)
  let dest = name
  for (let n = 2; existsSync(path.join(target.root, dest)); n++) dest = `${name}-${n}`
  await fs.cp(path.join(from.project.root, from.rel), path.join(target.root, dest), { recursive: true })
  await from.project.store.deleteBoard(from.rel, true)
  await target.store.reload()
  from.project.committer.touch()
  target.committer.touch()
  return target.key(dest)
}

/**
 * Moves a board into another board of its project (`intoKey`; null: out to the top level), its
 * child boards with it, and answers its new key. The code repos this machine set for it, kept in
 * the app config by board key, follow it.
 */
async function moveBoardWithin(key: string, intoKey: string | null): Promise<string> {
  const { project, rel } = projectOf(key)
  const into = intoKey === null ? null : projectOf(intoKey)
  if (into && into.project !== project) throw new Error('A board moves into a board of its own project: use Move to project for another.')
  const to = project.key(await project.store.moveBoard(rel, into ? into.rel : null, project.mainBoard()))
  const config = await writeConfig(c => {
    if (!c.codeRepos) return c
    const codeRepos = Object.fromEntries(
      Object.entries(c.codeRepos).map(([k, v]) => {
        const at = k.indexOf('#')
        return [at < 0 ? movedPath(k, key, to) : movedPath(k.slice(0, at), key, to) + k.slice(at), v]
      }),
    )
    return { ...c, codeRepos }
  })
  project.setCodeRepo(project.codeRepo, localReposFor(config, project.id))
  commitCache.clear()
  return to
}

// ---- IPC -------------------------------------------------------------------------------------

function registerIpc(): void {
  ipcMain.handle('config:get', async () => {
    await openProjects()
    return readConfig()
  })

  ipcMain.handle('projects:list', async () => {
    await openProjects()
    return [...projects.values()].map(p => p.node())
  })
  ipcMain.handle('projects:pickFolder', (_e, title: string) => pickFolder(title))
  ipcMain.handle('projects:hasBoards', (_e, boardRoot: string) => hasBoards(path.resolve(boardRoot)))
  ipcMain.handle('projects:add', async (_e, opts: NewProject) => {
    await openProjects()
    const root = path.resolve(opts.boardRoot)
    if ([...projects.values()].some(p => p.root === root)) throw new Error('That board repo is already a project.')
    await prepareBoardRepo(root)
    const name = opts.name?.trim() || path.basename(root)
    const pc: ProjectConfig = {
      id: projectId(name, new Set(projects.keys())),
      name,
      boardRoot: root,
      ...(opts.codeRepo ? { codeRepo: opts.codeRepo } : {}),
    }
    const config = await writeConfig(c => ({ ...c, projects: [...c.projects, pc] }))
    const project = await openProject(pc, config)
    // A folder with no board yet gets its main board with it.
    if (project && !project.store.tree().length) await project.makeMainBoard(opts.board?.title?.trim() || name, opts.board?.key)
    broadcast('boards:treeChanged')
    return pc.id
  })
  ipcMain.handle('projects:update', async (_e, id: string, patch: { name?: string; codeRepo?: string | null }) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    const config = await writeConfig(c => ({
      ...c,
      projects: c.projects.map(p => {
        if (p.id !== id) return p
        const next = { ...p, ...(patch.name !== undefined ? { name: patch.name.trim() || p.name } : {}) }
        if (patch.codeRepo !== undefined) {
          if (patch.codeRepo) next.codeRepo = patch.codeRepo
          else delete next.codeRepo
        }
        return next
      }),
    }))
    const pc = config.projects.find(p => p.id === id)
    if (pc) {
      project.name = pc.name
      project.setCodeRepo(pc.codeRepo, localReposFor(config, id))
    }
    commitCache.clear()
    broadcast('boards:treeChanged')
  })
  ipcMain.handle('projects:setTheme', async (_e, id: string, theme: ProjectTheme | null) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    await project.store.saveTheme(theme)
  })
  ipcMain.handle('projects:setSettings', async (_e, id: string, patch: ProjectSettingsPatch) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    await project.store.saveSettings(patchSettings(project.store.settings, patch))
    commitCache.clear()
  })
  ipcMain.handle('projects:suggestTheme', async (_e, id: string) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    const repo = project.codeRepo
    if (!repo || !existsSync(repo)) {
      throw new Error(`${project.name} has no code folder on this machine to read: set one in its project settings.`)
    }
    // The project's agent answers, when it has a run that answers one prompt; Claude Code otherwise.
    const chosen = await agentFor(project)
    const agent = chosen.headless ? chosen : agentOf()
    return suggestTheme(repo, project.name, accountEnv(!!project.store.settings.work, await workClaudeDir(), agent), agent)
  })
  ipcMain.handle('projects:addGuide', async (_e, id: string) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    await project.addGuide()
    broadcast('boards:treeChanged')
  })
  ipcMain.handle('projects:archive', (_e, id: string) => {
    const project = projects.get(id)
    if (!project) throw new Error(`No project ${id}`)
    return project.archive()
  })
  ipcMain.handle('projects:dismissRenumbered', async (_e, id: string) => {
    projects.get(id)?.sync.dismissRenumbered()
  })
  ipcMain.handle('projects:remove', async (_e, id: string) => {
    const project = projects.get(id)
    if (!project) return
    await project.close()
    projects.delete(id)
    projectWindows.close(id)
    await writeConfig(c => ({ ...c, projects: c.projects.filter(p => p.id !== id) }))
    broadcast('boards:treeChanged')
  })

  // The key is a board's (its main repo) or `<board>#<repo name>` (another of its repos).
  ipcMain.handle('config:setCodeRepo', async (_e, key: string, repo: string | null) => {
    const board = key.split('#')[0]
    const { project } = projectOf(board)
    const config = await writeConfig(c => {
      const codeRepos = { ...(c.codeRepos ?? {}) }
      if (repo) codeRepos[key] = repo
      else delete codeRepos[key]
      return { ...c, codeRepos }
    })
    project.setCodeRepo(project.codeRepo, localReposFor(config, project.id))
    commitCache.clear()
    return projectOf(board).project.board(projectOf(board).rel)
  })
  ipcMain.handle('config:pickFolder', (_e, title: string) => pickFolder(title))
  ipcMain.handle('config:pickFile', (_e, title: string) => pickFile(title))
  ipcMain.handle('config:setNotify', async (_e, notify: NotifyConfig | null) => {
    const command = notify?.command?.trim()
    const next: NotifyConfig = {
      ...(notify?.desktop === false ? { desktop: false } : {}),
      ...(command ? { command } : {}),
      ...(notify?.permission ? { permission: true } : {}),
    }
    await writeConfig(c => {
      const { notify: _, ...rest } = c
      return Object.keys(next).length ? { ...rest, notify: next } : rest
    })
  })
  ipcMain.handle('config:setDefaultAgent', async (_e, id: string | null) => {
    await writeConfig(c => {
      const { defaultAgent: _, ...rest } = c
      return id && id !== 'claude' ? { ...rest, defaultAgent: id } : rest
    })
  })
  ipcMain.handle('config:setProjectAgent', async (_e, projectId: string, id: string | null) => {
    await writeConfig(c => {
      const { projectAgents, ...rest } = c
      const { [projectId]: _, ...others } = projectAgents ?? {}
      const next = id ? { ...others, [projectId]: id } : others
      return Object.keys(next).length ? { ...rest, projectAgents: next } : rest
    })
  })
  ipcMain.handle('agents:list', (_e, fresh?: boolean) => installedAgents(!!fresh))
  ipcMain.handle('config:setWorkClaudeDir', async (_e, dir: string | null) => {
    await writeConfig(c => {
      const { workClaudeDir: _, ...rest } = c
      return dir?.trim() ? { ...rest, workClaudeDir: dir.trim() } : rest
    })
  })
  ipcMain.handle('config:setOrder', async (_e, patch: SidebarOrder) => {
    await writeConfig(c => {
      const { order: _, ...rest } = c
      const order = patchOrder(c.order, patch)
      return Object.keys(order).length ? { ...rest, order } : rest
    })
  })
  // Runs a program as the notifications would, with a `test` event; answers what went wrong.
  ipcMain.handle('config:tryNotify', async (_e, command: string): Promise<string | null> => {
    const terminal = { id: 'test', title: 'Test', cwd: os.homedir(), kind: 'shell' as const }
    try {
      await notify(command, { event: 'test', previous: 'shell', terminal })
      return null
    } catch (error) {
      return (error as Error).message
    }
  })

  ipcMain.handle('boards:load', (_e, key: string) => {
    const { project, rel } = projectOf(key)
    return project.board(rel)
  })
  ipcMain.handle('boards:create', async (_e, parentKey: string, title: string, key?: string) => {
    // A board at a project's top level has the parent `<project id>:`.
    const { project, rel } = projectOf(parentKey)
    return project.key(await project.store.createBoard(rel, title, key))
  })
  ipcMain.handle('boards:updateMeta', (_e, key: string, patch: Partial<BoardMeta>) => {
    const s = store(key)
    return s.store.updateMeta(s.rel, patch)
  })
  ipcMain.handle('boards:archive', async (_e, key: string, archived: boolean) => {
    const s = store(key)
    if (archived) s.project.keepMainBoard(s.rel, 'archived')
    await s.store.archiveBoard(s.rel, archived)
  })
  ipcMain.handle('boards:remove', (_e, key: string, force?: boolean) => {
    const s = store(key)
    s.project.keepMainBoard(s.rel, 'deleted')
    return s.store.deleteBoard(s.rel, !!force)
  })
  ipcMain.handle('boards:moveToProject', (_e, key: string, targetId: string) => moveBoardToProject(key, targetId))
  ipcMain.handle('boards:moveInto', (_e, key: string, intoKey: string | null) => moveBoardWithin(key, intoKey))
  ipcMain.handle('boards:index', () =>
    [...projects.values()].flatMap(project =>
      project.store.allBoards().flatMap(b =>
        b.cards.map(c => {
          // An archived card, or any card of an archived board: a link to it still resolves and
          // says so, and the pickers leave it out.
          const archived = !!c.archived || project.store.isArchived(b.path)
          // Its list, Jira key and last change are for search everywhere: where it is, and what
          // it is found by.
          const entry = {
            id: c.id,
            title: c.title,
            boardPath: project.key(b.path),
            boardTitle: b.meta.title,
            list: c.list,
            ...(c.jira ? { jira: c.jira } : {}),
            ...(c.updated ? { updated: c.updated } : {}),
          }
          return archived ? { ...entry, archived } : entry
        }),
      ),
    ),
  )

  ipcMain.handle('cards:create', (_e, key: string, fields) => {
    const s = store(key)
    return s.store.createCard(s.rel, fields)
  })
  ipcMain.handle('cards:update', (_e, key: string, id: string, patch: CardPatch) => {
    const s = store(key)
    return s.store.updateCard(s.rel, id, patch)
  })
  ipcMain.handle('cards:updateMany', (_e, key: string, patches: { id: string; patch: CardPatch }[]) => {
    const s = store(key)
    return s.store.updateCards(s.rel, patches)
  })
  ipcMain.handle('cards:move', (_e, from: string, id: string, to: string, list: string | null, pos?: number) =>
    moveCard(from, id, to, list, pos),
  )
  ipcMain.handle('cards:duplicate', (_e, key: string, id: string) => {
    const s = store(key)
    return s.store.duplicateCard(s.rel, id)
  })
  ipcMain.handle('cards:filePath', (_e, key: string, id: string) => {
    const s = store(key)
    return s.store.cardFile(s.rel, id)
  })
  ipcMain.handle('cards:addImage', async (_e, key: string, id: string, bytes: Uint8Array) => {
    const s = store(key)
    const src = await s.store.addImage(s.rel, id, bytes)
    // The watch leaves a card's image folder alone: the commit has to be asked for.
    s.project.committer.touch()
    return src
  })
  ipcMain.handle('lists:move', (_e, from: string, listId: string, to: string) => moveList(from, listId, to))
  ipcMain.handle('map:save', (_e, key: string, map: BoardMap) => {
    const s = store(key)
    return s.store.saveMap(s.rel, map)
  })

  ipcMain.handle('git:cardCommits', async (_e, key: string) => {
    const repos = reposOf(key)
    if (!repos.length) return []
    // A work project's cards are also found by their Jira keys, so the cache is per set of keys.
    const { project, rel } = projectOf(key)
    const keys = project.store.settings.work
      ? project.store.board(rel).cards.flatMap(c => (c.jira ? [c.jira.toUpperCase()] : [])).sort()
      : []
    const cacheKey = `${repos.map(r => r.path).join('\0')}\0${keys.join(',')}`
    const cached = commitCache.get(cacheKey)
    if (cached && Date.now() - cached.at < 10_000) return cached.commits
    // Each repo's commits, named by their repo when there are several; newest first across them.
    const several = repos.length > 1
    const lists = await Promise.all(
      repos.map(r => codeCommits(r.path, keys).then(list => (several ? list.map(c => ({ ...c, repo: r.name })) : list), () => [])),
    )
    const commits = lists.flat().sort((a, b) => b.date.localeCompare(a.date))
    commitCache.set(cacheKey, { at: Date.now(), commits })
    return commits
  })
  ipcMain.handle('git:commitFiles', async (_e, key: string, sha: string, repo?: string) => {
    const dir = reposOf(key).find(r => (repo ? r.name === repo : true))?.path
    return dir ? commitFiles(dir, sha) : []
  })
  // The status bar's repos: none for a board without a code repo here, or one that isn't a git repo.
  ipcMain.handle('git:watchRepo', (e, key: string | null) => repoWatchOf(e.sender).watch(key, key ? reposOf(key) : []))
  ipcMain.handle('changes:watch', (e, info: PtyInfo | null) =>
    changesWatchOf(e.sender).follow(info?.id ?? null, info ? changesSessionOf(info) : null),
  )
  ipcMain.handle('changes:texts', (_e, info: PtyInfo, dir: string, scope: ChangesScope, file: string, from?: string) => {
    // Only a folder of that session: the renderer names one, main checks it is.
    const folder = changesSessionOf(info)?.folders.find(f => f.dir === dir)
    if (!folder) throw new Error('That folder is not one of the session’s.')
    return scopeTexts(folder.dir, scope, file, folder.base, from)
  })
  ipcMain.on('files:unsaved', (e, count: number) => unsavedFiles.set(e.sender, Number(count) || 0))
  ipcMain.handle('files:roots', (_e, target: FilesTarget) => fileRoots.allow(fileRootsOf(target)))
  ipcMain.handle('files:list', (_e, dir: string) => {
    if (!fileRoots.has(dir)) throw new Error('That folder is not open here.')
    return listFiles(dir)
  })
  ipcMain.handle('files:read', async (_e, dir: string, file: string) => readFile(await fileRoots.resolve(dir, file)))
  ipcMain.handle('files:write', async (_e, dir: string, file: string, text: string) => writeFile(await fileRoots.resolve(dir, file), String(text)))
  ipcMain.handle('files:grep', (e, dir: string, query: string, opts: GrepOptions) => {
    if (!fileRoots.has(dir)) throw new Error('That folder is not open here.')
    return grepOf(e.sender).run(dir, String(query), opts ?? {})
  })
  ipcMain.handle('files:watch', async (e, files: { dir: string; file: string }[]) => {
    const checked = await Promise.all(files.map(f => fileRoots.resolve(f.dir, f.file).then(full => ({ ...f, full }), () => null)))
    fileWatchOf(e.sender).set(checked.filter(f => f !== null))
  })
  ipcMain.handle('git:push', async (_e, key: string, name?: string) => {
    const status = await pushRepo(repoOf(key, name))
    repoWatch.refresh()
    return status
  })
  ipcMain.handle('git:pull', async (_e, key: string, name?: string) => {
    const result = await pullRepo(repoOf(key, name))
    commitCache.clear()
    repoWatch.refresh()
    return result
  })
  // The History page and the branch picker, over a board's code repo by its name on the board.
  ipcMain.handle('git:history', (_e, key: string, name: string, skip = 0) => repoHistory(repoOf(key, name), Number(skip) || 0))
  ipcMain.handle('git:commitChanges', (_e, key: string, name: string, sha: string) => commitChanges(repoOf(key, name), String(sha)))
  ipcMain.handle('git:commitTexts', (_e, key: string, name: string, sha: string, file: string, from?: string) =>
    commitTexts(repoOf(key, name), String(sha), String(file), from),
  )
  ipcMain.handle('git:branches', (_e, key: string, name: string) => branchesOf(repoOf(key, name)))
  ipcMain.handle('git:switch', async (_e, key: string, name: string, branch: string, how: SwitchHow) => {
    if (how !== 'local' && how !== 'remote' && how !== 'create') throw new Error(`No such switch: ${how}`)
    const status = await switchBranch(repoOf(key, name), String(branch), how)
    commitCache.clear()
    repoWatch.refresh()
    return status
  })
  ipcMain.handle('sync:now', async (_e, id?: string) => {
    const list = id ? [projects.get(id)].filter((p): p is Project => !!p) : [...projects.values()]
    const results = await Promise.all(list.map(p => p.sync.sync()))
    return results[0] ?? ({ state: 'local' } as SyncStatus)
  })

  ipcMain.on('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('clipboard:read', () => clipboard.readText())

  ipcMain.handle('claude:info', () => claudeInfo())
  // An agent's own update (`claude update`), in a terminal tab titled by the command, which the
  // window knows to read the agents' versions again after.
  const updateAgent = (agent: AgentDefinition, key?: string) => {
    if (!agent.update) throw new Error(`${agent.name} has no update command the app knows.`)
    const repo = key ? codeRepoOf(key) : undefined
    return ptys.create({
      title: [agent.bin, ...agent.update].join(' '),
      cwd: repo && existsSync(repo) ? repo : os.homedir(),
      command: [agentBin(agent, process.env), ...agent.update],
      kind: 'shell',
    })
  }
  ipcMain.handle('claude:update', (_e, key?: string) => updateAgent(agentOf('claude'), key))
  ipcMain.handle('agents:update', (_e, id: string, key?: string) => updateAgent(agentOf(id), key))
  ipcMain.handle('claude:accounts', () => claudeAccounts())
  // `claude auth login` for a config folder, in a terminal tab: the sign-in opens a browser and may
  // ask for a code, which the tab takes.
  ipcMain.handle('claude:signIn', async (_e, dir: string) => {
    const folder = dir?.trim()
    if (!folder) throw new Error('Set the work Claude account\'s folder first.')
    await fs.mkdir(folder, { recursive: true })
    return ptys.create({
      title: 'Sign in: work Claude account',
      cwd: os.homedir(),
      command: [CLAUDE, 'auth', 'login'],
      env: { [CONFIG_VAR]: folder },
      kind: 'shell',
    })
  })

  ipcMain.handle('updates:status', () => updates?.status ?? updatesOff)
  ipcMain.handle('updates:check', () => updates?.check())
  ipcMain.handle('updates:install', () => updates?.install())

  // A board's shell runs under its project's account, so a `claude` typed there is the one its
  // sessions get.
  ipcMain.handle('pty:create', async (_e, opts: { title: string; boardPath?: string; cwd?: string }) => {
    let cwd = opts.cwd
    let env: Record<string, string> | undefined
    if (opts.boardPath) {
      const { project } = projectOf(opts.boardPath)
      env = await accountOf(project)
      if (!cwd) {
        const repo = codeRepoOf(opts.boardPath)
        cwd = repo && existsSync(repo) ? repo : project.root
      }
    }
    return ptys.create({ title: opts.title, cwd: cwd ?? os.homedir(), kind: 'shell', boardKey: opts.boardPath, env })
  })
  // A board's runs: one terminal per code repo that names a command, in that repo's main checkout,
  // ending with the command.
  const runOf = (key: string, repo: string) => ptys.list().find(t => t.kind === 'run' && t.boardKey === key && t.repo === repo)
  ipcMain.handle('run:start', async (_e, key: string, name: string) => {
    const running = runOf(key, name)
    if (running) return running
    const { project, rel } = projectOf(key)
    const board = project.store.board(rel)
    const repo = board.repos?.find(r => r.name === name)
    if (!repo?.run?.command.trim()) throw new Error(`This board names no command to run in ${name}.`)
    if (!repo.path || !existsSync(repo.path)) throw new Error(`The code repo ${name} isn't on this machine.`)
    return ptys.create({
      title: `Run: ${board.meta.title}${(board.repos?.length ?? 0) > 1 ? ` · ${name}` : ''}`,
      cwd: await mainCheckout(repo.path),
      line: repo.run.command,
      kind: 'run',
      boardKey: key,
      repo: name,
      ...(repo.run.close ? { closeOnExit: true } : {}),
    })
  })
  ipcMain.handle('run:stop', async (_e, key: string, name: string) => {
    const running = runOf(key, name)
    if (running) await ptys.stop(running.id)
  })
  ipcMain.on('pty:write', (_e, id: string, data: string) => ptys.write(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => ptys.resize(id, cols, rows))
  ipcMain.on('pty:kill', (_e, id: string) => {
    popouts.close(id)
    ptys.kill(id)
  })
  ipcMain.handle('pty:popOut', (_e, info: PtyInfo) => popouts.popOut(info))
  ipcMain.handle('pty:dock', (_e, id: string) => popouts.dock(id))
  // A window starts drawing a terminal: it gets what was printed so far, and the output from now on.
  ipcMain.handle('pty:attach', (e, id: string) => {
    const info = popouts.attach(id, e.sender)
    return { info, status: ptys.info(id)?.status, scrollback: ptys.scrollback(id) }
  })
  ipcMain.handle('pty:list', () => ptys.list())
  // A window starts or stops showing a session's conversation (src/main/transcripts.ts). An agent
  // that keeps no transcript has none: null.
  ipcMain.handle('transcript:watch', async (e, sessionId: string, agentId?: string) => {
    const agent = agentOf(agentId)
    if (!agent.transcript || typeof sessionId !== 'string' || !sessionId) return null
    const contents = e.sender
    if (!transcriptWindows.has(contents)) {
      transcriptWindows.add(contents)
      contents.once('destroyed', () => transcripts.drop(contents))
    }
    const dirs = transcriptDirs(agent, await workClaudeDir())
    return transcripts.watch(contents, { sessionId, source: agent.transcript, dirs })
  })
  ipcMain.handle('transcript:unwatch', (e, sessionId: string) => transcripts.unwatch(e.sender, sessionId))
  // An image attached to a message in the Conversation view: written where the agent can read it.
  ipcMain.handle('attachments:save', (_e, bytes: Uint8Array) => saveAttachment(bytes))
  ipcMain.handle('pty:show', (_e, id: string) => showTerminal(id))

  // A project in a window of its own (projectwindows.ts), and where a board is shown: in the
  // window its project is in, which comes to the front.
  ipcMain.handle('windows:popOutProject', (_e, place: ProjectPlace) => {
    if (projects.has(place.project)) projectWindows.popOut(place)
  })
  ipcMain.handle('windows:dockProject', (_e, id: string) => projectWindows.dock(id))
  ipcMain.handle('windows:raiseProject', (_e, id: string) => projectWindows.raise(id))
  ipcMain.handle('windows:projects', () => projectWindows.list())
  ipcMain.on('windows:moved', (e, place: ProjectPlace) => projectWindows.moved(e.sender, place))
  // A project window's layout goes to the other windows, the main one keeping it (src/shared/layout.ts).
  ipcMain.on('windows:layout', (e, change: LayoutChange) => {
    for (const w of [win, ...projectWindows.all()]) {
      if (w && !w.isDestroyed() && w.webContents !== e.sender) w.webContents.send('layout:changed', change)
    }
  })
  ipcMain.handle('windows:show', (_e, key: string, opts?: BoardShow) => showBoard(key, opts))
  ipcMain.handle('pty:running', (_e, id: string) => ptys.running(id))

  const open = (url: string) => shell.openExternal(url)
  ipcMain.handle('tackle:start', async (_e, req: TackleRequest) => {
    const { project, rel } = projectOf(req.boardPath)
    const workDir = await workClaudeDir()
    const agent = await agentFor(project, req.agent)
    await ensureSignedIn(accountEnv(!!project.store.settings.work, workDir, agent))
    return tackle({ ...req, boardPath: rel, agent: agent.id }, project.store, ptys, req.boardPath, await mcpReady, companionMod, workDir)
  })
  ipcMain.handle('tackle:prompt', async (_e, req: TackleRequest) => {
    const { project, rel } = projectOf(req.boardPath)
    return promptFor({ ...req, boardPath: rel, agent: (await agentFor(project, req.agent)).id }, project.store)
  })
  ipcMain.handle('tackle:resume', async (_e, key: string, ref: SessionRef) => {
    const { project, rel } = projectOf(key)
    const workDir = await workClaudeDir()
    const work = !!project.store.settings.work
    const agent = agentOf(ref.agent)
    if (ref.kind === 'cloud') await ensureSignedIn(accountEnv(work, workDir, agent))
    else if (ref.id) await ensureSignedIn(resumeEnv(work, workDir, ref.id, agent))
    return resume(project.store, ptys, rel, ref, key, await mcpReady, companionMod, workDir)
  })
  // The `--add-dir` folders a session would start with that its account doesn't trust yet, which
  // Claude Code would ask about before it starts (trust.ts).
  ipcMain.handle('tackle:untrusted', async (_e, req: TackleRequest) => {
    const { project, rel } = projectOf(req.boardPath)
    const agent = await agentFor(project, req.agent)
    const account = accountEnv(!!project.store.settings.work, await workClaudeDir(), agent)
    // A board's folder is trusted where the board repo is: once covers every board.
    const dirs = untrustedDirs(addDirsFor({ ...req, boardPath: rel }, project.store), account, process.env, agent)
    return [...new Set(dirs.map(d => trustTarget(d, [project.store.root])))]
  })
  ipcMain.handle('tackle:resumeUntrusted', async (_e, key: string, ref: SessionRef) => {
    const { project, rel } = projectOf(key)
    if (!ref.id) return []
    const agent = agentOf(ref.agent)
    const account = resumeEnv(!!project.store.settings.work, await workClaudeDir(), ref.id, agent)
    const dirs = untrustedDirs(resumeAddDirs(project.store, rel, ref), account, process.env, agent)
    return [...new Set(dirs.map(d => trustTarget(d, [project.store.root])))]
  })
  // `claude` in a folder, under the account a board's sessions (or one resumed session) run under:
  // Claude Code's own trust question comes up there, and an answer given there is kept.
  ipcMain.handle('tackle:trust', async (_e, key: string, dir: string, sessionId?: string) => {
    const { project } = projectOf(key)
    const work = !!project.store.settings.work
    const workDir = await workClaudeDir()
    if (!dir || !existsSync(dir)) throw new Error(`${dir} isn't on this machine.`)
    return ptys.create({
      title: `Trust: ${path.basename(dir)}`,
      cwd: dir,
      command: [CLAUDE],
      env: sessionId ? resumeEnv(work, workDir, sessionId) : accountEnv(work, workDir),
      kind: 'shell',
      boardKey: key,
    })
  })

  ipcMain.on('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) void openUrl(url, open)
  })
  ipcMain.on('shell:openPath', (_e, target: string) => {
    const resolved = path.resolve(target)
    if ([...projects.values()].some(p => resolved.startsWith(p.root))) void shell.openPath(resolved)
  })
}

/** `claude --version` as the terminals would run it: through a login shell, for nvm's PATH. */
function claudeInfo(): Promise<ClaudeInfo> {
  return new Promise(resolve => {
    const probe = shellProbe({
      unix: `command -v ${CLAUDE} && ${CLAUDE} --version`,
      windows: `(Get-Command ${CLAUDE}).Source; & ${CLAUDE} --version`,
    })
    execFile(probe.file, probe.args, { timeout: 20_000, env: process.env, windowsHide: true }, (error, stdout) => {
      const lines = stdout.split('\n').map(l => l.trim()).filter(Boolean)
      const version = /(\d+\.\d+\.\d+)/.exec(lines.find(l => /Claude Code/i.test(l)) ?? lines.at(-1) ?? '')?.[1]
      const where = lines.find(l => l.startsWith('/') || /^[A-Za-z]:\\/.test(l))
      resolve(version ? { version, path: where } : { error: error?.message ?? 'claude not found' })
    })
  })
}

// ---- updates ---------------------------------------------------------------------------------

let updates: Updates | undefined
let updatesOff: UpdateStatus = { current: app.getVersion(), state: 'off' }

/** Starts checking for updates, when this copy is one that updates (see updates.ts). */
function startUpdates(): void {
  const resource = (name: string) => {
    try {
      return readFileSync(path.join(process.resourcesPath, name), 'utf8').trim()
    } catch {
      return undefined
    }
  }
  const mode = updateMode({
    packaged: app.isPackaged,
    platform: process.platform,
    env: process.env,
    releases: releasesPage(resource('app-update.yml')),
    packageType: resource('package-type'),
    rpmOwned: () => {
      try {
        execFileSync('rpm', ['-qf', process.execPath], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    },
    nsisInstalled: () => readdirSync(path.dirname(process.execPath)).some(f => /^Uninstall .*\.exe$/i.test(f)),
    // process.execPath is <bundle>/Contents/MacOS/Corkboard.
    inApplications: () => {
      const bundle = path.resolve(process.execPath, '../../..')
      return ['/Applications', path.join(os.homedir(), 'Applications')].some(dir => bundle.startsWith(dir + path.sep))
    },
  })
  if (mode.kind === 'off') {
    updatesOff = { ...updatesOff, message: mode.why }
    return
  }
  updates = new Updates(autoUpdater, {
    current: app.getVersion(),
    releases: mode.releases,
    notifyOnly: mode.kind === 'notify',
    prepareQuit,
    relaunch: () => {
      app.relaunch()
      app.quit()
    },
    onStatus: status => send('updates:changed', status),
  })
  updates.start(UPDATE_CHECK_MS)
}

// ---- window ----------------------------------------------------------------------------------

function createWindow(): void {
  win = appWindow({ width: 1500, height: 940, minWidth: 900, minHeight: 560, title: 'Corkboard' })
  // Coming back to the window is when the other machine's changes matter.
  const main = win
  win.on('focus', () => {
    for (const project of projects.values()) project.sync.syncIfStale()
    // Work done in another window (a commit in an editor's own git) shows in the status bar.
    repoWatches.get(main.webContents)?.refresh(true)
  })
  win.on('closed', () => {
    popouts.closeAll()
    projectWindows.closeAll()
  })
  navCommands(win)
  loadPage(win)
}

/**
 * Mouse 4 and 5 on Windows: the window gets them as app commands, and the renderer keeps the
 * history of tabs they go through. Linux sends the same app commands, but the page also sees the
 * buttons there and steps on them itself: listening on both would step twice.
 */
function navCommands(target: BrowserWindow): void {
  if (process.platform !== 'win32') return
  target.on('app-command', (_e, command) => {
    if (command === 'browser-backward') target.webContents.send('nav:step', 'back')
    else if (command === 'browser-forward') target.webContents.send('nav:step', 'forward')
  })
}

/**
 * A project's own window: the same page, which `?project=<id>` turns into that project's boards,
 * opened on the board and view its tab showed. Its size is not kept: it lasts while it is out.
 */
function openProjectWindow(place: ProjectPlace): BrowserWindow {
  const name = projects.get(place.project)?.name ?? place.project
  const target = appWindow({ width: 1280, height: 820, minWidth: 640, minHeight: 400, title: name })
  // Coming to it is when the other machine's changes to its project matter, as for the main window.
  target.on('focus', () => {
    projects.get(place.project)?.sync.syncIfStale()
    repoWatches.get(target.webContents)?.refresh(true)
  })
  navCommands(target)
  loadPage(target, { project: place.project, board: place.board, view: place.view })
  return target
}

/**
 * Shows a board (a card on it, or its project's archive) in the window its project is in (its
 * own, else the main window), and brings that window to the front.
 */
function showBoard(key: string, opts: BoardShow = {}): void {
  const target = windowFor(key.slice(0, key.indexOf(':')))
  if (!target) return
  if (target.isMinimized()) target.restore()
  target.show()
  target.focus()
  target.webContents.send('card:show', key, opts)
}

/**
 * A terminal tab's own window: the same page, which `?popout=<id>` turns into that one terminal.
 * Where it was and its size are not kept: a pop-out lasts as long as the tab is out.
 */
function openPopout(info: PtyInfo): BrowserWindow {
  const popout = appWindow({ width: 960, height: 600, minWidth: 360, minHeight: 200, title: info.title })
  loadPage(popout, { popout: info.id })
  return popout
}

/** The app's page; with a query, one terminal's (`popout`) or one project's (`project`). */
function loadPage(target: BrowserWindow, query?: Record<string, string>): void {
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v)
    void target.loadURL(url.toString())
  } else void target.loadFile(path.join(__dirname, '../renderer/index.html'), { query })
}

/** A window of the app's page, shown once drawn, that never leaves that page. */
function appWindow(size: Pick<Electron.BrowserWindowConstructorOptions, 'width' | 'height' | 'minWidth' | 'minHeight' | 'title'>): BrowserWindow {
  const w = new BrowserWindow({
    ...size,
    show: false,
    backgroundColor: '#161616',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      // A test's hidden window renders offscreen: a plain hidden window stops its animation
      // frames after the first capture, and the clicks that follow never see a stable element.
      offscreen: HIDDEN,
      backgroundThrottling: !HIDDEN,
    },
  })
  w.on('ready-to-show', () => {
    if (!HIDDEN) w.show()
  })
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void openUrl(url, u => shell.openExternal(u))
    return { action: 'deny' }
  })
  // The window only ever shows the app: a link followed anywhere in it (a description's, or one a
  // page script sets) would leave the boards for a page with no way back. A web page goes to the
  // browser instead, and anything else is dropped. The app's own page may load again: the dev
  // server's hot reload, at its http://localhost URL, and the built app's file: URL.
  const appPage = process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL)
    : pathToFileURL(path.join(__dirname, '../renderer/index.html'))
  const leaveApp = (e: Electron.Event, url: string) => {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      e.preventDefault()
      return
    }
    if (target.protocol === appPage.protocol && target.host === appPage.host && target.pathname === appPage.pathname) return
    e.preventDefault()
    if (/^https?:$/.test(target.protocol)) void openUrl(url, u => shell.openExternal(u))
  }
  w.webContents.on('will-navigate', leaveApp)
  w.webContents.on('will-redirect', leaveApp)
  w.webContents.on('context-menu', (_e, params) => showEditMenu(w, params))
  return w
}

/**
 * The native menu of a right-click the page left alone (a text box, selected text, a link).
 * One the app's own menus answer never gets here: they cancel the page's contextmenu event.
 */
function showEditMenu(w: BrowserWindow, params: Electron.ContextMenuParams): void {
  const items = editMenuItems(params)
  if (!items.length) return
  const contents = w.webContents
  const template = items.map((item): Electron.MenuItemConstructorOptions => {
    if ('type' in item) return { type: 'separator' }
    if ('role' in item) return { role: item.role, label: item.label, enabled: item.enabled }
    if (item.action === 'replaceMisspelling') return { label: item.label, click: () => contents.replaceMisspelling(item.word) }
    if (item.action === 'learnSpelling') {
      return { label: item.label, click: () => contents.session.addWordToSpellCheckerDictionary(item.word) }
    }
    return { label: item.label, click: () => clipboard.writeText(item.url.replace(/^mailto:/, '')) }
  })
  // The e2e test's offscreen window has no screen to show a menu on: it reads the labels instead.
  if (HIDDEN) (globalThis as { corkboardEditMenu?: string[] }).corkboardEditMenu = items.map(i => ('label' in i ? i.label : '-'))
  else Menu.buildFromTemplate(template).popup({ window: w })
}

// ---- the MCP server --------------------------------------------------------------------------

let mcp: McpHost | undefined
/** The server as the sessions get it, once it listens; undefined when it could not start. */
let mcpReady: Promise<SessionMcp | undefined> = Promise.resolve(undefined)

/** The `show_card` tool: raise the card's window, as a clicked notification does, and open the card. */
function showCard(key: string, id: string): void {
  showBoard(key, { card: id })
}

/**
 * Starts the MCP server for the sessions the app starts. Without it they still run, told to edit
 * the card files as before.
 */
async function startMcp(): Promise<SessionMcp | undefined> {
  try {
    const userData = app.getPath('userData')
    const projectsNow = async () => {
      await openProjects()
      return [...projects.values()]
    }
    const sessions = { report: ptys.report.bind(ptys), tab: ptys.tab.bind(ptys), retitle: ptys.retitle.bind(ptys) }
    const token = await mcpToken(userData)
    const host = new McpHost(projectsNow, token, app.getVersion(), showCard, sessions)
    await host.start(mcpPort(app.isPackaged))
    mcp = host
    console.log(`MCP server on ${host.url}`)
    return { file: await host.writeConfig(userData), url: host.url, token }
  } catch (error) {
    console.error('The MCP server did not start:', (error as Error).message)
    return undefined
  }
}

// ---- the companion mod -----------------------------------------------------------------------

/** The mod's folder, when this build ships one: the sessions in a terminal are handed it. */
let companionMod: string | undefined

app.whenReady().then(() => {
  // Windows shows a notification under the app's id, the one the installer registers.
  if (process.platform === 'win32') app.setAppUserModelId('com.corkboard.app')
  mcpReady = startMcp()
  companionMod = modDir({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath })
  if (!companionMod) console.log('No companion mod in this build: the sessions it starts get none.')
  registerIpc()
  protocol.handle(IMAGE_SCHEME, request => serveImage(request.url, id => projects.get(id)?.root))
  createWindow()
  startUpdates()
})

let shutdown: Promise<void> | undefined
let readyToQuit = false

/**
 * What happens before the process goes, once: the terminals stop, and what is pending is committed
 * and pushed, but never holding the quit for long. A quit waits for it, and so does an update's
 * install, which starts before the quit.
 */
function prepareQuit(): Promise<void> {
  shutdown ??= (async () => {
    try {
      ptys.killAll()
      transcripts.stopAll()
      stopSessionWatches()
      repoWatch.stop()
      updates?.stop()
      void mcp?.stop()
      const pending = [...projects.values()].map(async p => {
        p.store.close()
        p.sync.stop()
        await p.sync.flush()
      })
      await Promise.race([Promise.all(pending), new Promise(r => setTimeout(r, 10_000))])
    } catch (error) {
      console.error('Before quitting:', error)
    } finally {
      // Whatever happened, the quit goes through.
      readyToQuit = true
    }
  })()
  return shutdown
}

app.on('before-quit', event => {
  if (readyToQuit) return
  // Asked before anything stops: a quit called off must leave the terminals running.
  if (!discardUnsaved && [...unsavedFiles.values()].some(n => n > 0)) {
    const answer = dialog.showMessageBoxSync({ ...UNSAVED_QUESTION, buttons: ['Quit without saving', 'Cancel'] })
    if (answer !== 0) {
      event.preventDefault()
      return
    }
    discardUnsaved = true
  }
  event.preventDefault()
  void prepareQuit().finally(() => app.quit())
})

app.on('window-all-closed', () => app.quit())

// A window with unsaved files in its Files views says so as it unloads (src/renderer/src/files.ts),
// and tells main how many it has: closing the window asks before their edits are lost, and so does
// quitting, once for every window and before anything stops.
const unsavedFiles = new Map<WebContents, number>()
let discardUnsaved = false
const UNSAVED_QUESTION = {
  type: 'warning' as const,
  defaultId: 1,
  cancelId: 1,
  message: 'Some open files have changes not saved.',
  detail: 'Their edits are lost if you go on.',
}
app.on('web-contents-created', (_e, contents) => {
  contents.once('destroyed', () => unsavedFiles.delete(contents))
  contents.on('will-prevent-unload', event => {
    if (discardUnsaved) return event.preventDefault()
    const owner = BrowserWindow.fromWebContents(contents)
    const options = { ...UNSAVED_QUESTION, buttons: ['Close without saving', 'Cancel'] }
    const answer = owner ? dialog.showMessageBoxSync(owner, options) : dialog.showMessageBoxSync(options)
    if (answer === 0) event.preventDefault()
  })
})
