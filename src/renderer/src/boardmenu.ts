// A board's own menu: its views, a discussion, its settings, a move into another board of its
// project or out to the top level, a move to another project, archive and delete. It was the side panel's, on each board's row; the side panel now lists sessions rather
// than boards, so the menu sits on the board header's title and crumbs, and on a project's *Main
// board*. A child board's preview in its parent's flow has a menu of its own (KanbanView).

import { isUnder } from '@shared/boardmove'
import { inOrder } from '@shared/sideorder'
import type { BoardNode } from '@shared/types'
import type { MenuItem } from './components/ContextMenu'
import { discussPlaces } from './menus'
import { actions, api, projectIdOf, useStore } from './state'
import { discussBoard } from './tackle'

export function boardMenu(node: BoardNode): MenuItem[] {
  const projects = useStore.getState().projects
  const here = projectIdOf(node.path)
  const others = projects.filter(p => p.id !== here)
  // The main board stays while it is the main one: the project opens there.
  const main = projects.find(p => p.id === here)?.mainBoard === node.path
  const mainHint = 'the main board: pick another first'
  return [
    { label: 'Open', onSelect: () => void actions.openBoard(node.path) },
    { label: 'Open map', onSelect: () => void actions.openBoard(node.path, 'map') },
    { label: 'Open table', onSelect: () => void actions.openBoard(node.path, 'table') },
    'separator',
    {
      label: 'Discuss / triage',
      hint: 'no implementing',
      disabled: !node.cardCount,
      items: discussPlaces(node.path, (mode, agent) => () => void discussBoard(node.path, mode, agent)),
    },
    'separator',
    { label: 'New board inside…', onSelect: () => actions.setModal({ kind: 'newBoard', parent: node.path }) },
    { label: 'Board settings…', onSelect: () => void actions.openSettings('board', { board: node.path }) },
    { label: 'Open a terminal here', hint: 'its code repo', onSelect: () => void actions.newTerminal(node.path) },
    { label: 'Copy key', hint: node.key, onSelect: () => actions.copy(node.key) },
    ...moveWithinItems(node),
    {
      label: 'Move to project',
      hint: main ? mainHint : undefined,
      disabled: !others.length || main,
      items: others.map(p => ({
        label: p.name,
        onSelect: async () => {
          const ok = await actions.confirm(
            `Move “${node.title}” to ${p.name}?`,
            `The board folder${node.children.length ? ' and its child boards' : ''} moves to the top of ${p.name}'s board repo, cards and ids as they are. It is committed out of this repo and into that one.`,
            'Move board',
          )
          if (!ok) return
          try {
            const key = await api.boards.moveToProject(node.path, p.id)
            actions.closeTab(node.path)
            await actions.refreshTree()
            await actions.openBoard(key)
          } catch (error) {
            actions.toast((error as Error).message, 'error')
          }
        },
      })),
    },
    'separator',
    {
      label: 'Archive board…',
      hint: main ? mainHint : undefined,
      disabled: main,
      onSelect: () => void archiveBoard(node),
    },
    {
      label: 'Delete board…',
      hint: main ? mainHint : undefined,
      danger: true,
      disabled: main,
      onSelect: () => void deleteBoard(node),
    },
  ]
}

/**
 * *Move into board…*, every other live board of the project nested as in *Boards ▾* (the board
 * itself and those under it left out, the one it is in shown but not offered), and, for a child
 * board, *Move out to the top level*. Neither is offered for the main board or one holding it.
 */
export function moveWithinItems(node: BoardNode): MenuItem[] {
  const s = useStore.getState()
  const project = s.projects.find(p => p.id === projectIdOf(node.path))
  if (!project) return []
  const main = project.mainBoard
  const held = main !== undefined && isUnder(main, node.path)
  const heldHint = main === node.path ? 'the main board: pick another first' : 'it holds the main board'
  const parent = parentOf(project.boards, node.path)
  const order = s.config?.order?.boards
  const targets = (nodes: BoardNode[], depth: number): MenuItem[] =>
    inOrder(
      nodes.filter(n => !n.archived && n.path !== node.path),
      n => n.path,
      order,
    ).flatMap(n => [
      {
        // Em spaces: a menu label keeps them, where plain spaces would collapse.
        label: `${'\u2003'.repeat(depth)}${n.title}`,
        hint: n.path === parent?.path ? 'it is in this one' : undefined,
        disabled: n.path === parent?.path,
        onSelect: () => void moveInto(node, n),
      },
      ...targets(n.children, depth + 1),
    ])
  const into = targets(project.boards, 0)
  return [
    {
      label: 'Move into board…',
      hint: held ? heldHint : undefined,
      disabled: held || !into.some(i => typeof i === 'object' && 'label' in i && !i.disabled),
      items: into,
    },
    ...(parent
      ? [
          {
            label: 'Move out to the top level',
            hint: held ? heldHint : `out of ${parent.title}`,
            disabled: held,
            onSelect: () => void moveInto(node, null),
          },
        ]
      : []),
  ]
}

/** The board a board is a child of, in a project's tree; undefined for a top-level one. */
function parentOf(nodes: BoardNode[], path: string, parent?: BoardNode): BoardNode | undefined {
  for (const n of nodes) {
    if (n.path === path) return parent
    const found = isUnder(path, n.path) ? parentOf(n.children, path, n) : undefined
    if (found) return found
  }
  return undefined
}

async function moveInto(node: BoardNode, target: BoardNode | null) {
  const what = `The board folder${node.children.length ? ' and its child boards' : ''}`
  const where = target ? `moves under “${target.title}”, at the end of its flow` : "moves to the top of the project's board repo"
  const ok = await actions.confirm(
    target ? `Move “${node.title}” into “${target.title}”?` : `Move “${node.title}” out to the top level?`,
    `${what} ${where}, cards and ids as they are. Sessions already started on it keep naming where it was.`,
    'Move board',
  )
  if (ok) await actions.moveBoardInto(node.path, target?.path ?? null)
}

async function archiveBoard(node: BoardNode) {
  const children = node.children.length ? ' Its child boards go with it.' : ''
  const ok = await actions.confirm(
    `Archive “${node.title}”?`,
    `It leaves its parent's flow and the menus; its folder, its key and its cards stay in the board repo as they are.${children} The project's Archive page, in the side panel, opens it read-only and restores it.`,
    'Archive board',
  )
  if (ok) await actions.archiveBoard(node.path, true)
}

async function deleteBoard(node: BoardNode) {
  if (node.cardCount || node.children.length) {
    // A board with cards asks for its name to be typed (in the modal).
    actions.setModal({ kind: 'deleteBoard', path: node.path })
    return
  }
  const ok = await actions.confirm(`Delete “${node.title}”?`, 'Its folder is removed from the board repo.', 'Delete')
  if (!ok) return
  try {
    await api.boards.remove(node.path)
    actions.closeTab(node.path)
  } catch (error) {
    actions.toast((error as Error).message, 'error')
  }
}
