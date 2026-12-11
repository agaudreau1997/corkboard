// The board in a session's Conversation view: the bar of the session's cards (in the gutter beside
// the column, or at its top), and a line for each move of one of them among the conversation's.
// The redesign put the session in the board's place: these keep the board in sight as an agent works.
//
// Both read the board as the window's store holds it, which every change to a card reaches (the
// window's own, a board tool's, a hand edit's), and the moves come from there too (`recordMoves` in
// state.ts), not from the transcript: so they are the same for every agent, and for one that edits
// card files without the board tools. A work project's cards are named by their id and Jira key, as
// the companion mod's pane does: this is on screen, never written to the code repo or a clipboard.

import { cardLabel, type CardMove, listName, moveWords } from '@shared/conversation'
import { cardsSummary, doneCount, foldsCards } from '@shared/sessioncards'
import type { Card, LoadedBoard, PtyInfo } from '@shared/types'
import { actions, projectIdOf, useStore } from '../state'
import { openContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'

/** Whether a board's project is in work mode, read in a component. */
function useWork(boardKey: string | undefined): boolean {
  return useStore(s => !!boardKey && !!s.projects.find(p => p.id === projectIdOf(boardKey))?.work)
}

/** Where a card is on its board, as the bar says it. */
function placeOf(board: LoadedBoard, card: Card): string {
  return card.archived ? 'Archived' : listName(board.meta, card.list)
}

/**
 * The session's cards, in its conversation: each with its id (and Jira key, in a work project),
 * title and list, and what the companion mod's pane offers: *Move to Done*, for all of them, and
 * *Open card*, the card modal over its board. None for a session that holds no card.
 *
 * Where it goes is the stylesheet's to say, by the room beside the column (a container query on
 * the column's scroller): on a wide window, a narrow list floating in the gutter left of the column,
 * scrolling within itself; on a narrower one, a bar at the top of the column, which a session
 * holding more than a few cards folds to one line (*19 cards · 18 done ▸*) until it is opened.
 * The two actions stay on that line, folded or not.
 */
export function SessionCardsBar({ info }: { info: PtyInfo }) {
  const boardKey = info.boardKey
  const board = useStore(s => (boardKey ? s.boards[boardKey] : undefined))
  const project = useStore(s => (boardKey ? s.projects.find(p => p.id === projectIdOf(boardKey)) : undefined))
  const work = useWork(boardKey)
  const open = useStore(s => !!s.cardsBarOpen[info.id])
  const ids = info.cardIds ?? []
  if (!boardKey || !ids.length) return null
  const cards = ids.map(id => ({ id, card: board?.cards.find(c => c.id === id) }))
  const done = board?.meta.flow?.done
  const toMove = cards.filter(c => c.card && !c.card.archived && c.card.list !== done).map(c => c.id)
  const show = (id: string) => void actions.showCard(boardKey, id)
  const folds = foldsCards(ids.length)
  const summary = cardsSummary(ids.length, done ? doneCount(cards.map(c => c.card), done) : undefined)
  return (
    <div
      className={`conv-cards${folds ? ' folds' : ''}${open ? ' open' : ''}`}
      role="group"
      aria-label="The session's cards"
    >
      <div className="conv-cards-panel">
        <div className="conv-cards-head">
          <ProjectMark project={project} />
          {folds && (
            <button className="conv-cards-fold" aria-expanded={open} title={open ? 'Fold the list' : 'Show every card'} onClick={() => actions.toggleCardsBar(info.id)}>
              {summary} <span className="caret">▸</span>
            </button>
          )}
          <span className="conv-cards-count">{summary}</span>
        </div>
        <div className="conv-cards-list">
          {cards.map(({ id, card }) => (
            <button key={id} className="conv-card" data-card={id} title="Open the card" onClick={() => show(id)}>
              <span className="cid">{cardLabel({ id, jira: card?.jira }, work)}</span>
              {card && <span className="t"> {card.title}</span>}
              {card && board && <span className="l"> · {placeOf(board, card)}</span>}
            </button>
          ))}
        </div>
        <span className="gap" />
        <div className="conv-cards-actions">
          <button
            className="small"
            disabled={!done || !toMove.length}
            title={!done ? 'The board has no done list in its flow' : !toMove.length ? 'Already in Done' : undefined}
            onClick={() => void actions.moveToDone(boardKey, toMove)}
          >
            {toMove.length > 1 ? `Move ${toMove.length} cards to Done` : 'Move to Done'}
          </button>
          <button
            className="small"
            onClick={e => {
              if (ids.length === 1) return show(ids[0])
              openContextMenu(
                e,
                cards.map(({ id, card }) => ({ label: cardLabel({ id, jira: card?.jira }, work), hint: card?.title, onSelect: () => show(id) })),
              )
            }}
          >
            Open card
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * A card move, as a line of the conversation: the card (a click opens it), then how it moved. Its
 * title and key are the card's as it is now, or as they were when it moved for a card since gone.
 */
export function MoveLine({ move, boardKey }: { move: CardMove; boardKey: string | undefined }) {
  const current = useStore(s => (boardKey ? s.boards[boardKey]?.cards.find(c => c.id === move.card) : undefined))
  const work = useWork(boardKey)
  const title = current?.title ?? move.title
  const jira = current ? current.jira : move.jira
  return (
    <div className="ev-move" data-move={move.kind} data-card={move.card}>
      <Icon name="board" className="ic" />
      <button className="mcard" title="Open the card" disabled={!boardKey} onClick={() => boardKey && void actions.showCard(boardKey, move.card)}>
        <span className="cid">{cardLabel({ id: move.card, jira }, work)}</span> {title}
      </button>{' '}
      <span>{moveWords(move)}</span>{' '}
      {move.kind === 'move' ? (
        <>
          <b>{move.from}</b> <span className="arrow">→</span> <b>{move.to}</b>
        </>
      ) : (
        move.to && <b>{move.to}</b>
      )}
    </div>
  )
}
