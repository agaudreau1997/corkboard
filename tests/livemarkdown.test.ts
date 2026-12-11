import { describe, expect, it } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { previewRanges, toggledTask, type PreviewRange } from '../src/shared/livemarkdown'

// A document with the cursor written in as |; none, and the editor has no focus.
function ranges(marked: string): { text: string; out: PreviewRange[] } {
  const caret = marked.indexOf('|')
  const text = marked.replace('|', '')
  const state = EditorState.create({
    doc: text,
    selection: caret >= 0 ? EditorSelection.cursor(caret) : undefined,
    extensions: [markdown({ base: markdownLanguage })],
  })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return { text, out: previewRanges(state, caret >= 0) }
}

// What a document reads as with its hidden ranges taken out.
function shown(marked: string): string {
  const { text, out } = ranges(marked)
  const hidden = out.filter(r => r.kind === 'hide').sort((a, b) => b.from - a.from)
  let s = text
  for (const h of hidden) s = s.slice(0, h.from) + s.slice(h.to)
  return s
}

const classes = (marked: string) =>
  ranges(marked)
    .out.filter(r => r.kind === 'mark' || r.kind === 'line')
    .map(r => r.cls)

describe('previewRanges', () => {
  it('hides the marks of every format while the editor is not focused', () => {
    expect(shown('# Head\n\nSome **bold**, _it_, ~~gone~~ and `code`.')).toBe('Head\n\nSome bold, it, gone and code.')
  })

  it('draws each format with its class', () => {
    const cls = classes('# Head\n\n**b** _i_ ~~s~~ `c`')
    for (const c of ['cm-md-h1', 'cm-md-strong', 'cm-md-em', 'cm-md-strike', 'cm-md-code']) expect(cls).toContain(c)
  })

  it('shows the Markdown of what the cursor is in, and of nothing else', () => {
    expect(shown('Some **bo|ld** and _it_')).toBe('Some **bold** and it')
    expect(shown('# He|ad\n\n## Two')).toBe('# Head\n\nTwo')
  })

  it("shows a link as its words, its URL where the cursor is", () => {
    expect(shown('See [the docs](https://example.com "Title") now')).toBe('See the docs now')
    expect(shown('See [the d|ocs](https://example.com) now')).toBe('See [the docs](https://example.com) now')
    expect(classes('[a](b)')).toContain('cm-md-link')
  })

  it('keeps formatting inside a link', () => {
    expect(shown('[**bold** link](u)')).toBe('bold link')
  })

  it('draws an image in place of its Markdown, and shows the Markdown under the cursor', () => {
    const { out } = ranges('Look: ![a cat](CORK-1/cat.png)')
    expect(out).toContainEqual({ kind: 'image', from: 6, to: 30, src: 'CORK-1/cat.png', alt: 'a cat' })
    expect(ranges('Look: ![a cat](CORK-1/c|at.png)').out.some(r => r.kind === 'image')).toBe(false)
  })

  it("draws a quote's lines with a bar and hides its >", () => {
    expect(shown('> one\n> two')).toBe('one\ntwo')
    expect(classes('> one\n> two').filter(c => c === 'cm-md-quote')).toHaveLength(2)
  })

  it("draws bullets and task boxes, except on the cursor's line", () => {
    const { out } = ranges('- [ ] todo\n- [x] done\n- plain')
    expect(out.filter(r => r.kind === 'bullet')).toHaveLength(3)
    expect(out.filter(r => r.kind === 'task').map(r => r.kind === 'task' && r.checked)).toEqual([false, true])
    const typing = ranges('- [ ] to|do\n- plain').out
    expect(typing.filter(r => r.kind === 'bullet')).toHaveLength(1)
    expect(typing.filter(r => r.kind === 'task')).toHaveLength(0)
  })

  it('leaves a numbered list as typed, its numbers dimmed', () => {
    expect(shown('1. one\n2. two')).toBe('1. one\n2. two')
    expect(classes('1. one')).toContain('cm-md-listmark')
  })

  it('draws a code block in mono and leaves its fences, and what is in it, as typed', () => {
    const doc = '```js\nconst **x** = 1\n```'
    expect(shown(doc)).toBe(doc)
    expect(classes(doc).filter(c => c === 'cm-md-codeblock')).toHaveLength(3)
  })

  it('draws a rule as a line', () => {
    expect(ranges('a\n\n---\n\nb').out.some(r => r.kind === 'rule')).toBe(true)
  })
})

describe('toggledTask', () => {
  it('ticks an empty box and unticks a ticked one', () => {
    expect(toggledTask('[ ]')).toBe('[x]')
    expect(toggledTask('[x]')).toBe('[ ]')
    expect(toggledTask('[X]')).toBe('[ ]')
  })
})
