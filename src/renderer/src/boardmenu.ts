// A board's own menu: its views, a discussion, its settings, a move to another project, archive and
// delete. It was the side panel's, on each board's row; the side panel now lists sessions rather
// than boards, so the menu sits on the board header's title and crumbs, and on a project's *Main
// board*. A child board's preview in its parent's flow has a menu of its own (KanbanView).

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
