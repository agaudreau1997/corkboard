import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Card, CodeCommit, LoadedBoard, SessionRef } from '@shared/types'
import { dueDay, pickDue } from '@shared/due'
import { cardImages, imageUrl, insertAt } from '@shared/images'
import { imageFiles, saveImage, saveImages } from '../images'
import { discussCards, discussMode, resumeSession, sessionFailed, tackleCards } from '../tackle'
import { normalizeKey, ticketLink } from '@shared/project'
import { isDivider } from '@shared/cardfile'
import { agentOf, chosenAgent } from '@shared/agents'
import { findCycle } from '@shared/tackleorder'
import { applyFormat, continueList, editOf, FORMATS, formatForKey, indentItems, type TextState } from '@shared/mdformat'
import { actions, api, commitsFor, listColor, localTime, projectIdOf, useStore } from '../state'
import { openContextMenu } from './ContextMenu'
import { LabelEditor } from './Labels'

type IndexEntry = { id: string; title: string; boardPath: string; boardTitle: string; archived?: boolean }

export function CardDetail() {
  const open = useStore(s => s.openCard)
  const activeTab = useStore(s => s.activeTab)
  const board = useStore(s => (s.openCard ? s.boards[s.openCard.boardPath] : undefined))
  const card = board?.cards.find(c => c.id === open?.id)
  // The drawer belongs to the board in front; switching tabs hides it.
  if (!open || !board || !card || open.boardPath !== activeTab) return null
  return (
    <>
      <ResizeHandle />
      <Drawer key={`${board.path}:${card.id}`} board={board} card={card} />
    </>
  )
}

/** The drawer's left edge. A sibling of the drawer, so it stays put while the drawer scrolls. */
function ResizeHandle() {
  return (
    <div
      className="drawer-resize"
      onPointerDown={e => {
        e.preventDefault()
        const startX = e.clientX
        const start = useStore.getState().drawerWidth
        // Leave the board in front at least a column's width.
        const max = Math.max(320, e.currentTarget.parentElement!.clientWidth - 280)
        const move = (ev: PointerEvent) =>
          useStore.setState({ drawerWidth: Math.round(Math.min(max, Math.max(320, start - (ev.clientX - startX)))) })
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          document.body.classList.remove('resizing-x')
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        document.body.classList.add('resizing-x')
      }}
      onDoubleClick={() => useStore.setState({ drawerWidth: 440 })}
      title="Drag to resize; double-click for the default width"
    />
  )
}

function Drawer({ board, card }: { board: LoadedBoard; card: Card }) {
  const allCommits = useStore(s => s.commits[board.path])
  // The project's agent: Claude desktop and the cloud only for one that has them.
  const agent = useStore(s => chosenAgent(s.config, projectIdOf(board.path)))
  const severalAgents = useStore(s => s.agents.filter(a => a.installed).length > 1)
  const desktop = useStore(s => s.desktop) && !!agent.desktop
  const discussIn = useStore(s => (agent.desktop ? discussMode(s) : 'local'))
  const width = useStore(s => s.drawerWidth)
  const commits = useMemo(() => commitsFor(allCommits, card), [allCommits, card.id, card.jira])
  const work = useStore(s => !!s.projects.find(p => p.id === projectIdOf(board.path))?.work)
  const ticket = useStore(s => ticketLink(s.projects.find(p => p.id === projectIdOf(board.path)), card.jira))
  const [title, setTitle] = useState(card.title)
  const [body, setBody] = useState(card.body)
  const [jira, setJira] = useState(card.jira ?? '')
  const [due, setDue] = useState(card.due ? dueDay(card.due) : '')
  const [editing, setEditing] = useState(!card.body.trim())
  const [index, setIndex] = useState<IndexEntry[]>([])
  const bodyInput = useRef<HTMLTextAreaElement>(null)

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

  const save = (patch: Partial<Card>) => void actions.updateCard(board.path, card.id, patch)
  const titleOf = (id: string) => index.find(e => e.id === id)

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
      img: ({ src, alt }) => <CardImage boardPath={board.path} src={typeof src === 'string' ? src : ''} alt={alt} />,
      a: DescriptionLink,
    }),
    [board.path],
  )

  return (
    <aside className="drawer" aria-label={`Card ${card.id}`} style={{ width }}>
      <div className="drawer-top">
        <div className="drawer-head">
          {/* The card's id in Corkboard's own UI, copied in work mode too, like the copy menu's
              Identifier: it is not text for the code repo. */}
          <button
            className="card-id big copy-id"
            title={`Copy ${card.id}`}
            onClick={() => actions.copy(card.id)}
          >
            {card.id}
          </button>
          <span className="muted">{board.meta.title}</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={() => actions.closeCard()}>
            ×
          </button>
        </div>

        <textarea
          className="title-input"
          data-field="title"
          rows={2}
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
      </div>

      <div className="drawer-body">
        <div className="field-row">
          <label>List</label>
          <select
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
          <label className="check">
            <input type="checkbox" checked={!!card.complete} onChange={e => save({ complete: e.target.checked || undefined })} />
            Complete
          </label>
          <span className="due-field">
            <label htmlFor="card-due">Due</label>
            <input
              id="card-due"
              type="date"
              className="due-input"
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
            <input
              id="card-jira"
              className="jira-input"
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
              <button className="small" title={ticket} onClick={() => api.shell.openExternal(ticket)}>
                Open
              </button>
            )}
          </div>
        )}

        <LabelEditor board={board} card={card} save={save} />

        {(board.repos?.length ?? 0) > 1 && <CardRepos board={board} card={card} save={save} />}

        <div className="tackle-row">
          {desktop && (
            <button className="accent" title="A new Code session in the Claude desktop app, in the code repo: pick its branch before sending the prompt" onClick={() => void tackleCards(board.path, [card.id], 'desktop')}>
              Claude desktop
            </button>
          )}
          <button
            className={desktop ? '' : 'accent'}
            title={`A ${agent.name} session in the terminal panel`}
            onClick={() => void tackleCards(board.path, [card.id], 'local')}
          >
            Terminal
          </button>
          <button title={`A ${agent.name} session in its own git worktree`} onClick={() => void tackleCards(board.path, [card.id], 'local-worktree')}>
            Worktree
          </button>
          {agent.cloud && (
            <button title="A claude.ai/code session on the pushed branch" onClick={() => void tackleCards(board.path, [card.id], 'cloud')}>
              Cloud
            </button>
          )}
          {severalAgents && (
            <span className="muted small tackle-agent" title="The project's agent; the right-click menu's Tackle offers the others">
              {agent.name}
            </span>
          )}
          <span className="spacer" />
          <button
            className="ghost"
            title={`Talk the card through ${discussIn === 'desktop' ? 'in Claude desktop' : 'in a terminal'}: questions, scope, details for the card; nothing is implemented unless you ask`}
            onClick={() => void discussCards(board.path, [card.id], discussIn)}
          >
            Discuss
          </button>
        </div>

        <section>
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
              onDoubleClick={() => setEditing(true)}
              onDragOver={e => e.dataTransfer.types.includes('Files') && e.preventDefault()}
              onDrop={e => dropImages(e)}
            >
              {card.body.trim() ? (
                <Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>
                  {card.body}
                </Markdown>
              ) : (
                <p className="muted">No description.</p>
              )}
            </div>
          )}
        </section>

        <CoverPicker board={board} card={card} onPick={cover => save({ cover })} />

        <section>
          <h3>Linked cards</h3>
          <div className="links">
            {card.links.map(id => {
              const entry = titleOf(id)
              return (
                <span key={id} className="link-chip">
                  <button className="link" onClick={() => void openLinked(id, entry)}>
                    {id}
                  </button>
                  <span className="link-title">
                    {entry?.title ?? 'not found'}
                    {entry?.archived && <span className="muted"> · archived</span>}
                  </span>
                  <button
                    className="icon-button small"
                    aria-label={`Unlink ${id}`}
                    onClick={() => save({ links: card.links.filter(l => l !== id) })}
                  >
                    ×
                  </button>
                </span>
              )
            })}
          </div>
          <LinkPicker
            index={index.filter(e => e.id !== card.id && !e.archived && !card.links.includes(e.id))}
            onPick={id => save({ links: [...card.links, id] })}
          />
        </section>

        <section className="after-section">
          <h3>Do after</h3>
          <div className="links">
            {card.after.map(id => {
              const before = board.cards.find(c => c.id === id)
              const done = !!before && (before.complete || (!!board.meta.flow?.done && before.list === board.meta.flow.done))
              return (
                <span key={id} className={`link-chip${done ? ' done' : ''}`}>
                  <button className="link" onClick={() => before && actions.openCard(board.path, id)}>
                    {id}
                  </button>
                  <span className="link-title">
                    {before?.title ?? 'not on this board'}
                    {done && <span className="muted"> · done</span>}
                  </span>
                  <button
                    className="icon-button small"
                    aria-label={`Not after ${id}`}
                    onClick={() => save({ after: card.after.filter(a => a !== id) })}
                  >
                    ×
                  </button>
                </span>
              )
            })}
          </div>
          <LinkPicker
            placeholder="A card of this board to do before it: id or title"
            menuFocus={false}
            index={board.cards
              // Never one already there, nor one that waits on this card: that order would loop.
              .filter(c => c.id !== card.id && !c.archived && !isDivider(c) && !card.after.includes(c.id))
              .filter(c => !findCycle(board.cards.map(x => (x.id === card.id ? { id: x.id, after: [...card.after, c.id] } : x))))
              .map(c => ({ id: c.id, title: c.title, boardPath: board.path, boardTitle: board.meta.title }))}
            onPick={id => save({ after: [...card.after, id] })}
          />
        </section>

        <section>
          <h3>Commits</h3>
          {commits.length ? (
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
                  <>None yet. Give the card its Jira key above: commits in the code repo whose message names it show up here.</>
                )
              ) : (
                <>None yet. Commits whose message has a <code>Card: {card.id}</code> line show up here.</>
              )}
            </p>
          )}
        </section>

        {card.sessions.length > 0 && (
          <section>
            <div className="section-head">
              <h3>Claude sessions</h3>
              {card.sessions.length > 1 && (
                <button
                  className="link"
                  title="Take every session off this card; the conversations themselves stay in Claude Code"
                  onClick={() => save({ sessions: [] })}
                >
                  Forget all
                </button>
              )}
            </div>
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
          </section>
        )}

        <div className="drawer-foot">
          <button
            className="ghost"
            onClick={async () => api.shell.openPath(await api.cards.filePath(board.path, card.id))}
          >
            Open file
          </button>
          {card.trello && (
            <button className="ghost" onClick={() => api.shell.openExternal(card.trello!)}>
              Trello
            </button>
          )}
          <span className="spacer" />
          <button className="ghost danger" onClick={() => save({ archived: card.archived ? undefined : true })}>
            {card.archived ? 'Unarchive' : 'Archive'}
          </button>
        </div>
        <p className="muted tiny">
          Created {localTime(card.created, false)}
          {card.updated ? ` · updated ${localTime(card.updated)}` : ''}
        </p>
      </div>
    </aside>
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
 * An image of the description. One in the board repo comes through the app's protocol; one not
 * there (not pulled yet, or gone) shows its path in a placeholder until it is.
 */
function CardImage({ boardPath, src, alt }: { boardPath: string; src: string; alt?: string }) {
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
  return <img src={url} alt={alt ?? ''} onError={() => setMissing(true)} />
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
function CoverPicker({ board, card, onPick }: { board: LoadedBoard; card: Card; onPick: (cover: string | undefined) => void }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const images = cardImages(card.body)
  if (card.cover && !images.includes(card.cover)) images.push(card.cover)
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
    <section>
      <h3>Cover</h3>
      <div className="covers">
        <button
          className={`cover-choice${card.cover ? '' : ' picked'}`}
          aria-pressed={!card.cover}
          title="No cover on the card's face"
          onClick={() => card.cover && onPick(undefined)}
        >
          None
        </button>
        {images.map(src => (
          <button
            key={src}
            className={`cover-choice${card.cover === src ? ' picked' : ''}`}
            aria-label={`Cover ${src}`}
            aria-pressed={card.cover === src}
            title={src}
            onClick={() => card.cover !== src && onPick(src)}
          >
            <CoverThumb url={imageUrl(board.path, src)} />
          </button>
        ))}
        <button className="cover-choice cover-add" title="Choose an image file as the cover" onClick={() => fileInput.current?.click()}>
          Add an image…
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
    </section>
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
  await actions.openBoard(entry.boardPath)
  actions.openCard(entry.boardPath, id)
}

function LinkPicker({
  index,
  onPick,
  placeholder = 'Link a card on any board: id or title',
  menuFocus = true,
}: {
  index: IndexEntry[]
  onPick: (id: string) => void
  placeholder?: string
  /** Whether the card menu's *Link to a card* focuses it: the links' picker, not the order's. */
  menuFocus?: boolean
}) {
  const [query, setQuery] = useState('')
  const focusLinks = useStore(s => s.focusLinks)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusLinks && menuFocus) {
      input.current?.scrollIntoView({ block: 'center' })
      input.current?.focus()
    }
  }, [focusLinks, menuFocus])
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
      {session.agent && <span className="kind k-agent">{agent.name}</span>}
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
          {resumable ? (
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
        title="Take it off this card (the conversation itself stays in Claude Code)"
        onClick={onForget}
      >
        ×
      </button>
    </li>
  )
}
