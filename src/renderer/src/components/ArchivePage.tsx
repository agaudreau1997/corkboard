// A project's Archive page: everything it has archived, from every one of its boards, child boards
// included, each with Restore, in the project's tab in place of the board. An archived board also
// opens read-only, in the table view under its *Archived* banner. What is archived inside another
// archived thing (a card of an archived list, a list or card of an archived board) goes with it
// and is counted on its row (`projectArchive`). The page reads the archive main keeps current, so
// what is archived or restored anywhere else (a menu, a session, a sync) shows here as it happens.

import type { ReactNode } from 'react'
import type { ArchivedBoard, ArchivedCard, ArchivedList, ArchivePlace } from '@shared/archive'
import { actions, useStore } from '../state'
import { Icon } from './Icon'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A board's place by its titles, the outermost first: `Main › Child`. */
const placeText = (where: ArchivePlace) => where.map(b => b.title).join(' › ')

export function ArchivePage({ project }: { project: string }) {
  const node = useStore(s => s.projects.find(p => p.id === project))
  const archive = useStore(s => s.archives[project])
  if (!node) return null
  return (
    <section className="archive-page" aria-label={`${node.name}'s archive`}>
      <header className="board-head">
        <nav className="board-crumbs" aria-label="Where you are">
          <button
            className="crumb"
            title="Back to the main board"
            onClick={() => node.mainBoard && void actions.openBoard(node.mainBoard)}
          >
            {node.name}
          </button>
          <span className="crumb-sep" aria-hidden>
            ›
          </span>
          <h2>Archive</h2>
        </nav>
      </header>
      <div className="archive-body">
        <p className="archive-intro muted">
          What {node.name} has archived, from every one of its boards. Nothing here is deleted: Restore puts it back
          where it was. An archived board opens read-only in the table view, and its key stays taken. What is archived
          inside an archived board or list goes with it, and stays archived when it comes back.
        </p>
        {!archive ? (
          <p className="muted">Reading the archive…</p>
        ) : (
          <>
            <Section title="Boards" count={archive.boards.length}>
              {archive.boards.map(b => (
                <BoardRow key={b.path} board={b} />
              ))}
            </Section>
            <Section title="Lists" count={archive.lists.length}>
              {archive.lists.map(l => (
                <ListRow key={`${l.board}#${l.id}`} list={l} />
              ))}
            </Section>
            <Section title="Cards" count={archive.cards.length}>
              {archive.cards.map(c => (
                <CardRow key={c.id} card={c} />
              ))}
            </Section>
          </>
        )}
      </div>
    </section>
  )
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="archive-section" data-kind={title.toLowerCase()}>
      <h3>
        {title} <span className="tree-count">{count}</span>
      </h3>
      {count ? children : <p className="muted archive-empty">Nothing archived.</p>}
    </section>
  )
}

function BoardRow({ board }: { board: ArchivedBoard }) {
  const inside = [
    board.children.length ? plural(board.children.length, 'child board') : '',
    board.archivedLists ? plural(board.archivedLists, 'archived list') : '',
    board.archivedCards ? plural(board.archivedCards, 'archived card') : '',
  ].filter(Boolean)
  const meta = [
    board.key,
    board.above.length ? `in ${placeText(board.above)}` : '',
    plural(board.lists, 'list'),
    plural(board.cards, 'card'),
    inside.length ? `with ${inside.join(', ')}` : '',
  ].filter(Boolean)
  return (
    <div className="archive-row" data-board={board.path}>
      <Icon name="board" className="archive-icon" />
      <div className="archive-what">
        <span className="archive-title">{board.title}</span>
        <span className="archive-meta">{meta.join(' · ')}</span>
        {board.children.length > 0 && (
          <span className="archive-meta archive-children">
            Child boards, back with it:{' '}
            {board.children.map((c, i) => (
              <span key={c.path}>
                {i > 0 && ', '}
                <button className="link" title={`Open ${c.title} (${c.key}) read-only`} onClick={() => void actions.openBoard(c.path, 'table')}>
                  {c.title}
                </button>
              </span>
            ))}
          </span>
        )}
      </div>
      <button onClick={() => void actions.openBoard(board.path, 'table')}>Open read-only</button>
      <button onClick={() => void actions.archiveBoard(board.path, false)}>
        Restore
      </button>
    </div>
  )
}

function ListRow({ list }: { list: ArchivedList }) {
  const meta = [
    `On ${placeText(list.where)}`,
    plural(list.cards, 'card'),
    list.archivedCards ? `${plural(list.archivedCards, 'archived card')}, which stay archived` : '',
  ].filter(Boolean)
  return (
    <div className="archive-row" data-list={`${list.board}#${list.id}`}>
      <Icon name="archive" className="archive-icon" />
      <div className="archive-what">
        <span className="archive-title">{list.title}</span>
        <span className="archive-meta">{meta.join(' · ')}</span>
      </div>
      <button onClick={() => void actions.restoreList(list.board, list.id)}>
        Restore
      </button>
    </div>
  )
}

function CardRow({ card }: { card: ArchivedCard }) {
  const list = card.list === null ? 'Map only' : (card.listTitle ?? `a list that is gone (${card.list})`)
  return (
    <div className="archive-row" data-card={card.id}>
      <span className="archive-id">{card.id}</span>
      <div className="archive-what">
        <span className="archive-title">{card.title}</span>
        <span className="archive-meta">
          Was in {placeText(card.where)} › {list}
        </span>
      </div>
      <button onClick={() => void actions.restoreCard(card.board, card.id)}>
        Restore
      </button>
    </div>
  )
}
