// The card modal: one card's details over its board, opened from any view, a session's card,
// or `show_card`. The header holds what is done to the card (copy its id, Tackle and Discuss with
// their agent-first menus, the card above or below in its list, its menu); the left column what
// it says (description, related cards, its sessions and commits); the right one its properties,
// quiet until hovered, so the card reads as text first. A narrow window stacks the two columns.
//
// Fields save when they lose the focus, as they always did. So Escape, or a click on the
// backdrop, while one is focused only leaves the field (which saves it); the next one closes.

import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Card, CodeCommit, LoadedBoard, SessionRef } from '@shared/types'
import { dueDay, pickDue } from '@shared/due'
import { cardGallery, imageUrl, insertAt } from '@shared/images'
import { imageFiles, saveImage, saveImages } from '../images'
import { discussCards, discussMode, resumeSession, sessionFailed, tackleCards } from '../tackle'
import { normalizeKey, ticketLink } from '@shared/project'
import { isDivider, listSort, orderList } from '@shared/cardfile'
import { agentOf, chosenAgent } from '@shared/agents'
import { findCycle } from '@shared/tackleorder'
import { applyFormat, continueList, editOf, FORMATS, formatForKey, indentItems, type TextState } from '@shared/mdformat'
import { actions, api, commitsFor, listColor, localTime, projectIdOf, useStore } from '../state'
import { cardCopyItems, cardMenu, cardTackleItems, discussItems } from '../menus'
import { type MenuItem, openContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { LabelEditor } from './Labels'
import { Lightbox } from './Lightbox'

type IndexEntry = { id: string; title: string; boardPath: string; boardTitle: string; archived?: boolean }

/** A field that keeps the keyboard: Escape and the backdrop leave it before they close the card. */
const TEXT_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** The text field of the card modal that has the focus, if one has. */
export function modalField(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null
  return el?.closest('.card-modal') && el.matches(TEXT_FIELD) ? el : null
}

export function CardDetail() {
  const open = useStore(s => s.openCard)
  const activeTab = useStore(s => s.activeTab)
  const board = useStore(s => (s.openCard ? s.boards[s.openCard.boardPath] : undefined))
  const card = board?.cards.find(c => c.id === open?.id)
  // The modal belongs to the board in front, or a child board in its flow; switching tabs hides it.
  const inFront = !!open && !!activeTab && (open.boardPath === activeTab || open.boardPath.startsWith(`${activeTab}/`))
  const shown = inFront && !!board && !!card
  if (!shown || !board || !card) return null
  return <CardModal key={`${board.path}:${card.id}`} board={board} card={card} />
}

/** Opens a menu under a button, as a right-click would at that spot. */
function menuUnder(e: React.MouseEvent<HTMLElement>, items: MenuItem[]) {
  const box = e.currentTarget.getBoundingClientRect()
  openContextMenu({ clientX: box.left, clientY: box.bottom + 2, preventDefault: () => {}, stopPropagation: () => e.stopPropagation() }, items)
}

function CardModal({ board, card }: { board: LoadedBoard; card: Card }) {
  const allCommits = useStore(s => s.commits[board.path])
  // The project's agent: Claude desktop only for one that has it.
  const agent = useStore(s => chosenAgent(s.config, projectIdOf(board.path)))
  const discussIn = useStore(s => (agent.desktop ? discussMode(s) : 'local'))
  const commits = useMemo(() => commitsFor(allCommits, card), [allCommits, card.id, card.jira])
  const work = useStore(s => !!s.projects.find(p => p.id === projectIdOf(board.path))?.work)
  const ticket = useStore(s => ticketLink(s.projects.find(p => p.id === projectIdOf(board.path)), card.jira))
  const focusLinks = useStore(s => s.focusLinks)
  const [title, setTitle] = useState(card.title)
  const [body, setBody] = useState(card.body)
  const [jira, setJira] = useState(card.jira ?? '')
  const [due, setDue] = useState(card.due ? dueDay(card.due) : '')
  const [editing, setEditing] = useState(!card.body.trim())
  const [index, setIndex] = useState<IndexEntry[]>([])
  const [picking, setPicking] = useState<'link' | 'after' | null>(null)
  const [tab, setTab] = useState<'sessions' | 'commits'>(card.sessions.length || !commits.length ? 'sessions' : 'commits')
  const bodyInput = useRef<HTMLTextAreaElement>(null)
  // The card's images in the lightbox's order, and the one it shows (none while it is shut).
  const gallery = useMemo(() => cardGallery(card.body, card.cover), [card.body, card.cover])
  const [viewing, setViewing] = useState<number | null>(null)
  // An image is found by its URL: the description's Markdown hands it over percent-encoded.
  const openImage = (src: string) => {
    const url = imageUrl(board.path, src)
    const at = gallery.findIndex(s => imageUrl(board.path, s) === url)
    if (at >= 0) setViewing(at)
  }
  // Read through a ref by the description's images, whose components are kept between renders.
  const openImageRef = useRef(openImage)
  openImageRef.current = openImage
  // Where a click on the backdrop began, and whether a field or a menu had the focus then.
  const press = useRef<{ onBackdrop: boolean; busy: boolean }>({ onBackdrop: false, busy: false })

  // A Claude session edits the file under us: follow it unless a field is being typed in.
  useEffect(() => {
    if (document.activeElement?.getAttribute('data-field') !== 'title') setTitle(card.title)
  }, [card.title])
  useEffect(() => {
    if (document.activeElement?.getAttribute('data-field') !== 'body') setBody(card.body)
  }, [card.body])
  useEffect(() => {
    if (document.activeElement?.getAttribute('data-field') !== 'jira') setJira(card.jira ?? '')
  }, [card.jira])
  useEffect(() => {
    if (document.activeElement?.getAttribute('data-field') !== 'due') setDue(card.due ? dueDay(card.due) : '')
  }, [card.due])
  useEffect(() => {
    void api.boards.index().then(setIndex)
  }, [card.links.length])
  // A session started from here shows in its tab at once.
  const sessionCount = useRef(card.sessions.length)
  useEffect(() => {
    if (card.sessions.length > sessionCount.current) setTab('sessions')
    sessionCount.current = card.sessions.length
  }, [card.sessions.length])
  // The card menu's *Link to a card…* opens the link picker.
  const seenFocus = useRef(focusLinks)
  useEffect(() => {
    if (focusLinks !== seenFocus.current) setPicking('link')
    seenFocus.current = focusLinks
  }, [focusLinks])

  const save = (patch: Partial<Card>) => void actions.updateCard(board.path, card.id, patch)
  const titleOf = (id: string) => index.find(e => e.id === id)
  const live = !isDivider(card) && !card.archived

  /**
   * Saves pasted or dropped images beside the card and puts them into the description: at the
   * cursor while it is being edited, else at its end. The description is saved at once, so the
   * images are never left on disk with nothing naming them.
   */
  const addImages = async (files: File[], at?: { start: number; end: number }) => {
    try {
      const { markdown, scaled } = await saveImages(board.path, card.id, files)
      const input = bodyInput.current
      const text = at && input ? input.value : card.body
      const where = at ?? { start: text.length, end: text.length }
      const next = insertAt(text, where.start, where.end, markdown)
      setBody(next.text)
      save({ body: next.text })
      if (at && input) requestAnimationFrame(() => input.setSelectionRange(next.cursor, next.cursor))
      if (scaled) actions.toast(`Scaled ${scaled === 1 ? 'the image' : `${scaled} images`} down to fit under 1 MB`)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  const dropImages = (e: React.DragEvent, at?: { start: number; end: number }) => {
    const files = imageFiles(e.dataTransfer)
    if (!files.length) return
    e.preventDefault()
    void addImages(files, at)
  }
  const selection = (el: HTMLTextAreaElement) => ({ start: el.selectionStart, end: el.selectionEnd })
  // Kept from one render to the next: a new one would be a new component type each time, and every
  // image of the description would load again.
  const markdownParts = useMemo<Components>(
    () => ({
      img: ({ src, alt }) => (
        <CardImage boardPath={board.path} src={typeof src === 'string' ? src : ''} alt={alt} onOpen={s => openImageRef.current(s)} />
      ),
      a: DescriptionLink,
    }),
    [board.path],
  )

  // Where the card is: its list, and its neighbours there in the order the list shows.
  const list = board.meta.lists.find(l => l.id === card.list)
  const order = list
    ? orderList(board.cards.filter(c => c.list === list.id && !c.archived && !isDivider(c)), listSort(board.meta, list)).map(c => c.id)
    : []
  const at = order.indexOf(card.id)
  const above = at > 0 ? order[at - 1] : undefined
  const below = at >= 0 ? order[at + 1] : undefined
  const isDone = (c: Card) => !!c.complete || (!!board.meta.flow?.done && c.list === board.meta.flow.done)
  const waits = card.after.filter(id => {
    const before = board.cards.find(c => c.id === id)
    return !before || !isDone(before)
  })
  const talks = card.sessions.filter(s => s.purpose === 'discuss').length

  return (
    <div
      className="card-scrim"
      onPointerDown={e => {
        press.current = {
          onBackdrop: e.target === e.currentTarget,
          busy: !!modalField() || !!useStore.getState().contextMenu,
        }
      }}
      onClick={e => {
        // A field being typed in is left (and saved) by the press; the card stays for a second one.
        if (e.target === e.currentTarget && e.detail < 2 && press.current.onBackdrop && !press.current.busy) actions.closeCard()
      }}
    >
      <div className="card-modal" role="dialog" aria-label={`Card ${card.id}`}>
        {card.cover && <CoverBanner url={imageUrl(board.path, card.cover)} onOpen={() => card.cover && openImage(card.cover)} />}
        {viewing !== null && <Lightbox boardPath={board.path} images={gallery} start={viewing} onClose={() => setViewing(null)} />}
        <div className="cm-head">
          {/* The card's id in Corkboard's own UI, copied in work mode too, like the copy menu's
              Identifier: it is not text for the code repo. */}
          <button className="card-id copy-id" title={`Copy ${card.id}`} onClick={() => actions.copy(card.id)}>
            {card.id}
          </button>
          {work && card.jira && (
            <span className="cm-jira" title="Its Jira issue: what sessions name in place of the card id">
              {card.jira}
            </span>
          )}
          <span className="cm-where">
            · {board.meta.title} › {list?.title ?? 'Map only'}
          </span>
          {waits.length > 0 && (
            <span className="cm-waits" title="Cards it waits on that are not done yet">
              · ⧗ waits on {waits.join(', ')}
            </span>
          )}
          {talks > 0 && <span title={`Discussed in ${talks} session${talks === 1 ? '' : 's'}`}>· ✎ discussed</span>}
          <span className="spacer" />
          {live && (
            <span className="cm-acts">
              <span className="split">
                <button
                  className="accent"
                  title={`Tackle with ${agent.name}, in a terminal`}
                  onClick={() => void tackleCards(board.path, [card.id], 'local')}
                >
                  <Icon name="terminal" /> Tackle
                </button>
                <button className="accent" aria-label="Tackle in…" title="Tackle in…: another place or agent" onClick={e => menuUnder(e, cardTackleItems(board, card.id))}>
                  <Icon name="chevron-down" />
                </button>
              </span>
              <span className="split">
                <button
                  title={`Talk the card through ${discussIn === 'desktop' ? 'in Claude desktop' : 'in a terminal'}: questions, scope, details for the card; nothing is implemented unless you ask`}
                  onClick={() => void discussCards(board.path, [card.id], discussIn)}
                >
                  Discuss
                </button>
                <button aria-label="Discuss in…" title="Discuss in…: another place or agent" onClick={e => menuUnder(e, discussItems(board, [card.id]))}>
                  <Icon name="chevron-down" />
                </button>
              </span>
            </span>
          )}
          <span className="cm-vsep" />
          <button
            className="icon-button"
            aria-label="The card above"
            title={above ? `The card above in ${list?.title}: ${above}` : 'The card above in its list'}
            disabled={!above}
            onClick={() => above && actions.openCard(board.path, above)}
          >
            <Icon name="chevron-up" />
          </button>
          <button
            className="icon-button"
            aria-label="The card below"
            title={below ? `The card below in ${list?.title}: ${below}` : 'The card below in its list'}
            disabled={!below}
            onClick={() => below && actions.openCard(board.path, below)}
          >
            <Icon name="chevron-down" />
          </button>
          <button className="icon-button" aria-label="Card menu" title="Card menu" onClick={e => menuUnder(e, cardMenu(board, card))}>
            <Icon name="more" />
          </button>
          <button className="icon-button" aria-label="Close" title="Close (Esc)" onClick={() => actions.closeCard()}>
            <Icon name="close" />
          </button>
        </div>

        <textarea
          className="title-input cm-title"
          data-field="title"
          aria-label="Title"
          rows={1}
          value={title}
          onChange={e => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== card.title && save({ title: title.trim() })}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              ;(e.target as HTMLTextAreaElement).blur()
            }
          }}
        />

        <div className="cm-body">
          <div className="cm-main">
            <section className="cm-sec">
              <div className="section-head">
                <h3>Description</h3>
                <button className="link" onClick={() => setEditing(e => !e)}>
                  {editing ? 'Preview' : 'Edit'}
                </button>
              </div>
              {editing && (
                <div className="format-bar" role="toolbar" aria-label="Formatting">
                  {FORMATS.map(f => (
                    <button
                      key={f.format}
                      className={`format-${f.format}`}
                      aria-label={f.name}
                      title={`${f.name} (${MOD}+${f.keys})`}
                      // Keeps the focus, and the selection, in the box.
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => bodyInput.current && typeEdit(bodyInput.current, applyFormat(textState(bodyInput.current), f.format))}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}
              {editing ? (
                <textarea
                  ref={bodyInput}
                  className="body-input"
                  data-field="body"
                  value={body}
                  placeholder="Markdown; paste or drop an image to add it"
                  rows={Math.min(24, Math.max(6, body.split('\n').length + 1))}
                  onChange={e => setBody(e.target.value)}
                  onBlur={() => body !== card.body && save({ body })}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing) return
                    const el = e.currentTarget
                    const mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
                    const format = formatForKey({ code: e.code, mod, shift: e.shiftKey, alt: e.altKey })
                    let next: TextState | null = null
                    if (format) next = applyFormat(textState(el), format)
                    else if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) next = continueList(textState(el))
                    else if (e.key === 'Tab' && !mod && !e.altKey) next = indentItems(textState(el), e.shiftKey)
                    if (!next) return
                    e.preventDefault()
                    typeEdit(el, next)
                  }}
                  onPaste={e => {
                    const files = imageFiles(e.clipboardData)
                    if (!files.length) return
                    e.preventDefault()
                    void addImages(files, selection(e.currentTarget))
                  }}
                  onDragOver={e => e.dataTransfer.types.includes('Files') && e.preventDefault()}
                  onDrop={e => dropImages(e, selection(e.currentTarget))}
                />
              ) : (
                <div
                  className="markdown"
                  title="Click to edit"
                  // A click edits, unless it follows a link or ends a selection of text to copy.
                  onClick={e => {
                    if ((e.target as HTMLElement).closest('a') || getSelection()?.toString()) return
                    setEditing(true)
                    requestAnimationFrame(() => bodyInput.current?.focus())
                  }}
                  onDragOver={e => e.dataTransfer.types.includes('Files') && e.preventDefault()}
                  onDrop={e => dropImages(e)}
                >
                  {card.body.trim() ? (
                    <Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>
                      {card.body}
                    </Markdown>
                  ) : (
                    <p className="muted">Add a description…</p>
                  )}
                </div>
              )}
            </section>

            <section className="cm-sec related">
              <div className="section-head">
                <h3>Related</h3>
                <span className="spacer" />
                <button
                  className="link"
                  aria-pressed={picking === 'link'}
                  title="Link a card of any board"
                  onClick={() => setPicking(p => (p === 'link' ? null : 'link'))}
                >
                  + Link
                </button>
                <button
                  className="link"
                  aria-pressed={picking === 'after'}
                  title="A card of this board to do before this one: a session for this card waits on it"
                  onClick={() => setPicking(p => (p === 'after' ? null : 'after'))}
                >
                  + Do after
                </button>
              </div>
              {picking === 'link' && (
                <LinkPicker
                  key="link"
                  index={index.filter(e => e.id !== card.id && !e.archived && !card.links.includes(e.id))}
                  onPick={id => save({ links: [...card.links, id] })}
                  onDone={() => setPicking(null)}
                />
              )}
              {picking === 'after' && (
                <LinkPicker
                  key="after"
                  placeholder="A card of this board to do before it: id or title"
                  index={board.cards
                    // Never one already there, nor one that waits on this card: that order would loop.
                    .filter(c => c.id !== card.id && !c.archived && !isDivider(c) && !card.after.includes(c.id))
                    .filter(c => !findCycle(board.cards.map(x => (x.id === card.id ? { id: x.id, after: [...card.after, c.id] } : x))))
                    .map(c => ({ id: c.id, title: c.title, boardPath: board.path, boardTitle: board.meta.title }))}
                  onPick={id => save({ after: [...card.after, id] })}
                  onDone={() => setPicking(null)}
                />
              )}
              {card.after.length + card.links.length > 0 ? (
                <ul className="rels">
                  {card.after.map(id => {
                    const before = board.cards.find(c => c.id === id)
                    const done = !!before && isDone(before)
                    return (
                      <li key={`after:${id}`} className={`rel after${done ? ' done' : ''}`}>
                        <span className="rel-kind">waits on</span>
                        <button className="link mono" disabled={!before} onClick={() => before && actions.openCard(board.path, id)}>
                          {id}
                        </button>
                        <span className="rel-title">{before?.title ?? 'not on this board'}</span>
                        <span className={`rel-meta${done ? ' ok' : ''}`}>{done ? '✓ done' : '⧗ not done'}</span>
                        <button
                          className="icon-button small"
                          aria-label={`Not after ${id}`}
                          title={`Stop waiting on ${id}`}
                          onClick={() => save({ after: card.after.filter(a => a !== id) })}
                        >
                          ×
                        </button>
                      </li>
                    )
                  })}
                  {card.links.map(id => {
                    const entry = titleOf(id)
                    return (
                      <li key={`link:${id}`} className="rel link">
                        <span className="rel-kind">linked</span>
                        <button className="link mono" disabled={!entry} onClick={() => void openLinked(id, entry)}>
                          {id}
                        </button>
                        <span className="rel-title">{entry?.title ?? 'not found'}</span>
                        <span className="rel-meta">
                          {entry?.archived ? 'archived' : entry && entry.boardPath !== board.path ? entry.boardTitle : ''}
                        </span>
                        <button
                          className="icon-button small"
                          aria-label={`Unlink ${id}`}
                          title={`Unlink ${id}`}
                          onClick={() => save({ links: card.links.filter(l => l !== id) })}
                        >
                          ×
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="muted small">No linked card, and it waits on none.</p>
              )}
            </section>

            <section className="cm-sec activity">
              <div className="cm-tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'sessions'} className={tab === 'sessions' ? 'on' : ''} onClick={() => setTab('sessions')}>
                  Sessions <span className="n">{card.sessions.length}</span>
                </button>
                <button role="tab" aria-selected={tab === 'commits'} className={tab === 'commits' ? 'on' : ''} onClick={() => setTab('commits')}>
                  Commits <span className="n">{commits.length}</span>
                </button>
                <span className="spacer" />
                {tab === 'sessions' && card.sessions.length > 1 && (
                  <button
                    className="link small"
                    title="Take every session off this card; the conversations themselves stay with their agent"
                    onClick={() => save({ sessions: [] })}
                  >
                    Forget all
                  </button>
                )}
              </div>
              {tab === 'sessions' ? (
                card.sessions.length ? (
                  <ul className="sessions">
                    {card.sessions
                      .map((s, index) => ({ s, index }))
                      .reverse()
                      .map(({ s, index }) => (
                        <SessionRow
                          key={`${s.started}-${index}`}
                          boardPath={board.path}
                          session={s}
                          onForget={() => save({ sessions: card.sessions.filter((_, i) => i !== index) })}
                        />
                      ))}
                  </ul>
                ) : (
                  <p className="muted small">No session yet. Tackle or Discuss starts one.</p>
                )
              ) : commits.length ? (
                <ul className="commits">
                  {commits.map(c => (
                    <CommitRow key={`${c.repo ?? ''}:${c.sha}`} boardPath={board.path} commit={c} />
                  ))}
                </ul>
              ) : (
                <p className="muted small">
                  {work ? (
                    card.jira ? (
                      <>None yet. Commits in the code repo whose message names <code>{card.jira}</code> show up here.</>
                    ) : (
                      <>None yet. Give the card its Jira key: commits in the code repo whose message names it show up here.</>
                    )
                  ) : (
                    <>None yet. Commits whose message has a <code>Card: {card.id}</code> line show up here.</>
                  )}
                </p>
              )}
            </section>
          </div>

          <aside className="cm-side">
            <div className="props">
              <div className="field-row">
                <label htmlFor="card-list">List</label>
                <select
                  id="card-list"
                  className="quiet list-select"
                  value={card.list ?? ''}
                  style={{ borderLeftColor: listColor(board, card.list) }}
                  onChange={e => save({ list: e.target.value || null })}
                >
                  <option value="">Map only (idea)</option>
                  {board.meta.lists.map(l => (
                    <option key={l.id} value={l.id}>
                      {l.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="card-complete">Status</label>
                <label className="check quiet-check">
                  <input
                    id="card-complete"
                    type="checkbox"
                    checked={!!card.complete}
                    onChange={e => save({ complete: e.target.checked || undefined })}
                  />
                  Complete
                </label>
              </div>
              <div className="field-row">
                <label htmlFor="card-due">Due</label>
                <span className="due-field">
                  <input
                    id="card-due"
                    type="date"
                    className={`quiet due-input${due ? '' : ' unset'}`}
                    data-field="due"
                    value={due}
                    title="The date the card is due: its face shows it, in the danger colour once it is past and the card is not done"
                    onChange={e => {
                      const value = e.target.value
                      setDue(value)
                      // A date typed part by part passes through years like 0002 and through no value at
                      // all while a part is empty: save a whole date, or an input emptied on purpose.
                      if (value === '') {
                        if (!e.target.validity.badInput && card.due) save({ due: undefined })
                      } else if (Number(value.slice(0, 4)) >= 1000 && pickDue(card.due, value) !== card.due) {
                        save({ due: pickDue(card.due, value) })
                      }
                    }}
                    onBlur={e => {
                      if (e.target.validity.badInput || (due && Number(due.slice(0, 4)) < 1000)) setDue(card.due ? dueDay(card.due) : '')
                    }}
                  />
                  {card.due && (
                    <button className="icon-button small" aria-label="Clear the due date" onClick={() => save({ due: undefined })}>
                      ×
                    </button>
                  )}
                </span>
              </div>
              {(work || card.jira) && (
                <div className="field-row">
                  <label htmlFor="card-jira">Jira</label>
                  <span className="jira-field">
                    <input
                      id="card-jira"
                      className="quiet jira-input"
                      data-field="jira"
                      value={jira}
                      placeholder="ABC-123"
                      spellCheck={false}
                      title={
                        work
                          ? 'The Jira issue this card is tracked as: what sessions name in commits, branches and PRs in place of the card id'
                          : 'The Jira issue this card is tracked as'
                      }
                      onChange={e => setJira(e.target.value)}
                      onBlur={() => {
                        const key = normalizeKey(jira)
                        if (key !== card.jira) save({ jira: key })
                      }}
                      onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                    />
                    {ticket && (
                      <button className="link small" title={ticket} onClick={() => api.shell.openExternal(ticket)}>
                        Open
                      </button>
                    )}
                  </span>
                </div>
              )}
              <LabelEditor board={board} card={card} save={save} />
              {(board.repos?.length ?? 0) > 1 && <CardRepos board={board} card={card} save={save} />}
              <CoverPicker board={board} card={card} images={gallery} onPick={cover => save({ cover })} onOpen={openImage} />
            </div>

            <div className="cm-foot">
              <button className="link" title="Copy its id, title, link or a prompt" onClick={e => menuUnder(e, cardCopyItems(board, card))}>
                Copy ▾
              </button>
              <button className="link" onClick={async () => api.shell.openPath(await api.cards.filePath(board.path, card.id))}>
                Open file
              </button>
              {card.trello && (
                <button className="link" onClick={() => api.shell.openExternal(card.trello!)}>
                  Trello
                </button>
              )}
              <span className="spacer" />
              <button className="link danger" onClick={() => save({ archived: card.archived ? undefined : true })}>
                {card.archived ? 'Unarchive' : 'Archive'}
              </button>
            </div>
            <p className="muted tiny">
              Created {localTime(card.created, false)}
              {card.updated ? ` · updated ${localTime(card.updated)}` : ''}
            </p>
          </aside>
        </div>
      </div>
    </div>
  )
}

/**
 * The card's cover across the top of the modal, cropped to a strip; a click shows it whole in the
 * lightbox. Nothing while its image isn't on this machine.
 */
function CoverBanner({ url, onOpen }: { url?: string; onOpen: () => void }) {
  const [missing, setMissing] = useState(false)
  useEffect(() => setMissing(false), [url])
  if (!url || missing) return null
  return (
    <button className="cm-cover" aria-label="Open the cover" title="Open the cover" onClick={onOpen}>
      <img src={url} alt="" onError={() => setMissing(true)} />
    </button>
  )
}

const MAC = navigator.userAgent.includes('Macintosh')
const MOD = MAC ? 'Cmd' : 'Ctrl'

const textState = (el: HTMLTextAreaElement): TextState => ({ text: el.value, start: el.selectionStart, end: el.selectionEnd })

/**
 * Puts a formatting change into the description box as if it were typed: one replacement through
 * the browser's own editing, so it is a single step of the box's undo, and React hears it as input.
 */
function typeEdit(el: HTMLTextAreaElement, next: TextState) {
  const edit = editOf(el.value, next)
  el.focus()
  if (edit.from !== edit.to || edit.insert) {
    el.setSelectionRange(edit.from, edit.to)
    const typed = edit.insert ? document.execCommand('insertText', false, edit.insert) : document.execCommand('delete')
    // Without editing commands, the text still changes; only the undo step is lost.
    if (!typed) {
      el.setRangeText(edit.insert, edit.from, edit.to)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  el.setSelectionRange(edit.start, edit.end)
}

/**
 * An image of the description. One in the board repo comes through the app's protocol, and a click
 * opens it in the lightbox (not the editor); one not there (not pulled yet, or gone) shows its path
 * in a placeholder until it is.
 */
function CardImage({ boardPath, src, alt, onOpen }: { boardPath: string; src: string; alt?: string; onOpen: (src: string) => void }) {
  const url = imageUrl(boardPath, src)
  const [missing, setMissing] = useState(false)
  useEffect(() => setMissing(false), [url])
  if (!url) return src ? <img src={src} alt={alt ?? ''} /> : null
  if (missing) {
    return (
      <span className="image-missing" title="The image is not in the board repo on this machine (yet)">
        Image not here yet: <code>{src}</code>
      </span>
    )
  }
  const open = (e: React.SyntheticEvent) => {
    e.preventDefault()
    e.stopPropagation()
    onOpen(src)
  }
  return (
    <img
      className="zoomable"
      src={url}
      alt={alt ?? ''}
      title="Open the image"
      role="button"
      tabIndex={0}
      onError={() => setMissing(true)}
      onClick={open}
      onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && open(e)}
    />
  )
}

/**
 * A link of the description. A web page opens in the browser, never in the app's window; anything
 * else (a relative path, `file:`, `javascript:`) goes nowhere.
 */
function DescriptionLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  const web = !!href && /^https?:\/\//.test(href)
  return (
    <a
      href={href}
      title={href}
      onClick={e => {
        e.preventDefault()
        if (web) api.shell.openExternal(href!)
      }}
    >
      {children}
    </a>
  )
}

/**
 * The card's cover, picked from its description's images (and the cover itself, when the
 * description no longer names it); nothing to pick from, no section.
 */
function CoverPicker({
  board,
  card,
  images,
  onPick,
  onOpen,
}: {
  board: LoadedBoard
  card: Card
  images: string[]
  onPick: (cover: string | undefined) => void
  onOpen: (src: string) => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  // An image chosen here is saved beside the card like a pasted one, and becomes the cover without
  // going into the description: a card can wear a picture its text doesn't need.
  const addCover = async (file: File) => {
    try {
      const { src, scaled } = await saveImage(board.path, card.id, file)
      onPick(src)
      if (scaled) actions.toast('Scaled the image down to fit under 1 MB')
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  return (
    <div className="field-row cover-row">
      <label>Cover</label>
      <div className="covers">
        <button
          className={`cover-choice${card.cover ? '' : ' picked'}`}
          aria-pressed={!card.cover}
          title="No cover on the card's face"
          onClick={() => card.cover && onPick(undefined)}
        >
          None
        </button>
        {/* A click picks; the magnifier in the corner shows the picture whole first. */}
        {images.map(src => (
          <span key={src} className="cover-item">
            <button
              className={`cover-choice${card.cover === src ? ' picked' : ''}`}
              aria-label={`Cover ${src}`}
              aria-pressed={card.cover === src}
              title={src}
              onClick={() => card.cover !== src && onPick(src)}
            >
              <CoverThumb url={imageUrl(board.path, src)} />
            </button>
            <button className="cover-zoom" aria-label={`Open ${src}`} title="Open the image" onClick={() => onOpen(src)}>
              <Icon name="search" />
            </button>
          </span>
        ))}
        <button className="cover-choice cover-add" aria-label="Add an image…" title="Choose an image file as the cover" onClick={() => fileInput.current?.click()}>
          Add…
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          aria-label="Cover image file"
          hidden
          onChange={e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void addCover(file)
          }}
        />
      </div>
    </div>
  )
}

/** A cover to pick, or what stands for one not on this machine (yet). */
function CoverThumb({ url }: { url?: string }) {
  const [missing, setMissing] = useState(false)
  useEffect(() => setMissing(false), [url])
  return url && !missing ? <img src={url} alt="" onError={() => setMissing(true)} /> : <>not here</>
}

async function openLinked(id: string, entry?: IndexEntry) {
  if (!entry) return
  await actions.showCard(entry.boardPath, id)
}

/** A card to pick by id or title, opened by *+ Link* or *+ Do after*; Escape puts it away. */
function LinkPicker({
  index,
  onPick,
  onDone,
  placeholder = 'Link a card on any board: id or title',
}: {
  index: IndexEntry[]
  onPick: (id: string) => void
  onDone: () => void
  placeholder?: string
}) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.scrollIntoView({ block: 'nearest' })
    input.current?.focus()
  }, [])
  const q = query.trim().toLowerCase()
  const hits = q
    ? index.filter(e => e.id.toLowerCase().includes(q) || e.title.toLowerCase().includes(q)).slice(0, 8)
    : []
  return (
    <div className="link-picker">
      <input
        ref={input}
        type="search"
        placeholder={placeholder}
        value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && hits[0]) {
            onPick(hits[0].id)
            setQuery('')
          } else if (e.key === 'Escape') {
            // Puts the picker away, not the card.
            e.stopPropagation()
            onDone()
          }
        }}
      />
      {hits.length > 0 && (
        <ul className="picker-list">
          {hits.map(h => (
            <li key={h.id}>
              <button
                onClick={() => {
                  onPick(h.id)
                  setQuery('')
                }}
              >
                <span className="mono">{h.id}</span> {h.title}
                <span className="muted"> · {h.boardTitle}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Which of the board's code repos the card's work touches, for a board with several: a session
 * for it starts in the first of them and gets the others. None picked is all of them.
 */
function CardRepos({ board, card, save }: { board: LoadedBoard; card: Card; save: (patch: Partial<Card>) => void }) {
  const repos = board.repos ?? []
  const picked = (card.repos ?? []).filter(n => repos.some(r => r.name === n))
  const all = !picked.length
  const toggle = (name: string) => {
    const next = all ? [name] : picked.includes(name) ? picked.filter(n => n !== name) : [...picked, name]
    // Every repo picked is the same as none: all of them, including one added to the board later.
    save({ repos: next.length === repos.length ? [] : repos.map(r => r.name).filter(n => next.includes(n)) })
  }
  return (
    <div className="field-row">
      <label>Repos</label>
      <span className="card-repos" role="group" aria-label="Code repos">
        {repos.map(r => {
          const on = all || picked.includes(r.name)
          return (
            <button
              key={r.name}
              type="button"
              className={`chip${on ? ' on' : ''}`}
              aria-pressed={!all && on}
              title={`${r.about ? `${r.about}. ` : ''}${all ? `All the repos: click to keep this card to ${r.name} alone` : on ? `Leave ${r.name} out of this card` : `Add ${r.name} to this card`}${r.path ? '' : ' (not on this machine)'}`}
              onClick={() => toggle(r.name)}
            >
              {r.name}
            </button>
          )
        })}
        {all ? (
          <span className="muted small">all of them</span>
        ) : (
          <button type="button" className="link small" onClick={() => save({ repos: [] })}>
            all
          </button>
        )}
      </span>
    </div>
  )
}

function CommitRow({ boardPath, commit }: { boardPath: string; commit: CodeCommit }) {
  const [files, setFiles] = useState<{ status: string; file: string }[] | null>(null)
  const menu = (e: React.MouseEvent) =>
    openContextMenu(e, [
      { label: 'Copy SHA', hint: commit.short, onSelect: () => actions.copy(commit.sha, `SHA ${commit.short}`) },
      { label: 'Copy short SHA', onSelect: () => actions.copy(commit.short) },
      { label: 'Copy subject', onSelect: () => actions.copy(commit.subject, 'the subject') },
    ])
  return (
    <li onContextMenu={menu}>
      <div className="commit-row">
        <button
          className="commit-line"
          onClick={async () => setFiles(files ? null : await api.git.commitFiles(boardPath, commit.sha, commit.repo))}
        >
          <span className="mono sha">{commit.short}</span>
          {commit.repo && <span className="commit-repo" title={`In the ${commit.repo} repo`}>{commit.repo}</span>}
          <span className="subject">{commit.subject}</span>
          <span className="muted">{localTime(commit.date, false)}</span>
        </button>
        <button
          className="link copy-sha"
          title={`Copy the full SHA (${commit.sha})`}
          onClick={() => actions.copy(commit.sha, `SHA ${commit.short}`)}
        >
          Copy
        </button>
      </div>
      {files && (
        <ul className="files">
          {files.map(f => (
            <li key={f.file} className="mono">
              <span className={`status s-${f.status[0]}`}>{f.status[0]}</span> {f.file}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function SessionRow({
  boardPath,
  session,
  onForget,
}: {
  boardPath: string
  session: SessionRef
  onForget: () => void
}) {
  const desktop = useStore(s => s.desktop)
  // The terminal tab still running it, if one is: *Show* brings that up rather than resuming.
  const running = useStore(s =>
    session.id ? s.terminals.find(t => t.sessionId === session.id && s.exited[t.id] === undefined)?.id : undefined,
  )
  const kind =
    session.kind === 'cloud'
      ? 'Cloud'
      : session.kind === 'desktop'
        ? 'Desktop'
        : session.kind === 'local-worktree'
          ? 'Worktree'
          : 'Terminal'
  const fail = (e: unknown) => void sessionFailed(e)
  const agent = agentOf(session.agent)
  // An agent whose session id is found once it has started has none until then.
  const resumable = !!agent.resume && !!(session.id || session.url)
  const others = (session.cards ?? []).length > 1 ? ` · with ${session.cards!.length - 1} more` : ''
  const detail = [session.name, session.id && `session ${session.id}`, session.cwd].filter(Boolean).join('\n')
  return (
    <li className="session" title={detail || undefined}>
      {session.purpose === 'discuss' && <span className="kind k-discuss">Discuss</span>}
      {session.purpose === 'untangle' && <span className="kind k-discuss">Untangle</span>}
      <span className={`kind k-${session.kind}`}>{kind}</span>
      <span className="kind k-agent">{agent.name}</span>
      <span className="muted">{localTime(session.started)}</span>
      <span className="muted">{others}</span>
      <span className="spacer" />
      {session.url && (
        <button className="link" onClick={() => api.shell.openExternal(session.url!)}>
          Open
        </button>
      )}
      {session.kind === 'desktop' ? (
        session.desktopId || session.id ? (
          <button className="small" title="Open it in the Claude desktop app" onClick={() => void api.tackle.resume(boardPath, session).catch(fail)}>
            Open
          </button>
        ) : (
          <span className="muted small" title="The card links to it once its prompt has been sent in the desktop app">
            waiting
          </span>
        )
      ) : (
        <>
          {desktop && agent.desktop && session.id && session.kind !== 'cloud' && (
            <button className="small" title="Open this session in the Claude desktop app" onClick={() => void api.tackle.openInDesktop(session).catch(fail)}>
              Desktop
            </button>
          )}
          {running ? (
            <button className="small" title="Bring it to the front, where it is still running" onClick={() => actions.showSession(running)}>
              Show
            </button>
          ) : resumable ? (
            <button className="small" title="Resume it in a terminal tab" onClick={() => void resumeSession(boardPath, session)}>
              Resume
            </button>
          ) : (
            (!agent.resume || agent.sessionId === 'found') && (
              <span
                className="muted small"
                title={agent.resume ? `${agent.name} hasn't shown this session's id yet` : `${agent.name} sessions can't be resumed from here`}
              >
                No resume
              </span>
            )
          )}
        </>
      )}
      <button
        className="icon-button small"
        aria-label="Forget this session"
        title={`Take it off this card (the conversation itself stays in ${agent.name})`}
        onClick={onForget}
      >
        ×
      </button>
    </li>
  )
}
