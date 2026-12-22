// The card's description box: a CodeMirror editor over the Markdown, drawn as it will read (see
// `@shared/livemarkdown`), so it is edited from something that looks like the preview rather than
// as raw text. The text stays exactly what was typed; only what the editor draws over it changes.
//
// The box's own help is the same as the plain textarea's was: Slack's shortcuts and the toolbar
// (through `apply`), lists that carry on with Enter, Tab to indent an item, images pasted or
// dropped. Each edit goes in as one transaction, so Ctrl+Z takes it back in one step.
//
// An image is a picture here wherever the cursor is, and a line of its own to the cursor: the arrows
// stop on it as a click does, selecting it (outlined), and go on from there. Backspace takes it out
// whole, Enter opens a line under it, and a double-click opens it in the lightbox.

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { EditorSelection, EditorState, Prec, RangeSet, type SelectionRange, Transaction } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  Direction,
  EditorView,
  type KeyBinding,
  placeholder as placeholderText,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, insertNewline, isolateHistory } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { editOf, type TextState } from '@shared/mdformat'
import { aloneOnLine, imageMet, type ImageRange, imagesIn, previewRanges, toggledTask } from '@shared/livemarkdown'
import { imageFiles } from '../images'

export type MarkdownEditorHandle = {
  /** The text and the selection, as the formatting help reads them. */
  textState: () => TextState
  /** Makes the text and selection these, as one step of the undo. */
  apply: (next: TextState) => void
  focus: () => void
}

type Props = {
  value: string
  placeholder: string
  onChange: (text: string) => void
  onBlur: () => void
  /** A key press the box's help handles: the state after it, or null to leave the key be. */
  onKey: (e: KeyboardEvent, s: TextState) => TextState | null
  /** Image files pasted or dropped, and where in the text they go. */
  onImages: (files: File[], at: { start: number; end: number }) => void
  /** An image's URL in the app, from its path in the Markdown; undefined draws it as written. */
  imageSrc: (src: string) => string | undefined
  onOpenImage: (src: string) => void
  /**
   * Whether it takes the keyboard once open, and where its cursor goes: the point clicked on the
   * preview, or the end. A card opened with no description shows the box without focusing it, so
   * Escape still closes the card.
   */
  focusAt?: { x: number; y: number } | 'end' | null
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, Props>(function MarkdownEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  // Read by the editor's handlers, which are made once: the newest props, not the first ones.
  const latest = useRef(props)
  latest.current = props

  useImperativeHandle(ref, () => ({
    textState: () => {
      const v = view.current!
      const r = v.state.selection.main
      return { text: v.state.doc.toString(), start: r.from, end: r.to }
    },
    apply: next => {
      const v = view.current
      if (v) applyState(v, next)
    },
    focus: () => view.current?.focus(),
  }))

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          history(),
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (e, v) => {
                if (e.isComposing) return false
                // Enter on an image starts a line under it, rather than putting one in its place.
                const image = e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && selectedImage(v.state)
                if (image) v.dispatch({ selection: { anchor: image.to } })
                const next = latest.current.onKey(e, stateOf(v))
                if (!next) return false
                e.preventDefault()
                applyState(v, next)
                return true
              },
              paste: (e, v) => {
                const files = imageFiles(e.clipboardData)
                if (!files.length) return false
                e.preventDefault()
                const r = v.state.selection.main
                latest.current.onImages(files, { start: r.from, end: r.to })
                return true
              },
              drop: (e, v) => {
                const files = imageFiles(e.dataTransfer)
                if (!files.length) return false
                e.preventDefault()
                const at = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.doc.length
                latest.current.onImages(files, { start: at, end: at })
                return true
              },
              blur: () => {
                latest.current.onBlur()
                return false
              },
            }),
          ),
          // Enter is the textarea's: a plain new line, a list carried on by `onKey` above.
          keymap.of([{ key: 'Enter', run: insertNewline }, ...imageKeymap, ...historyKeymap, ...defaultKeymap]),
          markdown({ base: markdownLanguage, addKeymap: false }),
          EditorView.lineWrapping,
          placeholderText(latest.current.placeholder),
          EditorView.contentAttributes.of({ 'data-field': 'body', 'aria-label': 'Description', spellcheck: 'true' }),
          livePreview(
            src => latest.current.imageSrc(src),
            src => latest.current.onOpenImage(src),
          ),
          EditorView.updateListener.of(u => {
            if (u.docChanged) latest.current.onChange(u.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = v
    // For the end-to-end test, which reads and sets the text the way it did the textarea's.
    Object.assign(v.dom, { cmView: v })
    const at = latest.current.focusAt
    if (at) {
      const pos = at === 'end' ? null : v.posAtCoords(at)
      v.dispatch({ selection: { anchor: pos ?? v.state.doc.length } })
      v.focus()
    }
    return () => {
      view.current = null
      v.destroy()
    }
  }, [])

  // A Claude session edits the file under us: follow it, off the undo, when it differs.
  useEffect(() => {
    const v = view.current
    if (!v || v.state.doc.toString() === props.value) return
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: props.value },
      annotations: Transaction.addToHistory.of(false),
    })
  }, [props.value])

  return <div ref={host} className="body-input" />
})

const stateOf = (v: EditorView): TextState => {
  const r = v.state.selection.main
  return { text: v.state.doc.toString(), start: r.from, end: r.to }
}

/** Puts a formatting change in as one replacement, an undo step of its own. */
function applyState(v: EditorView, next: TextState) {
  const edit = editOf(v.state.doc.toString(), next)
  v.dispatch({
    changes: edit.from !== edit.to || edit.insert ? { from: edit.from, to: edit.to, insert: edit.insert } : undefined,
    selection: EditorSelection.single(edit.start, edit.end),
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.format')],
    scrollIntoView: true,
  })
  v.focus()
}

/** The image the selection takes, and nothing else: the one the cursor is on. */
function selectedImage(state: EditorState): ImageRange | undefined {
  const { ranges, main } = state.selection
  if (ranges.length > 1 || main.empty) return undefined
  return imagesIn(state, main.from, main.to).find(i => i.from === main.from && i.to === main.to)
}

/**
 * An arrow key, by a line or by a character: onto an image in its way, selected as a click selects
 * it, and from that image on past it. False leaves the key to the editor's usual move.
 */
function moveByImages(v: EditorView, forward: boolean, byLine: boolean): boolean {
  const { state } = v
  const { ranges, main } = state.selection
  const on = selectedImage(state)
  if (ranges.length > 1 || (!main.empty && !on)) return false
  // Where the move is measured from, and the last place of what it leaves behind.
  let start: SelectionRange = main
  let left = main.head
  if (on) {
    const line = state.doc.lineAt(on.from)
    const edge = forward ? on.to : on.from
    const lineEdge = forward ? line.to : line.from
    const alone = aloneOnLine(state, on)
    // With words beside it, the usual move puts the cursor between them and the image.
    if (!byLine && edge !== lineEdge) return false
    left = byLine && alone ? lineEdge : edge
    // By a line, words beside it are the row above or under it: that row is found from its other side.
    const from = byLine && !alone ? (forward ? on.from : on.to) : left
    start = EditorSelection.cursor(from, forward ? -1 : 1, undefined, byLine ? (main.goalColumn ?? 0) : undefined)
  }
  const next = byLine ? v.moveVertically(start, forward) : v.moveByChar(start, forward)
  // Nothing past the image: the usual move leaves the cursor at its edge, to type there.
  if (on && (forward ? next.head <= left : next.head >= left)) return false
  const image = imageMet(state, left, next.head, forward) ?? (byLine ? imageOfLine(state, left, next.head) : undefined)
  if (image) {
    const range = EditorSelection.range(image.from, image.to, byLine ? (next.goalColumn ?? start.goalColumn) : undefined)
    v.dispatch({ selection: EditorSelection.create([range]), effects: EditorView.scrollIntoView(range), userEvent: 'select' })
    return true
  }
  if (!on) return false
  v.dispatch({ selection: EditorSelection.create([next]), scrollIntoView: true, userEvent: 'select' })
  return true
}

/** The image that is all of the line at `to`, when `from` is on another: its bullet or bar is no stop. */
function imageOfLine(state: EditorState, from: number, to: number): ImageRange | undefined {
  const line = state.doc.lineAt(to)
  if (from >= line.from && from <= line.to) return undefined
  return imagesIn(state, line.from, line.to).find(i => aloneOnLine(state, i))
}

/** The arrow keys, stopping on images; left and right go by the way the text runs. */
const imageKeymap: KeyBinding[] = [
  { key: 'ArrowDown', run: v => moveByImages(v, true, true) },
  { key: 'ArrowUp', run: v => moveByImages(v, false, true) },
  { key: 'ArrowRight', run: v => moveByImages(v, leftToRight(v), false) },
  { key: 'ArrowLeft', run: v => moveByImages(v, !leftToRight(v), false) },
]

const leftToRight = (v: EditorView) => v.textDirectionAt(v.state.selection.main.head) === Direction.LTR

/** The editor's drawing of its Markdown, kept current as the text, the cursor and the focus move. */
function livePreview(imageSrc: (src: string) => string | undefined, openImage: (src: string) => void) {
  // The images, which the cursor steps over whole (`atomicRanges`), apart from the rest.
  let atoms: DecorationSet = Decoration.none
  const build = (v: EditorView): DecorationSet => {
    const decos = []
    const images = []
    for (const { from, to } of v.visibleRanges) {
      for (const r of previewRanges(v.state, v.hasFocus, from, to)) {
        if (r.kind === 'line') decos.push(Decoration.line({ class: r.cls }).range(r.at))
        else if (r.from === r.to) continue
        else if (r.kind === 'mark') decos.push(Decoration.mark({ class: r.cls }).range(r.from, r.to))
        else if (r.kind === 'hide') decos.push(Decoration.replace({}).range(r.from, r.to))
        else if (r.kind === 'image') {
          const image = Decoration.replace({ widget: new ImageWidget(r.src, r.alt, imageSrc(r.src), r.selected, openImage) }).range(r.from, r.to)
          decos.push(image)
          images.push(image)
        }
        else if (r.kind === 'bullet') decos.push(Decoration.replace({ widget: new BulletWidget() }).range(r.from, r.to))
        else if (r.kind === 'task') decos.push(Decoration.replace({ widget: new TaskWidget(r.checked, r.from) }).range(r.from, r.to))
        else if (r.kind === 'rule') decos.push(Decoration.replace({ widget: new RuleWidget() }).range(r.from, r.to))
      }
    }
    atoms = Decoration.set(images, true)
    return Decoration.set(decos, true)
  }
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(v: EditorView) {
        this.decorations = build(v)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
          this.decorations = build(u.view)
        }
      }
    },
    {
      decorations: p => p.decorations,
      eventHandlers: {
        // A task's box ticks on the press, before the cursor would land on its line and show `[ ]`.
        mousedown(e, v) {
          const box = (e.target as HTMLElement).closest('.cm-md-task') as HTMLElement | null
          if (!box) return false
          e.preventDefault()
          const at = Number(box.dataset.at)
          const marker = v.state.doc.sliceString(at, at + 3)
          if (!/^\[[ xX]\]$/.test(marker)) return true
          v.dispatch({ changes: { from: at, to: at + 3, insert: toggledTask(marker) }, userEvent: 'input.task' })
          return true
        },
      },
    },
  )
  return [plugin, EditorView.atomicRanges.of(v => (v.plugin(plugin) ? atoms : RangeSet.empty))]
}

/**
 * An image of the description, drawn in place of its Markdown. A click selects its Markdown, so
 * it is cut, copied or deleted whole; a double-click opens it in the lightbox. One not on this
 * machine (yet) shows its path. The editor measures again once it has loaded, as its height is
 * only known then.
 */
class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly url: string | undefined,
    readonly selected: boolean,
    readonly open: (src: string) => void,
  ) {
    super()
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.url === this.url && other.alt === this.alt && other.selected === this.selected
  }
  // Selecting it only marks the box: the picture isn't loaded again.
  updateDOM(dom: HTMLElement, _v: EditorView, from: WidgetType) {
    if (!(from instanceof ImageWidget) || from.src !== this.src || from.url !== this.url || from.alt !== this.alt) return false
    dom.classList.toggle('selected', this.selected)
    return true
  }
  toDOM(v: EditorView) {
    // The widget's own element stays put: the picture is swapped inside it, as the editor would
    // read a change to its root as an edit of the text.
    const box = document.createElement('span')
    box.className = 'cm-md-imagebox'
    box.classList.toggle('selected', this.selected)
    const missing = () => {
      const span = document.createElement('span')
      span.className = 'image-missing'
      span.title = 'The image is not in the board repo on this machine (yet)'
      span.textContent = `Image not here yet: ${this.src}`
      return span
    }
    if (!this.url && !/^https?:\/\//.test(this.src)) {
      box.append(missing())
      return box
    }
    const img = document.createElement('img')
    img.className = 'cm-md-image zoomable'
    img.src = this.url ?? this.src
    img.alt = this.alt
    img.title = 'Double-click to open the image'
    img.onload = () => v.requestMeasure()
    img.onerror = () => {
      img.replaceWith(missing())
      v.requestMeasure()
    }
    // The box, picture or path, is the image's Markdown to the cursor.
    box.onmousedown = e => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      if (e.detail >= 2 && (e.target as HTMLElement).closest('img')) {
        this.open(this.src)
        return
      }
      const from = v.posAtDOM(box)
      const to = imagesIn(v.state, from, from).find(i => i.from === from)?.to ?? from
      v.focus()
      v.dispatch({ selection: EditorSelection.single(from, to), userEvent: 'select.pointer' })
    }
    box.append(img)
    return box
  }
  ignoreEvent() {
    return true
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-bullet'
    span.textContent = '•'
    return span
  }
}

class TaskWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly at: number,
  ) {
    super()
  }
  eq(other: TaskWidget) {
    return other.checked === this.checked && other.at === this.at
  }
  toDOM() {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'cm-md-task'
    box.checked = this.checked
    box.tabIndex = -1
    box.dataset.at = String(this.at)
    box.setAttribute('aria-label', this.checked ? 'Done: click to untick' : 'Not done: click to tick')
    return box
  }
  ignoreEvent() {
    return false
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const hr = document.createElement('span')
    hr.className = 'cm-md-rule'
    return hr
  }
}
