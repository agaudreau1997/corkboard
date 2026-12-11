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
// The foot of the column is a composer (`Composer`), which types into the session's terminal: a
// message as a bracketed paste and Enter, Esc, Shift+Tab and a leading `/` as keys
// (src/shared/ptyinput.ts). A call waiting for a permission gets the menu's options as buttons, but
// only once the same menu is read off the terminal's screen (src/renderer/src/screens.ts): a key is
// never sent for a menu the view can't see. Nothing goes to a terminal whose agent isn't running
// (its shell would take it), and a message waits while an ask's menu is on screen.

import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { agentOf } from '@shared/agents'
import type { IconName } from '@shared/icons'
import { answerKey, askEvidence, type AskMenu, type AskOption, KEYS, pasteInput, readAskMenu } from '@shared/ptyinput'
import { IMAGE_TYPES, sniffImage } from '@shared/images'
import { modeName, modelLine } from '@shared/sessionsettings'
import { EventLog, type SessionSettings, type ToolEvent, type TranscriptEvent, type TranscriptUpdate } from '@shared/transcript'
import type { PtyInfo, TerminalStatus } from '@shared/types'
import { imageFiles, prepareImage } from '../images'
import { onScreen, screenRows } from '../screens'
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
  /** How the session runs, as the transcript last said. */
  settings?: SessionSettings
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
      const { events, earlier, settings } = log.snapshot()
      setState({ events, earlier: before + earlier, loaded, ended, settings })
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
          if (snapshot.settings) log.apply([snapshot.settings])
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
  const askingCall = asking ? events.find((e): e is ToolEvent => e.id === asking && e.t === 'tool') : undefined
  const ask = useAsk(info.id, askingCall)
  const running = !exited && !transcript.ended && agentRuns(status)
  // The transcript's latest event an error (a turn's end aside): its *Try again* asks the agent to
  // go on, once it is back at its prompt.
  const last = events.findLast(e => e.t !== 'turn')
  const failed = !exited && !transcript.ended && last?.t === 'error' ? last.id : undefined
  const retry = () => {
    const now = useStore.getState().terminalStatus[info.id]
    if (running && (now === 'waiting' || now === 'error') && !readAskMenu(screenRows(info.id) ?? [])) {
      api.pty.write(info.id, pasteInput(RETRY))
    } else onTerminal()
  }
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
            <Item
              key={itemKey(item)}
              item={item}
              boardKey={info.boardKey}
              open={open}
              onToggle={toggle}
              asking={asking}
              ask={ask}
              failed={failed}
              onRetry={retry}
              onTerminal={onTerminal}
            />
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
      <Composer info={info} status={status} ended={exited || transcript.ended} settings={transcript.settings} onTerminal={onTerminal} />
    </div>
  )
}

/** What *Try again* says after an error: the TUI has no key of its own to retry a turn that died. */
const RETRY = 'continue'

/** The agent runs in the terminal (at its prompt, or busy), rather than the terminal being at its shell. */
function agentRuns(status: TerminalStatus | undefined): boolean {
  return status === 'working' || status === 'waiting' || status === 'permission' || status === 'error'
}

/** The asking call's menu, read off the terminal's screen as it changes, and how to answer it. */
type Ask = { menu?: AskMenu; answer: (option: AskOption) => void }

function useAsk(id: string, call: ToolEvent | undefined): Ask {
  const evidence = call && askEvidence(call)
  const [menu, setMenu] = useState<AskMenu>()
  // The call answered from here: its buttons go at once, before the screen and the status catch up.
  const [answered, setAnswered] = useState<string>()
  useEffect(() => {
    setMenu(undefined)
    if (!call) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      timer = undefined
      const rows = screenRows(id)
      const next = rows && readAskMenu(rows, evidence)
      setMenu(now => (JSON.stringify(now) === JSON.stringify(next) ? now : next))
    }
    read()
    const off = onScreen(id, () => {
      if (!timer) timer = setTimeout(read, 60)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [id, call?.id, evidence])
  const answer = (option: AskOption) => {
    // Read again now: the key goes only while the ask is open and the screen shows that option.
    if (!call || useStore.getState().terminalStatus[id] !== 'permission') return
    const key = answerKey(readAskMenu(screenRows(id) ?? [], evidence), option)
    if (!key) return
    api.pty.write(id, key)
    setAnswered(call.id)
  }
  return { menu: call && answered !== call.id ? menu : undefined, answer }
}

/** What the composer's status line says, after the agent's name. */
const STATUS_TEXT: Record<TerminalStatus, string> = {
  working: 'working',
  waiting: 'waiting for you',
  permission: 'asks for a permission',
  error: 'stopped on an error',
  shell: 'not running',
}

/**
 * The permission mode the session's terminal shows, for an agent whose TUI shows it
 * (`modeOnScreen`): read as the screen changes, and kept while it can't be read (a dialog over the
 * footer, a row half drawn), until the agent stops running.
 */
function useScreenMode(id: string, read: ((rows: string[]) => string | undefined) | undefined, runs: boolean): string | undefined {
  const [mode, setMode] = useState<string>()
  useEffect(() => {
    setMode(undefined)
    if (!read || !runs) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      timer = undefined
      const rows = screenRows(id)
      const now = rows && read(rows)
      if (now) setMode(now)
    }
    look()
    const off = onScreen(id, () => {
      if (!timer) timer = setTimeout(look, 60)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [id, read, runs])
  return mode
}

/** A message typed and not sent yet, per session: kept while another view shows. */
const drafts = new Map<string, string>()

/** An image attached to a message: the file the agent is given, and its thumbnail. */
type Attached = { path: string; url: string }

/** The images attached to a message not sent yet, per session, as `drafts` keeps its text. */
const attachedDrafts = new Map<string, Attached[]>()

/** How long a TUI gets to take a message's images before the Enter that sends it, at most. */
const PASTING_MS = 3000

/**
 * Sends the Enter of a message whose images were just pasted, once the agent has read them: Claude
 * Code says `Pasting…` while it does, and loses an Enter that comes then. Read off the screen, with
 * a moment's wait first and a limit; an Enter lost all the same leaves the message in the TUI's box.
 */
async function enterWhenPasted(id: string): Promise<void> {
  const until = Date.now() + PASTING_MS
  await new Promise(r => setTimeout(r, 250))
  while (Date.now() < until && (screenRows(id) ?? []).slice(-12).some(r => r.includes('Pasting…'))) {
    await new Promise(r => setTimeout(r, 100))
  }
  api.pty.write(id, KEYS.enter)
}

type ComposerProps = {
  info: PtyInfo
  status: TerminalStatus | undefined
  ended: boolean
  settings: SessionSettings | undefined
  onTerminal: () => void
}

/**
 * The foot of the column: a message box that types into the session's terminal, with the agent and
 * how it stands. Off, saying why, once the session ended or while its terminal is at its shell.
 * Images pasted or dropped into it go with the message, for an agent that can be given them.
 */
function Composer({ info, status, ended, settings, onTerminal }: ComposerProps) {
  const agent = agentOf(info.agent)
  const [text, setText] = useState(() => drafts.get(info.id) ?? '')
  const [attached, setAttached] = useState<Attached[]>(() => attachedDrafts.get(info.id) ?? [])
  const [note, setNote] = useState<string>()
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (attached.length) attachedDrafts.set(info.id, attached)
    else attachedDrafts.delete(info.id)
  }, [info.id, attached])
  /** Writes pasted or dropped images where the agent can read them, and attaches them. */
  const addImages = async (files: File[]) => {
    if (!agent.imagePaste) {
      setNote(`${agent.name} can't be given images from here: paste them in its Terminal.`)
      return
    }
    setNote(undefined)
    try {
      for (const file of files) {
        const { bytes } = await prepareImage(file)
        const path = await api.attachments.save(bytes)
        const url = `data:${IMAGE_TYPES[sniffImage(bytes) ?? 'png']};base64,${toBase64(bytes)}`
        setAttached(now => (now.some(a => a.path === path) ? now : [...now, { path, url }]))
      }
    } catch (error) {
      setNote((error as Error).message)
    }
  }
  const box = useRef<HTMLTextAreaElement>(null)
  const runs = !ended && agentRuns(status)
  // The screen's mode, which a Shift+Tab reaches at once; else the transcript's, a turn behind.
  const mode = useScreenMode(info.id, agent.modeOnScreen, runs) ?? settings?.mode
  const model = modelLine(settings)
  const edit = (value: string) => {
    setText(value)
    setHeld(false)
    if (value) drafts.set(info.id, value)
    else drafts.delete(info.id)
  }
  const key = (data: string) => runs && api.pty.write(info.id, data)
  const send = () => {
    if (!runs || (!text.trim() && !attached.length)) return
    // An ask's menu takes what is typed as its answer: the message waits until it is answered.
    if (status === 'permission' || readAskMenu(screenRows(info.id) ?? [])) {
      setHeld(true)
      return
    }
    if (attached.length && agent.imagePaste) {
      api.pty.write(info.id, agent.imagePaste(text.trim() ? text : '', attached.map(a => a.path)))
      void enterWhenPasted(info.id)
      setAttached([])
    } else api.pty.write(info.id, pasteInput(text))
    setNote(undefined)
    edit('')
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      key(KEYS.esc)
    } else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault()
      key(KEYS.shiftTab)
    } else if (e.key === '/' && !text && runs) {
      // A slash command is the TUI's own, with its menu: it goes on in the terminal.
      e.preventDefault()
      key('/')
      onTerminal()
    }
  }
  const placeholder = ended
    ? 'The session ended'
    : !runs
      ? `${agent.name} isn't running in this terminal`
      : status === 'permission'
        ? 'Answer the ask above, or in the Terminal'
        : status === 'working'
          ? 'Type to queue a message'
          : status === 'error'
            ? 'Type to try again'
            : `Reply to ${agent.name}`
  return (
    <div className="composer-wrap">
      <form
        className={`composer${runs ? '' : ' off'}`}
        onSubmit={e => {
          e.preventDefault()
          send()
          box.current?.focus()
        }}
        onDragOver={e => runs && e.dataTransfer.types.includes('Files') && e.preventDefault()}
        onDrop={e => {
          const files = imageFiles(e.dataTransfer)
          if (!runs || !files.length) return
          e.preventDefault()
          void addImages(files)
        }}
      >
        {attached.length > 0 && (
          <div className="attached" role="list" aria-label="Images to send">
            {attached.map(a => (
              <span key={a.path} className="thumb" role="listitem" title={a.path}>
                <img src={a.url} alt="" />
                <button type="button" aria-label="Remove the image" title="Remove the image" onClick={() => setAttached(now => now.filter(b => b.path !== a.path))}>
                  <Icon name="close" />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          aria-label={`Message to ${agent.name}`}
          rows={Math.min(8, text.split('\n').length)}
          value={text}
          placeholder={placeholder}
          disabled={!runs}
          onChange={e => edit(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={e => {
            const files = imageFiles(e.clipboardData)
            if (!files.length) return
            e.preventDefault()
            void addImages(files)
          }}
        />
        <div className="row">
          <i className={`term-status ${ended ? 'exited' : runs ? status : 'shell'}`} aria-hidden />
          <span className="who">
            {agent.name} · {ended ? 'ended' : STATUS_TEXT[runs ? status! : 'shell']}
          </span>
          {model && (
            <span className="model" title="The model and its thinking effort, as the session's last reply was made">
              {model}
            </span>
          )}
          <span className="gap" />
          {held ? (
            <span className="why" role="status">
              Answer the ask first: the message waits here.
            </span>
          ) : note && runs ? (
            <span className="why" role="status">
              {note}
            </span>
          ) : ended ? (
            <span className="why">The session ended: nothing more goes to it.</span>
          ) : !runs ? (
            <span className="why">
              What you type would go to its shell:{' '}
              <button type="button" className="link" onClick={onTerminal}>
                open the Terminal
              </button>
            </span>
          ) : (
            <span className="hint">Esc interrupts · / for commands{mode ? '' : ' · Shift+Tab for the mode'}</span>
          )}
          {mode && runs && (
            <button
              type="button"
              className="mode"
              data-mode={mode}
              title="The permission mode: Shift+Tab, or a click, switches to the next"
              onClick={() => {
                key(KEYS.shiftTab)
                box.current?.focus()
              }}
            >
              {modeName(mode)}
            </button>
          )}
          <button type="submit" className="send" aria-label="Send" title="Send (Enter); Shift+Enter for a new line" disabled={!runs || (!text.trim() && !attached.length)}>
            <Icon name="arrow-up" />
          </button>
        </div>
      </form>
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
  ask: Ask
  /** The error whose line offers *Try again*: the latest event. */
  failed: string | undefined
  onRetry: () => void
  onTerminal: () => void
}

function Item({ item, boardKey, open, onToggle, asking, ask, failed, onRetry, onTerminal }: ItemProps) {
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
      return (
        <Tool tool={event} open={open.has(event.id)} onToggle={onToggle} asking={asking === event.id} ask={asking === event.id ? ask : undefined} onTerminal={onTerminal} />
      )
    case 'error':
      return (
        <div className="ev-err" role="alert">
          <i className="term-status error" aria-hidden />
          <span className="tx">{event.text}</span>
          {failed === event.id && (
            <button className="small" onClick={onRetry} title="Asks the agent to go on, or opens the Terminal when it can't be asked">
              Try again
            </button>
          )}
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

type ToolProps = { tool: ToolEvent; open: boolean; onToggle: (id: string) => void; asking: boolean; ask?: Ask; onTerminal: () => void }

function Tool({ tool, open, onToggle, asking, ask, onTerminal }: ToolProps) {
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
          <div className="h">
            <i className="term-status permission" aria-hidden />
            Waiting for your answer.{' '}
            <button className="link" onClick={onTerminal}>
              Answer in the terminal
            </button>
          </div>
          {ask?.menu && (
            <div className="opts" role="group" aria-label={ask.menu.question}>
              {ask.menu.options.map(o => (
                <button key={o.key} className={o.key === '1' ? 'primary' : ''} title={`${o.key}. ${o.label}`} onClick={() => ask.answer(o)}>
                  {o.label}
                </button>
              ))}
            </div>
          )}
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

/** Bytes as base64, for an image's thumbnail (the page shows `data:` images, not `blob:` ones). */
function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
