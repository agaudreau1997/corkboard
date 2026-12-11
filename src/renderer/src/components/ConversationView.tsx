// A session's Conversation view: what its agent said and did, read from the agent's own transcript
// (src/main/transcripts.ts follows the file, src/shared/transcript.ts says what its events are), in
// one centred column. The agent's text is Markdown; its first prompt, and each tool call, are folded
// to a line that opens on a click (a command into its output, an edit into its diff); a run of reads
// is one line. It is read-only: the terminal stays the session's source of truth, and what the
// transcript can't tell (a turn running, a call waiting for an answer) comes from the tab's status.
//
// The transcript is followed while the view shows, and let go of when it hides (another view, or the
// board in front): the main process keeps the last events, so coming back draws them again at once.
// A long session draws its recent part, with *Show earlier* above it. The column follows its end as
// events come, unless it was scrolled up.
//
// The session's cards are in a bar at the top of the column, and each move of one of them is a line
// among the conversation's, by time (ConversationCards.tsx): those come from the board, not the
// transcript, and are kept from the session's start, so a view opened late shows them all.
//
// Seams for what comes next: the foot of the column (`ConversationFoot`) is where the composer goes,
// with the ask's buttons on the waiting call's line (CORK-205).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  askingTool,
  type CardMove,
  conversationItems,
  type ConversationItem,
  KEPT_EVENTS,
  readsTitle,
  recentItems,
  SHOWN_STEP,
  toolDiffLines,
  toolOpens,
  toolVerb,
  turnRunning,
} from '@shared/conversation'
import type { IconName } from '@shared/icons'
import { EventLog, type ToolEvent, type TranscriptEvent, type TranscriptUpdate } from '@shared/transcript'
import type { PtyInfo } from '@shared/types'
import { api, useStore } from '../state'
import { MoveLine, SessionCardsBar } from './ConversationCards'
import { DiffLines } from './DiffLines'
import { Icon } from './Icon'

/** What the view knows of the transcript: its events, how many came before them, and its end. */
type Transcript = {
  events: TranscriptEvent[]
  earlier: number
  /** The first events have come (an empty transcript included). */
  loaded: boolean
  /** The session's tab ended: nothing more comes. */
  ended: boolean
}

/** Follows a session's transcript while the view is mounted. */
function useTranscript(info: PtyInfo, exited: boolean): Transcript {
  const [state, setState] = useState<Transcript>({ events: [], earlier: 0, loaded: false, ended: false })
  const exitedNow = useRef(exited)
  exitedNow.current = exited
  useEffect(() => {
    const sessionId = info.sessionId
    if (!sessionId) return
    const log = new EventLog(KEPT_EVENTS)
    let before = 0
    let live = true
    let ended = false
    // Updates heard before the first events came: applied on top of them (upserts, so twice is once).
    let early: TranscriptUpdate[] | null = []
    const show = (loaded: boolean) => {
      const { events, earlier } = log.snapshot()
      setState({ events, earlier: before + earlier, loaded, ended })
    }
    const off = api.on.transcript(update => {
      if (!live || update.sessionId !== sessionId) return
      if (early) {
        early.push(update)
        return
      }
      if (update.reset) {
        log.reset()
        before = update.earlier ?? 0
      }
      log.apply(update.events)
      if (update.ended) ended = true
      show(true)
    })
    api.transcript
      .watch(sessionId, info.agent)
      .then(snapshot => {
        if (!live) return
        if (snapshot) {
          log.apply(snapshot.events)
          before = snapshot.earlier
        }
        for (const update of early ?? []) {
          if (update.reset) {
            log.reset()
            before = update.earlier ?? 0
          }
          log.apply(update.events)
          if (update.ended) ended = true
        }
        early = null
        // A session that had already ended is read once: nothing more will come.
        if (exitedNow.current) ended = true
        show(true)
      })
      .catch(() => {
        early = null
        if (live) show(true)
      })
    return () => {
      live = false
      off()
      void api.transcript.unwatch(sessionId).catch(() => {})
    }
  }, [info.id, info.sessionId, info.agent])
  return { ...state, ended: state.ended || (exited && state.loaded) }
}

export function ConversationView({ info, onTerminal }: { info: PtyInfo; onTerminal: () => void }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exited = useStore(s => s.exited[info.id] !== undefined)
  const transcript = useTranscript(info, exited)
  const { events } = transcript
  const moves = useStore(s => s.cardMoves[info.id]) ?? NO_MOVES
  const items = useMemo(() => conversationItems(events, moves), [events, moves])
  const [shown, setShown] = useState(SHOWN_STEP)
  const recent = recentItems(items, shown)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) =>
    setOpen(o => {
      const next = new Set(o)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const asking = exited ? undefined : askingTool(events, status)
  // The last event there was when the status turned to working (or when the transcript was first
  // read, for a turn already running then): a turn's end after it ends the line.
  const lastId = events.at(-1)?.id
  const since = useRef<{ working: boolean; id?: string } | null>(null)
  if (transcript.loaded && (!since.current || (status === 'working') !== since.current.working)) {
    since.current = { working: status === 'working', id: lastId }
  }
  const working = !exited && !transcript.ended && !!since.current && turnRunning(events, status, since.current.id)

  // Follows the end, unless the column was scrolled up; *Show earlier* keeps what was in view.
  const scroller = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const keep = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (keep.current !== null) {
      el.scrollTop = el.scrollHeight - keep.current
      keep.current = null
    } else if (atEnd.current) el.scrollTop = el.scrollHeight
  })
  const onScroll = () => {
    const el = scroller.current!
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }
  const showEarlier = () => {
    const el = scroller.current
    if (el) keep.current = el.scrollHeight - el.scrollTop
    setShown(n => n + SHOWN_STEP)
  }

  return (
    <div className="conversation">
      <div className="conv-scroll" ref={scroller} onScroll={onScroll}>
        <div className="conv-col" role="log" aria-label="Conversation" aria-busy={working}>
          <SessionCardsBar info={info} />
          {recent.hidden > 0 && (
            <button className="conv-earlier" onClick={showEarlier}>
              Show earlier · {recent.hidden}
            </button>
          )}
          {!recent.hidden && transcript.earlier > 0 && (
            <div className="ev-note">
              {transcript.earlier} earlier event{transcript.earlier === 1 ? '' : 's'} of this long session are not kept
            </div>
          )}
          {transcript.loaded && !items.length && (
            <div className="conv-empty">
              {transcript.ended ? 'The session wrote nothing.' : 'Nothing yet: the conversation shows here once the session starts writing it.'}
            </div>
          )}
          {!transcript.loaded && <div className="conv-empty">Reading the conversation…</div>}
          {recent.items.map(item => (
            <Item key={itemKey(item)} item={item} boardKey={info.boardKey} open={open} onToggle={toggle} asking={asking} onTerminal={onTerminal} />
          ))}
          {working && (
            <div className="ev-work">
              <i className="term-status working" aria-hidden />
              Working…
            </div>
          )}
          {transcript.ended && <div className="ev-note conv-ended">The session ended: this is the whole conversation</div>}
        </div>
      </div>
      {!transcript.ended && <ConversationFoot onTerminal={onTerminal} />}
    </div>
  )
}

/**
 * The foot of the column, where the composer comes (CORK-205): until then, where to answer.
 */
function ConversationFoot({ onTerminal }: { onTerminal: () => void }) {
  return (
    <div className="conv-foot">
      <div className="conv-compose">
        To answer or say something, type in{' '}
        <button className="link" onClick={onTerminal}>
          the Terminal
        </button>
        .
      </div>
    </div>
  )
}

/** No card moves yet: one shared empty list, so the items aren't worked out again for nothing. */
const NO_MOVES: CardMove[] = []

/** An item's key, which stays the same as it changes (a run of reads growing, a call ending). */
function itemKey(item: ConversationItem): string {
  return item.t === 'reads' ? item.id : item.t === 'move' ? item.move.id : item.event.id
}

type ItemProps = {
  item: ConversationItem
  /** The session's board, whose cards the moves name. */
  boardKey: string | undefined
  open: ReadonlySet<string>
  onToggle: (id: string) => void
  asking: string | undefined
  onTerminal: () => void
}

function Item({ item, boardKey, open, onToggle, asking, onTerminal }: ItemProps) {
  if (item.t === 'move') return <MoveLine move={item.move} boardKey={boardKey} />
  if (item.t === 'reads') {
    const isOpen = open.has(item.id)
    return (
      <div className={`ev-tool${isOpen ? ' open' : ''}`}>
        <button aria-expanded={isOpen} onClick={() => onToggle(item.id)}>
          <ToolIcon kind="read" />
          <span className="tt">{readsTitle(item.tools)}</span>
          <Chevron />
        </button>
        {isOpen && (
          <div className="ev-detail">
            {item.tools.map(t => (
              <div key={t.id} className="ln d-out">
                <span className="tx">{t.title}</span>
                {t.meta && <span className="lm">{t.meta}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }
  const event = item.event
  switch (event.t) {
    case 'prompt':
      return <Prompt id={event.id} text={event.text} full={event.full} open={open.has(event.id)} onToggle={onToggle} />
    case 'user':
      return <div className="ev-user">{event.text}</div>
    case 'text':
      return (
        <div className="ev-text">
          <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_PARTS}>
            {event.text}
          </Markdown>
        </div>
      )
    case 'tool':
      return <Tool tool={event} open={open.has(event.id)} onToggle={onToggle} asking={asking === event.id} onTerminal={onTerminal} />
    case 'error':
      return (
        <div className="ev-err" role="alert">
          <i className="term-status error" aria-hidden />
          {event.text}
        </div>
      )
    case 'note':
      return <div className={`ev-note ${event.kind}`}>{event.text}</div>
    default:
      return null
  }
}

function Prompt({ id, text, full, open, onToggle }: { id: string; text: string; full: string; open: boolean; onToggle: (id: string) => void }) {
  return (
    <div className={`ev-prompt${open ? ' open' : ''}`}>
      <button aria-expanded={open} title={open ? 'Fold the prompt' : 'Show the whole prompt'} onClick={() => onToggle(id)}>
        <span className="pt">{text}</span>
        <Chevron />
      </button>
      {open && <pre>{full}</pre>}
    </div>
  )
}

function Tool({ tool, open, onToggle, asking, onTerminal }: { tool: ToolEvent; open: boolean; onToggle: (id: string) => void; asking: boolean; onTerminal: () => void }) {
  const opens = toolOpens(tool)
  const isOpen = open && opens
  const state = tool.pending ? (asking ? ' asking' : ' pending') : tool.ok === false ? ' failed' : ''
  const head = (
    <>
      <ToolIcon kind={tool.kind} />
      <span className="tt" title={tool.title}>
        {toolVerb(tool)}
        {tool.title}
      </span>
      <span className="tm">
        <ToolMeta tool={tool} asking={asking} />
      </span>
      {opens && <Chevron />}
    </>
  )
  return (
    <div className={`ev-tool${isOpen ? ' open' : ''}${state}`} data-tool={tool.kind}>
      {opens ? (
        <button aria-expanded={isOpen} title={isOpen ? 'Fold' : tool.diff ? 'Show the diff' : 'Show the output'} onClick={() => onToggle(tool.id)}>
          {head}
        </button>
      ) : (
        <div className="ev-head">{head}</div>
      )}
      {isOpen && (
        <div className="ev-detail">
          {tool.diff ? (
            <DiffLines lines={toolDiffLines(tool.diff)} numbers="one" />
          ) : (
            tool.detail?.map((l, i) => (
              <div key={i} className="ln d-out">
                {l}
              </div>
            ))
          )}
          {tool.cut ? <div className="ln d-cut">{tool.cut} more lines not shown</div> : null}
        </div>
      )}
      {asking && (
        <div className="ev-asking">
          <i className="term-status permission" aria-hidden />
          Waiting for your answer.{' '}
          <button className="link" onClick={onTerminal}>
            Answer in the terminal
          </button>
        </div>
      )}
    </div>
  )
}

/** The right side of a tool call's line: what it changed, how it ended, or that it still runs. */
function ToolMeta({ tool, asking }: { tool: ToolEvent; asking: boolean }) {
  if (tool.pending) return <>{asking ? 'asks first' : 'running…'}</>
  if (tool.ok === false) return <span className="fail">{tool.meta || 'failed'}</span>
  if (tool.kind === 'edit' && (tool.add !== undefined || tool.del !== undefined)) {
    return (
      <>
        <span className="add">+{tool.add ?? 0}</span> <span className="del">−{tool.del ?? 0}</span>
      </>
    )
  }
  return (
    <>
      <span className="ok">✓</span>
      {tool.meta ? ` ${tool.meta}` : ''}
    </>
  )
}

/** A tool call's icon, by its kind: a file read, a file edited, a command, a board tool, the rest. */
const TOOL_ICONS: Record<ToolEvent['kind'], IconName> = {
  read: 'file',
  edit: 'pencil',
  bash: 'terminal',
  mcp: 'board',
  other: 'play',
}

function ToolIcon({ kind }: { kind: ToolEvent['kind'] }) {
  return <Icon name={TOOL_ICONS[kind]} className="ic" />
}

/** Turned to the right while its line is folded (the stylesheet turns it). */
function Chevron() {
  return <Icon name="chevron-down" className="cv" />
}

/** A link in the agent's text opens in the browser, never in the window. */
const MARKDOWN_PARTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={e => {
        e.preventDefault()
        if (href && /^https?:\/\//.test(href)) api.shell.openExternal(href)
      }}
    >
      {children}
    </a>
  ),
}
