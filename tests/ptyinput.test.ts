// The keys the Conversation view sends into a session's terminal, and the permission menu it reads
// off the screen first. The screens are Claude Code's own (2.1.332, a 120 by 30 terminal), captured
// from a real session with the folder's path changed.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerKey, askEvidence, nextQuestionKey, pasteInput, questionKey, readAskMenu, readClaudeSuggestion, readQuestionMenu, sameAsk } from '../src/shared/ptyinput'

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

// Claude Code (2.1.332) writes a call to its transcript only once it runs, so while its dialog is
// open the Conversation view knows the call from the screen alone, by the dialog's head.
describe("a permission dialog's head", () => {
  it('names the kind of call and what it is about, without the advice under it', () => {
    expect(readAskMenu(screen('claude-ask-bash.txt'))?.head).toEqual(['Bash command', 'Create capture-dir-205 directory'])
    expect(readAskMenu(screen('claude-ask-write.txt'))?.head).toEqual(['Create file', 'hello.txt'])
  })

  // A session with a name (as Corkboard starts them) has a rule with its name under the dialog: the
  // menu was read on no named session's screen, and the ask stayed Working… (CORK-270).
  it("reads the menu of a session with a name, over the rule that names it", () => {
    const menu = readAskMenu(screen('claude-ask-edit-named.txt'), askEvidence({ kind: 'edit', name: 'Edit', title: 'linked/note.md' }))
    expect(menu?.question).toBe('Do you want to make this edit to note.md?')
    expect(menu?.options.map(o => [o.key, o.label, o.focused])).toEqual([
      ['1', 'Yes', true],
      ['2', 'No', false],
    ])
    expect(menu?.head).toEqual(['Edit file', 'linked/note.md'])
  })

  it("reads a question of a session with a name, over the rule that names it", () => {
    const named = (name: string) => [...screen(name), `${'─'.repeat(40)} OGC-181 Catalog download ─`, '']
    expect(readQuestionMenu(named('claude-question-colour.txt'))).toEqual(readQuestionMenu(screen('claude-question-colour.txt')))
    expect(readQuestionMenu(named('claude-question-review.txt'))).toEqual(readQuestionMenu(screen('claude-question-review.txt')))
    expect(readQuestionMenu(named('claude-question-colour.txt'))).toBeDefined()
  })

  it('is left out when the top edge of the dialog is not on the screen', () => {
    const rows = screen('claude-ask-write.txt')
    const below = rows.slice(rows.findIndex(r => r.startsWith(' Create file')))
    expect(readAskMenu(below)?.head).toBeUndefined()
    expect(readAskMenu(below)?.question).toBe('Do you want to create hello.txt?')
  })

  it('tells the same dialog read twice from another one, wherever the pointer is', () => {
    const bash = readAskMenu(screen('claude-ask-bash.txt'))
    expect(sameAsk(bash, readAskMenu(screen('claude-ask-bash-moved.txt')))).toBe(true)
    expect(sameAsk(bash, readAskMenu(screen('claude-ask-write.txt')))).toBe(false)
    expect(sameAsk(bash, { ...bash!, head: ['Bash command', 'Remove capture-dir-205 directory'] })).toBe(false)
    expect(sameAsk(bash, undefined)).toBe(false)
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

// Claude Code's AskUserQuestion dialog (2.1.332, 120 by 30), captured from two real sessions: one
// asking two questions in one call (a colour to pick, sizes to tick), one asking a licence, where
// the free answer was then chosen and typed into.
describe('readQuestionMenu', () => {
  it('reads a question with one answer to pick: its options, their descriptions, the one focused', () => {
    const menu = readQuestionMenu(screen('claude-question-colour.txt'))
    expect(menu).toMatchObject({ kind: 'pick', question: 'Which colour should the button be?', tabs: true, ready: true })
    expect(menu?.options).toEqual([
      { key: '1', label: 'Red', focused: true, description: 'A bold, high-contrast red button.' },
      { key: '2', label: 'Green', focused: false, description: 'A calm, positive green button.' },
      { key: '3', label: 'Blue', focused: false, description: 'A neutral, classic blue button.' },
    ])
    expect(readQuestionMenu(screen('claude-question-colour-moved.txt'))?.options.find(o => o.focused)?.label).toBe('Green')
  })

  it('reads a question with answers to tick, and which are ticked', () => {
    const menu = readQuestionMenu(screen('claude-question-sizes.txt'))
    expect(menu).toMatchObject({ kind: 'toggle', question: 'Which sizes should it come in?', tabs: true, ready: true })
    expect(menu?.options.map(o => [o.label, o.checked])).toEqual([
      ['Small', false],
      ['Medium', false],
      ['Large', false],
    ])
    expect(readQuestionMenu(screen('claude-question-sizes-ticked.txt'))?.options.map(o => o.checked)).toEqual([true, false, true])
  })

  it('reads a single question, with no next one to go to', () => {
    const menu = readQuestionMenu(screen('claude-question-licence.txt'))
    expect(menu).toMatchObject({ kind: 'pick', question: 'Which licence should the project use?', tabs: false, ready: true })
    expect(menu?.options.map(o => o.label)).toEqual(['MIT', 'GPL-3.0', 'Apache-2.0'])
  })

  it('reads the review of several answers, which submits them', () => {
    const menu = readQuestionMenu(screen('claude-question-review.txt'))
    expect(menu).toMatchObject({ kind: 'review', ready: true })
    expect(menu?.options.map(o => [o.key, o.label, o.focused])).toEqual([
      ['1', 'Submit answers', true],
      ['2', 'Cancel', false],
    ])
    expect(menu?.review).toEqual([
      { question: 'Which colour should the button be?', answer: 'Blue' },
      { question: 'Which sizes should it come in?', answer: 'Small, Large' },
    ])
  })

  it('never offers the free answer, and is not ready while the pointer is on it', () => {
    // The pointer on the free answer, then an answer typed in it: a digit would be typed there too.
    for (const name of ['claude-question-licence-other.txt', 'claude-question-licence-typed.txt']) {
      const menu = readQuestionMenu(screen(name))
      expect(menu?.options.map(o => o.label), name).toEqual(['MIT', 'GPL-3.0', 'Apache-2.0'])
      expect(menu?.ready, name).toBe(false)
    }
  })

  it('reads no question off a permission menu, the prompt or another dialog, nor a permission menu off a question', () => {
    expect(readQuestionMenu(screen('claude-ask-bash.txt'))).toBeUndefined()
    expect(readQuestionMenu(screen('claude-prompt.txt'))).toBeUndefined()
    expect(readQuestionMenu(screen('claude-trust.txt'))).toBeUndefined()
    expect(readQuestionMenu([])).toBeUndefined()
    expect(readAskMenu(screen('claude-question-colour.txt'))).toBeUndefined()
    expect(readAskMenu(screen('claude-question-review.txt'))).toBeUndefined()
  })

  it('reads no question that is half drawn, numbered wrong, or with no pointer', () => {
    const rows = screen('claude-question-colour.txt')
    const at = (s: string) => rows.findIndex(r => r.includes(s))
    expect(readQuestionMenu(rows.slice(0, at('2. Green')))).toBeUndefined()
    expect(readQuestionMenu(rows.map(r => r.replace('3. Blue', '7. Blue')))).toBeUndefined()
    expect(readQuestionMenu(rows.map(r => r.replace('❯ 1.', '  1.')))).toBeUndefined()
    expect(readQuestionMenu(rows.map(r => r.replace('  2. Green', '❯ 2. Green')))).toBeUndefined()
    // Something else among the options: not this dialog.
    expect(readQuestionMenu([...rows.slice(0, at('2. Green')), 'Some other text', ...rows.slice(at('2. Green'))])).toBeUndefined()
    // The dialog's top edge gone: not read for sure.
    expect(readQuestionMenu(rows.filter((_, i) => i !== at('☐ Colour') - 1))).toBeUndefined()
  })
})

describe('questionKey', () => {
  it('answers an option only while the same question shows it, under the same digit and label, the pointer on an option', () => {
    const colour = readQuestionMenu(screen('claude-question-colour.txt'))!
    const green = colour.options[1]
    expect(questionKey(colour, colour, green)).toBe('2')
    expect(questionKey(readQuestionMenu(screen('claude-question-colour-moved.txt')), colour, green)).toBe('2')
    // The next question is on screen by now: its 2 is another option.
    expect(questionKey(readQuestionMenu(screen('claude-question-sizes.txt')), colour, green)).toBeUndefined()
    expect(questionKey(undefined, colour, green)).toBeUndefined()
    // The pointer on the free answer: the digit would be typed into it.
    const licence = readQuestionMenu(screen('claude-question-licence.txt'))!
    expect(questionKey(licence, licence, licence.options[0])).toBe('1')
    expect(questionKey(readQuestionMenu(screen('claude-question-licence-typed.txt')), licence, licence.options[0])).toBeUndefined()
    const review = readQuestionMenu(screen('claude-question-review.txt'))!
    expect(questionKey(review, review, review.options[0])).toBe('1')
  })

  it('goes on to the next question from a question with answers to tick, in a dialog of several', () => {
    const sizes = readQuestionMenu(screen('claude-question-sizes-ticked.txt'))!
    expect(questionKey(sizes, sizes, sizes.options[1])).toBe('2')
    expect(nextQuestionKey(sizes, sizes)).toBe('\x1b[C')
    const colour = readQuestionMenu(screen('claude-question-colour.txt'))!
    expect(nextQuestionKey(colour, colour)).toBeUndefined()
    expect(nextQuestionKey(readQuestionMenu(screen('claude-question-review.txt')), sizes)).toBeUndefined()
  })
})

describe('readClaudeSuggestion', () => {
  // Claude Code's foot after a turn (2.1.332): the box between two rules, the top one with the
  // session's name, a non-breaking space after its `❯`, and the footer under it.
  const rule = '─'.repeat(80)
  const foot = (box: string[]) => [
    '● step 1 done',
    '',
    `${rule} CORK-231 Play along ─`,
    ...box,
    rule,
    '  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent',
    '',
  ]
  /** The rows with only the characters of `faint` kept, as the renderer reads them. */
  const only = (rows: string[], faint: string[]) => rows.map(r => (faint.includes(r) ? r : ' '.repeat(r.length)))

  it('reads the faint prompt in the empty box', () => {
    const rows = foot(['❯ Do step 2'])
    expect(readClaudeSuggestion(rows, rows.map(r => (r.startsWith('❯') ? '  Do step 2' : ' '.repeat(r.length))))).toBe('Do step 2')
  })

  it('joins a suggestion wrapped onto the rows under it', () => {
    const rows = foot(['❯ Now run the tests and', '  push the branch'])
    expect(readClaudeSuggestion(rows, only(rows, rows.slice(3, 5)))).toBe('Now run the tests and push the branch')
  })

  it('takes typed text for none, even partly faint', () => {
    const rows = foot(['❯ Do step 2'])
    expect(readClaudeSuggestion(rows, only(rows, []))).toBeUndefined()
    expect(readClaudeSuggestion(rows, rows.map(r => (r.startsWith('❯') ? '     step 2' : r)))).toBeUndefined()
  })

  it('finds none in an empty box, a new session placeholder, or a screen with no box', () => {
    const empty = foot(['❯ '])
    expect(readClaudeSuggestion(empty, empty)).toBeUndefined()
    const fresh = foot(['❯ Try "how does <filepath> work?"'])
    expect(readClaudeSuggestion(fresh, fresh)).toBeUndefined()
    const menu = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel']
    expect(readClaudeSuggestion(menu, menu)).toBeUndefined()
  })
})
