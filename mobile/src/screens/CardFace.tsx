// A card in a list, drawn as the desktop's kanban draws it: the title, then the id and the badges
// from the shared `cardBadges`, in the same order, glyphs and colours, so a board reads the same on
// both, and the labels as the desktop's pills (`faceLabels`, coloured by `labelHue`), which only
// show here: the card is one button, and its own screen changes them. There are no commit counts
// here: those come from the code repo, which the phone doesn't read.

import { badgeChildren, badgeClass, cardBadges } from '@shared/badges'
import { faceLabels, labelHue, sortedLabels } from '@shared/labels'
import type { CSSProperties } from 'react'
import type { Card } from '@shared/types'
import type { Board } from '../repo/reader'
import { CardCover } from './CardImage'
import './CardFace.css'

/** `where`: the card's list, named on a search result or an archived card, which come from every list. */
export function CardFace({ card, board, where, onOpen }: { card: Card; board: Board; where?: string; onOpen: () => void }) {
  const badges = cardBadges(card, board)
  const labels = faceLabels(card.labels)
  return (
    <button type="button" className={card.complete ? 'card complete' : 'card'} onClick={onOpen}>
      {card.cover && <CardCover src={card.cover} />}
      <span className="card-title">{card.title}</span>
      {card.labels.length > 0 && (
        <span className="card-labels" aria-label={`Labels: ${sortedLabels(card.labels).join(', ')}`}>
          {labels.shown.map(l => (
            <span key={l} className="label-pill" style={hueStyle(l)}>
              {l}
            </span>
          ))}
          {labels.more > 0 && <span className="label-more">+{labels.more}</span>}
        </span>
      )}
      <span className="card-meta">
        <span className="card-id">{card.id}</span>
        {where && <span className="chip where">{where}</span>}
        {badges.map(b => (
          <span key={b.key} className={badgeClass(b)} aria-label={b.title}>
            {badgeChildren(b)}
          </span>
        ))}
      </span>
    </button>
  )
}

/** The style that gives a label its colour: the stylesheet mixes the hue with the theme. */
export function hueStyle(label: string): CSSProperties {
  return { '--label-hue': labelHue(label) } as CSSProperties
}
