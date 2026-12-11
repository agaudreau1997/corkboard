// A session's settings in the composer's status row: the permission mode as Claude Code's and
// Codex's transcripts write it (lines captured from Claude Code 2.1.332 and codex-cli 0.176.0, ids
// shortened), kept aside from the conversation by the event log; and the mode as Claude Code's
// footer shows it, on screens captured from a real 2.1.332 TUI (140 by 40, the folder's path
// changed) as Shift+Tab went through the modes, one of them caught half drawn.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLAUDE_CODE, CODEX } from '../src/shared/agents'
import { claudeTranscriptParser } from '../src/shared/claudetranscript'
import { codexTranscriptParser } from '../src/shared/codextranscript'
import { readClaudeMode } from '../src/shared/ptyinput'
import { modeName, modelLine, modelName } from '../src/shared/sessionsettings'
import { EventLog, type TranscriptEvent } from '../src/shared/transcript'

const screen = (name: string) => readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split('\n')
const lines = (...objects: object[]) => objects.map(o => JSON.stringify(o) + '\n').join('')
const settingsOf = (events: TranscriptEvent[]) => events.filter(e => e.t === 'settings')

const SID = '11111111-2222-4333-8444-5555555552a2'
const MODE_LINE = { type: 'permission-mode', permissionMode: 'auto', sessionId: SID }
const PROMPT = (mode: string, n: number) => ({
  parentUuid: null,
  isSidechain: false,
  type: 'user',
  message: { role: 'user', content: n ? `again ${n}` : 'Reply with just the word hi.' },
  uuid: `u${n}`,
  timestamp: '2026-12-11T17:19:19.890Z',
  permissionMode: mode,
  origin: { kind: 'human' },
  sessionId: SID,
})

describe("Claude Code's permission mode", () => {
  it('is read from its permission-mode lines and the person\'s, as a settings event when it changes', () => {
    const parser = claudeTranscriptParser()
    expect(settingsOf(parser.push(lines(MODE_LINE)))).toEqual([{ id: 'settings', t: 'settings', mode: 'auto' }])
    // The same mode again is no news.
    expect(settingsOf(parser.push(lines(PROMPT('auto', 0), MODE_LINE)))).toEqual([])
    expect(settingsOf(parser.push(lines(PROMPT('acceptEdits', 1))))).toEqual([{ id: 'settings', t: 'settings', mode: 'acceptEdits' }])
  })

  it('stays out of the conversation, and the cap never lets it go', () => {
    const parser = claudeTranscriptParser()
    const log = new EventLog(2)
    log.apply(parser.push(lines(MODE_LINE, PROMPT('plan', 0), PROMPT('plan', 1), PROMPT('plan', 2), PROMPT('plan', 3))))
    const snapshot = log.snapshot()
    expect(snapshot.events.map(e => e.t)).toEqual(['user', 'user'])
    expect(snapshot.settings).toEqual({ id: 'settings', t: 'settings', mode: 'plan' })
    expect(log.all().at(-1)).toEqual(snapshot.settings)
    log.reset()
    expect(log.snapshot().settings).toBeUndefined()
  })

  it('is read off the footer as Shift+Tab switches it', () => {
    expect(readClaudeMode(screen('claude-footer-manual.txt'))).toBe('manual')
    expect(readClaudeMode(screen('claude-footer-accept.txt'))).toBe('acceptEdits')
    expect(readClaudeMode(screen('claude-footer-plan.txt'))).toBe('plan')
    expect(readClaudeMode(screen('claude-footer-working.txt'))).toBe('auto')
    expect(CLAUDE_CODE.modeOnScreen).toBe(readClaudeMode)
  })

  it('is not read from a screen that does not end with the footer as it is known', () => {
    const footer = screen('claude-footer-accept.txt')
    // A row half drawn, words no mode has.
    expect(readClaudeMode([...footer.slice(0, -2), '  ⏵⏵ aut mode on (shift+tab to cycle) · ← 1 agent'])).toBeUndefined()
    // A permission dialog in place of the prompt box.
    expect(readClaudeMode(screen('claude-ask-bash.txt'))).toBeUndefined()
    // The footer's words, but not under the prompt box.
    expect(readClaudeMode(['  ⏵⏵ accept edits on (shift+tab to cycle)', '', 'some output', 'more output', 'and more', 'the end'])).toBeUndefined()
    // A build whose default mode has no words shows only the shortcuts' hint.
    expect(readClaudeMode([...footer.slice(0, -2), '  ? for shortcuts'])).toBe('default')
  })
})

describe("Codex's mode", () => {
  it("is its collaboration mode, from the thread's settings", () => {
    const fixture = readFileSync(path.join(__dirname, 'fixtures', 'codex-rollout.jsonl'), 'utf8')
    expect(settingsOf(codexTranscriptParser().push(fixture)).map(e => e.mode)).toEqual(['default'])
    const plan = {
      timestamp: '2026-12-11T04:08:33.725Z',
      ordinal: 10,
      type: 'event_msg',
      payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6-luna', collaboration_mode: { mode: 'plan', settings: { model: 'gpt-6-luna', reasoning_effort: null } } } },
    }
    const parser = codexTranscriptParser()
    parser.push(fixture)
    expect(settingsOf(parser.push(lines(plan)))).toEqual([{ id: 'settings', t: 'settings', mode: 'plan', model: 'gpt-6-luna' }])
    expect(CODEX.modeOnScreen).toBeUndefined()
  })
})

/** An assistant line of the main thread, as 2.1.332 writes one (the fields that matter here). */
const REPLY = (model: string, effort: string, n: number, more: object = {}) => ({
  parentUuid: `u${n}`,
  isSidechain: false,
  message: { model, id: `msg_${n}`, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: null },
  requestId: `req_${n}`,
  type: 'assistant',
  uuid: `a${n}`,
  timestamp: '2026-12-11T17:19:21.788Z',
  effort,
  perTurnEffort: effort,
  requestedModel: model,
  userType: 'external',
  entrypoint: 'cli',
  sessionId: SID,
  version: '2.1.332',
  ...more,
})

describe("Claude Code's model and effort", () => {
  it("are read from the main thread's replies, and follow /model and /effort", () => {
    const parser = claudeTranscriptParser()
    expect(settingsOf(parser.push(lines(MODE_LINE, REPLY('claude-haiku-5-5', 'medium', 1))))).toEqual([
      { id: 'settings', t: 'settings', mode: 'auto' },
      { id: 'settings', t: 'settings', mode: 'auto', model: 'claude-haiku-5-5', effort: 'medium' },
    ])
    expect(settingsOf(parser.push(lines(REPLY('claude-haiku-5-5', 'medium', 2))))).toEqual([])
    expect(settingsOf(parser.push(lines(REPLY('claude-opus-5-5', 'xhigh', 3))))).toEqual([
      { id: 'settings', t: 'settings', mode: 'auto', model: 'claude-opus-5-5', effort: 'xhigh' },
    ])
  })

  it("leave out a subagent's model and an API error's", () => {
    const parser = claudeTranscriptParser()
    parser.push(lines(REPLY('claude-opus-5-5', 'high', 1)))
    expect(settingsOf(parser.push(lines(REPLY('claude-haiku-5-5', 'low', 2, { isSidechain: true }))))).toEqual([])
    const error = REPLY('<synthetic>', '', 3, { isApiErrorMessage: true })
    expect(settingsOf(parser.push(lines(error)))).toEqual([])
  })
})

describe("Codex's model and effort", () => {
  it("are the thread's settings: its model, and an effort only when one was chosen", () => {
    const fixture = readFileSync(path.join(__dirname, 'fixtures', 'codex-rollout.jsonl'), 'utf8')
    expect(settingsOf(codexTranscriptParser().push(fixture)).at(-1)).toEqual({ id: 'settings', t: 'settings', mode: 'default', model: 'gpt-6-luna' })
    const high = {
      timestamp: '2026-12-11T04:08:33.725Z',
      ordinal: 30,
      type: 'event_msg',
      payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6-luna', collaboration_mode: { mode: 'default', settings: { model: 'gpt-6-luna', reasoning_effort: 'high' } } } },
    }
    expect(settingsOf(codexTranscriptParser().push(lines(high)))).toEqual([{ id: 'settings', t: 'settings', mode: 'default', model: 'gpt-6-luna', effort: 'high' }])
  })
})

describe('modelName', () => {
  it('names a model as people do', () => {
    expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelName('claude-haiku-5-5')).toBe('Haiku 5.5')
    expect(modelName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
    expect(modelName('claude-opus-4-20250514')).toBe('Opus 4')
    expect(modelName('claude-3-5-haiku-20241022')).toBe('Haiku 3.5')
    expect(modelName('claude-3-opus-20240229')).toBe('Opus 3')
    expect(modelName('claude-opus-5-5[1m]')).toBe('Opus 5.5')
    expect(modelName('us.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe('Sonnet 4.5')
    expect(modelName('claude-sonnet-4-5@20250929')).toBe('Sonnet 4.5')
    expect(modelName('gpt-6-luna')).toBe('GPT-6-Luna')
    expect(modelName('some-model')).toBe('some-model')
  })

  it('goes with the effort in the row', () => {
    expect(modelLine({ model: 'claude-opus-5-5', effort: 'high' })).toBe('Opus 5.5 · high effort')
    expect(modelLine({ model: 'gpt-6-luna' })).toBe('GPT-6-Luna')
    expect(modelLine({ mode: 'plan' } as object)).toBe('')
    expect(modelLine(undefined)).toBe('')
  })
})

describe('modeName', () => {
  it("says a mode in the footer's words", () => {
    expect(['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'default'].map(modeName)).toEqual([
      'manual mode',
      'accept edits',
      'plan mode',
      'auto mode',
      'bypass permissions',
      'default mode',
    ])
    expect(modeName('someNewMode')).toBe('some new mode')
  })
})
