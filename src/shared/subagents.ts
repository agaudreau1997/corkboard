// What the conversation's right gutter says of a session's subagents (the `subagents` event of its
// transcript, src/shared/transcript.ts): the header's count of them by state, and each one's line.
// Pure, so the tests read the same words the view shows.

import type { Subagent, SubagentState } from './transcript'

/** The states in the order the header counts them: the ones at work first. */
const ORDER: SubagentState[] = ['running', 'done', 'failed', 'stopped']

/** What a state is called, after a count. */
const WORDS: Record<SubagentState, string> = { running: 'running', done: 'done', failed: 'failed', stopped: 'stopped' }

/**
 * The header's count: `2 running · 3 done`, the states there are, the running ones first. A session
 * that ended leaves a running one unfinished rather than running: nothing will tell how it ended.
 */
export function subagentsSummary(agents: Subagent[], ended = false): string {
  const counts = new Map<string, number>()
  for (const a of agents) {
    const word = a.state === 'running' && ended ? 'unfinished' : WORDS[a.state]
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  const words = [...ORDER.map(s => WORDS[s]), 'unfinished']
  return words
    .filter(w => counts.has(w))
    .map(w => `${counts.get(w)} ${w}`)
    .join(' · ')
}

/** A length of time, short: `45s`, `4m 12s`, `1h 03m`. */
export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/**
 * How long a subagent has worked, as its line says it: what it reported once it finished, else
 * the time since it started (`now`, for one at work), else nothing.
 */
export function subagentTime(agent: Subagent, now: number): string | undefined {
  if (agent.ms !== undefined) return shortDuration(agent.ms)
  const start = agent.started ? Date.parse(agent.started) : NaN
  if (Number.isNaN(start)) return undefined
  const end = agent.state === 'running' ? now : agent.ended ? Date.parse(agent.ended) : NaN
  return Number.isNaN(end) ? undefined : shortDuration(end - start)
}

/** The rest of a subagent's line, after its time: its type, its tool calls. */
export function subagentFacts(agent: Subagent): string {
  return [agent.type, agent.tools !== undefined ? `${agent.tools} tool${agent.tools === 1 ? '' : 's'}` : undefined]
    .filter(Boolean)
    .join(' · ')
}

/** Whether any subagent is at work, in a session still running. */
export function subagentsRunning(agents: Subagent[], ended: boolean): boolean {
  return !ended && agents.some(a => a.state === 'running')
}
