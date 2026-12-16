// The session's subagents, in its conversation: a floater in the right gutter, beside the column,
// as the session's cards are in the left one (ConversationCards.tsx). Each subagent the session
// started is a line with its state (at work, done, failed, stopped), what it was asked to do, its
// type, how long it has worked and its tool calls; a click shows its call in the conversation.
//
// The list comes from the transcript (the `subagents` event, src/shared/claudetranscript.ts), so it
// is there for an agent whose transcript tells of subagents, and none for a session that started
// none. It shows while one is at work: once none is, it stays a few seconds (so the last one's end
// is seen, and a run of them one after the other doesn't make it blink), then goes, and the ones
// it listed are listed no more; the next one the session starts brings it back with only the new
// ones. Their calls stay in the conversation. On a wide window it stands open in the gutter, and folds to its header on a click; on a
// narrower one it is a dropdown at the top of the column, under the cards', closed until clicked.
// Which of the two is the stylesheet's to say (a container query on the conversation), and the
// component measures the same width to know which one it is.

import { type RefObject, useEffect, useRef, useState } from 'react'
import { subagentFacts, subagentsRunning, subagentsSummary, subagentTime } from '@shared/subagents'
import type { Subagent } from '@shared/transcript'

/** The conversation's width from which the gutters hold the floaters (as `@container conversation` in styles.css). */
export const WIDE_CONVERSATION = 1300

/** How long the floater stays once no subagent is at work. */
export const LINGER_MS = 4000

/** Whether a floater opened or folded by hand, per session: kept while another view shows. */
const opened = new Map<string, boolean>()

/** The calls of the subagents a floater listed before it went, per session: listed no more. */
const gone = new Map<string, Set<string>>()

/** Whether an element is at least `min` wide, as it resizes. */
function useWide(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const look = () => setWide(el.getBoundingClientRect().width >= min)
    look()
    const observer = new ResizeObserver(look)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, min])
  return wide
}

/** The time now, a second at a time while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

type Props = {
  /** The session's terminal id: the floater's open state is kept per session. */
  id: string
  agents: Subagent[]
  /** The session ended: a subagent still at work will never say how it ended. */
  ended: boolean
  /** The conversation, whose width says where the floater is. */
  conversation: RefObject<HTMLElement | null>
  /** Shows a subagent's call in the conversation. */
  onReveal: (call: string) => void
}

export function SubagentsFloater({ id, agents, ended, conversation, onReveal }: Props) {
  const wide = useWide(conversation, WIDE_CONVERSATION)
  const [, redraw] = useState(0)
  const open = opened.get(id) ?? wide
  const setOpen = (next: boolean) => {
    opened.set(id, next)
    redraw(n => n + 1)
  }
  const running = subagentsRunning(agents, ended)
  const now = useNow(running)
  const past = gone.get(id)
  // A gone one a message woke up is at work again, and listed again.
  const current = past ? agents.filter(a => !past.has(a.call) || (a.state === 'running' && !ended)) : agents
  // Seen at work while this view showed: only then does it stay a while once none is. A view
  // opened on a session whose subagents are all done shows no floater at all.
  const seen = useRef(running)
  if (running) seen.current = true
  const all = useRef(agents)
  all.current = agents
  useEffect(() => {
    if (running || !current.length) return
    const dismiss = () => {
      gone.set(id, new Set([...(gone.get(id) ?? []), ...all.current.map(a => a.call)]))
      opened.delete(id)
      seen.current = false
      redraw(n => n + 1)
    }
    if (!seen.current) return dismiss()
    const timer = setTimeout(dismiss, LINGER_MS)
    return () => clearTimeout(timer)
  }, [running, current.length, id])
  const root = useRef<HTMLDivElement>(null)
  // A dropdown closes on a click elsewhere or Escape; the gutter's floater stays as it is.
  const dropdown = open && !wide
  useEffect(() => {
    if (!dropdown) return
    const close = () => {
      opened.delete(id)
      redraw(n => n + 1)
    }
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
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
  }, [dropdown, id])
  if (!current.length || !(running || seen.current)) return null
  // The latest first: the ones at work are the newest, as a rule, and the list scrolls past a few.
  const shown = [...current].reverse()
  return (
    <div ref={root} className={`conv-agents${open ? ' open' : ''}`} role="group" aria-label="The session's subagents">
      <button className="conv-agents-head" aria-expanded={open} title={open ? 'Fold the list' : "Show the session's subagents"} onClick={() => setOpen(!open)}>
        <i className={`term-status ${running ? 'working' : 'waiting'}`} aria-hidden />
        <span className="conv-agents-sum">
          <span className="t">Subagents</span> · {subagentsSummary(current, ended)}
        </span>
        <span className="caret">▾</span>
      </button>
      <div className="conv-agents-list">
        {shown.map(agent => {
          const state = agent.state === 'running' && ended ? 'unfinished' : agent.state
          const time = subagentTime(agent, now)
          const facts = subagentFacts(agent)
          return (
            <button
              key={agent.call}
              className="conv-agent"
              data-state={state}
              data-call={agent.call}
              title={[agent.description, agent.note, agent.model, 'Show its call in the conversation'].filter(Boolean).join('\n')}
              onClick={() => {
                if (dropdown) setOpen(false)
                onReveal(agent.call)
              }}
            >
              <i className={`term-status ${STATUS[state]}`} aria-label={STATE_WORDS[state]} />
              <span className="d">{agent.description}</span>
              {(time || facts) && (
                <span className="f">
                  {[time, facts].filter(Boolean).join(' · ')}
                  {agent.background && <span className="bg"> · background</span>}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

type ShownState = Subagent['state'] | 'unfinished'

/** A subagent's state as the session's own status mark draws it (`.term-status` in styles.css). */
const STATUS: Record<ShownState, string> = {
  running: 'working',
  done: 'waiting',
  failed: 'failed',
  stopped: 'exited',
  unfinished: 'exited',
}

const STATE_WORDS: Record<ShownState, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  unfinished: 'Unfinished: the session ended',
}
