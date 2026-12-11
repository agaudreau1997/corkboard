import { NOT_SIGNED_IN } from '@shared/account'
import { isDivider, listSort, orderList, sortCards } from '@shared/cardfile'
import { findCycle, tackleGroups, unmetPrerequisites } from '@shared/tackleorder'
import type { AppConfig, Card, SessionRef, TackleMode, TackleRequest } from '@shared/types'
import { agentOf } from '@shared/agents'
import { actions, api, boardAgent, errorText, isWork, type TackleAsk, useStore } from './state'

/**
 * Says why a session didn't start. One the main process refused because the work account's folder
 * is signed out offers the sign-in instead, which opens in a terminal tab.
 */
export async function sessionFailed(error: unknown): Promise<void> {
  const text = errorText(error)
  const dir = useStore.getState().config?.workClaudeDir
  if (!text.startsWith(NOT_SIGNED_IN) || !dir) {
    actions.toast(text, 'error')
    return
  }
  const ok = await actions.confirm(
    'Sign in to the work Claude account?',
    `This is a work project, and its sessions run under the work account's folder (${dir}), which isn't signed in: a session would stop at Claude's login screen. Sign in, in a terminal tab, then start it again.`,
    'Sign in',
  )
  if (!ok) return
  try {
    await api.claude.signIn(dir)
  } catch (failure) {
    actions.toast(errorText(failure), 'error')
  }
}

/**
 * Whether a session goes ahead once its `--add-dir` folders' trust is looked at. Claude Code asks
 * about each folder its account hasn't trusted, every session, as its answer there holds for that
 * session only. Trusting one is answering the same question in a `claude` started in the folder,
 * which Claude Code keeps: that opens in a terminal tab per folder, and this session waits to be
 * started again. Nothing to ask, or no answer to be had, lets it through.
 */
export async function trustFirst(boardPath: string, untrusted: () => Promise<string[]>, sessionId?: string): Promise<boolean> {
  let dirs: string[]
  try {
    dirs = await untrusted()
  } catch {
    return true
  }
  if (!dirs.length) return true
  const one = dirs.length === 1
  const account = isWork(boardPath) ? 'the work Claude account' : 'your Claude account'
  const choice = await actions.choose(
    one ? 'Trust this folder for Claude once?' : `Trust these ${dirs.length} folders for Claude once?`,
    `The session is handed ${one ? 'a folder' : 'folders'} ${account} hasn't trusted yet: ${dirs.join(', ')}. ` +
      'Claude Code asks about it before every session, as that answer holds for one session. ' +
      `Trust ${one ? 'it' : 'them'} opens Claude in ${one ? 'the folder' : 'each folder'}, in a terminal tab: accept its question there, type /exit, then start this session again. ` +
      'Start anyway answers it in the session, as before.',
    one ? 'Trust it' : 'Trust them',
    'Start anyway',
  )
  if (choice === 'alt') return true
  if (choice === 'confirm') await trustFolders(boardPath, dirs, sessionId)
  return false
}

/** Opens Claude in each folder, in a terminal tab, for its trust question to be answered and kept. */
async function trustFolders(boardPath: string, dirs: string[], sessionId?: string): Promise<void> {
  for (const dir of dirs) {
    try {
      await api.tackle.trust(boardPath, dir, sessionId)
    } catch (error) {
      actions.toast(errorText(error), 'error')
    }
  }
}

const CLOUD_NOTE =
  'A cloud session clones the code repo from GitHub at your current branch, so it only sees pushed commits. ' +
  'It runs on claude.ai and is billed like any session.'

/**
 * The confirmation of a tackle of several cards, as `askTackle` shows it. Together, one session
 * works them all in their do-after order; one each, the cards an order joins still share one.
 */
export function tackleAsk(
  boardPath: string,
  groups: Card[][],
  waits: { id: string; needs: string[] }[],
  mode: TackleMode,
  split: 'together' | 'each' | undefined,
  agent: string,
  untrusted: string[],
): TackleAsk {
  const count = groups.reduce((n, g) => n + g.length, 0)
  const each = split === 'each'
  const n = groups.length
  const places: Record<TackleMode, string> = {
    local: 'in a terminal',
    'local-worktree': each ? 'in terminals, in parallel' : 'in a terminal, in a worktree',
    desktop: 'in Claude desktop',
    cloud: 'in Claude Cloud',
  }
  const chained = groups.some(g => g.length > 1)
  const notes: Partial<Record<TackleMode, string>> = {
    'local-worktree': each
      ? `Each session runs in its own git worktree (.claude/worktrees/${isWork(boardPath) ? '<Jira key>' : 'card-<id>'}), in a terminal tab.`
      : undefined,
    desktop: each ? 'Each session is a new Code session in the desktop app, its prompt filled in.' : undefined,
    cloud: CLOUD_NOTE + ' The cards get the session link once it prints one.',
  }
  const start = n === 1 ? 'Start the session' : mode === 'cloud' ? `Start ${n} cloud sessions` : mode === 'desktop' ? `Open ${n} sessions` : `Start ${n} sessions`
  return {
    title: `Tackle ${count} cards`,
    sub: `${agent}, ${places[mode]}${each ? ', one session per card' : n === 1 ? ', one session' : ''}`,
    lead: !each
      ? 'One session works them all, in this order:'
      : chained
        ? 'One session per card, side by side. Cards that wait on each other share a session, in their order:'
        : 'One session per card, side by side:',
    sessions: groups.map((g, i) => ({
      label: each ? `Session ${i + 1}` : 'In order',
      cards: g.map(c => ({ id: c.id, title: c.title })),
    })),
    waits,
    note: notes[mode],
    untrusted,
    account: isWork(boardPath) ? 'the work Claude account' : 'your Claude account',
    start,
  }
}

/** Starts a request once its folders' trust has been looked at (local sessions only). */
async function startTrusted(req: TackleRequest): Promise<boolean> {
  if ((req.mode === 'local' || req.mode === 'local-worktree') && !(await trustFirst(req.boardPath, () => api.tackle.untrusted(req)))) {
    return false
  }
  await api.tackle.start(req)
  return true
}

/** Opens a recorded session again, a local one once its folders' trust has been looked at. */
export async function resumeSession(boardPath: string, ref: SessionRef): Promise<void> {
  const local = ref.kind === 'local' || ref.kind === 'local-worktree'
  if (local && !(await trustFirst(boardPath, () => api.tackle.resumeUntrusted(boardPath, ref), ref.id))) return
  try {
    await api.tackle.resume(boardPath, ref)
  } catch (error) {
    await sessionFailed(error)
  }
}

/**
 * Starts Claude on cards. Several ask first, in one confirmation (`tackleAsk`); one card asks only
 * for a cloud run, since it works from GitHub's copy and is billed, or when it waits on another.
 */
export async function tackleCards(
  boardPath: string,
  cardIds: string[],
  mode: TackleMode,
  opts: { split?: 'together' | 'each'; listTitle?: string; agent?: string } = {},
): Promise<void> {
  const board = useStore.getState().boards[boardPath]
  if (!board) return
  const cards = cardIds
    .map(id => board.cards.find(c => c.id === id))
    .filter(c => c && !c.archived && !isDivider(c))
  if (!cards.length) {
    actions.toast('Nothing to tackle: dividers and archived cards are skipped.', 'error')
    return
  }
  const live = cards as Card[]
  const loop = findCycle(live)
  if (loop) {
    actions.toast(`These cards wait on each other in a loop: ${[...loop, loop[0]].join(' → ')}. Change one's "after" first.`, 'error')
    return
  }
  const count = live.length
  const groups = tackleGroups(live, opts.split)
  const unmet = unmetPrerequisites(live, board.cards, board.meta.flow?.done)
  const agent = opts.agent ? agentOf(opts.agent) : boardAgent(boardPath)
  const req: TackleRequest = { boardPath, cardIds: live.map(c => c.id), mode, ...opts }
  const local = mode === 'local' || mode === 'local-worktree'
  if (count > 1) {
    // Several cards: one confirmation says it all, the sessions in their order, the cards left
    // waiting, and the folders to trust, before anything starts.
    let untrusted: string[] = []
    if (local) untrusted = await api.tackle.untrusted(req).catch(() => [])
    const answer = await actions.askTackle(tackleAsk(boardPath, groups, unmet, mode, opts.split, agent.name, untrusted))
    if (answer === 'trust') {
      await trustFolders(boardPath, untrusted)
      return
    }
    if (answer !== 'start') return
    try {
      await api.tackle.start(req)
      actions.clearSelection(boardPath)
      if (mode === 'desktop') actions.toast('Opened in Claude desktop; each card links to its session once its prompt is sent.')
    } catch (error) {
      await sessionFailed(error)
    }
    return
  }
  const warning = unmet
    .map(u => ` ${u.id} waits on ${u.needs.join(', ')}, not done yet and not in this tackle.`)
    .join('')
  if (mode === 'cloud') {
    const ok = await actions.confirm(
      `Tackle ${live[0].id} in Claude Cloud?`,
      CLOUD_NOTE + ' The card gets the session link once it prints one.' + warning,
      'Start cloud session',
    )
    if (!ok) return
  } else if (warning) {
    const ok = await actions.confirm(
      `Tackle ${live[0].id} before what it waits on?`,
      `${warning.trim()} The session starts all the same if you go ahead.`,
      'Tackle anyway',
    )
    if (!ok) return
  }
  try {
    if (!(await startTrusted(req))) return
    actions.clearSelection(boardPath)
    if (mode === 'desktop') {
      actions.toast('Opened in Claude desktop; the card links to the session once its prompt is sent.')
    }
  } catch (error) {
    await sessionFailed(error)
  }
}

/**
 * Where a card's Discuss button opens: the app settings' choice, and a terminal while the
 * Claude desktop app isn't there. A selector, so a component follows both as they change.
 */
export function discussMode(s: { desktop: boolean; config?: AppConfig }): 'desktop' | 'local' {
  return s.desktop && s.config?.discussIn === 'desktop' ? 'desktop' : 'local'
}

/**
 * Opens a conversation about cards (one card, or a list or board to triage): nothing is implemented
 * unless asked in it, and the cards stay in their lists.
 */
export async function discussCards(
  boardPath: string,
  cardIds: string[],
  mode: 'desktop' | 'local',
  scope: { listTitle?: string; boardTitle?: string; agent?: string } = {},
): Promise<void> {
  const board = useStore.getState().boards[boardPath]
  if (!board) return
  const ids = cardIds.filter(id => {
    const card = board.cards.find(c => c.id === id)
    return card && !card.archived && !isDivider(card)
  })
  if (!ids.length) {
    actions.toast('Nothing to discuss: dividers and archived cards are skipped.', 'error')
    return
  }
  try {
    if (!(await startTrusted({ boardPath, cardIds: ids, mode, split: 'together', ...scope, purpose: 'discuss' }))) return
    if (mode === 'desktop') actions.toast('Opened a discussion in Claude desktop: nothing gets implemented unless you ask.')
  } catch (error) {
    await sessionFailed(error)
  }
}

/**
 * Starts a terminal session that sorts out what still names renumbered cards' old ids (see
 * `untanglePrompt`). The board needn't be open: the side panel's notice offers it for any board.
 */
export async function untangleCards(boardPath: string, cardIds: string[]): Promise<boolean> {
  try {
    return await startTrusted({ boardPath, cardIds, mode: 'local', split: 'together', purpose: 'untangle' })
  } catch (error) {
    await sessionFailed(error)
    return false
  }
}

/**
 * Triages a whole board in one conversation: the cards of each list in board order, then the
 * map-only ideas. Archived lists and cards are left out. The board loads first when it is not open.
 */
export async function discussBoard(boardPath: string, mode: 'desktop' | 'local', agent?: string): Promise<void> {
  if (!useStore.getState().boards[boardPath]) await actions.loadBoard(boardPath)
  const board = useStore.getState().boards[boardPath]
  if (!board) return
  const live = board.cards.filter(c => !c.archived && !isDivider(c))
  const lists = board.meta.lists.filter(l => !l.archived)
  const ids = [
    ...lists.flatMap(list => orderList(live.filter(c => c.list === list.id), listSort(board.meta, list))),
    ...sortCards(live.filter(c => c.list === null)),
  ].map(c => c.id)
  await discussCards(boardPath, ids, mode, { boardTitle: board.meta.title, agent })
}
