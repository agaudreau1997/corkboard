import { useMemo, useState } from 'react'
import { cardNumber, isDivider } from '@shared/cardfile'
import type { Card, LoadedBoard } from '@shared/types'
import { cardMenu } from '../menus'
import { actions, commitsFor, listColor, localTime, useStore, NONE } from '../state'
import { openContextMenu } from './ContextMenu'
import { LabelPill } from './Labels'

type SortKey = 'id' | 'title' | 'list' | 'labels' | 'updated' | 'commits'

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
  const commits = useStore(s => s.commits[board.path])
  const selected = useStore(s => s.selected[board.path] ?? NONE)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'updated', desc: true })
  const [archived, setArchived] = useState(archivedBoard)

  const listTitle = (id: string | null) =>
    id === null ? 'Map only' : (board.meta.lists.find(l => l.id === id)?.title ?? id)

  const rows = useMemo(() => {
    const out = board.cards.filter(c => !isDivider(c) && matches(c) && (archived || !c.archived))
    const value = (c: Card): string | number => {
      switch (sort.key) {
        case 'id':
          return cardNumber(c.id)
        case 'title':
          return c.title.toLowerCase()
        case 'list':
          return board.meta.lists.findIndex(l => l.id === c.list)
        case 'labels':
          // Unlabelled cards last going up: a sort by labels is to see the labelled ones.
          return c.labels.length ? c.labels.map(l => l.toLowerCase()).join(', ') : '\uffff'
        case 'updated':
          return c.updated ?? c.created ?? ''
        case 'commits':
          return commitsFor(commits, c).length
      }
    }
    out.sort((a, b) => {
      const va = value(a)
      const vb = value(b)
      const cmp = va < vb ? -1 : va > vb ? 1 : 0
      return sort.desc ? -cmp : cmp
    })
    return out
  }, [board, matches, archived, sort, commits])

  const header = (key: SortKey, label: string) => (
    <th
      onClick={() => setSort(s => ({ key, desc: s.key === key ? !s.desc : key === 'updated' || key === 'commits' }))}
      className={sort.key === key ? 'sorted' : ''}
    >
      {label}
      {sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}
    </th>
  )

  return (
    <div className="table-view">
      <div className="table-toolbar">
        <span className="muted">{rows.length} cards</span>
        <label className="check">
          <input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} /> Show archived
        </label>
      </div>
      {/* A click below the rows clears the selection. */}
      <div className="table-scroll" onClick={e => (e.target as Element).closest('tr') || actions.clearSelection(board.path)}>
        <table>
          <thead>
            <tr>
              {header('id', 'ID')}
              {header('title', 'Title')}
              {header('list', 'List')}
              {header('labels', 'Labels')}
              {header('updated', 'Updated')}
              {header('commits', 'Commits')}
            </tr>
          </thead>
          <tbody>
            {rows.map(card => (
              <tr
                key={card.id}
                className={`${card.archived ? 'archived' : ''}${selected.includes(card.id) ? ' selected' : ''}`}
                // A Shift-click selects the rows up to it, as sorted, and no text across them.
                onMouseDown={e => e.shiftKey && e.preventDefault()}
                onClick={e => {
                  if (e.shiftKey) actions.selectRange(board.path, rows.map(c => c.id), card.id)
                  else if (e.ctrlKey || e.metaKey) actions.toggleSelected(board.path, card.id)
                  else actions.openCard(board.path, card.id)
                }}
                onContextMenu={e => openContextMenu(e, cardMenu(board, card))}
              >
                <td className="mono">{card.id}</td>
                <td>{card.title}</td>
                <td>
                  <span className="list-pill" style={{ borderColor: listColor(board, card.list) }}>
                    {listTitle(card.list)}
                  </span>
                </td>
                <td className="labels-cell">
                  {card.labels.map(l => (
                    <LabelPill key={l} boardPath={board.path} label={l} />
                  ))}
                </td>
                <td className="muted nowrap">{localTime(card.updated ?? card.created, false)}</td>
                <td className="mono">{commitsFor(commits, card).length || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
