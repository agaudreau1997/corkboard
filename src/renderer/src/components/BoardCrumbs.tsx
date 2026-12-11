// The board header's way through a project's boards. The side panel lists a project's sessions,
// not its boards, so this is where the other boards are reached until child boards sit in their
// parent's flow: the boards above this one, each a click away, then this board's title (its
// right-click is the board's menu), then *Boards ▾*, every board of the project, nested by indent.

import { Fragment } from 'react'
import { inOrder } from '@shared/sideorder'
import type { BoardNode } from '@shared/types'
import { boardMenu } from '../boardmenu'
import { actions, findNode, projectIdOf, useStore } from '../state'
import { openContextMenu, type MenuItem } from './ContextMenu'

export function BoardCrumbs({ path, title }: { path: string; title: string }) {
  const tree = useStore(s => s.tree)
  const node = findNode(tree, path)
  // The boards whose folders hold this one, the outermost first.
  const above: BoardNode[] = []
  for (let at = path; at.includes('/'); ) {
    at = at.slice(0, at.lastIndexOf('/'))
    const parent = findNode(tree, at)
    if (parent) above.unshift(parent)
  }
  return (
    <nav className="board-crumbs" aria-label="Where you are">
      {/* An archived board is reached from its project's archive, in its settings, and goes back to it. */}
      {node?.archived && (
        <>
          <button className="crumb" title="The project's archive, in its settings" onClick={() => void actions.showArchive(projectIdOf(path))}>
            Archive
          </button>
          <span className="crumb-sep" aria-hidden>
            ›
          </span>
        </>
      )}
      {above.map(parent => (
        <Fragment key={parent.path}>
          <button
            className="crumb"
            onClick={() => void actions.openBoard(parent.path)}
            onContextMenu={e => openContextMenu(e, boardMenu(parent))}
          >
            {parent.title}
          </button>
          <span className="crumb-sep" aria-hidden>
            ›
          </span>
        </Fragment>
      ))}
      <h2 onContextMenu={e => node && openContextMenu(e, boardMenu(node))}>{title}</h2>
      <button
        className="ghost small boards-button"
        title="Every board of the project"
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          openContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} }, boardsMenu(path))
        }}
      >
        Boards ▾
      </button>
    </nav>
  )
}

/** Every live board of the board's project, depth first in this machine's order, then *New board…*. */
function boardsMenu(path: string): MenuItem[] {
  const s = useStore.getState()
  const projectId = projectIdOf(path)
  const project = s.projects.find(p => p.id === projectId)
  const order = s.config?.order?.boards
  const items = (nodes: BoardNode[], depth: number): MenuItem[] =>
    inOrder(
      nodes.filter(n => !n.archived),
      n => n.path,
      order,
    ).flatMap(n => [
      {
        // Em spaces: a menu label keeps them, where plain spaces would collapse.
        label: `${' '.repeat(depth)}${n.title}`,
        hint: n.path === project?.mainBoard ? 'main board' : undefined,
        checked: n.path === path,
        onSelect: () => void actions.openBoard(n.path),
      },
      ...items(n.children, depth + 1),
    ])
  return [
    { heading: project?.name ?? 'Boards' },
    ...items(project?.boards ?? [], 0),
    'separator',
    { label: 'New board…', onSelect: () => actions.setModal({ kind: 'newBoard', parent: `${projectId}:` }) },
  ]
}
