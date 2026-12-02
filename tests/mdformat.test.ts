import { describe, expect, it } from 'vitest'
import {
  applyFormat,
  continueList,
  editOf,
  formatForKey,
  indentItems,
  renumber,
  type Format,
  type TextState,
} from '../src/shared/mdformat'

// A text with its selection written in: ‹ and › round a selection, | for a cursor.
function st(marked: string): TextState {
  const caret = marked.indexOf('|')
  if (caret >= 0) return { text: marked.replace('|', ''), start: caret, end: caret }
  const start = marked.indexOf('‹')
  const end = marked.indexOf('›') - 1
  return { text: marked.replace('‹', '').replace('›', ''), start, end }
}
function show(s: TextState | null): string | null {
  if (!s) return null
  if (s.start === s.end) return s.text.slice(0, s.start) + '|' + s.text.slice(s.start)
  return s.text.slice(0, s.start) + '‹' + s.text.slice(s.start, s.end) + '›' + s.text.slice(s.end)
}
const fmt = (marked: string, format: Format) => show(applyFormat(st(marked), format))

describe('inline formats', () => {
  it('wraps a selection and keeps it selected', () => {
    expect(fmt('a ‹word› b', 'bold')).toBe('a **‹word›** b')
    expect(fmt('a ‹word› b', 'italic')).toBe('a _‹word›_ b')
    expect(fmt('a ‹word› b', 'strike')).toBe('a ~~‹word›~~ b')
    expect(fmt('a ‹word› b', 'code')).toBe('a `‹word›` b')
  })

  it('leaves the spaces a double-click takes outside the marks', () => {
    expect(fmt('a ‹word ›b', 'bold')).toBe('a **‹word›** b')
  })

  it('puts in a pair with the cursor between, and takes an empty pair back out', () => {
    expect(fmt('a |b', 'bold')).toBe('a **|**b')
    expect(fmt('a **|**b', 'bold')).toBe('a |b')
  })

  it('takes the marks off when pressed again, round the selection or in it', () => {
    expect(fmt('a **‹word›** b', 'bold')).toBe('a ‹word› b')
    expect(fmt('a ‹**word**› b', 'bold')).toBe('a ‹word› b')
    expect(fmt('a ~~‹word›~~ b', 'strike')).toBe('a ‹word› b')
  })

  it('does not read bold as italic nor a fence as inline code', () => {
    expect(fmt('__‹word›__', 'italic')).toBe('___‹word›___')
    expect(fmt('``‹x›``', 'code')).toBe('```‹x›```')
  })

  it('marks a selection over several lines line by line, and unmarks it', () => {
    expect(fmt('‹one\n\ntwo›', 'bold')).toBe('‹**one**\n\n**two**›')
    expect(fmt('‹**one**\n**two**›', 'bold')).toBe('‹one\ntwo›')
  })
})

describe('links', () => {
  it('makes a selection the text, the cursor in the parentheses', () => {
    expect(fmt('see ‹the docs› now', 'link')).toBe('see [the docs](|) now')
  })
  it('makes an address the target, the cursor in the brackets', () => {
    expect(fmt('‹https://example.com/a›', 'link')).toBe('[|](https://example.com/a)')
  })
  it('puts in an empty link, and takes it off again', () => {
    expect(fmt('a |', 'link')).toBe('a [|]()')
    expect(fmt('a [|]()', 'link')).toBe('a |')
    expect(fmt('[‹docs›](https://x.y)', 'link')).toBe('‹docs›')
  })
})

describe('line formats', () => {
  it('prefixes the line the cursor is on', () => {
    expect(fmt('one\ntw|o', 'bullet')).toBe('one\n- tw|o')
    expect(fmt('|', 'bullet')).toBe('- |')
    expect(fmt('tw|o', 'quote')).toBe('> tw|o')
  })

  it('prefixes each line of a selection, numbering them, past the blank ones', () => {
    expect(fmt('‹one\n\ntwo\nthree›', 'numbered')).toBe('‹1. one\n\n2. two\n3. three›')
    expect(fmt('‹one\ntwo›\nthree', 'quote')).toBe('‹> one\n> two›\nthree')
  })

  it('leaves out a line the selection only reaches the start of', () => {
    expect(fmt('‹one\n›two', 'bullet')).toBe('‹- one\n›two')
  })

  it('takes the prefix off when every line has it', () => {
    expect(fmt('‹- one\n- two›', 'bullet')).toBe('‹one\ntwo›')
    expect(fmt('‹1. one\n2. two›', 'numbered')).toBe('‹one\ntwo›')
    expect(fmt('> a|b', 'quote')).toBe('a|b')
  })

  it('turns one kind of list into the other, keeping the indent', () => {
    expect(fmt('‹- one\n  - two›', 'numbered')).toBe('‹1. one\n  2. two›')
    expect(fmt('‹1. one\n2. two›', 'bullet')).toBe('‹- one\n- two›')
  })

  it('fences a code block round the lines, and takes the fences off', () => {
    expect(fmt('a\n‹x = 1\ny = 2›\nb', 'codeblock')).toBe('a\n```\n‹x = 1\ny = 2›\n```\nb')
    expect(fmt('a\n```\n‹x = 1\ny = 2›\n```\nb', 'codeblock')).toBe('a\n‹x = 1\ny = 2›\nb')
    expect(fmt('‹```\nx\n```›', 'codeblock')).toBe('‹x›')
    expect(fmt('a\n|', 'codeblock')).toBe('a\n```\n|\n```')
    expect(fmt('a\n```\n|\n```', 'codeblock')).toBe('a\n|')
  })
})

describe('lists that carry on', () => {
  const enter = (marked: string) => show(continueList(st(marked)))

  it('starts the next item with the same marker and indent', () => {
    expect(enter('- one|')).toBe('- one\n- |')
    expect(enter('  * one|')).toBe('  * one\n  * |')
    expect(enter('- [x] done|')).toBe('- [x] done\n- [ ] |')
  })

  it('numbers the next item and the ones after it', () => {
    expect(enter('1. one|')).toBe('1. one\n2. |')
    expect(enter('1. one|\n2. two\n   - sub\n3. three')).toBe('1. one\n2. |\n3. two\n   - sub\n4. three')
    expect(enter('3) c|')).toBe('3) c\n4) |')
  })

  it('moves the text after the cursor into the new item', () => {
    expect(enter('- one| two')).toBe('- one\n- |two')
  })

  it('ends the list on an empty item', () => {
    expect(enter('- one\n- |')).toBe('- one\n|')
    expect(enter('- one\n  2. |\nafter')).toBe('- one\n|\nafter')
  })

  it('leaves Enter alone outside a list, in a marker, or with a selection', () => {
    expect(enter('plain|')).toBeNull()
    expect(enter('-| one')).toBeNull()
    expect(continueList(st('- ‹one›'))).toBeNull()
  })
})

describe('renumber', () => {
  it('numbers a list from its first item, past nested lines, up to a blank line', () => {
    const s = st('|')
    s.text = '4. a\n9. b\n   1. x\n   5. y\n1. c\n\n7. d'
    expect(renumber(s, 1).text).toBe('4. a\n5. b\n   1. x\n   5. y\n6. c\n\n7. d')
    expect(renumber(s, 3).text).toBe('4. a\n9. b\n   1. x\n   2. y\n1. c\n\n7. d')
  })
  it('leaves a list numbered right as it was', () => {
    const s = st('1. a\n2. b|')
    expect(renumber(s, 0)).toBe(s)
  })
})

describe('indent and outdent', () => {
  const tab = (marked: string, out = false) => show(indentItems(st(marked), out))

  it('moves a bulleted item in and out by its marker', () => {
    expect(tab('- a\n- b|')).toBe('- a\n  - b|')
    expect(tab('- a\n  - b|', true)).toBe('- a\n- b|')
    expect(tab('- a|', true)).toBe('- a|')
  })

  it('starts a numbered item moved in at 1 and numbers the list it left', () => {
    expect(tab('1. a\n2. b|\n3. c')).toBe('1. a\n   1. b|\n2. c')
    expect(tab('1. a\n   1. b\n2. c|')).toBe('1. a\n   1. b\n   2. c|')
  })

  it('carries a numbered item moved out on in the list it joins', () => {
    expect(tab('1. a\n   1. b|\n2. c', true)).toBe('1. a\n2. b|\n3. c')
    expect(tab('1. a\n   1. b\n   2. c|\n   3. d\n2. e', true)).toBe('1. a\n   1. b\n2. c|\n   1. d\n3. e')
  })

  it('moves every item of a selection', () => {
    expect(tab('- a\n‹- b\n- c›')).toBe('- a\n‹  - b\n  - c›')
    expect(tab('1. a\n‹2. b\n3. c›')).toBe('1. a\n‹   1. b\n   2. c›')
  })

  it('leaves Tab alone off a list', () => {
    expect(tab('plain|')).toBeNull()
  })
})

describe('keys and edits', () => {
  it("reads Slack's shortcuts off the key's place", () => {
    const key = (code: string, shift = false, alt = false) => formatForKey({ code, mod: true, shift, alt })
    expect(key('KeyB')).toBe('bold')
    expect(key('KeyI')).toBe('italic')
    expect(key('KeyX', true)).toBe('strike')
    expect(key('KeyC', true)).toBe('code')
    expect(key('KeyC', true, true)).toBe('codeblock')
    expect(key('Digit7', true)).toBe('numbered')
    expect(key('Digit8', true)).toBe('bullet')
    expect(key('Digit9', true)).toBe('quote')
    expect(key('KeyU', true)).toBe('link')
    expect(key('KeyC')).toBeUndefined()
    expect(formatForKey({ code: 'KeyB', mod: false, shift: false, alt: false })).toBeUndefined()
  })

  it('makes one small replacement of a change', () => {
    const after = applyFormat(st('a ‹word› b'), 'bold')
    expect(editOf('a word b', after)).toEqual({ from: 2, to: 6, insert: '**word**', start: 4, end: 8 })
    expect(editOf('abc', { text: 'abc', start: 1, end: 1 })).toEqual({ from: 3, to: 3, insert: '', start: 1, end: 1 })
  })
})
