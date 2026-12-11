// The board in a session's Conversation view: the dropdown of the session's cards (in the top left
// corner of the conversation, or at the top of its column), and a line for each move of one of
// them among the conversation's. The redesign put the session in the board's place: these keep the
// board in sight as an agent works.
//
// Both read the board as the window's store holds it, which every change to a card reaches (the
// window's own, a board tool's, a hand edit's), and the moves come from there too (`recordMoves` in
// state.ts), not from the transcript: so they are the same for every agent, and for one that edits
// card files without the board tools. A work project's cards are named by their id and Jira key, as
// the companion mod's pane does: this is on screen, never written to the code repo or a clipboard.

import { useEffect, useRef } from 'react'
import { cardLabel, type CardMove, listName, moveWords } from '@shared/conversation'
import { cardsSummary, doneCount } from '@shared/sessioncards'
import type { Card, LoadedBoard, PtyInfo } from '@shared/types'
import { actions, projectIdOf, useStore } from '../state'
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
 * The session's cards, in its conversation: a dropdown, its header always shown (the project's mark
 * and *19 cards · 18 done*, or the one card's id and title), its list of cards under it once
 * opened, each with its id (and Jira key, in a work project), title and list, a click opening it.
 * It stays opened or closed, per session, until the header is clicked again, Escape, or a click
 * elsewhere. None for a session that holds no card.
 *
 * Where it goes is the stylesheet's to say, by the room beside the column (a container query on the
 * conversation): on a wide window, the top left corner of the conversation, clear of the column; on
 * a narrower one, at the top of the column. It never scrolls with the conversation, and its list
 * drops over the lines under it rather than pushing them down.
 */
export function SessionCardsBar({ info }: { info: PtyInfo }) {
  const boardKey = info.boardKey
  const board = useStore(s => (boardKey ? s.boards[boardKey] : undefined))
  const project = useStore(s => (boardKey ? s.projects.find(p => p.id === projectIdOf(boardKey)) : undefined))
  const work = useWork(boardKey)
  const open = useStore(s => !!s.cardsBarOpen[info.id])
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = () => actions.toggleCardsBar(info.id, false)
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    // A text field (the composer) keeps its Escape: there it speaks to the agent.
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (e.key === 'Escape' && !target?.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])')) close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, info.id])
  const ids = info.cardIds ?? []
  if (!boardKey || !ids.length) return null
  const cards = ids.map(id => ({ id, card: board?.cards.find(c => c.id === id) }))
  const done = board?.meta.flow?.done
  const one = cards.length === 1 ? cards[0] : undefined
  return (
    <div ref={root} className={`conv-cards${open ? ' open' : ''}`} role="group" aria-label="The session's cards">
      <button
        className="conv-cards-head"
        aria-expanded={open}
        title={open ? 'Close the list' : "Show the session's cards"}
        onClick={() => actions.toggleCardsBar(info.id)}
      >
        <ProjectMark project={project} />
        <span className="conv-cards-sum">
          {one ? (
            <>
              <span className="cid">{cardLabel({ id: one.id, jira: one.card?.jira }, work)}</span>
              {one.card && <span className="t"> {one.card.title}</span>}
            </>
          ) : (
            cardsSummary(ids.length, done ? doneCount(cards.map(c => c.card), done) : undefined)
          )}
        </span>
        <span className="caret">▾</span>
      </button>
      <div className="conv-cards-list">
        {cards.map(({ id, card }) => (
          <button key={id} className="conv-card" data-card={id} title="Open the card" onClick={() => void actions.showCard(boardKey, id)}>
            <span className="cid">{cardLabel({ id, jira: card?.jira }, work)}</span>
            {card && <span className="t"> {card.title}</span>}
            {card && board && <span className="l"> · {placeOf(board, card)}</span>}
          </button>
        ))}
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
