// The keys the Conversation view sends into a session's terminal, and the permission menu it reads
// off the screen first. The screens are Claude Code's own (2.1.332, a 120 by 30 terminal), captured
// from a real session with the folder's path changed.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerKey, askEvidence, pasteInput, readAskMenu } from '../src/shared/ptyinput'

const screen = (name: string) => readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split('\n')

describe('pasteInput', () => {
  it('sends a message as a bracketed paste, then Enter', () => {
    expect(pasteInput('fix the tests')).toBe('\x1b[200~fix the tests\x1b[201~\r')
  })

  it('keeps its lines, and lets nothing in it end the paste or act as a key', () => {
    expect(pasteInput('one\r\ntwo\rthree')).toBe('\x1b[200~one\ntwo\nthree\x1b[201~\r')
    expect(pasteInput('a\x1b[201~\rb')).toBe('\x1b[200~a[201~\nb\x1b[201~\r')
  })
})

describe('readAskMenu', () => {
  it("reads a command's permission menu: each option, its digit, the one focused", () => {
    const menu = readAskMenu(screen('claude-ask-bash.txt'), askEvidence({ kind: 'bash', name: 'Bash', title: 'mkdir capture-dir-205' }))
    expect(menu?.question).toBe('Do you want to proceed?')
    expect(menu?.options.map(o => [o.key, o.focused])).toEqual([
      ['1', true],
      ['2', false],
      ['3', false],
      ['4', false],
    ])
    expect(menu?.options[0].label).toBe('Yes')
    // A label that wraps is read whole.
    expect(menu?.options[1].label).toMatch(/^Yes, and always allow access to \/tmp\/.*askrepo from this project$/)
    expect(menu?.options[2].label).toBe('Yes, and switch to auto mode · auto mode handles these prompts for you')
    expect(menu?.options[3].label).toBe('No')
  })

  it('follows the pointer, and a footer that changed', () => {
    const menu = readAskMenu(screen('claude-ask-bash-moved.txt'))
    expect(menu?.options.find(o => o.focused)?.key).toBe('2')
  })

  it("reads a file's permission menu, the file named in its question", () => {
    const menu = readAskMenu(screen('claude-ask-write.txt'), askEvidence({ kind: 'edit', name: 'Write', title: 'notes/hello.txt' }))
    expect(menu?.question).toBe('Do you want to create hello.txt?')
    expect(menu?.options.map(o => o.label)).toEqual([
      'Yes',
      'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)',
      'No',
    ])
  })

  it('reads no menu when the dialog shows another call than the one asking', () => {
    expect(readAskMenu(screen('claude-ask-bash.txt'), askEvidence({ kind: 'bash', name: 'Bash', title: 'git push --force' }))).toBeUndefined()
    expect(readAskMenu(screen('claude-ask-write.txt'), askEvidence({ kind: 'edit', name: 'Edit', title: 'src/other.ts' }))).toBeUndefined()
  })

  it('reads no menu off a dialog that is not a permission menu, or a screen with none', () => {
    // The folder trust question: its options have no digits, and its default is No.
    expect(readAskMenu(screen('claude-trust.txt'))).toBeUndefined()
    // The session back at its prompt, the old dialog gone.
    expect(readAskMenu(screen('claude-prompt.txt'))).toBeUndefined()
    expect(readAskMenu([])).toBeUndefined()
  })

  it('reads no menu unless it is the last thing on the screen', () => {
    const rows = screen('claude-ask-bash.txt')
    const end = rows.findIndex(r => r.includes('Esc to cancel'))
    expect(readAskMenu([...rows.slice(0, end), '❯ ', '  ⏸ manual mode on'])).toBeUndefined()
    expect(readAskMenu([...rows.slice(0, end), ' Some other text'])).toBeUndefined()
  })

  it('reads no menu that is half drawn, numbered wrong, or with no option focused', () => {
    const rows = screen('claude-ask-bash.txt')
    const at = (s: string) => rows.findIndex(r => r.includes(s))
    // Only the question and its first option are there yet.
    expect(readAskMenu(rows.slice(0, at('1. Yes') + 1))).toBeUndefined()
    expect(readAskMenu(rows.map(r => r.replace('3. Yes', '5. Yes')))).toBeUndefined()
    expect(readAskMenu(rows.map(r => r.replace('❯ 1.', '  1.')))).toBeUndefined()
    expect(readAskMenu(rows.map(r => r.replace('   4. No', ' ❯ 4. No')))).toBeUndefined()
  })
})

describe('askEvidence', () => {
  it("is a command's start, a file's name, and nothing for a call whose dialog is not known", () => {
    expect(askEvidence({ kind: 'bash', name: 'Bash', title: 'npm test' })).toBe('npm test')
    expect(askEvidence({ kind: 'bash', name: 'Bash', title: 'x'.repeat(60) })).toBe('x'.repeat(40))
    expect(askEvidence({ kind: 'edit', name: 'Edit', title: '/repo/src/a.ts' })).toBe('a.ts')
    expect(askEvidence({ kind: 'mcp', name: 'mcp__corkboard__move_card', title: 'corkboard · move_card X-1' })).toBeUndefined()
  })
})

describe('answerKey', () => {
  it('answers an option only while the screen still shows it, under the same digit and label', () => {
    const before = readAskMenu(screen('claude-ask-bash.txt'))!
    const yes = before.options[0]
    expect(answerKey(readAskMenu(screen('claude-ask-bash-moved.txt')), yes)).toBe('1')
    expect(answerKey(readAskMenu(screen('claude-prompt.txt')), yes)).toBeUndefined()
    const write = readAskMenu(screen('claude-ask-write.txt'))!
    // The write menu's 2 and 3 are other options than the command's.
    expect(answerKey(write, before.options[1])).toBeUndefined()
    expect(answerKey(write, before.options[3])).toBeUndefined()
    expect(answerKey(write, yes)).toBe('1')
  })
})
