// The right-click menus of cards and lists, shared by the board, map and table views.

import { setListComplete } from '@shared/boardmeta'
import { cardCopies } from '@shared/cardcopy'
import { linkSelection, unlinkSelection } from '@shared/selection'
import { between, isDivider, LIST_SORTS, listCompletes, listSort, orderList, reorderLists, sortCards } from '@shared/cardfile'
import type { BoardNode, Card, ListDef, LoadedBoard, TackleMode } from '@shared/types'
import { ticketLink } from '@shared/project'
import { type AgentDefinition, AGENTS } from '@shared/agents'
import type { MenuItem } from './components/ContextMenu'
import { discussCards, discussMode, tackleCards, untangleCards } from './tackle'
import { actions, agentInstalled, api, boardAgent, type CardAt, findNode, flatten, isWork, projectIdOf, useStore } from './state'

/**
 * Every other board as "Parent / Child" (behind its project's name when there are several), the
 * archived ones left out: nothing moves onto a retired board.
 */
function otherBoards(current: string): { node: BoardNode; label: string; lists: ListDef[] }[] {
  const { tree, projects } = useStore.getState()
  return flatten(tree)
    .filter(n => n.path !== current && !n.archived)
    .map(node => {
      const parts = node.path.split('/')
      let label = parts.map((_, i) => findNode(tree, parts.slice(0, i + 1).join('/'))?.title ?? parts[i]).join(' / ')
      if (projects.length > 1) {
        const project = projects.find(p => p.id === projectIdOf(node.path))
        if (project) label = `${project.name} › ${label}`
      }
      return { node, label, lists: node.lists.filter(l => !l.archived) }
    })
}

function listsOf(board: LoadedBoard): ListDef[] {
  return board.meta.lists.filter(l => !l.archived)
}

export function cardMenu(board: LoadedBoard, card: Card): MenuItem[] {
  const selected = useStore.getState().selected[board.path] ?? []
  const isSelected = selected.includes(card.id)
  const inList = sortCards(board.cards.filter(c => c.list === card.list && !c.archived))
  const sorted = card.list !== null && listSort(board.meta, board.meta.lists.find(l => l.id === card.list)) !== 'manual'
  const tackle = (mode: TackleMode) => () => void tackleCards(board.path, [card.id], mode)
  const divider = isDivider(card)

  const items: MenuItem[] = [
    { label: 'Open', onSelect: () => actions.openCard(board.path, card.id) },
  ]
  const ticket = ticketLink(useStore.getState().projects.find(p => p.id === projectIdOf(board.path)), card.jira)
  if (ticket) items.push({ label: 'Open Jira ticket', hint: card.jira, onSelect: () => api.shell.openExternal(ticket) })
  if (!divider && !card.archived) {
    items.push({ label: 'Tackle', items: cardTackleItems(board, card.id) })
    items.push({ label: 'Discuss', hint: 'no implementing', items: discussItems(board, [card.id]) })
    if (card.renumbered?.length) {
      const was = card.renumbered.map(r => r.from).join(', ')
      items.push({ label: 'Untangle references', hint: `was ${was}`, onSelect: () => void untangleCards(board.path, [card.id]) })
    }
    if (selected.length > 1 && isSelected) {
      items.push({
        label: `Tackle the ${selected.length} selected`,
        items: tackleAllItems(board, selected),
      })
      items.push({
        label: `Discuss the ${selected.length} selected`,
        hint: 'no implementing',
        items: discussItems(board, selected),
      })
      items.push(...linkItems(board, selected))
    }
  }
  items.push('separator', {
    label: 'Move to list',
    items: [
      ...listsOf(board).map(l => ({
        label: l.title,
        checked: card.list === l.id,
        disabled: card.list === l.id,
        onSelect: () => void actions.moveCard(board.path, card.id, board.path, l.id, endOf(board, l.id)),
      })),
      'separator' as const,
      {
        label: 'Map only (idea)',
        checked: card.list === null,
        disabled: card.list === null,
        onSelect: () => void actions.moveCard(board.path, card.id, board.path, null),
      },
    ],
  })
  const boards = otherBoards(board.path)
  items.push({
    label: 'Move to board',
    disabled: !boards.length,
    items: boards.map(b => ({
      label: b.label,
      items: [
        ...b.lists.map(l => ({
          label: l.title,
          onSelect: () => void actions.moveCard(board.path, card.id, b.node.path, l.id),
        })),
        ...(b.lists.length ? ['separator' as const] : []),
        { label: 'Map only (idea)', onSelect: () => void actions.moveCard(board.path, card.id, b.node.path, null) },
      ],
    })),
  })
  items.push(
    {
      label: 'Move to top',
      hint: sorted ? 'the list is sorted' : undefined,
      disabled: sorted || inList[0]?.id === card.id,
      onSelect: () => void actions.updateCard(board.path, card.id, { pos: between(undefined, inList[0]?.pos) }),
    },
    {
      label: 'Move to bottom',
      hint: sorted ? 'the list is sorted' : undefined,
      disabled: sorted || inList.at(-1)?.id === card.id,
      onSelect: () => void actions.updateCard(board.path, card.id, { pos: between(inList.at(-1)?.pos, undefined) }),
    },
    'separator',
    {
      label: 'Link to a card…',
      hint: 'any board',
      onSelect: () => {
        actions.openCard(board.path, card.id)
        useStore.setState(s => ({ focusLinks: s.focusLinks + 1 }))
      },
    },
    { label: 'Copy', items: cardCopyItems(board, card) },
    {
      label: isSelected ? 'Deselect' : 'Select',
      hint: 'Ctrl+click',
      onSelect: () => actions.toggleSelected(board.path, card.id),
    },
  )
  if (!divider) {
    items.push({
      label: card.complete ? 'Mark incomplete' : 'Mark complete',
      onSelect: () => void actions.updateCard(board.path, card.id, { complete: card.complete ? undefined : true }),
    })
  }
  items.push(
    {
      label: 'Duplicate',
      onSelect: () => void api.cards.duplicate(board.path, card.id).catch(e => actions.toast((e as Error).message, 'error')),
    },
    { label: 'Open file', onSelect: async () => api.shell.openPath(await api.cards.filePath(board.path, card.id)) },
    'separator',
    {
      label: card.archived ? 'Unarchive' : 'Archive',
      danger: !card.archived,
      onSelect: () => void actions.updateCard(board.path, card.id, { archived: card.archived ? undefined : true }),
    },
  )
  return items
}

/** What a card's *Copy* offers: in its menu, and under the card modal's *Copy ▾*. */
export function cardCopyItems(board: LoadedBoard, card: Card): MenuItem[] {
  // A work project's code repo never sees a card id: what is copied for it names the Jira key.
  const copies = cardCopies(card, isWork(board.path)).map(c => ({
    label: c.label,
    hint: c.hint,
    onSelect: () => actions.copy(c.text, c.what),
  }))
  return [
    ...copies,
    {
      label: 'File path',
      onSelect: async () => actions.copy(await api.cards.filePath(board.path, card.id), 'the file path'),
    },
    ...(isDivider(card) || card.archived
      ? []
      : [
          'separator' as const,
          {
            label: 'Tackle prompt',
            hint: 'to paste into Claude',
            onSelect: () => void copyPrompt(board, card.id, 'tackle'),
          },
          { label: 'Discuss prompt', onSelect: () => void copyPrompt(board, card.id, 'discuss') },
        ]),
  ]
}

/**
 * Where a selection can move: the lists of the board it is shown on (each checked when every card
 * is in it already), its map, and any list or map of another board. Each card leaves its own board,
 * the board's or a preview's.
 */
export function moveSelectionItems(board: LoadedBoard, cards: CardAt[]): MenuItem[] {
  const all = (list: string | null) =>
    cards.every(({ path, id }) => path === board.path && board.cards.find(c => c.id === id)?.list === list)
  const go = (toPath: string, list: string | null) => () => void actions.moveCards(cards, toPath, list)
  const boards = otherBoards(board.path)
  return [
    ...listsOf(board).map(l => ({ label: l.title, checked: all(l.id), disabled: all(l.id), onSelect: go(board.path, l.id) })),
    'separator',
    { label: 'Map only (idea)', checked: all(null), disabled: all(null), onSelect: go(board.path, null) },
    'separator',
    {
      label: 'Another board',
      disabled: !boards.length,
      items: boards.map(b => ({
        label: b.label,
        items: [
          ...b.lists.map(l => ({ label: l.title, onSelect: go(b.node.path, l.id) })),
          ...(b.lists.length ? ['separator' as const] : []),
          { label: 'Map only (idea)', onSelect: go(b.node.path, null) },
        ],
      })),
    },
  ]
}

/** Copies the prompt a tackle or discussion in a terminal would start with. */
async function copyPrompt(board: LoadedBoard, id: string, purpose: 'tackle' | 'discuss'): Promise<void> {
  try {
    const prompt = await api.tackle.prompt({ boardPath: board.path, cardIds: [id], mode: 'local', purpose })
    actions.copy(prompt, `the ${purpose} prompt`)
  } catch (e) {
    actions.toast((e as Error).message, 'error')
  }
}

/** Where cards can be talked through: one card, or a list or selection to triage together. */
export function discussItems(board: LoadedBoard, ids: string[], listTitle?: string): MenuItem[] {
  return discussPlaces(board.path, (mode, agent) => () => void discussCards(board.path, ids, mode, { listTitle, agent }))
}

/** Every two cards of a selection linked to each other, or unlinked; each greyed when it would change nothing. */
export function linkItems(board: LoadedBoard, ids: string[]): MenuItem[] {
  const linking = linkSelection(board.cards, ids).length > 0
  const unlinking = unlinkSelection(board.cards, ids).length > 0
  return [
    {
      label: `Link the ${ids.length} selected`,
      hint: linking ? undefined : 'all linked',
      disabled: !linking,
      onSelect: () => void actions.linkSelected(board.path, ids),
    },
    {
      label: `Unlink the ${ids.length} selected`,
      hint: unlinking ? undefined : 'none linked',
      disabled: !unlinking,
      onSelect: () => void actions.linkSelected(board.path, ids, true),
    },
  ]
}

/**
 * A session menu's items for every agent: the places the board's own agent can run first, as they
 * always were, then, once this machine has another agent, a submenu of each other agent's places
 * (one it lacks greyed), and *Agents…* for the settings that pick the default. With Claude Code
 * alone the menu is its places, as before agents could be chosen.
 */
function withAgents(boardPath: string, places: (agent: AgentDefinition) => MenuItem[]): MenuItem[] {
  const main = boardAgent(boardPath)
  const others = AGENTS.filter(a => a.id !== main.id)
  if (!others.some(a => agentInstalled(a.id))) return places(main)
  return [
    { heading: `${main.name} · default${agentInstalled(main.id) ? '' : ' · not installed'}` },
    ...places(main),
    'separator',
    ...others.map(
      (a): MenuItem =>
        agentInstalled(a.id) ? { label: `With ${a.name}`, items: places(a) } : { label: `With ${a.name}`, hint: 'not installed', disabled: true },
    ),
    'separator',
    { label: 'Agents…', hint: 'settings', onSelect: () => void actions.openSettings('agents') },
  ]
}

/**
 * The places a discussion can open, the one the app settings pick first (the card's Discuss): Claude
 * desktop only for an agent that has it.
 */
export function discussPlaces(boardPath: string, go: (mode: 'desktop' | 'local', agent: string) => () => void): MenuItem[] {
  const state = useStore.getState()
  return withAgents(boardPath, agent => {
    const terminal: MenuItem = { label: 'In a terminal', onSelect: go('local', agent.id) }
    if (!state.desktop || !agent.desktop) return [terminal]
    const desktop: MenuItem = { label: 'In Claude desktop', onSelect: go('desktop', agent.id) }
    return discussMode(state) === 'desktop' ? [desktop, terminal] : [terminal, desktop]
  })
}

/** Where one card can be tackled, by each agent. */
export function cardTackleItems(board: LoadedBoard, id: string): MenuItem[] {
  const desktop = useStore.getState().desktop
  return withAgents(board.path, agent => {
    const go = (mode: TackleMode) => () => void tackleCards(board.path, [id], mode, { agent: agent.id })
    return [
      ...(desktop && agent.desktop ? [{ label: 'In Claude desktop', hint: 'a new Code session', onSelect: go('desktop') }] : []),
      { label: 'In a terminal', hint: 'here, in the code repo', onSelect: go('local') },
      { label: 'In a terminal, in a worktree', onSelect: go('local-worktree') },
      ...(agent.cloud ? [{ label: 'In Claude Cloud', onSelect: go('cloud') }] : []),
    ]
  })
}

/** Where several cards (a list, a selection) can be tackled, by each agent: together or one session each. */
export function tackleAllItems(board: LoadedBoard, ids: string[], listTitle?: string): MenuItem[] {
  const desktop = useStore.getState().desktop
  return withAgents(board.path, agent => {
    const go = (mode: TackleMode, split: 'together' | 'each') => () =>
      void tackleCards(board.path, ids, mode, { split, listTitle, agent: agent.id })
    return [
      ...(desktop && agent.desktop
        ? [
            { label: 'In Claude desktop, one session', hint: 'in order', onSelect: go('desktop', 'together') },
            { label: 'In Claude desktop, one session per card', onSelect: go('desktop', 'each') },
            'separator' as const,
          ]
        : []),
      { label: 'In a terminal, one session', hint: 'in order', onSelect: go('local', 'together') },
      { label: 'In terminals, in parallel', hint: 'a worktree each', onSelect: go('local-worktree', 'each') },
      ...(agent.cloud
        ? [
            'separator' as const,
            { label: 'In Claude Cloud, one session', onSelect: go('cloud', 'together') },
            { label: 'In Claude Cloud, one session per card', onSelect: go('cloud', 'each') },
          ]
        : []),
    ]
  })
}

function endOf(board: LoadedBoard, listId: string): number {
  const inList = sortCards(board.cards.filter(c => c.list === listId && !c.archived))
  return between(inList.at(-1)?.pos, undefined)
}

export type ListMenuHooks = { addCard: () => void; rename: () => void }

export function listMenu(board: LoadedBoard, list: ListDef, hooks: ListMenuHooks): MenuItem[] {
  const sort = listSort(board.meta, list)
  const cards = orderList(board.cards.filter(c => c.list === list.id && !c.archived), sort)
  const work = cards.filter(c => !isDivider(c))
  const collapsed = (useStore.getState().collapsed[board.path] ?? []).includes(list.id)
  const completes = listCompletes(board.meta, list.id)
  const visible = listsOf(board)
  const visibleIndex = visible.findIndex(l => l.id === list.id)

  const setLists = (lists: ListDef[]) =>
    void api.boards.updateMeta(board.path, { lists }).then(() => actions.loadBoard(board.path))
  const moveBy = (by: number) => {
    // Next to the neighbouring visible list, archived ones staying where they are.
    const other = visible[visibleIndex + by]
    const lists = other ? reorderLists(board.meta.lists, list.id, other.id) : null
    if (lists) void actions.setLists(board.path, lists)
  }

  const boards = otherBoards(board.path)
  // A work project's checklist names Jira keys, never card ids: it may be pasted into a PR.
  const item = (c: Card) => (isWork(board.path) ? (c.jira ? `${c.jira}: ${c.title}` : c.title) : `${c.id}: ${c.title}`)
  return [
    { heading: `${list.title} · ${work.length} card${work.length === 1 ? '' : 's'}` },
    { label: 'Add a card', onSelect: hooks.addCard },
    { label: 'Rename list', hint: 'double-click the title', onSelect: hooks.rename },
    'separator',
    { label: 'Tackle all', disabled: !work.length, items: tackleAllItems(board, work.map(c => c.id), list.title) },
    {
      label: 'Discuss / triage',
      hint: 'no implementing',
      disabled: !work.length,
      items: discussItems(board, work.map(c => c.id), list.title),
    },
    {
      label: 'Select all cards',
      disabled: !work.length,
      onSelect: () => actions.selectMany(board.path, work.map(c => c.id)),
    },
    'separator',
    {
      label: 'Sort cards by',
      hint: LIST_SORTS.find(s => s.id === sort)?.label,
      items: LIST_SORTS.map(s => ({
        label: s.label,
        hint: s.id === 'manual' ? 'drag and drop' : undefined,
        checked: s.id === sort,
        disabled: s.id === sort,
        onSelect: () => void actions.setListSort(board.path, list.id, s.id),
      })),
    },
    {
      label: 'Cards here are complete',
      hint: completes ? 'moving out unticks' : 'moving in ticks',
      checked: completes,
      onSelect: () => void actions.setLists(board.path, setListComplete(board.meta, list.id, !completes)),
    },
    { label: 'Move list left', disabled: visibleIndex <= 0, onSelect: () => moveBy(-1) },
    { label: 'Move list right', disabled: visibleIndex >= visible.length - 1, onSelect: () => moveBy(1) },
    {
      label: 'Move list to board',
      disabled: !boards.length,
      items: boards.map(b => ({
        label: b.label,
        onSelect: async () => {
          try {
            await api.lists.move(board.path, list.id, b.node.path)
            await actions.loadBoard(board.path)
            if (useStore.getState().boards[b.node.path]) await actions.loadBoard(b.node.path)
            actions.toast(`Moved “${list.title}” and its ${cards.length} cards to ${b.label}`)
          } catch (e) {
            actions.toast((e as Error).message, 'error')
          }
        },
      })),
    },
    { label: collapsed ? 'Expand list' : 'Collapse list', onSelect: () => actions.toggleCollapsed(board.path, list.id) },
    {
      label: 'Copy as Markdown',
      disabled: !cards.length,
      onSelect: () =>
        actions.copy(
          `## ${list.title}\n\n${cards
            .map(c => (isDivider(c) ? '---' : `- [${c.complete ? 'x' : ' '}] ${item(c)}`))
            .join('\n')}\n`,
          `${list.title} as Markdown`,
        ),
    },
    'separator',
    {
      label: 'Archive all cards in this list',
      danger: true,
      disabled: !cards.length,
      onSelect: async () => {
        const ok = await actions.confirm(
          `Archive the ${cards.length} cards in “${list.title}”?`,
          "They disappear from the board and stay in the repo with archived: true: the project's archive, in its settings, lists them and restores them.",
          'Archive cards',
        )
        if (ok) await api.cards.updateMany(board.path, cards.map(c => ({ id: c.id, patch: { archived: true } })))
      },
    },
    {
      label: 'Archive list',
      danger: true,
      onSelect: async () => {
        const ok = await actions.confirm(
          `Archive the list “${list.title}”?`,
          "The list is hidden from the board; its cards keep their list. Restore it from the project's archive, in its settings, or from the board's Lists.",
          'Archive list',
        )
        if (ok) setLists(board.meta.lists.map(l => (l.id === list.id ? { ...l, archived: true } : l)))
      },
    },
  ]
}
