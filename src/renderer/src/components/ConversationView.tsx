// A session's Conversation view: what its agent said and did, read from the agent's own transcript
// (src/main/transcripts.ts follows the file, src/shared/transcript.ts says what its events are), in
// one centred column. The agent's text is Markdown; its first prompt, and each tool call, are folded
// to a line that opens on a click (a command into its output, an edit into its diff); a run of calls
// between two pieces of text is one line, which opens into theirs (src/shared/conversation.ts). It is read-only: the terminal stays the session's source of truth, and what the
// transcript can't tell (a turn running, a call waiting for an answer) comes from the tab's status.
//
// The transcript is followed while the view shows, and let go of when it hides (another view, or the
// board in front): the main process keeps the last events, so coming back draws them again at once.
// A long session draws its recent part, with *Show earlier* above it. The column follows its end as
// events come, unless it was scrolled up.
//
// The session's cards are in a bar at the top of the column, and each move of one of them is a line
// among the conversation's, by time (ConversationCards.tsx): those come from the board, not the
// transcript, and are kept from the session's start, so a view opened late shows them all. The
// subagents the session started are in the right gutter's floater, read from the transcript and kept
// aside from its events (ConversationAgents.tsx); a click on one shows its call here (`reveal`).
//
// The foot of the column is a composer (`Composer`), which types into the session's terminal: a
// message as a bracketed paste and Enter, Esc, Shift+Tab and a leading `/` as keys
// (src/shared/ptyinput.ts). A call waiting for a permission gets the menu's options as buttons, but
// only once the same menu is read off the terminal's screen (src/renderer/src/screens.ts): a key is
// never sent for a menu the view can't see. A question the agent asks with its options (Claude
// Code's AskUserQuestion) is a card of its own, read off the screen as well (the transcript has no
// line of it until it is answered), whose buttons pick, tick or submit as the dialog's keys do;
// once answered, its line says the question and the answer. The prompt Claude Code suggests after a
// turn, faint in its empty box, is read off the screen too and is the composer's placeholder, which
// Tab takes into the box. Nothing goes to a terminal whose agent isn't running
// (its shell would take it), and a message waits while an ask's menu is on screen.

import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  askingTool,
  asksOnScreen,
  callItem,
  type CardMove,
  conversationItems,
  type ConversationItem,
  KEPT_EVENTS,
  pendingQuestion,
  recentItems,
  runKind,
  runTitle,
  SHOWN_STEP,
  toolDiffLines,
  toolOpens,
  toolVerb,
  turnRunning,
} from '@shared/conversation'
import { agentOf } from '@shared/agents'
import type { IconName } from '@shared/icons'
import { IMAGE_TYPES, sniffImage } from '@shared/images'
import {
  answerKey,
  askEvidence,
  type AskMenu,
  type AskOption,
  KEYS,
  nextQuestionKey,
  pasteInput,
  questionKey,
  type QuestionMenu,
  type QuestionOption,
  readAskMenu,
  readQuestionMenu,
  sameAsk,
} from '@shared/ptyinput'
import { modeName, modelLine } from '@shared/sessionsettings'
import { EventLog, type QueuedMessage, type SessionSettings, type Subagent, type ToolEvent, type TranscriptEvent, type TranscriptUpdate } from '@shared/transcript'
import type { PtyInfo, TerminalStatus } from '@shared/types'
import { draftOf, onDraft, setDraft } from '../drafts'
import { imageFiles, prepareImage } from '../images'
import { onScreen, screenFaint, screenRows } from '../screens'
import { api, useStore } from '../state'
import { SubagentsFloater } from './ConversationAgents'
import { MoveLine, SessionCardsBar } from './ConversationCards'
import { DiffLines } from './DiffLines'
import { Icon } from './Icon'
import { Lightbox } from './Lightbox'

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
  /** The subagents the session started, as the transcript last said. */
  subagents?: Subagent[]
  /** The person's messages the agent hasn't taken yet. */
  queued?: QueuedMessage[]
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
      const { events, earlier, settings, subagents, queued } = log.snapshot()
      setState({ events, earlier: before + earlier, loaded, ended, settings, subagents: subagents?.agents, queued: queued?.messages })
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
          if (snapshot.subagents) log.apply([snapshot.subagents])
          if (snapshot.queued) log.apply([snapshot.queued])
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
  // A question the agent asks: its call, when the transcript has it (Claude Code's has none until
  // it is answered), and the dialog on the screen, read while the agent runs. Not only while it is
  // stopped: a session whose companion mod reports its status (or an older mod) may still say
  // working while the dialog is open, as the question opens no permission request.
  const questionCall = exited ? undefined : pendingQuestion(events)
  const question = useQuestion(info.id, !exited && !transcript.ended && agentRuns(status))
  const running = !exited && !transcript.ended && agentRuns(status)
  // A permission dialog on the screen with no call of the transcript to show it on.
  const screenAsk = useScreenAsk(info.id, running && !askingCall)
  const shownStatus = screenAsk.menu ? 'permission' : status
  // The transcript's latest event an error (a turn's end aside): its *Try again* asks the agent to
  // go on, once it is back at its prompt.
  const last = events.findLast(e => e.t !== 'turn')
  const failed = !exited && !transcript.ended && last?.t === 'error' ? last.id : undefined
  const retry = () => {
    const now = useStore.getState().terminalStatus[info.id]
    if (running && (now === 'waiting' || now === 'error') && !dialogOnScreen(info.id)) {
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
  const working = !exited && !transcript.ended && !!since.current && !screenAsk.menu && turnRunning(events, status, since.current.id)

  // *Send now* on the queue: the agent interrupted, its TUI takes the queue back into its box, and
  // an Enter sends it, once the transcript says the queue was emptied.
  const agent = agentOf(info.agent)
  const queuedNow = useRef(0)
  queuedNow.current = transcript.queued?.length ?? 0
  const [sending, setSending] = useState(false)
  const sendsNow = !!agent.sendQueuedNow && !exited && !transcript.ended && shownStatus === 'working' && !sending
  const sendNow = () => {
    // A dialog would take the Esc as its Cancel, and the Enter as its answer.
    if (dialogOnScreen(info.id)) return onTerminal()
    setSending(true)
    void sendQueuedNow(info.id, () => queuedNow.current > 0).finally(() => setSending(false))
  }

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

  // A subagent's call, shown from the gutter: the earlier items drawn and its run opened as needed,
  // then its line scrolled to once it is drawn.
  const root = useRef<HTMLDivElement>(null)
  const [revealing, setRevealing] = useState<string>()
  const reveal = (call: string) => {
    const at = callItem(items, call)
    if (!at) return
    const need = items.length - at.index
    if (need > shown) setShown(Math.ceil(need / SHOWN_STEP) * SHOWN_STEP)
    if (at.run && !open.has(at.run)) toggle(at.run)
    setRevealing(call)
  }
  useEffect(() => {
    if (!revealing) return
    setRevealing(undefined)
    const line = scroller.current?.querySelector<HTMLElement>(`[data-call="${CSS.escape(revealing)}"]`)
    if (!line) return
    atEnd.current = false
    line.scrollIntoView({ block: 'center', behavior: 'smooth' })
    line.classList.remove('revealed')
    void line.offsetWidth
    line.classList.add('revealed')
  }, [revealing])

  return (
    <div className="conversation" ref={root}>
      <SessionCardsBar info={info} />
      {transcript.subagents && (
        <SubagentsFloater id={info.id} agents={transcript.subagents} ended={exited || transcript.ended} conversation={root} onReveal={reveal} />
      )}
      <div className="conv-scroll" ref={scroller} onScroll={onScroll}>
        <div className="conv-col" role="log" aria-label="Conversation" aria-busy={working}>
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
              question={question}
              questionCall={questionCall?.id}
              failed={failed}
              onRetry={retry}
              onTerminal={onTerminal}
            />
          ))}
          {!questionCall && question.menu && (
            <div className="ev-tool ev-asked asking" data-tool="ask">
              <div className="ev-head">
                <ToolIcon kind="ask" />
                <span className="tt">{question.menu.question}</span>
                <span className="tm">waits for you</span>
              </div>
              <QuestionCard question={question} onTerminal={onTerminal} />
            </div>
          )}
          {screenAsk.menu && <ScreenAsk ask={screenAsk} onTerminal={onTerminal} />}
          {!exited &&
            !transcript.ended &&
            transcript.queued?.map((message, i, all) => (
              <div key={i} className="ev-user queued" title="Queued: the agent reads it at its next step, or once its turn ends">
                <div className="queued-head">
                  <span className="queued-tag">Queued</span>
                  {sendsNow && i === all.length - 1 && (
                    <button
                      type="button"
                      className="link send-now"
                      title={`Interrupt ${agent.name} and send ${all.length === 1 ? 'this message' : `the ${all.length} queued messages`} now`}
                      onClick={sendNow}
                    >
                      Send now
                    </button>
                  )}
                </div>
                {message.text}
              </div>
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
      <Composer info={info} status={shownStatus} ended={exited || transcript.ended} settings={transcript.settings} onTerminal={onTerminal} />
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

/**
 * A permission menu on the terminal's screen that no call of the transcript is known to ask (read
 * while `watch` holds), and how to answer it. Claude Code (2.1.332) writes a call to its transcript
 * only once it runs, so while its dialog is open the transcript has nothing pending to hang the ask
 * on; and the tab's status may not say so either (a session whose mod missed the dialog says
 * working, one read from its titles waiting). The screen alone then says the agent waits for an
 * answer, as it does for a question. A click reads the screen again and sends the digit only while
 * the same dialog (its head, question and options) still shows there.
 */
function useScreenAsk(id: string, watch: boolean): Ask {
  const [menu, setMenu] = useState<AskMenu>()
  // The menu answered from here: its buttons go at once, before the screen catches up.
  const [answered, setAnswered] = useState<AskMenu>()
  useEffect(() => {
    setMenu(undefined)
    if (!watch) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      timer = undefined
      const rows = screenRows(id)
      const next = rows && readAskMenu(rows)
      setMenu(now => (JSON.stringify(now) === JSON.stringify(next) ? now : next))
      if (!next) setAnswered(undefined)
    }
    read()
    const off = onScreen(id, () => {
      if (!timer) timer = setTimeout(read, 60)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [id, watch])
  const answer = (option: AskOption) => {
    if (!menu || !agentRuns(useStore.getState().terminalStatus[id])) return
    const now = readAskMenu(screenRows(id) ?? [])
    const key = sameAsk(now, menu) ? answerKey(now, option) : undefined
    if (!key) return
    api.pty.write(id, key)
    setAnswered(menu)
  }
  const shown = watch && menu && !sameAsk(answered, menu) ? menu : undefined
  return { menu: shown, answer }
}

/** Whether the session's screen ends with a dialog that would take what is typed as its answer. */
function dialogOnScreen(id: string): boolean {
  const rows = screenRows(id) ?? []
  return !!readAskMenu(rows) || !!readQuestionMenu(rows)
}

/** The question on the terminal's screen, read as it changes while `watch` holds, and how to answer it. */
type Question = { menu?: QuestionMenu; answer: (option: QuestionOption) => void; next: () => void }

function useQuestion(id: string, watch: boolean): Question {
  const [menu, setMenu] = useState<QuestionMenu>()
  useEffect(() => {
    setMenu(undefined)
    if (!watch) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      timer = undefined
      const rows = screenRows(id)
      const next = rows && readQuestionMenu(rows)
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
  }, [id, watch])
  // Read again now: a key goes only while the agent runs and the screen shows the same question.
  const send = (key: (now: QuestionMenu | undefined) => string | undefined) => {
    if (!menu || !agentRuns(useStore.getState().terminalStatus[id])) return
    const k = key(readQuestionMenu(screenRows(id) ?? []))
    if (k) api.pty.write(id, k)
  }
  return {
    menu: watch ? menu : undefined,
    answer: option => send(now => menu && questionKey(now, menu, option)),
    next: () => send(now => menu && nextQuestionKey(now, menu)),
  }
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

/**
 * The prompt the agent's TUI suggests in its empty box (`suggestionOnScreen`), while the agent waits
 * for the person: read as the screen changes, and gone as soon as the box shows it no more.
 */
function useScreenSuggestion(
  id: string,
  read: ((rows: string[], faint: string[]) => string | undefined) | undefined,
  waits: boolean,
): string | undefined {
  const [suggestion, setSuggestion] = useState<string>()
  useEffect(() => {
    setSuggestion(undefined)
    if (!read || !waits) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      timer = undefined
      const rows = screenRows(id)
      const faint = screenFaint(id)
      setSuggestion(rows && faint ? read(rows, faint) : undefined)
    }
    look()
    const off = onScreen(id, () => {
      if (!timer) timer = setTimeout(look, 60)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [id, read, waits])
  return suggestion
}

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

/** How long a TUI gets to take its queue back into its box after the Esc of *Send now*, at most. */
const SEND_NOW_MS = 3000

/**
 * Interrupts the agent, then sends Enter once `queued` says the queue left (Claude Code's `popAll`,
 * the queue back in its box), with a moment's wait first: an Enter in the same read as the Esc is
 * Alt+Enter to the TUI, a new line. An Enter after the limit finds an empty box, at worst.
 */
async function sendQueuedNow(id: string, queued: () => boolean): Promise<void> {
  api.pty.write(id, KEYS.esc)
  const until = Date.now() + SEND_NOW_MS
  await new Promise(r => setTimeout(r, 250))
  while (Date.now() < until && queued()) await new Promise(r => setTimeout(r, 100))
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
  const [text, setText] = useState(() => draftOf(info.id))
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
  // A file named from the quick open (`@path`) lands in the box, the caret after it.
  useEffect(
    () =>
      onDraft(info.id, value => {
        setText(value)
        setHeld(false)
        requestAnimationFrame(() => {
          box.current?.focus()
          box.current?.setSelectionRange(value.length, value.length)
        })
      }),
    [info.id],
  )
  const runs = !ended && agentRuns(status)
  // The screen's mode, which a Shift+Tab reaches at once; else the transcript's, a turn behind.
  const mode = useScreenMode(info.id, agent.modeOnScreen, runs) ?? settings?.mode
  const model = modelLine(settings)
  const suggestion = useScreenSuggestion(info.id, agent.suggestionOnScreen, runs && status === 'waiting')
  const edit = (value: string) => {
    setText(value)
    setHeld(false)
    setDraft(info.id, value)
  }
  const key = (data: string) => runs && api.pty.write(info.id, data)
  const empty = !text.trim() && !attached.length
  // The TUI's suggestion shows in the empty box as its placeholder, and Tab takes it, as there.
  const suggested = !text && !attached.length ? suggestion : undefined
  // While a turn runs and there is nothing to queue, the button interrupts it, as Esc does.
  const stops = runs && status === 'working' && empty
  const send = () => {
    if (!runs || empty) return
    // An ask's menu takes what is typed as its answer: the message waits until it is answered.
    if (status === 'permission' || dialogOnScreen(info.id)) {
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
    } else if (e.key === 'Tab' && !e.shiftKey && suggested) {
      e.preventDefault()
      edit(suggested)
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
            : (suggested ?? `Reply to ${agent.name}`)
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
            <span className="hint">
              {suggested ? 'Tab takes the suggestion · ' : ''}Esc interrupts · / for commands{mode ? '' : ' · Shift+Tab for the mode'}
            </span>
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
          {stops ? (
            <button
              type="button"
              className="send stop"
              aria-label="Stop"
              title={`Interrupt ${agent.name} (Esc)`}
              onClick={() => {
                key(KEYS.esc)
                box.current?.focus()
              }}
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button type="submit" className="send" aria-label="Send" title="Send (Enter); Shift+Enter for a new line" disabled={!runs || empty}>
              <Icon name="arrow-up" />
            </button>
          )}
        </div>
      </form>
    </div>
  )
}

/** No card moves yet: one shared empty list, so the items aren't worked out again for nothing. */
const NO_MOVES: CardMove[] = []

/** An item's key, which stays the same as it changes (a run of reads growing, a call ending). */
function itemKey(item: ConversationItem): string {
  return item.t === 'tools' ? item.id : item.t === 'move' ? item.move.id : item.event.id
}

type ItemProps = {
  item: ConversationItem
  /** The session's board, whose cards the moves name. */
  boardKey: string | undefined
  open: ReadonlySet<string>
  onToggle: (id: string) => void
  asking: string | undefined
  ask: Ask
  question: Question
  /** The question to the person the transcript has with no answer yet. */
  questionCall: string | undefined
  /** The error whose line offers *Try again*: the latest event. */
  failed: string | undefined
  onRetry: () => void
  onTerminal: () => void
}

function Item({ item, boardKey, open, onToggle, asking, ask, question, questionCall, failed, onRetry, onTerminal }: ItemProps) {
  if (item.t === 'move') return <MoveLine move={item.move} boardKey={boardKey} />
  if (item.t === 'tools') return <Run id={item.id} tools={item.tools} open={open} onToggle={onToggle} onTerminal={onTerminal} />
  const event = item.event
  switch (event.t) {
    case 'prompt':
      return <Prompt id={event.id} text={event.text} full={event.full} images={event.images} open={open.has(event.id)} onToggle={onToggle} />
    case 'user':
      return (
        <div className="ev-user">
          {event.images && <Pasted images={event.images} />}
          {event.text}
        </div>
      )
    case 'text':
      return (
        <div className="ev-text">
          <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_PARTS}>
            {event.text}
          </Markdown>
        </div>
      )
    case 'tool':
      if (event.kind === 'ask') return <Asked tool={event} question={questionCall === event.id ? question : undefined} onTerminal={onTerminal} />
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

/** The images pasted into a message, as thumbnails: a click shows one full size. */
function Pasted({ images }: { images: string[] }) {
  const [viewing, setViewing] = useState<number | null>(null)
  return (
    <div className="ev-images" role="list" aria-label="Pasted images">
      {images.map((url, i) => (
        <button key={i} type="button" role="listitem" className="thumb" title="Show the image" aria-label={`Image ${i + 1}`} onClick={() => setViewing(i)}>
          <img src={url} alt="" />
        </button>
      ))}
      {viewing !== null && <Lightbox images={images} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}

function Prompt({ id, text, full, images, open, onToggle }: { id: string; text: string; full: string; images?: string[]; open: boolean; onToggle: (id: string) => void }) {
  return (
    <div className={`ev-prompt${open ? ' open' : ''}`}>
      {images && <Pasted images={images} />}
      <button aria-expanded={open} title={open ? 'Fold the prompt' : 'Show the whole prompt'} onClick={() => onToggle(id)}>
        <span className="pt">{text}</span>
        <Chevron />
      </button>
      {open && <pre>{full}</pre>}
    </div>
  )
}

/** A run of calls folded to one line, which opens into each call's own line (each opening as it does alone). */
function Run({ id, tools, open, onToggle, onTerminal }: { id: string; tools: ToolEvent[]; open: ReadonlySet<string>; onToggle: (id: string) => void; onTerminal: () => void }) {
  const isOpen = open.has(id)
  const failed = tools.filter(t => t.ok === false).length
  const kind = runKind(tools)
  return (
    <div className={`ev-tool ev-run${isOpen ? ' open' : ''}${failed ? ' failed' : ''}`} data-tool={kind ?? 'run'}>
      <button aria-expanded={isOpen} title={isOpen ? 'Fold' : 'Show each call'} onClick={() => onToggle(id)}>
        {kind ? <ToolIcon kind={kind} /> : <Icon name="menu" className="ic" />}
        <span className="tt">{runTitle(tools)}</span>
        <span className="tm">{failed ? <span className="fail">{failed} failed</span> : <span className="ok">✓</span>}</span>
        <Chevron />
      </button>
      {isOpen && (
        <div className="ev-run-calls">
          {tools.map(t => (
            <Tool key={t.id} tool={t} open={open.has(t.id)} onToggle={onToggle} asking={false} onTerminal={onTerminal} />
          ))}
        </div>
      )}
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
    <div className={`ev-tool${isOpen ? ' open' : ''}${state}`} data-tool={tool.kind} data-call={tool.id}>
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

/**
 * A permission dialog read off the screen alone (`useScreenAsk`): what it asks about, as the dialog
 * heads it, and its choices as buttons.
 */
function ScreenAsk({ ask, onTerminal }: { ask: Ask; onTerminal: () => void }) {
  const menu = ask.menu!
  const [kind, subject] = menu.head ?? []
  return (
    <div className="ev-tool asking" data-tool="permission">
      <div className="ev-head">
        <span className="tt">{kind ?? menu.question}</span>
        {subject && <span className="tm">{subject}</span>}
      </div>
      <div className="ev-asking">
        <div className="h">
          <i className="term-status permission" aria-hidden />
          {kind ? `${menu.question} ` : ''}Waiting for your answer.{' '}
          <button className="link" onClick={onTerminal}>
            Answer in the terminal
          </button>
        </div>
        <div className="opts" role="group" aria-label={menu.question}>
          {menu.options.map(o => (
            <button key={o.key} className={o.key === '1' ? 'primary' : ''} title={`${o.key}. ${o.label}`} onClick={() => ask.answer(o)}>
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * A question the agent asked: a line per question, with the answer once given. While it waits (a
 * call the transcript has before its answer), the card under it answers what the screen shows of it.
 */
function Asked({ tool, question, onTerminal }: { tool: ToolEvent; question?: Question; onTerminal: () => void }) {
  const questions = tool.questions?.length ? tool.questions : [{ question: tool.title, options: [] as { label: string }[], answer: undefined }]
  const menu = question?.menu && asksOnScreen(tool, question.menu) ? question.menu : undefined
  const state = tool.pending ? (question ? ' asking' : ' pending') : tool.ok === false ? ' failed' : ''
  return (
    <div className={`ev-tool ev-asked${state}`} data-tool="ask">
      {questions.map((q, i) => (
        <div key={i} className="ev-head">
          <ToolIcon kind="ask" />
          <span className="tt">{q.question}</span>
          <span className="tm">
            {tool.pending ? (
              'waits for you'
            ) : tool.ok === false ? (
              <span className="fail">{tool.meta || 'not answered'}</span>
            ) : q.answer !== undefined ? (
              <span className="ans">→ {q.answer}</span>
            ) : null}
          </span>
        </div>
      ))}
      {tool.pending && question && (
        <QuestionCard question={{ ...question, menu }} onTerminal={onTerminal}>
          {!menu && <div className="q-opts">{questions.find(q => q.answer === undefined)?.options.map(o => o.label).join(' · ')}</div>}
        </QuestionCard>
      )}
    </div>
  )
}

/**
 * The answers to a question on the screen: a button per option (a box to tick, for several), on to
 * the next question, and the way to the terminal for an answer of one's own.
 */
function QuestionCard({ question, onTerminal, children }: { question: Question; onTerminal: () => void; children?: ReactNode }) {
  const menu = question.menu
  return (
    <div className="ev-asking ev-question">
      <div className="h">
        <i className="term-status permission" aria-hidden />
        Waiting for your answer.{' '}
        <button className="link" onClick={onTerminal}>
          {menu?.ready === false ? 'Typing an answer in the terminal' : 'Answer in the terminal'}
        </button>
      </div>
      {children}
      {menu?.review && (
        <ul className="q-review">
          {menu.review.map((r, i) => (
            <li key={i}>
              {r.question} <b>→ {r.answer}</b>
            </li>
          ))}
        </ul>
      )}
      {menu && (
        <div className="opts" role="group" aria-label={menu.question}>
          {menu.options.map(o => (
            <button
              key={o.key}
              className={menu.kind === 'toggle' ? 'q-tick' : o.key === '1' ? 'primary' : ''}
              aria-pressed={menu.kind === 'toggle' ? !!o.checked : undefined}
              disabled={!menu.ready}
              title={o.description ? `${o.key}. ${o.label}: ${o.description}` : `${o.key}. ${o.label}`}
              onClick={() => question.answer(o)}
            >
              {menu.kind === 'toggle' && <span className="box" aria-hidden>{o.checked ? '✔' : ''}</span>}
              {o.label}
            </button>
          ))}
          {menu.kind === 'toggle' && menu.tabs && (
            <button className="primary" disabled={!menu.ready} title="The next question (→)" onClick={question.next}>
              Next
            </button>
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
  ask: 'question',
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
