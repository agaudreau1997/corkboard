// A card's labels in the window: the pills on its face and in the table, and the open card's Labels
// row that adds and removes them. What a face shows, the colour, the labels offered and the case a
// new one takes all come from `src/shared/labels.ts`, which the companion uses too. A click on a
// pill filters its board by exactly that label (`label:ui`), and a second click clears it.

import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { faceLabels, labelFilter, labelHue, labelToAdd, offeredLabels, sortedLabels, withLabel } from '@shared/labels'
import type { Card, LoadedBoard } from '@shared/types'
import { actions, useStore } from '../state'

/** The style that gives a pill its label's colour: the stylesheet mixes it with the theme. */
export function hueStyle(label: string): CSSProperties {
  return { '--label-hue': labelHue(label) } as CSSProperties
}

/** One label as a pill that filters its board by it. */
export function LabelPill({ boardPath, label, children }: { boardPath: string; label: string; children?: React.ReactNode }) {
  const on = useStore(s => (s.filters[boardPath] ?? '').trim() === labelFilter(label))
  return (
    <span className={`label-pill${on ? ' on' : ''}`} style={hueStyle(label)}>
      <button
        type="button"
        className="label-name"
        title={on ? 'Show every card again' : `Show only the cards labelled ${label}`}
        // The pill sits on a card that opens, selects and drags on a click: this click is the pill's.
        // Nor does it take the focus, which would outline the card as if it were being edited.
        onMouseDown={e => {
          e.stopPropagation()
          e.preventDefault()
        }}
        onPointerDown={e => e.stopPropagation()}
        onClick={e => {
          e.stopPropagation()
          actions.setFilter(boardPath, on ? '' : labelFilter(label))
        }}
      >
        {label}
      </button>
      {children}
    </span>
  )
}

/** The labels on a card's face: about three, then how many more. */
export function FaceLabels({ boardPath, labels }: { boardPath: string; labels: string[] }) {
  if (!labels.length) return null
  const { shown, more } = faceLabels(labels)
  return (
    <div className="card-labels">
      {shown.map(l => (
        <LabelPill key={l} boardPath={boardPath} label={l} />
      ))}
      {more > 0 && (
        <span className="label-more" title={sortedLabels(labels).slice(shown.length).join(', ')}>
          +{more}
        </span>
      )}
    </div>
  )
}

/**
 * The open card's Labels row: × takes one off, *+ Label* opens a field that offers the board's labels,
 * the most used first, or adds the one typed (in the board's spelling when only the case differs).
 */
export function LabelEditor({ board, card, save }: { board: LoadedBoard; card: Card; save: (patch: Partial<Card>) => void }) {
  const [adding, setAdding] = useState(false)
  const [typed, setTyped] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setAdding(false)
    setTyped('')
  }, [card.id])
  const offered = adding ? offeredLabels(card, board.cards, typed).slice(0, 12) : []
  const add = (label: string) => {
    const name = labelToAdd(label, board.cards)
    const next = withLabel(card.labels, name)
    if (next !== card.labels) save({ labels: next })
    setTyped('')
    input.current?.focus()
  }
  const close = () => {
    setAdding(false)
    setTyped('')
  }
  return (
    <div className="field-row labels-row">
      <label>Labels</label>
      <div className="label-editor">
        <div className="card-labels">
          {sortedLabels(card.labels).map(l => (
            <LabelPill key={l} boardPath={board.path} label={l}>
              <button
                type="button"
                className="label-remove"
                aria-label={`Remove the label ${l}`}
                title={`Remove the label ${l}`}
                onClick={() => save({ labels: card.labels.filter(x => x !== l) })}
              >
                ×
              </button>
            </LabelPill>
          ))}
          {!adding && (
            <button type="button" className="label-add" onClick={() => setAdding(true)}>
              + Label
            </button>
          )}
        </div>
        {adding && (
          <div className="label-picker">
            <input
              ref={input}
              autoFocus
              data-field="label"
              placeholder="A label of the board, or a new one"
              value={typed}
              spellCheck={false}
              onChange={e => setTyped(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (typed.trim()) add(typed)
                  else close()
                } else if (e.key === 'Escape') {
                  // Closes the field, not the card.
                  e.stopPropagation()
                  close()
                }
              }}
            />
            <button type="button" className="ghost" onClick={close}>
              Done
            </button>
            {offered.length > 0 && (
              <div className="card-labels offered">
                {offered.map(l => (
                  <button key={l} type="button" className="label-offer" style={hueStyle(l)} onClick={() => add(l)}>
                    {l}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
