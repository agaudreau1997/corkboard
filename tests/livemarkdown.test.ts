import { describe, expect, it } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { imageMet, previewRanges, toggledTask, type PreviewRange } from '../src/shared/livemarkdown'

// A document with the cursor written in as |, or a selection as two; none, and the editor has no
// focus.
function ranges(marked: string): { text: string; out: PreviewRange[] } {
  const caret = marked.indexOf('|')
  const { text, state } = parsed(marked)
  return { text, out: previewRanges(state, caret >= 0) }
}

function parsed(marked: string): { text: string; state: EditorState } {
  const caret = marked.indexOf('|')
  const end = marked.indexOf('|', caret + 1)
  const text = marked.replaceAll('|', '')
  const state = EditorState.create({
    doc: text,
    selection: caret < 0 ? undefined : end < 0 ? EditorSelection.cursor(caret) : EditorSelection.single(caret, end - 1),
    extensions: [markdown({ base: markdownLanguage })],
  })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return { text, state }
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

// The image a move stops on, from the first | to the second (or back, from the second to the first).
function met(marked: string, forward = true): string | undefined {
  const { text, state } = parsed(marked)
  const { from, to } = state.selection.main
  const image = forward ? imageMet(state, from, to, true) : imageMet(state, to, from, false)
  return image && text.slice(image.from, image.to)
}

describe('imageMet', () => {
  it('stops a move on the image it would step over or come up against', () => {
    expect(met('On|e\n|![](a.png)\nTwo')).toBe('![](a.png)')
    expect(met('On|e\n![](a.png)|\nTwo')).toBe('![](a.png)')
    expect(met('One\n|![](a.png)\nTw|o', false)).toBe('![](a.png)')
    expect(met('One\n![](a.png)|\nTw|o', false)).toBe('![](a.png)')
  })

  it('stops on the nearest of several, whichever way it goes', () => {
    expect(met('|One\n![](a.png)\n![](b.png)\nTwo|')).toBe('![](a.png)')
    expect(met('|One\n![](a.png)\n![](b.png)\nTwo|', false)).toBe('![](b.png)')
    // From one image's end, the next: never the one it leaves.
    expect(met('![](a.png)|\n|![](b.png)')).toBe('![](b.png)')
    expect(met('![](a.png)|\n|![](b.png)', false)).toBe('![](a.png)')
  })

  it('comes to the image past the mark that opens its line', () => {
    expect(met('|One\n- |![](a.png)')).toBe('![](a.png)')
    expect(met('|One\n> |![](a.png)')).toBe('![](a.png)')
  })

  it('leaves a move alone that stops at the words before an image, or meets none', () => {
    expect(met('|Look: |![](a.png)')).toBeUndefined()
    expect(met('![](a.png)| there|', false)).toBeUndefined()
    expect(met('|One\n|\n![](a.png)')).toBeUndefined()
    expect(met('|One| [link](a.png)')).toBeUndefined()
  })

  it('goes nowhere from the edge of the text an image is at', () => {
    const { state } = parsed('![](a.png)')
    expect(imageMet(state, 0, 0, false)).toBeUndefined()
    expect(imageMet(state, 10, 10, true)).toBeUndefined()
  })
})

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

  it('draws an image in place of its Markdown, the cursor on its line or not', () => {
    const image = { kind: 'image', from: 6, to: 30, src: 'CORK-1/cat.png', alt: 'a cat' }
    expect(ranges('Look: ![a cat](CORK-1/cat.png)').out).toContainEqual({ ...image, selected: false })
    expect(ranges('Look: |![a cat](CORK-1/cat.png)').out).toContainEqual({ ...image, selected: false })
    expect(ranges('Look: ![a cat](CORK-1/c|at.png)').out).toContainEqual({ ...image, selected: false })
    expect(ranges('Look: ![a cat](CORK-1/cat.png)|').out.filter(r => r.kind === 'mark')).toEqual([])
  })

  it('marks an image selected when a selection takes it whole', () => {
    const selected = (marked: string) => ranges(marked).out.some(r => r.kind === 'image' && r.selected)
    expect(selected('Look: |![a cat](CORK-1/cat.png)|')).toBe(true)
    expect(selected('|Look: ![a cat](CORK-1/cat.png) now|')).toBe(true)
    expect(selected('Look: |![a cat](CORK-1/cat|.png)')).toBe(false)
  })

  it('makes a line of an image that has it to itself, a list or quote mark aside', () => {
    const imageLines = (marked: string) => classes(marked).filter(c => c === 'cm-md-imageline').length
    expect(imageLines('One\n![](a.png)\n![](b.png)\nTwo')).toBe(2)
    expect(imageLines('- ![](a.png)\n- [ ] ![](b.png)\n\n1. ![](c.png)\n\n> ![](d.png)')).toBe(4)
    expect(imageLines('Look: ![](a.png)\n\n![](a.png) there\n\n![](a.png) ![](b.png)')).toBe(0)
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
    expect(typing.filter(r => r.kind === 'bullet')).toHaveLength(2)
    expect(typing.filter(r => r.kind === 'task')).toHaveLength(0)
  })

  it('draws the bullet as soon as `- ` is typed, the cursor on its line', () => {
    const bullets = (marked: string) => ranges(marked).out.filter(r => r.kind === 'bullet')
    expect(bullets('- |')).toEqual([{ kind: 'bullet', from: 0, to: 1 }])
    expect(bullets('* wor|d')).toHaveLength(1)
    // A lone `-` may still become a rule, so it waits for its space.
    expect(bullets('-|')).toHaveLength(0)
  })

  it('takes a `- ` typed under a paragraph line for the item it is about to be', () => {
    // To the parser, the line above is a heading underlined by the `-`.
    expect(classes('Some words\n- |')).not.toContain('cm-md-h2')
    expect(ranges('Some words\n- |').out).toContainEqual({ kind: 'bullet', from: 11, to: 12 })
    expect(classes('Some words\n-|')).not.toContain('cm-md-h2')
    // Away from the cursor, or a longer underline, it is the heading it reads as.
    expect(classes('Some words\n- ')).toContain('cm-md-h2')
    expect(classes('Some words\n---|')).toContain('cm-md-h2')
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
