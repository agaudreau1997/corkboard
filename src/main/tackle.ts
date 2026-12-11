// The tackle buttons: build the prompt, start `claude` in an embedded terminal, and record the
// session on each card (so it can be resumed) while moving the cards to the board's doing list.
// A session in a terminal or a worktree also gets the app's MCP server (mcp.ts), when it runs:
// its config is a file, passed with `--mcp-config`, and its prompt then says to use the tools.
//
// A board whose cards span several code repos starts a session in the first repo its cards touch
// (the main one, when they touch it) and hands it the others with `--add-dir`. A worktree session
// gets a worktree of each: Claude Code makes the one it starts in (`-w`), and this makes the
// others, on the same branch name (`addWorktree`). The folders it was given are recorded on the
// cards, so a resume gives them again.

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { type AgentDefinition, agentBin, agentOf, CLAUDE_CODE, type SessionMcp } from '@shared/agents'
import { BOARD_GUIDE_FILE } from '@shared/boardguide'
import { isDivider, slugify } from '@shared/cardfile'
import { discussPrompt, type PromptRepo, type Purpose, sessionName, tacklePrompt, untanglePrompt } from '@shared/prompts'
import { sessionRepos } from '@shared/repos'
import { foldIds } from '@shared/sessioncards'
import { findCycle, tackleGroups } from '@shared/tackleorder'
import type { Card, PtyInfo, SessionRef, TackleRequest } from '@shared/types'
import {
  continueUrl,
  findDesktopSession,
  importUrl,
  newSessionUrl,
  openUrl,
} from './desktop'
import { accountEnv, resumeEnv } from './accounts'
import { headOf } from './changes'
import { addWorktree } from './git'
import { claim, type SessionFinder, sessionFinder } from './sessionfind'
import type { PtyManager } from './pty'
import type { BoardStore } from './store'

/** The `claude` executable, or its stand-in (the test seam, `CORKBOARD_CLAUDE_BIN`). */
export const CLAUDE = agentBin(CLAUDE_CODE, process.env)
const CLOUD_URL = /https:\/\/claude\.ai\/code\/[A-Za-z0-9_\-/]+/

export type OpenExternal = (url: string) => Promise<void>

/**
 * Starts sessions for `req`'s cards; `boardKey` is the board's key in the window, for its
 * terminals, `mcp` the MCP server, when it runs, `pluginDir` the
 * companion mod's folder, when this build ships one, and `workClaudeDir` the work account's config
 * folder, which a work project's sessions run under (accounts.ts).
 */
export async function tackle(
  req: TackleRequest,
  store: BoardStore,
  ptys: PtyManager,
  open: OpenExternal,
  boardKey?: string,
  mcpServer?: SessionMcp | string,
  pluginDir?: string,
  workClaudeDir?: string,
): Promise<PtyInfo[]> {
  const agent: AgentDefinition = agentOf(req.agent)
  const bin = agentBin(agent, process.env)
  const board = store.board(req.boardPath)
  const cards = req.cardIds
    .map(id => board.cards.find(c => c.id === id))
    .filter((c): c is Card => !!c && !c.archived && !isDivider(c))
  if (!cards.length) throw new Error('No cards to work on (dividers and archived cards are skipped).')
  const purpose: Purpose = req.purpose ?? 'tackle'
  const discuss = purpose !== 'tackle'
  if (purpose === 'discuss' && (req.mode === 'cloud' || req.mode === 'local-worktree')) {
    throw new Error('A discussion runs in Claude desktop or a terminal.')
  }
  if (req.mode === 'cloud' && !agent.cloud) throw new Error(`${agent.name} has no cloud sessions.`)
  if (req.mode === 'desktop' && !agent.desktop) throw new Error(`${agent.name} has no desktop app.`)
  if (purpose === 'untangle') {
    if (req.mode !== 'local') throw new Error('An untangle runs in a terminal.')
    if (!cards.some(c => c.renumbered?.length)) throw new Error('None of these cards was renumbered by a sync.')
  }
  const loop = discuss ? undefined : findCycle(cards)
  if (loop) throw new Error(`These cards wait on each other in a loop: ${[...loop, loop[0]].join(' → ')}. Change one's "after" first.`)
  // A discussion (or an untangle) of several cards is one conversation: triage needs them side by
  // side. A tackle keeps the cards an order joins in one session, prerequisites first.
  const groups = discuss ? [cards] : tackleGroups(cards, req.split)
  // A group of a split tackle is named after its own cards: its list's title would give every
  // group the same name, and the same worktree.
  const groupTitle = groups.length > 1 ? undefined : (req.listTitle ?? req.boardTitle)
  const opened: PtyInfo[] = []

  for (const group of groups) {
    const ids = group.map(c => c.id)
    const cloud = req.mode === 'cloud'
    // Only a session in a terminal or a worktree can be handed the server or the mod: the cloud
    // can't reach this machine, and a claude:// link carries neither an MCP config nor an argv.
    const here = req.mode === 'local' || req.mode === 'local-worktree'
    const mcp = here && agent.mcp ? sessionMcp(mcpServer) : undefined
    const mod = here && agent.mod ? pluginDir : undefined
    // Minted before the prompt, which names it for the tools about the session's own cards. An
    // agent that takes none up front has its id found once it has started.
    const sessionId = here && agent.sessionId === 'given' ? randomUUID() : undefined
    // The repos its cards touch, the one it starts in first; the others are handed over when the
    // session runs here, in worktrees of their own for a worktree session.
    const repos = reposFor(store, req.boardPath, group)
    const cwd = repos[0]?.path ?? sessionDir(store, req.boardPath)
    const worktree = req.mode === 'local-worktree' ? worktreeName(group, groupTitle && req.listTitle, !!store.settings.work) : undefined
    const worktreeDir = worktree ? path.join(cwd, '.claude', 'worktrees', worktree) : undefined
    const others = repos.slice(1)
    // An agent that can't make its worktree itself starts in one the app made, as it makes the
    // other repos' ones.
    if (worktree && !agent.worktree) {
      await addWorktree(cwd, worktree).catch(error => {
        throw new Error(`Could not make a worktree of ${cwd}: ${(error as Error).message}`)
      })
    }
    const dirs = here
      ? await Promise.all(
          others.map(r =>
            worktree
              ? addWorktree(r.path, worktree).catch(error => {
                  throw new Error(`Could not make a worktree of ${r.name} (${r.path}): ${(error as Error).message}`)
                })
              : r.path,
          ),
        )
      : others.map(r => r.path)
    // Where its Changes view starts: HEAD in each folder now. A worktree the agent makes itself
    // doesn't exist yet, and starts at the repo's HEAD.
    const bases = here ? await basesOf([[worktreeDir ?? cwd, worktreeDir && existsSync(worktreeDir) ? worktreeDir : cwd], ...dirs.map(d => [d, d] as [string, string])]) : undefined
    const promptRepos = severalRepos(store, req.boardPath)
      ? repos.map((r, i) => ({ name: r.name, about: r.about, path: i === 0 ? (worktreeDir ?? r.path) : dirs[i - 1] }))
      : undefined
    const prompt = buildPrompt(store, req, group, !!mcp, sessionId, promptRepos)
    const name = sessionName(group, groupTitle, purpose)
    // What a ref records beyond the defaults: Claude Code and a tackle are what an older build wrote.
    const recorded = { ...(purpose === 'tackle' ? {} : { purpose }), ...(agent.id === CLAUDE_CODE.id ? {} : { agent: agent.id }) }
    const tabAgent = agent.id === CLAUDE_CODE.id ? {} : { agent: agent.id }
    const started = new Date().toISOString()
    // An agent that makes its own worktree is started in the repo; one the app made is started in it.
    const startDir = worktreeDir && !agent.worktree ? worktreeDir : cwd
    let ref: SessionRef
    let command: string[]

    if (req.mode === 'desktop') {
      // A new session in the Claude desktop app, in the code repo. One folder only: given the board
      // repo as a second, the app ignored both and opened the last folder it used. The session
      // reaches the cards by the paths in the prompt. The link can't pick a branch, and a draft
      // sent without one starts with no folder: the prompt has the session move itself.
      const { url, marker } = newSessionUrl(prompt, cwd)
      await recordSession(store, req.boardPath, group, { kind: 'desktop', started, cwd, cards: ids, name, ...recorded })
      await openUrl(url, open)
      watchForDesktopSession(store, req.boardPath, ids, started, marker)
      continue
    }

    if (cloud) {
      ref = { kind: 'cloud', started, cwd, cards: ids, name }
      command = [bin, ...agent.cloud!(prompt)]
    } else {
      command = agent.start({
        bin,
        cwd: startDir,
        boardDir: boardDirFor(store, req.boardPath, purpose),
        dirs,
        name,
        sessionId,
        worktree: agent.worktree ? worktree : undefined,
        mcp,
        pluginDir: mod,
        prompt,
      })
      ref = { ...(sessionId ? { id: sessionId } : {}), kind: req.mode, started, cwd: worktreeDir ?? cwd, ...(dirs.length ? { dirs } : {}), cards: ids, name, ...recorded, ...(bases ? { bases } : {}) }
    }

    const env = {
      ...envFor(store, req.boardPath, ids, boardKey, !!mod, sessionId, dirs),
      ...accountEnv(!!store.settings.work, workClaudeDir, agent),
      ...(mcp && agent.mcpEnv ? agent.mcpEnv(mcp) : {}),
    }
    // An agent that takes no id up front: what it has before the start, to tell its new session by.
    const finder = !cloud && agent.sessionId === 'found' ? sessionFinder(agent.id) : undefined
    const known = finder ? await finder.known() : undefined
    const info = ptys.create({ title: name, cwd: startDir, command, env, cardIds: ids, kind: req.mode, worktree: worktreeDir, boardKey, sessionId, ...tabAgent })
    opened.push(info)
    await recordSession(store, req.boardPath, group, ref)
    if (finder && known) {
      watchForFoundSession(store, req.boardPath, ids, started, finder, known, startDir, found => ptys.identify(info.id, found))
    }

    if (cloud) {
      // `claude --cloud` prints the new session's claude.ai/code URL; keep it on the cards.
      let seen = ''
      const stop = ptys.listen(info.id, data => {
        seen = (seen + stripAnsi(data)).slice(-4000)
        const url = CLOUD_URL.exec(seen)?.[0]
        if (!url) return
        stop()
        void recordCloudUrl(store, req.boardPath, ids, started, url)
      })
    }
  }
  return opened
}

/** HEAD's sha in each folder (`[recorded as, read in]`), by folder; none when no folder has one. */
async function basesOf(folders: [string, string][]): Promise<Record<string, string> | undefined> {
  const shas = await Promise.all(folders.map(([, dir]) => headOf(dir)))
  const bases = Object.fromEntries(folders.flatMap(([as], i) => (shas[i] ? [[as, shas[i]!]] : [])))
  return Object.keys(bases).length ? bases : undefined
}

/**
 * The part of the board repo a local session is handed with `--add-dir`: its board's folder (its
 * cards, their images and its child boards), not the whole repo with every other board. The
 * session changes cards through the MCP tools, which reach any board, and falls back to its own
 * card files when the app is closed; the repo's CLAUDE.md, outside the folder, it can still read
 * when it is asked to. An untangle gets the repo: it searches every board for a renumbered id.
 */
export function boardDirFor(store: BoardStore, boardPath: string, purpose?: Purpose): string {
  return purpose === 'untangle' ? store.root : path.join(store.root, boardPath)
}

/**
 * The folders a tackle's local sessions would be handed with `--add-dir`, for the trust check
 * (trust.ts): none for a cloud or desktop session. A worktree session is handed worktrees that
 * don't exist yet, inside the repos named here, whose trust they share.
 */
export function addDirsFor(req: TackleRequest, store: BoardStore): string[] {
  if (req.mode !== 'local' && req.mode !== 'local-worktree') return []
  const board = store.board(req.boardPath)
  const cards = req.cardIds
    .map(id => board.cards.find(c => c.id === id))
    .filter((c): c is Card => !!c && !c.archived && !isDivider(c))
  if (!cards.length) return []
  const groups = req.purpose && req.purpose !== 'tackle' ? [cards] : tackleGroups(cards, req.split)
  const others = groups.flatMap(g => reposFor(store, req.boardPath, g).slice(1).map(r => r.path))
  return [...new Set([boardDirFor(store, req.boardPath, req.purpose), ...others])]
}

/**
 * The folders a resumed session is handed with `--add-dir`, as a new one is: its board's folder
 * (`boardDirFor`, for what it was started for), then the other code repos it was given that are
 * still here.
 */
export function resumeAddDirs(store: BoardStore, boardPath: string, ref: SessionRef): string[] {
  if (ref.kind !== 'local' && ref.kind !== 'local-worktree') return []
  return [boardDirFor(store, boardPath, ref.purpose), ...(ref.dirs?.filter(d => existsSync(d)) ?? [])]
}

/**
 * The prompt a tackle or discussion would start with, without starting anything: for pasting into
 * a session of one's own. The cards make one prompt, as a single session would get.
 */
export function promptFor(req: TackleRequest, store: BoardStore): string {
  const board = store.board(req.boardPath)
  const cards = req.cardIds
    .map(id => board.cards.find(c => c.id === id))
    .filter((c): c is Card => !!c && !c.archived && !isDivider(c))
  if (!cards.length) throw new Error('No cards to write a prompt for (dividers and archived cards are skipped).')
  const group = req.purpose === 'discuss' || req.purpose === 'untangle' ? cards : tackleGroups(cards)[0]
  const repos = severalRepos(store, req.boardPath) ? reposFor(store, req.boardPath, group) : undefined
  return buildPrompt(store, req, group, false, undefined, repos)
}

function buildPrompt(
  store: BoardStore,
  req: TackleRequest,
  cards: Card[],
  mcp = false,
  sessionId?: string,
  repos?: PromptRepo[],
): string {
  const build = req.purpose === 'discuss' ? discussPrompt : req.purpose === 'untangle' ? untanglePrompt : tacklePrompt
  const codeRepo = store.board(req.boardPath).codeRepo
  return build(cards, {
    meta: store.board(req.boardPath).meta,
    boardRoot: store.root,
    cardFile: id => store.cardFile(req.boardPath, id),
    linkTitle: id => store.findCard(id)?.card.title,
    linkKey: id => store.findCard(id)?.card.jira,
    boardKeys: store.board(req.boardPath).cards.flatMap(c => (c.jira ? [c.jira] : [])),
    cloud: req.mode === 'cloud',
    guide: existsSync(path.join(store.root, BOARD_GUIDE_FILE)),
    work: !!store.settings.work,
    listTitle: req.listTitle,
    boardTitle: req.boardTitle,
    workDir: req.mode === 'desktop' ? (repos?.[0]?.path ?? sessionDir(store, req.boardPath)) : undefined,
    mcp,
    sessionId,
    findCard: id => store.findCard(id)?.card,
    codeRepo: codeRepo && existsSync(codeRepo) ? codeRepo : undefined,
    repos,
  })
}

/** The code repos `cards` touch that are on this machine, in the board's order, main first. */
function reposFor(store: BoardStore, boardPath: string, cards: Card[]): { name: string; path: string; about?: string }[] {
  return sessionRepos(store.board(boardPath).repos, cards).flatMap(r =>
    r.path && existsSync(r.path) ? [{ name: r.name, path: r.path, about: r.about }] : [],
  )
}

/** Whether the board names several code repos, which its prompts then name one by one. */
function severalRepos(store: BoardStore, boardPath: string): boolean {
  return (store.board(boardPath).repos?.length ?? 0) > 1
}

/** Where a board's sessions start: its code repo when that is on this machine, else the board repo. */
function sessionDir(store: BoardStore, boardPath: string): string {
  const board = store.board(boardPath)
  return board.codeRepo && existsSync(board.codeRepo) ? board.codeRepo : store.root
}

/** The MCP server as a session gets it; a config file alone is Claude Code's whole need. */
function sessionMcp(server?: SessionMcp | string): SessionMcp | undefined {
  return typeof server === 'string' ? { file: server, url: '', token: '' } : server
}

/** The argv of a local Claude Code session (`CLAUDE_CODE.start`), its MCP server given as a config file. */
export function localCommand(opts: {
  claude: string
  /** The part of the board repo the session is handed (`boardDirFor`). */
  boardDir: string
  /** The other code repos' folders (worktrees of them, for a worktree session). */
  dirs?: string[]
  name: string
  sessionId: string
  worktree?: string
  /** The MCP server's config (a file), when the session gets it. */
  mcpConfig?: string
  /** The companion mod's folder (mod.ts), when this build has one. */
  pluginDir?: string
  prompt: string
}): string[] {
  const { claude, mcpConfig, ...rest } = opts
  return CLAUDE_CODE.start({ ...rest, bin: claude, mcp: sessionMcp(mcpConfig) })
}

/** The argv that opens a recorded Claude Code session again (`CLAUDE_CODE.resume`). */
export function resumeCommand(opts: {
  claude: string
  sessionId: string
  /** The board's folder, then the other code repos' folders the session was given (`resumeAddDirs`). */
  dirs?: string[]
  mcpConfig?: string
  pluginDir?: string
}): string[] {
  const { claude, mcpConfig, ...rest } = opts
  return CLAUDE_CODE.resume!({ ...rest, bin: claude, mcp: sessionMcp(mcpConfig) })
}

/**
 * The environment a session's terminal gets on top of the app's own: the cards it was started
 * for, the board they are on (the key the board tools take), that board's folder, the prefix
 * every card id of the board carries, whether the project is a work one, and the session's id
 * (the one its tab knows it by, for the status it reports). The companion mod
 * reads these (`mod/src/session.ts`); nothing else does, and a session started without the mod
 * gets them all the same.
 *
 * `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS` turns on the plugin API the mod is written against: it is
 * early access, and off by default unless Claude Code's own rollout has reached this machine.
 */
export function sessionEnv(opts: {
  cards: string[]
  /** The board's key in the window, `<project id>:<path>`. */
  boardKey?: string
  boardDir: string
  /** The board repo's folder, which holds every board, the moved cards of this one included. */
  boardRoot?: string
  prefix: string
  work: boolean
  /** The mod is being handed to this session. */
  mod: boolean
  /** The id the session was started or resumed with; none for a cloud session. */
  sessionId?: string
  /** The other code repos' folders it was given, which the mod's guard judges too. */
  repos?: string[]
}): Record<string, string> {
  const env: Record<string, string> = {
    CORKBOARD_CARDS: opts.cards.join(','),
    CORKBOARD_BOARD: opts.boardKey ?? '',
    CORKBOARD_BOARD_DIR: opts.boardDir,
    CORKBOARD_CARD_PREFIX: opts.prefix,
    CORKBOARD_WORK: opts.work ? '1' : '0',
    CORKBOARD_REPOS: (opts.repos ?? []).join('|'),
  }
  if (opts.sessionId) env.CORKBOARD_SESSION = opts.sessionId
  if (opts.boardRoot) env.CORKBOARD_BOARD_ROOT = opts.boardRoot
  if (opts.mod) env.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS = '1'
  return env
}

/** That environment for a board of a store, which knows its folder and its card prefix. */
function envFor(
  store: BoardStore,
  boardPath: string,
  cards: string[],
  boardKey: string | undefined,
  mod: boolean,
  sessionId?: string,
  repos?: string[],
): Record<string, string> {
  return sessionEnv({
    sessionId,
    cards,
    boardKey,
    boardDir: path.join(store.root, boardPath),
    boardRoot: store.root,
    prefix: store.board(boardPath).meta.key,
    work: !!store.settings.work,
    mod,
    repos,
  })
}

/**
 * Opens a recorded session again: a desktop one in the desktop app, the others in a terminal.
 * Answers the terminal it opened, or null when the desktop app took it. A local session gets the
 * MCP server again (its prompt may have told it to use the tools), the companion mod, and the
 * same environment a new session gets, so a resumed session needs no way of its own to work out
 * which cards it holds. It runs under the account whose config folder holds its transcript, which
 * is the only one that knows its id (accounts.ts).
 */
export async function resume(
  store: BoardStore,
  ptys: PtyManager,
  boardPath: string,
  ref: SessionRef,
  open: OpenExternal,
  boardKey?: string,
  mcpServer?: SessionMcp | string,
  pluginDir?: string,
  workClaudeDir?: string,
): Promise<PtyInfo | null> {
  const agent: AgentDefinition = agentOf(ref.agent)
  const bin = agentBin(agent, process.env)
  if (ref.kind === 'desktop') {
    if (ref.desktopId) await openUrl(continueUrl(ref.desktopId), open)
    else if (ref.id) await openUrl(importUrl(ref.id), open)
    else throw new Error('The desktop app has not shown this session yet: send its prompt there first.')
    return null
  }
  const cwd = ref.cwd && existsSync(ref.cwd) ? ref.cwd : sessionDir(store, boardPath)
  const cards = ref.cards ?? []
  const tab = { title: foldIds(cards) || 'session', cwd, cardIds: ref.cards, kind: ref.kind, resumed: true, boardKey, ...(ref.agent ? { agent: agent.id } : {}) }
  if (ref.kind === 'cloud') {
    const target = ref.id ?? ref.url
    if (!target) throw new Error('This cloud session never printed its id or URL.')
    // A cloud session's id is the cloud's, not a folder's: the project's account by the rule.
    const env = { ...envFor(store, boardPath, cards, boardKey, false), ...accountEnv(!!store.settings.work, workClaudeDir, agent) }
    if (!agent.cloud) throw new Error(`${agent.name} has no cloud sessions.`)
    return ptys.create({ ...tab, env, command: [bin, ...agent.cloud(target)] })
  }
  if (!agent.resume) throw new Error(`${agent.name} sessions can't be resumed.`)
  if (!ref.id) throw new Error('No session id recorded.')
  const worktree = ref.kind === 'local-worktree' ? ref.cwd : undefined
  const dirs = resumeAddDirs(store, boardPath, ref)
  // The mod's environment names the code repos alone, as a new session's does.
  const repos = dirs.slice(1)
  const mod = agent.mod ? pluginDir : undefined
  const mcp = agent.mcp ? sessionMcp(mcpServer) : undefined
  const env = {
    ...envFor(store, boardPath, cards, boardKey, !!mod, ref.id, repos),
    ...resumeEnv(!!store.settings.work, workClaudeDir, ref.id, agent),
    ...(mcp && agent.mcpEnv ? agent.mcpEnv(mcp) : {}),
  }
  const command = agent.resume({ bin, sessionId: ref.id, cwd, dirs, mcp, pluginDir: mod })
  return ptys.create({ ...tab, worktree, env, command, sessionId: ref.id })
}

/** Opens a terminal session in the Claude desktop app (it imports the CLI session by id). */
export async function openInDesktop(ref: SessionRef, open: OpenExternal): Promise<void> {
  if (!ref.id) throw new Error('No session id recorded.')
  await openUrl(ref.desktopId ? continueUrl(ref.desktopId) : importUrl(ref.id), open)
}

const watchers = new Set<NodeJS.Timeout>()
const DESKTOP_WATCH_MS = 30 * 60_000

/**
 * The desktop app writes its index entry and transcript once the prompt is sent; poll for them
 * and put the session's ids on the cards, so the card can open it again later.
 */
function watchForDesktopSession(
  store: BoardStore,
  boardPath: string,
  ids: string[],
  started: string,
  marker: string,
): void {
  const since = Date.parse(started)
  const timer = setInterval(async () => {
    if (Date.now() - since > DESKTOP_WATCH_MS) return stopWatch(timer)
    const known = new Set(
      store
        .allBoards()
        .flatMap(b => b.cards.flatMap(c => c.sessions.map(s => s.desktopId)))
        .filter((x): x is string => !!x),
    )
    const found = await findDesktopSession({ since, marker, skip: known }).catch(() => undefined)
    if (!found) return
    stopWatch(timer)
    const board = store.board(boardPath)
    for (const id of ids) {
      const card = board.cards.find(c => c.id === id)
      if (!card) continue
      const sessions = card.sessions.map(s =>
        s.kind === 'desktop' && s.started === started ? { ...s, id: found.cliSessionId, desktopId: found.desktopId } : s,
      )
      await store.updateCard(boardPath, id, { sessions })
    }
  }, Number(process.env.CORKBOARD_DESKTOP_POLL_MS ?? 3000))
  timer.unref?.()
  watchers.add(timer)
}

const FOUND_WATCH_MS = 10 * 60_000

/**
 * An agent that takes no session id up front writes its session's file once it has started (its
 * definition's `sessionId: 'found'`): poll for it and put the id on the cards, which then offer a
 * resume, and on its tab (`onFound`), whose conversation is read by it. It gives up after a while:
 * a session that never got going has nothing to resume.
 */
function watchForFoundSession(
  store: BoardStore,
  boardPath: string,
  ids: string[],
  started: string,
  finder: SessionFinder,
  known: Set<string>,
  cwd: string,
  onFound: (sessionId: string) => void,
): void {
  const since = Date.parse(started)
  const timer = setInterval(async () => {
    if (Date.now() - since > FOUND_WATCH_MS) return stopWatch(timer)
    const found = await finder.find(known, cwd).catch(() => undefined)
    if (!found || !watchers.has(timer) || !claim(found)) return
    stopWatch(timer)
    onFound(found)
    const board = store.board(boardPath)
    for (const id of ids) {
      const card = board.cards.find(c => c.id === id)
      if (!card) continue
      const sessions = card.sessions.map(s => (s.started === started && !s.id && s.kind !== 'desktop' && s.kind !== 'cloud' ? { ...s, id: found } : s))
      await store.updateCard(boardPath, id, { sessions })
    }
  }, Number(process.env.CORKBOARD_SESSION_POLL_MS ?? 1000))
  timer.unref?.()
  watchers.add(timer)
}

function stopWatch(timer: NodeJS.Timeout): void {
  clearInterval(timer)
  watchers.delete(timer)
}

export function stopDesktopWatches(): void {
  for (const timer of watchers) clearInterval(timer)
  watchers.clear()
}

async function recordSession(store: BoardStore, boardPath: string, cards: Card[], ref: SessionRef): Promise<void> {
  const board = store.board(boardPath)
  // Only a tackle moves its cards to the doing list; a discussion or an untangle leaves them be.
  const doing = ref.purpose ? undefined : board.meta.flow?.doing
  for (const card of cards) {
    const fresh = board.cards.find(c => c.id === card.id) ?? card
    const patch: Partial<Card> = { sessions: [...fresh.sessions, ref] }
    if (doing && fresh.list !== doing && board.meta.lists.some(l => l.id === doing)) patch.list = doing
    await store.updateCard(boardPath, card.id, patch)
  }
}

async function recordCloudUrl(
  store: BoardStore,
  boardPath: string,
  ids: string[],
  started: string,
  url: string,
): Promise<void> {
  const board = store.board(boardPath)
  for (const id of ids) {
    const card = board.cards.find(c => c.id === id)
    if (!card) continue
    const sessions = card.sessions.map(s =>
      s.kind === 'cloud' && s.started === started ? { ...s, url, id: s.id ?? url.split('/').at(-1) } : s,
    )
    await store.updateCard(boardPath, id, { sessions })
  }
}

/**
 * The worktree (and so the branch, `worktree-<name>`) a session gets. A work project's is named
 * after the Jira key as written (`SPDI-42`, not slugified to lower case: the key is what teammates
 * look for), else after the title or the list: a card id would be a branch name in the shared repo.
 */
export function worktreeName(cards: Card[], listTitle?: string, work = false): string {
  const stamp = () => new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '')
  if (work) {
    const keys = cards.flatMap(c => (c.jira ? [c.jira.trim()] : []))
    if (keys.length === cards.length) return keys.join('-')
    if (cards.length === 1) return slugify(cards[0].title)
    return `cards-${slugify(listTitle ?? cards[0].title).slice(0, 24)}-${stamp()}`
  }
  if (cards.length === 1) return `card-${cards[0].id.toLowerCase()}`
  return `cards-${slugify(listTitle ?? cards[0].id).slice(0, 24)}-${stamp()}`
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]/g, '')
}
