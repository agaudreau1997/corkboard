// A session's subagents, as the conversation's right gutter lists them: read from Claude Code's
// transcript lines (their shapes as 2.1.332 writes them, ids shortened and prompts cut), kept aside
// from the conversation by the event log, and the words the gutter says of them.

import { describe, expect, it } from 'vitest'
import { claudeTranscriptParser } from '../src/shared/claudetranscript'
import { callItem, conversationItems } from '../src/shared/conversation'
import { shortDuration, subagentFacts, subagentsSummary, subagentTime } from '../src/shared/subagents'
import { EventLog, type Subagent, type TranscriptEvent } from '../src/shared/transcript'

const lines = (...objects: object[]) => objects.map(o => JSON.stringify(o) + '\n').join('')
const T0 = '2026-12-11T18:00:00.000Z'
const T1 = '2026-12-11T18:04:12.000Z'

const call = (id: string, input: object, at = T0) => ({
  type: 'assistant',
  isSidechain: false,
  uuid: `a-${id}`,
  timestamp: at,
  message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'Agent', input }] },
})
const result = (id: string, toolUseResult: unknown, text: string, at = T0, isError = false) => ({
  type: 'user',
  isSidechain: false,
  uuid: `r-${id}`,
  timestamp: at,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(isError ? { is_error: true } : {}) }] },
  toolUseResult,
})
const launched = (agentId: string, description: string) => ({
  isAsync: true,
  status: 'async_launched',
  agentId,
  description,
  resolvedModel: 'claude-opus-5-5',
  prompt: '…',
  outputFile: '/tmp/x.output',
  canReadOutputFile: true,
})
const notification = (body: string, at = T1) => ({
  type: 'user',
  isSidechain: false,
  uuid: `n-${at}`,
  timestamp: at,
  origin: { kind: 'task-notification', producer: 'session-task' },
  message: { role: 'user', content: `<task-notification>\n${body}\n</task-notification>` },
})

/** The last list of subagents some events hold. */
const agentsOf = (events: TranscriptEvent[]): Subagent[] | undefined =>
  [...events].reverse().find((e): e is Extract<TranscriptEvent, { t: 'subagents' }> => e.t === 'subagents')?.agents

describe("Claude Code's subagents", () => {
  it('follows one in the foreground from its call to its report', () => {
    const parser = claudeTranscriptParser()
    let agents = agentsOf(parser.push(lines(call('toolu_1', { description: 'Investigate the cards', subagent_type: 'Explore', prompt: 'Read…' }))))
    expect(agents).toEqual([{ call: 'toolu_1', description: 'Investigate the cards', type: 'Explore', state: 'running', started: T0 }])
    const report = {
      status: 'completed',
      agentId: 'a70afe4c',
      agentType: 'Explore',
      resolvedModel: 'claude-opus-5-5',
      prompt: 'Read…',
      content: [{ type: 'text', text: 'Found it.' }],
      totalDurationMs: 252000,
      totalTokens: 41000,
      totalToolUseCount: 17,
    }
    agents = agentsOf(parser.push(lines(result('toolu_1', report, 'Found it.', T1))))
    expect(agents).toEqual([
      {
        call: 'toolu_1',
        agentId: 'a70afe4c',
        description: 'Investigate the cards',
        type: 'Explore',
        model: 'claude-opus-5-5',
        state: 'done',
        started: T0,
        ended: T1,
        ms: 252000,
        tools: 17,
        tokens: 41000,
      },
    ])
  })

  it('follows one in the background to its notification, and folds its call to a line that says so', () => {
    const parser = claudeTranscriptParser()
    const out = parser.push(
      lines(
        call('toolu_2', { description: 'CORK-196 settings window', run_in_background: true, prompt: '…' }),
        result('toolu_2', launched('a983de1c', 'CORK-196 settings window'), 'Async agent launched successfully.\nagentId: a983de1c'),
      ),
    )
    expect(agentsOf(out)).toEqual([
      { call: 'toolu_2', agentId: 'a983de1c', description: 'CORK-196 settings window', model: 'claude-opus-5-5', background: true, state: 'running', started: T0 },
    ])
    const line = [...out].reverse().find(e => e.t === 'tool')
    expect(line).toMatchObject({ id: 'toolu_2', ok: true, meta: 'In the background' })
    expect(line).not.toHaveProperty('detail')

    const told = parser.push(
      lines(
        notification(
          [
            '<task-id>a983de1c</task-id>',
            '<tool-use-id>toolu_2</tool-use-id>',
            '<status>completed</status>',
            '<summary>Agent "CORK-196 settings window" completed</summary>',
            '<result>Done.</result>',
            '<usage><subagent_tokens>293646</subagent_tokens><tool_uses>154</tool_uses><duration_ms>818954</duration_ms></usage>',
          ].join('\n'),
        ),
      ),
    )
    // Not a line of the conversation: only the list changes.
    expect(told.map(e => e.t)).toEqual(['subagents'])
    expect(agentsOf(told)?.[0]).toMatchObject({ state: 'done', ended: T1, ms: 818954, tools: 154, tokens: 293646, note: 'Agent "CORK-196 settings window" completed' })
  })

  it('reads a notification queued while a turn ran, and keeps its first time when it is handed over later', () => {
    const parser = claudeTranscriptParser()
    parser.push(lines(call('toolu_q', { description: 'Lightbox', run_in_background: true }), result('toolu_q', launched('aq', 'Lightbox'), 'launched')))
    const body = '<task-id>aq</task-id>\n<tool-use-id>toolu_q</tool-use-id>\n<status>completed</status>\n<summary>Agent "Lightbox" finished</summary>'
    const queued = {
      type: 'queue-operation',
      operation: 'enqueue',
      timestamp: T1,
      sessionId: 's',
      content: `<task-notification>\n${body}\n</task-notification>`,
    }
    expect(agentsOf(parser.push(lines(queued)))?.[0]).toMatchObject({ state: 'done', ended: T1 })
    // Handed to the model a minute later: no news.
    expect(agentsOf(parser.push(lines(notification(body, '2026-12-11T18:05:12.000Z'))))).toBeUndefined()
  })

  it('reads a failure, a kill, and several stopped at once by their ids', () => {
    const parser = claudeTranscriptParser()
    parser.push(
      lines(
        call('toolu_a', { description: 'One', run_in_background: true }),
        call('toolu_b', { description: 'Two', run_in_background: true }),
        call('toolu_c', { description: 'Three', run_in_background: true }),
        call('toolu_d', { description: 'Four', run_in_background: true }),
        result('toolu_a', launched('aaa', 'One'), 'Async agent launched successfully.'),
        result('toolu_b', launched('bbb', 'Two'), 'Async agent launched successfully.'),
        result('toolu_c', launched('ccc', 'Three'), 'Async agent launched successfully.'),
        result('toolu_d', launched('ddd', 'Four'), 'Async agent launched successfully.'),
      ),
    )
    const agents = agentsOf(
      parser.push(
        lines(
          notification('<task-id>aaa</task-id>\n<status>failed</status>\n<summary>Agent "One" failed: API error</summary>'),
          notification('<task-id>bbb</task-id>\n<status>killed</status>\n<summary>Agent "Two" was stopped</summary>'),
          notification(
            '<task-id>ccc</task-id>\n<task-id>ddd</task-id>\n<task-id>someone-else</task-id>\n<status>stopped</status>\n<summary>3 background agents didn\'t finish before the previous session ended</summary>',
          ),
          // A background shell's notification names no subagent.
          notification('<task-id>bx1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed</summary>'),
        ),
      ),
    )
    expect(agents?.map(a => [a.description, a.state])).toEqual([
      ['One', 'failed'],
      ['Two', 'stopped'],
      ['Three', 'stopped'],
      ['Four', 'stopped'],
    ])
  })

  it('is stopped by TaskStop and started again by a SendMessage that resumes it', () => {
    const parser = claudeTranscriptParser()
    const tool = (id: string, name: string, input: object) => ({
      type: 'assistant',
      uuid: `a-${id}`,
      timestamp: T1,
      message: { content: [{ type: 'tool_use', id, name, input }] },
    })
    parser.push(lines(call('toolu_e', { description: 'Icon', run_in_background: true }), result('toolu_e', launched('eee', 'Icon'), 'launched')))
    let agents = agentsOf(
      parser.push(
        lines(
          tool('toolu_stop', 'TaskStop', { task_id: 'eee' }),
          result('toolu_stop', { message: 'Successfully stopped task: eee (Icon)', task_id: 'eee', task_type: 'local_agent' }, 'stopped', T1),
        ),
      ),
    )
    expect(agents?.[0]).toMatchObject({ state: 'stopped', ended: T1, note: 'Stopped' })
    agents = agentsOf(
      parser.push(
        lines(
          tool('toolu_msg', 'SendMessage', { to: 'eee', message: 'Go on' }),
          result('toolu_msg', { success: true, message: 'Resuming agent eee', resumedAgentId: 'eee' }, 'Resuming', T1),
        ),
      ),
    )
    expect(agents?.[0].state).toBe('running')
    expect(agents?.[0]).not.toHaveProperty('ended')
    expect(agents?.[0]).not.toHaveProperty('note')
  })

  it('takes an interrupted or refused call as stopped, and an error as failed', () => {
    const parser = claudeTranscriptParser()
    const agents = agentsOf(
      parser.push(
        lines(
          call('toolu_i', { description: 'Interrupted' }),
          call('toolu_r', { description: 'Refused' }),
          call('toolu_f', { description: 'Failed' }),
          result('toolu_i', '[Request interrupted by user for tool use]', '[Request interrupted by user for tool use]', T1, true),
          result('toolu_r', 'User rejected tool use', 'The user rejected it', T1, true),
          result('toolu_f', 'Error: Agent type "nope" not found', 'Error: Agent type "nope" not found', T1, true),
        ),
      ),
    )
    expect(agents?.map(a => [a.description, a.state, a.note])).toEqual([
      ['Interrupted', 'stopped', 'Interrupted'],
      ['Refused', 'stopped', 'Refused'],
      ['Failed', 'failed', 'Agent type "nope" not found'],
    ])
  })

  it('stays out of the conversation, and the cap never lets it go', () => {
    const parser = claudeTranscriptParser()
    const log = new EventLog(1)
    log.apply(parser.push(lines(call('toolu_1', { description: 'Early' }), { type: 'assistant', uuid: 'x', message: { content: [{ type: 'text', text: 'later' }] } })))
    const snapshot = log.snapshot()
    expect(snapshot.events.map(e => e.t)).toEqual(['text'])
    expect(snapshot.subagents?.agents.map(a => a.description)).toEqual(['Early'])
    expect(log.all().at(-1)).toEqual(snapshot.subagents)
    log.reset()
    expect(log.snapshot().subagents).toBeUndefined()
  })

  it('sends nothing for a session that starts none', () => {
    const parser = claudeTranscriptParser()
    const out = parser.push(lines({ type: 'user', uuid: 'u', origin: { kind: 'human' }, message: { content: 'hi' } }))
    expect(agentsOf(out)).toBeUndefined()
  })
})

describe("the gutter's words", () => {
  const agent = (state: Subagent['state'], more: Partial<Subagent> = {}): Subagent => ({ call: state, description: state, state, ...more })

  it('counts them by state, the running ones first, and a running one of an ended session as unfinished', () => {
    const all = [agent('done'), agent('running'), agent('done'), agent('failed')]
    expect(subagentsSummary(all)).toBe('1 running · 2 done · 1 failed')
    expect(subagentsSummary(all, true)).toBe('2 done · 1 failed · 1 unfinished')
  })

  it('says how long one worked, as it reported or since it started', () => {
    expect(shortDuration(45_000)).toBe('45s')
    expect(shortDuration(252_000)).toBe('4m 12s')
    expect(shortDuration(3_780_000)).toBe('1h 03m')
    expect(subagentTime(agent('done', { ms: 818_954 }), 0)).toBe('13m 39s')
    expect(subagentTime(agent('running', { started: T0 }), Date.parse(T1))).toBe('4m 12s')
    expect(subagentTime(agent('stopped', { started: T0, ended: T1 }), 0)).toBe('4m 12s')
    expect(subagentTime(agent('running'), 0)).toBeUndefined()
    expect(subagentFacts(agent('done', { type: 'Explore', tools: 1 }))).toBe('Explore · 1 tool')
  })

  it("finds a subagent's call among the conversation's items, in the run that folds it", () => {
    const tool = (id: string, kind: 'read' | 'other') => ({ id, t: 'tool' as const, kind, name: kind === 'read' ? 'Read' : 'Agent', title: id, ok: true })
    const items = conversationItems([{ id: 't', t: 'text', text: 'hi' }, tool('r1', 'read'), tool('ag', 'other'), tool('r2', 'read')], [])
    const at = callItem(items, 'ag')
    expect(at?.index).toBeGreaterThan(0)
    const item = items[at!.index]
    if (at?.run) expect(item).toMatchObject({ t: 'tools', id: at.run })
    else expect(item).toMatchObject({ t: 'event', event: { id: 'ag' } })
    expect(callItem(items, 'gone')).toBeUndefined()
  })
})
