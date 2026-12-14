// The table view: the cards of a board and of the child boards in its flow (theirs too, however
// deep), one row each, sortable by column, with a filter for which boards' cards it lists. A row
// is its card on its own board: it opens, selects and takes a right-click there.

import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { cardNumber, isDivider } from '@shared/cardfile'
import { sortedLabels } from '@shared/labels'
import type { BoardNode, Card, LoadedBoard } from '@shared/types'
import { cardMenu } from '../menus'
import { actions, commitsFor, findNode, flatten, listColor, localTime, useStore } from '../state'
import { openContextMenu } from './ContextMenu'
import { LabelPill } from './Labels'

type SortKey = 'id' | 'title' | 'list' | 'board' | 'labels' | 'updated' | 'commits'

const NO_NODES: BoardNode[] = []

export function TableView({
  board,
  matches,
  archivedBoard = false,
}: {
  board: LoadedBoard
  matches: (c: Card) => boolean
  /** The board is archived: every card of it is shown, archived ones included, from the start. */
  archivedBoard?: boolean
}) {
  const commits = useStore(s => s.commits)
  const selection = useStore(s => s.selected)
  const node = useStore(s => findNode(s.tree, board.path))
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'updated', desc: true })
  const [archived, setArchived] = useState(archivedBoard)
  /** The board whose cards alone are listed; none: every one. */
  const [only, setOnly] = useState<string | null>(null)

  // An archived board is shown alone, read as it was left.
  const kids = archivedBoard ? NO_NODES : (node?.children ?? NO_NODES)
  const descendants = useMemo(() => flatten(kids).filter(n => !n.archived), [kids])
  const kidKeys = descendants.map(n => n.path).join('\n')
  const kidBoards = useStore(useShallow(s => descendants.map(n => s.boards[n.path])))
  useEffect(() => {
    for (const path of kidKeys ? kidKeys.split('\n') : []) {
      if (!useStore.getState().boards[path]) void actions.loadBoard(path).catch(() => {})
    }
  }, [kidKeys])
  const sources = useMemo(() => [board, ...kidBoards.filter((b): b is LoadedBoard => !!b)], [board, kidBoards])
  const shownOnly = only && sources.some(b => b.path === only) ? only : null

  const listTitle = (b: LoadedBoard, id: string | null) => (id === null ? 'Map only' : (b.meta.lists.find(l => l.id === id)?.title ?? id))

  const rows = useMemo(() => {
    const out = sources
      .filter(b => !shownOnly || b.path === shownOnly)
      .flatMap(b => b.cards.filter(c => !isDivider(c) && matches(c) && (archived || !c.archived)).map(card => ({ card, board: b })))
    const value = ({ card: c, board: b }: (typeof out)[number]): string | number => {
      switch (sort.key) {
        case 'id':
          return cardNumber(c.id)
        case 'title':
          return c.title.toLowerCase()
        case 'list':
          return b.meta.lists.findIndex(l => l.id === c.list)
        case 'board':
          return b.meta.title.toLowerCase()
        case 'labels':
          // Unlabelled cards last going up: a sort by labels is to see the labelled ones.
          return c.labels.length ? sortedLabels(c.labels).map(l => l.toLowerCase()).join(', ') : '￿'
        case 'updated':
          return c.updated ?? c.created ?? ''
        case 'commits':
          return commitsFor(commits[b.path], c).length
      }
    }
    out.sort((a, b) => {
      const va = value(a)
      const vb = value(b)
      const cmp = va < vb ? -1 : va > vb ? 1 : 0
      return sort.desc ? -cmp : cmp
    })
    return out
  }, [sources, shownOnly, matches, archived, sort, commits])

  const header = (key: SortKey, label: string) => (
    <th
      onClick={() => setSort(s => ({ key, desc: s.key === key ? !s.desc : key === 'updated' || key === 'commits' }))}
      className={sort.key === key ? 'sorted' : ''}
    >
      {label}
      {sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}
    </th>
  )

  const several = sources.length > 1

  return (
    <div className="table-view">
      <div className="table-toolbar">
        {several && (
          <div className="table-boards" role="group" aria-label="Boards">
            <span className="muted">Boards</span>
            <button className={`chip${shownOnly ? '' : ' on'}`} onClick={() => setOnly(null)}>
              All
            </button>
            {sources.map(b => (
              <button key={b.path} className={`chip${shownOnly === b.path ? ' on' : ''}`} onClick={() => setOnly(b.path)}>
                {b.meta.title}
              </button>
            ))}
          </div>
        )}
        <span className="muted">{rows.length} cards</span>
        <label className="check">
          <input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} /> Show archived
        </label>
      </div>
      {/* A click below the rows clears the selection. */}
      <div className="table-scroll" onClick={e => (e.target as Element).closest('tr') || actions.clearSelectionUnder(board.path)}>
        <table>
          <thead>
            <tr>
              {header('id', 'ID')}
              {header('title', 'Title')}
              {header('list', 'List')}
              {several && header('board', 'Board')}
              {header('labels', 'Labels')}
              {header('updated', 'Updated')}
              {header('commits', 'Commits')}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ card, board: home }) => (
              <tr
                key={card.id}
                data-card={card.id}
                className={`${card.archived ? 'archived' : ''}${selection[home.path]?.includes(card.id) ? ' selected' : ''}`}
                // A Shift-click selects the rows up to it, as sorted, and no text across them.
                onMouseDown={e => e.shiftKey && e.preventDefault()}
                onClick={e => {
                  // A selection is one board's: a range runs over that board's rows.
                  const order = rows.filter(r => r.board === home).map(r => r.card.id)
                  if (e.shiftKey) actions.selectRange(home.path, order, card.id)
                  else if (e.ctrlKey || e.metaKey) actions.toggleSelected(home.path, card.id)
                  else actions.openCard(home.path, card.id)
                }}
                onContextMenu={e => openContextMenu(e, cardMenu(home, card))}
              >
                <td className="mono">{card.id}</td>
                <td>{card.title}</td>
                <td>
                  <span className="list-pill" style={{ borderColor: listColor(home, card.list) }}>
                    {listTitle(home, card.list)}
                  </span>
                </td>
                {several && <td className="nowrap">{home.meta.title}</td>}
                <td className="labels-cell">
                  {sortedLabels(card.labels).map(l => (
                    <LabelPill key={l} boardPath={home.path} label={l} />
                  ))}
                </td>
                <td className="muted nowrap">{localTime(card.updated ?? card.created, false)}</td>
                <td className="mono">{commitsFor(commits[home.path], card).length || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
