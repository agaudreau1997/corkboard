// The selection's bar: it floats at the foot of the board once a card is selected (Ctrl-click,
// Shift-click), in each of the three views, and acts on every selected card at once: tackle,
// discuss, move, link, label, archive, or clear it (Escape).
//
// A selection is kept per board, so a card Ctrl-clicked in a child board's preview (or on the
// map's nested backdrop, or in the table's rows of a child board) is on the child's. The bar
// of the board they are shown on counts the board's own selection and those of the boards under
// it, and says so when it spans several. Moving, labelling and archiving take each card from its
// own board. A tackle, a discussion and a link are of one board's cards, as a session works one
// board: across boards, their menus name each board, to pick one.

import { useEffect, useMemo, useRef, useState } from 'react'
import { labelToAdd, selectionLabels } from '@shared/labels'
import { inBoardOrder, selectionUnder } from '@shared/selection'
import type { LoadedBoard } from '@shared/types'
import { cardTackleItems, discussItems, linkItems, moveSelectionItems, tackleAllItems } from '../menus'
import { actions, type CardAt, findNode, useStore } from '../state'
import { type MenuItem, openMenuFrom } from './ContextMenu'
import { hueStyle } from './Labels'

export function SelectionBar({ board }: { board: LoadedBoard }) {
  const selected = useStore(s => s.selected)
  const boards = useStore(s => s.boards)
  const tree = useStore(s => s.tree)
  const [labelling, setLabelling] = useState(false)
  const parts = useMemo(() => selectionUnder(selected, board.path).filter(p => boards[p.path]), [selected, board.path, boards])
  const picked: CardAt[] = useMemo(
    () => parts.flatMap(p => inBoardOrder(boards[p.path], p.ids).map(id => ({ path: p.path, id }))),
    [parts, boards],
  )
  useEffect(() => {
    if (!picked.length) setLabelling(false)
  }, [picked.length])
  if (!picked.length) return null

  const titleOf = (path: string) => findNode(tree, path)?.title ?? boards[path]?.meta.title ?? path
  const spread = parts.length > 1
  /** A menu of one board's cards: the board's own, or, across boards, one submenu per board. */
  const perBoard = (make: (b: LoadedBoard, ids: string[]) => MenuItem[]): MenuItem[] =>
    spread
      ? [
          { heading: 'One board at a time' },
          ...parts.map(p => ({ label: titleOf(p.path), hint: `${p.ids.length} selected`, items: make(boards[p.path], p.ids) })),
        ]
      : make(boards[parts[0].path], parts[0].ids)
  const menu = (items: () => MenuItem[]) => (e: React.MouseEvent<HTMLButtonElement>) => openMenuFrom(e.currentTarget, items(), true)
  const linkable = parts.some(p => p.ids.length > 1)

  return (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <span className="sel-count" title={spread ? parts.map(p => `${titleOf(p.path)}: ${p.ids.length}`).join('\n') : undefined}>
        {picked.length} selected
      </span>
      {spread && <span className="sel-where">on {parts.length} boards</span>}
      <button
        className="accent"
        onClick={menu(() => perBoard((b, ids) => (ids.length === 1 ? cardTackleItems(b, ids[0]) : tackleAllItems(b, ids))))}
      >
        Tackle ▾
      </button>
      <button onClick={menu(() => perBoard((b, ids) => discussItems(b, ids)))}>Discuss ▾</button>
      <button onClick={menu(() => moveSelectionItems(board, picked))}>Move ▾</button>
      <button
        disabled={!linkable}
        title={linkable ? undefined : 'Links need two cards of one board'}
        onClick={menu(() =>
          perBoard((b, ids) => (ids.length > 1 ? linkItems(b, ids) : [{ label: 'Links need two cards of one board', disabled: true }])),
        )}
      >
        Link ▾
      </button>
      <span className="sel-anchor">
        <button className={labelling ? 'on' : ''} aria-expanded={labelling} onClick={() => setLabelling(on => !on)}>
          Label ▾
        </button>
        {labelling && <LabelPicker board={board} picked={picked} onClose={() => setLabelling(false)} />}
      </span>
      <button
        className="danger"
        onClick={() => {
          void actions.archiveCards(picked)
          actions.clearSelectionUnder(board.path)
        }}
      >
        Archive
      </button>
      <span className="sel-rule" />
      <button className="ghost" title="Escape" onClick={() => actions.clearSelectionUnder(board.path)}>
        Clear
      </button>
    </div>
  )
}

/**
 * Adds a label to every selected card: the labels of the boards the selection is on, the most used
 * first, each with how many of the cards have it already, or the one typed (in the boards' spelling
 * when only the case differs). Enter adds what is typed; Escape or a click elsewhere closes it.
 */
function LabelPicker({ board, picked, onClose }: { board: LoadedBoard; picked: CardAt[]; onClose: () => void }) {
  const boards = useStore(s => s.boards)
  const [typed, setTyped] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const paths = [...new Set([board.path, ...picked.map(p => p.path)])]
  const cards = paths.flatMap(p => boards[p]?.cards ?? [])
  const pickedCards = picked.flatMap(({ path, id }) => boards[path]?.cards.find(c => c.id === id) ?? [])
  const offered = selectionLabels(pickedCards, cards, typed).slice(0, 12)
  const add = (label: string) => {
    const name = labelToAdd(label, cards)
    if (!name) return
    void actions.labelCards(picked, name)
    onClose()
  }
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!box.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', away, true)
    return () => window.removeEventListener('mousedown', away, true)
  }, [onClose])
  return (
    <div className="sel-labels" ref={box} role="dialog" aria-label="Label the selected cards">
      <input
        autoFocus
        placeholder="A label, or a new one"
        value={typed}
        spellCheck={false}
        onChange={e => setTyped(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (typed.trim()) add(typed)
          } else if (e.key === 'Escape') {
            // Closes the picker, not the selection.
            e.stopPropagation()
            onClose()
          }
        }}
      />
      {offered.length > 0 ? (
        <div className="sel-label-list">
          {offered.map(({ label, have }) => {
            const all = have === pickedCards.length
            return (
              <button
                key={label}
                type="button"
                className="label-offer"
                style={hueStyle(label)}
                disabled={all}
                title={all ? 'Every selected card has it' : have ? `${have} of the ${pickedCards.length} have it` : undefined}
                onClick={() => add(label)}
              >
                {label}
                {have > 0 && <span className="sel-label-have">{all ? '✓' : `${have}/${pickedCards.length}`}</span>}
              </button>
            )
          })}
        </div>
      ) : (
        <div className="muted small">{typed.trim() ? `Enter adds “${typed.trim()}”` : 'No labels on these boards yet: type one.'}</div>
      )}
    </div>
  )
}
