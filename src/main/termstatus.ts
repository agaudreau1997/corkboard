// What a terminal tab is doing, read from the window title its programs set. Claude Code (read
// from 2.1.289) titles the terminal "◐ <topic>" / "◑ <topic>" while it works, flipping between
// the two, and "✳ <topic>" when it stops: at its prompt, or asking something. On exit it clears
// the title (`ESC ] 0 ; BEL`), and a shell prompt may set its own. Being in-band, this works for
// a `claude` typed by hand in a shell tab too, and on every platform. Each agent writes its titles
// its own way: how to read them is its definition's `titleStatus` (src/shared/agents.ts).
//
// A session that has the companion mod reports its status itself (`report_status`, on the app's
// MCP server), finer than a title can say: waiting for a permission and stopped on an error apart
// from waiting for you. From its first report on, the tab follows the reports and not the titles,
// all but the one that says Claude left: a session that crashes never reports its end.

import { type AgentDefinition, CLAUDE_CODE } from '@shared/agents'
import type { TerminalStatus } from '@shared/types'

// OSC 0 (title and icon) or 2 (title), ended by BEL or ST (`ESC \`).
const TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g
// A sequence the chunk cuts off: an OSC still open (maybe up to the ESC of its ST), or a lone ESC.
const OPEN_TAIL = /\x1b(?:\][^\x07\x1b]*\x1b?)?$/
// A title longer than this is not one; dropping it keeps a stray `ESC ]` from holding output.
const MAX_CARRY = 4096

/** The titles a chunk of output sets, in order, and the unfinished sequence to read with the next chunk. */
export function scanTitles(carry: string, chunk: string): { titles: string[]; carry: string } {
  const text = carry + chunk
  if (!text.includes('\x1b')) return { titles: [], carry: '' }
  const titles = [...text.matchAll(TITLE)].map(m => m[1])
  const tail = OPEN_TAIL.exec(text)?.[0] ?? ''
  return { titles, carry: tail.length <= MAX_CARRY ? tail : '' }
}

/** What the companion mod reports of its session: a status, or that the session is ending. */
export const REPORTED = ['working', 'waiting', 'permission', 'error', 'ended'] as const
export type ReportedStatus = (typeof REPORTED)[number]

/** A tab's status, and whether its session reports it (then the titles no longer decide it). */
export type TabStatus = { status: TerminalStatus; reported: boolean }

/** The tab's status once its output set `title`; `agent` is the one the tab was started for. */
export function afterTitle(tab: TabStatus, title: string, agent?: AgentDefinition): TabStatus {
  const status = statusFromTitle(title, agent)
  if (tab.reported && status !== 'shell') return tab
  return { status, reported: false }
}

/** The tab's status once its session reported `report`. */
export function afterReport(report: ReportedStatus): TabStatus {
  return report === 'ended' ? { status: 'shell', reported: false } : { status: report, reported: true }
}

/**
 * A title's status, read the way `agent` writes its titles (its definition's `titleStatus`). A
 * shell tab has none, and is read as Claude Code's, the agent typed by hand most. An agent that
 * sets no title leaves its tab at the generic status.
 */
export function statusFromTitle(title: string, agent: AgentDefinition = CLAUDE_CODE): TerminalStatus {
  return agent.titleStatus?.(title) ?? 'shell'
}

/**
 * The terminal's foreground process group, from a Linux `/proc/<pid>/stat` line: the shell's own
 * group while it waits at its prompt, a job's while that runs. The command name in parentheses may
 * hold spaces and parentheses itself, so the fields are counted from the last `)`.
 */
export function foregroundGroup(stat: string): number | null {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  // state ppid pgrp session tty_nr tpgid
  const tpgid = Number(fields[5])
  return Number.isInteger(tpgid) && tpgid > 0 ? tpgid : null
}
