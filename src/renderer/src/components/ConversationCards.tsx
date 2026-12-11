// The board in a session's Conversation view: the bar of the session's cards at the top of the
// column, and a line for each move of one of them among the conversation's. The redesign put the
// session in the board's place, so these are what keeps the board in sight while an agent works.
//
// Both read the board as the window's store holds it, which every change to a card reaches (the
// window's own, a board tool's, a hand edit's), and the moves come from there too (`recordMoves` in
// state.ts), not from the transcript: so they are the same for every agent, and for one that edits
// card files without the board tools. A work project's cards are named by their id and Jira key, as
// the companion mod's pane does: this is on screen, never written to the code repo or a clipboard.

import { cardLabel, type CardMove, listName, moveWords } from '@shared/conversation'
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
 * The session's cards, at the top of its conversation: each with its id (and Jira key, in a work
 * project), title and list, and what the companion mod's pane offers: *Move to Done*, for all of
 * them, and *Open card*, the card modal over its board. None for a session that holds no card.
 */
export function SessionCardsBar({ info }: { info: PtyInfo }) {
  const boardKey = info.boardKey
  const board = useStore(s => (boardKey ? s.boards[boardKey] : undefined))
  const project = useStore(s => (boardKey ? s.projects.find(p => p.id === projectIdOf(boardKey)) : undefined))
  const work = useWork(boardKey)
  const ids = info.cardIds ?? []
  if (!boardKey || !ids.length) return null
  const cards = ids.map(id => ({ id, card: board?.cards.find(c => c.id === id) }))
  const done = board?.meta.flow?.done
  const toMove = cards.filter(c => c.card && !c.card.archived && c.card.list !== done).map(c => c.id)
  const open = (id: string) => void actions.showCard(boardKey, id)
  return (
    <div className="conv-cards" role="group" aria-label="The session's cards">
      <ProjectMark project={project} />
      {cards.map(({ id, card }) => (
        <button key={id} className="conv-card" data-card={id} title="Open the card" onClick={() => open(id)}>
          <span className="cid">{cardLabel({ id, jira: card?.jira }, work)}</span>
          {card && <span className="t"> {card.title}</span>}
          {card && board && <span className="l"> · {placeOf(board, card)}</span>}
        </button>
      ))}
      <span className="gap" />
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
          if (ids.length === 1) return open(ids[0])
          openContextMenu(
            e,
            cards.map(({ id, card }) => ({ label: cardLabel({ id, jira: card?.jira }, work), hint: card?.title, onSelect: () => open(id) })),
          )
        }}
      >
        Open card
      </button>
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
