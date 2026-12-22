// What the description editor shows over its Markdown: a heading large, bold text bold, a link as
// its words, an image as the picture, and so on, while the text itself stays the Markdown that was
// typed (the card file is still the plain text a person or a Claude session edits by hand).
//
// The marks that spell a format out (`**`, `#`, `](url)`) are hidden, except where the cursor is:
// a line being worked on shows its Markdown, the way Obsidian's live preview does, so nothing is
// typed blind. With the box unfocused, everything is shown formatted. Two things are drawn even
// there: an image stays the picture (it is selected whole, not edited as text), and a bullet shows
// as soon as its `- ` is typed.
//
// The cursor moves over a picture as over a line of text: it stops on it, the picture selected, and
// goes on from there. `imageMet` says which picture a move stops on.
//
// This reads the editor's syntax tree into plain ranges; the renderer turns them into CodeMirror
// decorations. Pure (no DOM): the tests read a document's ranges straight off an EditorState.

import type { EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'

/** One thing the editor draws over its text. */
export type PreviewRange =
  /** A class on a whole line, at its start: a heading's size, a quote's bar, an image on its own. */
  | { kind: 'line'; at: number; cls: string }
  /** A class over some text: bold, italic, a link's words, a mark shown dimmed. */
  | { kind: 'mark'; from: number; to: number; cls: string }
  /** Markdown that spells a format out, hidden while the cursor is elsewhere. */
  | { kind: 'hide'; from: number; to: number }
  /** An image, drawn in place of its Markdown, and `selected` when a selection takes it whole. */
  | { kind: 'image'; from: number; to: number; src: string; alt: string; selected: boolean }
  /** A bulleted list's `-`, drawn as a bullet. */
  | { kind: 'bullet'; from: number; to: number }
  /** A task's `[ ]` or `[x]`, drawn as a checkbox. */
  | { kind: 'task'; from: number; to: number; checked: boolean }
  /** A horizontal rule's `---`, drawn as a line. */
  | { kind: 'rule'; from: number; to: number }

const INLINE: Record<string, string> = {
  StrongEmphasis: 'cm-md-strong',
  Emphasis: 'cm-md-em',
  Strikethrough: 'cm-md-strike',
  InlineCode: 'cm-md-code',
}

const INLINE_MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark'])

/**
 * The ranges to draw for the part of the document from `from` to `to`. `focused` says whether the
 * editor has the keyboard: only then does the cursor's place show its Markdown.
 */
export function previewRanges(state: EditorState, focused: boolean, from = 0, to = state.doc.length): PreviewRange[] {
  const out: PreviewRange[] = []
  const doc = state.doc
  const ranges = focused ? state.selection.ranges : []
  // A node is being worked on when a selection touches it, its edges included.
  const touched = (a: number, b: number) => ranges.some(r => r.from <= b && r.to >= a)
  // A line is being worked on when a selection touches any of it.
  const onLine = (pos: number) => {
    const line = doc.lineAt(pos)
    return touched(line.from, line.to)
  }
  const lines = (a: number, b: number, cls: string) => {
    for (let n = doc.lineAt(a).number, last = doc.lineAt(b).number; n <= last; n++) out.push({ kind: 'line', at: doc.line(n).from, cls })
  }
  // A selection takes a node whole when it is not empty and spans it all.
  const whole = (a: number, b: number) => ranges.some(r => !r.empty && r.from <= a && r.to >= b)
  // A list's mark has been typed once a space follows it: `-` alone may still become `---`.
  const spaced = (b: number) => /^[ \t]/.test(doc.sliceString(b, b + 1))
  // The `- ` being typed under a paragraph line is a setext heading's underline to the parser,
  // which would draw the line above as a heading until the item has words. Under the cursor, a
  // lone `-` is taken for the list it is about to be.
  const typingItem = (heading: { from: number; to: number }) => {
    const line = doc.lineAt(heading.to)
    return line.from > heading.from && onLine(line.from) && /^ {0,3}-[ \t]*$/.test(line.text)
  }

  // The space after a mark that opens a line (`# `, `> `), hidden with it.
  const withSpace = (b: number) => (doc.sliceString(b, b + 1) === ' ' ? b + 1 : b)

  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      const name = node.name
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
      if (heading) {
        if (!(heading[1] === '2' && name.startsWith('Setext') && typingItem(node))) lines(node.from, node.from, `cm-md-h${heading[1]}`)
        return
      }
      if (name === 'HeaderMark') {
        const parent = node.node.parent
        if (parent?.name === 'SetextHeading2' && typingItem(parent)) {
          if (spaced(node.to)) out.push({ kind: 'bullet', from: node.from, to: node.to })
          else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-listmark' })
          return
        }
        // A setext heading's underline stays as typed; an ATX heading's #s go with their space.
        if (parent?.name.startsWith('ATX') && !onLine(node.from)) out.push({ kind: 'hide', from: node.from, to: withSpace(node.to) })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return
      }
      if (INLINE[name]) {
        out.push({ kind: 'mark', from: node.from, to: node.to, cls: INLINE[name] })
        return
      }
      if (INLINE_MARKS.has(name)) {
        const parent = node.node.parent
        // A code block's fences are lines of their own, shown dimmed rather than hidden.
        if (parent && INLINE[parent.name] && !touched(parent.from, parent.to)) out.push({ kind: 'hide', from: node.from, to: node.to })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return
      }
      if (name === 'Image') {
        // Always the picture, the cursor or not: the editor steps over it as one piece.
        const url = node.node.getChild('URL')
        const text = doc.sliceString(node.from, node.to)
        const alt = /^!\[([^\]]*)\]/.exec(text)?.[1] ?? ''
        if (url) {
          out.push({ kind: 'image', from: node.from, to: node.to, src: doc.sliceString(url.from, url.to), alt, selected: whole(node.from, node.to) })
          if (aloneOnLine(state, node)) lines(node.from, node.from, 'cm-md-imageline')
        } else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return false
      }
      if (name === 'Link') {
        const open = touched(node.from, node.to)
        // The link's words, from just after `[` to just before `]`.
        const marks = node.node.getChildren('LinkMark')
        const close = marks.find(m => doc.sliceString(m.from, m.to) === ']')
        if (marks[0] && close) out.push({ kind: 'mark', from: marks[0].to, to: close.from, cls: 'cm-md-link' })
        if (open) {
          for (const m of marks) out.push({ kind: 'mark', from: m.from, to: m.to, cls: 'cm-md-mark' })
          const url = node.node.getChild('URL')
          if (url) out.push({ kind: 'mark', from: url.from, to: url.to, cls: 'cm-md-mark' })
        } else if (marks[0] && close) {
          out.push({ kind: 'hide', from: marks[0].from, to: marks[0].to })
          if (close.from < node.to) out.push({ kind: 'hide', from: close.from, to: node.to })
        }
        // On into its words, which may be bold or code; its marks and URL are done.
        return
      }
      if (name === 'LinkMark' || name === 'LinkTitle') return
      if (name === 'URL' && node.node.parent?.name === 'Link') return
      if (name === 'URL' || name === 'Autolink') {
        out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-link' })
        return false
      }
      if (name === 'Blockquote') {
        lines(node.from, node.to, 'cm-md-quote')
        return
      }
      if (name === 'QuoteMark') {
        if (!onLine(node.from)) out.push({ kind: 'hide', from: node.from, to: withSpace(node.to) })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return
      }
      if (name === 'FencedCode' || name === 'CodeBlock') {
        lines(node.from, node.to, 'cm-md-codeblock')
        return
      }
      if (name === 'CodeInfo') {
        out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return
      }
      if (name === 'ListMark') {
        const bullet = node.node.parent?.parent?.name === 'BulletList'
        if (bullet && (!onLine(node.from) || spaced(node.to))) out.push({ kind: 'bullet', from: node.from, to: node.to })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-listmark' })
        return
      }
      if (name === 'TaskMarker') {
        const checked = /x/i.test(doc.sliceString(node.from, node.to))
        if (!onLine(node.from)) out.push({ kind: 'task', from: node.from, to: node.to, checked })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-listmark' })
        return
      }
      if (name === 'HorizontalRule') {
        if (!onLine(node.from)) out.push({ kind: 'rule', from: node.from, to: node.to })
        else out.push({ kind: 'mark', from: node.from, to: node.to, cls: 'cm-md-mark' })
        return
      }
      if (name === 'Table') {
        lines(node.from, node.to, 'cm-md-table')
        return false
      }
      return
    },
  })
  return out
}

/** Where an image's Markdown is in the text. */
export type ImageRange = { from: number; to: number }

/** The images drawn as pictures that touch the text from `from` to `to`, in order. */
export function imagesIn(state: EditorState, from: number, to: number): ImageRange[] {
  const out: ImageRange[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== 'Image') return
      if (node.node.getChild('URL')) out.push({ from: node.from, to: node.to })
      return false
    },
  })
  return out
}

/** The marks that may open an image's line and leave it the image's own: a quote's, an item's, a task's. */
const LINE_MARKS = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?$/

/** Whether an image has its line to itself, a list's or a quote's mark aside: it is that line, then. */
export function aloneOnLine(state: EditorState, image: ImageRange): boolean {
  const line = state.doc.lineAt(image.from)
  return LINE_MARKS.test(state.doc.sliceString(line.from, image.from)) && !state.doc.sliceString(image.to, line.to).trim()
}

/**
 * The image a move of the cursor from `start` to `target` stops on: the first one it would step
 * over, or come up against with nothing in between to stop at. None, and the move is as it was.
 * `forward` is the way it goes, which a move with nowhere to go doesn't show.
 */
export function imageMet(state: EditorState, start: number, target: number, forward: boolean): ImageRange | undefined {
  const { doc } = state
  if (forward) {
    return imagesIn(state, start, target).find(i => {
      if (i.from < start) return false
      return i.to <= target || LINE_MARKS.test(doc.sliceString(Math.max(start, doc.lineAt(i.from).from), i.from))
    })
  }
  return imagesIn(state, target, start).reverse().find(i => {
    if (i.to > start) return false
    return i.from >= target || !doc.sliceString(i.to, Math.min(start, doc.lineAt(i.to).to)).trim()
  })
}

/** The text of a task's marker once its box is clicked: ticked, or unticked. */
export function toggledTask(marker: string): string {
  return /x/i.test(marker) ? '[ ]' : '[x]'
}
