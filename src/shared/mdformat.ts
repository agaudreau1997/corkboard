// The description box's formatting help: Slack's shortcuts, the toolbar over the box, and lists
// that carry on when Enter is pressed. All of it only writes Markdown into the text, so the card
// file stays the plain text a person or a Claude session edits by hand.
//
// Each transform takes the box's text and selection and gives back the text and selection after
// it, or null when it has nothing to do there (the key keeps its usual meaning). The renderer turns
// the difference into one replacement (`editOf`) and types it through the textarea, so Ctrl+Z takes
// it back in one step. Pure: the tests and the renderer use it.

/** A textarea's text and its selection. */
export type TextState = { text: string; start: number; end: number }

/** One replacement of a text: `insert` in place of `from`..`to`, then the selection to set. */
export type TextEdit = { from: number; to: number; insert: string; start: number; end: number }

export type InlineFormat = 'bold' | 'italic' | 'strike' | 'code'
export type LineFormat = 'bullet' | 'numbered' | 'quote'
export type Format = InlineFormat | LineFormat | 'codeblock' | 'link'

const MARKS: Record<InlineFormat, string> = { bold: '**', italic: '_', strike: '~~', code: '`' }

/** The formats in the toolbar's order, with their names and Slack's shortcut keys. */
export const FORMATS: readonly { format: Format; name: string; keys: string; label: string }[] = [
  { format: 'bold', name: 'Bold', keys: 'B', label: 'B' },
  { format: 'italic', name: 'Italic', keys: 'I', label: 'I' },
  { format: 'strike', name: 'Strikethrough', keys: 'Shift+X', label: 'S' },
  { format: 'code', name: 'Code', keys: 'Shift+C', label: '</>' },
  { format: 'codeblock', name: 'Code block', keys: 'Alt+Shift+C', label: '{ }' },
  { format: 'link', name: 'Link', keys: 'Shift+U', label: '🔗' },
  { format: 'numbered', name: 'Numbered list', keys: 'Shift+7', label: '1.' },
  { format: 'bullet', name: 'Bulleted list', keys: 'Shift+8', label: '•' },
  { format: 'quote', name: 'Quote', keys: 'Shift+9', label: '❝' },
]

/**
 * The format a key press asks for, or undefined. `mod` is whether the platform's command key is
 * down (Ctrl, or Cmd on macOS) and the other one is not. Read off `code`, the key's place, so
 * Shift+7 is the same key on any layout.
 */
export function formatForKey(e: { code: string; mod: boolean; shift: boolean; alt: boolean }): Format | undefined {
  if (!e.mod) return undefined
  const keys = `${e.alt ? 'Alt+' : ''}${e.shift ? 'Shift+' : ''}${e.code.replace(/^Key|^Digit/, '')}`
  return FORMATS.find(f => f.keys === keys)?.format
}

/** Applies a format to the selection: on, or off when the text there already has it. */
export function applyFormat(s: TextState, format: Format): TextState {
  if (format === 'codeblock') return toggleCodeBlock(s)
  if (format === 'link') return toggleLink(s)
  if (format === 'bullet' || format === 'numbered' || format === 'quote') return toggleLines(s, format)
  return toggleInline(s, format)
}

/** The smallest replacement that turns one state's text into the other's. */
export function editOf(before: string, after: TextState): TextEdit {
  let from = 0
  while (from < before.length && from < after.text.length && before[from] === after.text[from]) from++
  let tail = 0
  while (
    tail < before.length - from &&
    tail < after.text.length - from &&
    before[before.length - 1 - tail] === after.text[after.text.length - 1 - tail]
  )
    tail++
  return { from, to: before.length - tail, insert: after.text.slice(from, after.text.length - tail), start: after.start, end: after.end }
}

// ---- inline formats: a mark on each side ----

/**
 * Wraps the selection in the format's mark, or unwraps it when the marks are already there, just
 * outside the selection or as its own first and last characters. With nothing selected it puts in
 * a pair with the cursor between, and takes an empty pair back out. A selection over several lines
 * gets the marks line by line, as Markdown's emphasis ends at a line's end.
 */
export function toggleInline(s: TextState, format: InlineFormat): TextState {
  const mark = MARKS[format]
  let { start, end } = s
  // A double-click takes the space after a word too: the marks go round the word.
  while (end > start && /\s/.test(s.text[end - 1])) end--
  while (start < end && /\s/.test(s.text[start])) start++
  const selected = s.text.slice(start, end)
  if (selected.includes('\n')) return inlineLines(s, start, end, mark)
  const before = s.text.slice(0, start)
  const after = s.text.slice(end)
  if (before.endsWith(mark) && after.startsWith(mark) && !doubled(before, after, mark)) {
    const text = before.slice(0, -mark.length) + selected + after.slice(mark.length)
    return { text, start: start - mark.length, end: end - mark.length }
  }
  if (selected.length >= 2 * mark.length && selected.startsWith(mark) && selected.endsWith(mark)) {
    const inner = selected.slice(mark.length, -mark.length)
    return { text: before + inner + after, start, end: start + inner.length }
  }
  return { text: before + mark + selected + mark + after, start: start + mark.length, end: end + mark.length }
}

// Italic's `_` inside bold's `__`, or a one-backtick mark against a fence: only a mark that is not
// part of a longer run of the same character counts as this format's.
function doubled(before: string, after: string, mark: string): boolean {
  const c = mark[0]
  return mark.length === 1 && (before.at(-2) === c || after[1] === c)
}

function inlineLines(s: TextState, start: number, end: number, mark: string): TextState {
  const lines = s.text.slice(start, end).split('\n')
  const filled = lines.filter(l => l.trim())
  const on = filled.every(l => l.length >= 2 * mark.length && l.startsWith(mark) && l.endsWith(mark))
  const inner = lines
    .map(l => (!l.trim() ? l : on ? l.slice(mark.length, -mark.length) : l.startsWith(mark) && l.endsWith(mark) && l.length >= 2 * mark.length ? l : mark + l + mark))
    .join('\n')
  return { text: s.text.slice(0, start) + inner + s.text.slice(end), start, end: start + inner.length }
}

// ---- links ----

/**
 * Makes the selection a link's text (`[text]()`, the cursor in the parentheses) or, when it is
 * an address, the link's target (`[](address)`, the cursor in the brackets); nothing selected puts
 * in `[]()`. The selection inside a link's brackets takes the link off and keeps its text.
 */
export function toggleLink(s: TextState): TextState {
  const before = s.text.slice(0, s.start)
  const selected = s.text.slice(s.start, s.end)
  const after = s.text.slice(s.end)
  const target = /^\]\([^)\n]*\)/.exec(after)
  if (before.endsWith('[') && target) {
    const text = before.slice(0, -1) + selected + after.slice(target[0].length)
    return { text, start: s.start - 1, end: s.end - 1 }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(selected)) {
    return { text: `${before}[](${selected})${after}`, start: s.start + 1, end: s.start + 1 }
  }
  const cursor = selected ? s.end + 3 : s.start + 1
  return { text: `${before}[${selected}]()${after}`, start: cursor, end: cursor }
}

// ---- lines: their prefixes, lists and fences ----

const ITEM = /^(\s*)(?:([-*+]) \[[ xX]\] |([-*+]) |(\d+)([.)]) )/
const QUOTE = /^(\s*)> ?/

/** A list item's parts: its indent, its marker, the number of a numbered one. */
export type ListItem = { indent: string; marker: string; bullet?: string; number?: number; delimiter?: string; task: boolean }

/** The list item a line starts, or undefined. */
export function listItem(line: string): ListItem | undefined {
  const m = ITEM.exec(line)
  if (!m) return undefined
  const marker = m[0].slice(m[1].length)
  if (m[4]) return { indent: m[1], marker, number: Number(m[4]), delimiter: m[5], task: false }
  return { indent: m[1], marker, bullet: m[2] ?? m[3], task: !!m[2] }
}

type LineChange = { at: number; remove: number; insert: string }

/** Where each line starts. */
function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

function lineAt(starts: number[], pos: number): number {
  let i = starts.length - 1
  while (i > 0 && starts[i] > pos) i--
  return i
}

/**
 * Applies a change to some lines' starts (replace `remove` characters at column `at` with
 * `insert`), moving the selection with the text: a cursor on the changed part lands after it, and
 * a selection starting at the change starts before it, so whole lines stay selected.
 */
function changeLines(s: TextState, changes: Map<number, LineChange>): TextState {
  const lines = s.text.split('\n')
  const starts = lineStarts(s.text)
  const map = (pos: number, before = false) => {
    let shift = 0
    const at = lineAt(starts, pos)
    for (const [i, c] of changes) if (i < at) shift += c.insert.length - c.remove
    const change = changes.get(at)
    const col = pos - starts[at]
    if (!change || col < change.at || (before && col === change.at)) return pos + shift
    if (col >= change.at + change.remove) return pos + shift + change.insert.length - change.remove
    return starts[at] + shift + change.at + change.insert.length
  }
  for (const [i, c] of changes) lines[i] = lines[i].slice(0, c.at) + c.insert + lines[i].slice(c.at + c.remove)
  return { text: lines.join('\n'), start: map(s.start, s.start !== s.end), end: map(s.end) }
}

/** The lines a selection touches, first and last. A selection ending at a line's start leaves it out. */
function selectedLines(s: TextState): [number, number] {
  const starts = lineStarts(s.text)
  const first = lineAt(starts, s.start)
  let last = lineAt(starts, s.end)
  if (last > first && starts[last] === s.end) last--
  return [first, last]
}

/**
 * Makes the selected lines a bulleted or numbered list, or a quote: each line gets the prefix
 * (a list item's in place of another list's marker), and when every one already has it, it comes
 * off instead. Blank lines are left alone, unless the only line is blank.
 */
export function toggleLines(s: TextState, format: LineFormat): TextState {
  const [first, last] = selectedLines(s)
  const lines = s.text.split('\n')
  let picked = range(first, last).filter(i => lines[i].trim())
  if (!picked.length) picked = range(first, last)
  const has = (line: string) => {
    if (format === 'quote') return QUOTE.test(line)
    const item = listItem(line)
    return !!item && (format === 'numbered' ? item.number !== undefined : item.bullet !== undefined)
  }
  const changes = new Map<number, LineChange>()
  const off = picked.every(i => has(lines[i]))
  picked.forEach((i, n) => {
    const line = lines[i]
    if (format === 'quote') {
      const m = QUOTE.exec(line)
      if (off) changes.set(i, { at: m![1].length, remove: m![0].length - m![1].length, insert: '' })
      else changes.set(i, { at: 0, remove: 0, insert: '> ' })
      return
    }
    const item = listItem(line)
    const indent = item?.indent.length ?? /^\s*/.exec(line)![0].length
    const remove = item?.marker.length ?? 0
    const insert = off ? '' : format === 'bullet' ? '- ' : `${n + 1}. `
    changes.set(i, { at: indent, remove, insert })
  })
  return changeLines(s, changes)
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

/**
 * Puts the selected lines between ``` fences, or takes the fences off when they are right round
 * them (or are their own first and last lines). On a blank line, that is an empty block with the
 * cursor inside.
 */
export function toggleCodeBlock(s: TextState): TextState {
  const [first, last] = selectedLines(s)
  const lines = s.text.split('\n')
  const fence = (i: number) => i >= 0 && i < lines.length && /^\s*```/.test(lines[i])
  const starts = lineStarts(s.text)
  const remove = (a: number, b: number) => {
    // Take lines a and b out; the selection keeps to the text between.
    const cutA = lines[a].length + 1
    const kept = lines.filter((_, i) => i !== a && i !== b)
    const clamp = (pos: number) => Math.max(starts[a], Math.min(pos - cutA, starts[b] - cutA - 1))
    return { text: kept.join('\n'), start: clamp(s.start), end: clamp(s.end) }
  }
  if (fence(first - 1) && fence(last + 1) && !range(first, last).some(fence)) return remove(first - 1, last + 1)
  if (last > first && fence(first) && fence(last)) return remove(first, last)
  const at = starts[first]
  const endAt = starts[last] + lines[last].length
  const text = s.text.slice(0, at) + '```\n' + s.text.slice(at, endAt) + '\n```' + s.text.slice(endAt)
  return { text, start: s.start + 4, end: s.end + 4 }
}

// ---- lists that carry on ----

/**
 * Enter in a list item: a new item below with the same indent and marker (the next number, an
 * unticked box), and the text after the cursor moves into it. On an empty item the list ends:
 * the marker comes off. Null where Enter is a plain new line: not in an item, a selection, or the
 * cursor in the marker.
 */
export function continueList(s: TextState): TextState | null {
  if (s.start !== s.end) return null
  const starts = lineStarts(s.text)
  const i = lineAt(starts, s.start)
  const line = s.text.split('\n')[i]
  const item = listItem(line)
  const col = s.start - starts[i]
  const head = (item?.indent.length ?? 0) + (item?.marker.length ?? 0)
  if (!item || col < head) return null
  if (!line.slice(head).trim()) {
    return { text: s.text.slice(0, starts[i]) + s.text.slice(starts[i] + line.length), start: starts[i], end: starts[i] }
  }
  const marker = item.number !== undefined ? `${item.number + 1}${item.delimiter} ` : `${item.bullet} ${item.task ? '[ ] ' : ''}`
  const rest = s.text.slice(s.start).replace(/^[ \t]+/, '')
  const insert = '\n' + item.indent + marker
  const next: TextState = { text: s.text.slice(0, s.start).replace(/[ \t]+$/, '') + insert + rest, start: 0, end: 0 }
  next.start = next.end = next.text.length - rest.length
  return item.number !== undefined ? renumber(next, i + 1) : next
}

/**
 * Numbers a numbered list's items one after another, from its first item's number: the list at
 * line `at`'s indent that holds that line. Items nested deeper are passed over, and the list ends
 * at a blank line or a line indented less. Lines numbered right already are not touched.
 */
export function renumber(s: TextState, at: number): TextState {
  const lines = s.text.split('\n')
  const item = listItem(lines[at] ?? '')
  if (item?.number === undefined) return s
  const depth = item.indent.length
  const inList = (i: number) => {
    const line = lines[i]
    if (!line?.trim()) return 'end'
    const it = listItem(line)
    const indent = /^\s*/.exec(line)![0].length
    if (indent > depth) return 'nested'
    if (indent === depth && it?.number !== undefined) return 'item'
    return 'end'
  }
  let first = at
  for (let i = at - 1; i >= 0 && inList(i) !== 'end'; i--) if (inList(i) === 'item') first = i
  const changes = new Map<number, LineChange>()
  let n = listItem(lines[first])!.number!
  for (let i = first; i < lines.length && inList(i) !== 'end'; i++) {
    if (inList(i) !== 'item') continue
    const it = listItem(lines[i])!
    const digits = String(it.number).length
    if (it.number !== n) changes.set(i, { at: depth, remove: digits, insert: String(n) })
    n++
  }
  return changes.size ? changeLines(s, changes) : s
}

/**
 * Tab and Shift+Tab on list items: the items the selection touches go one level in (by their
 * marker's width, where Markdown nests them) or out. A numbered item moved in starts its new list
 * at 1 or follows the item above it there; the lists it leaves and joins are numbered again. Null
 * when the selection is on no list item, so Tab moves the focus as usual.
 */
export function indentItems(s: TextState, outdent: boolean): TextState | null {
  const [first, last] = selectedLines(s)
  const lines = s.text.split('\n')
  const items = range(first, last).filter(i => listItem(lines[i]))
  if (!items.length) return null
  let next = s
  for (const i of items) {
    const line = next.text.split('\n')[i]
    const item = listItem(line)!
    const width = item.number !== undefined ? item.marker.length : 2
    const take = outdent ? Math.min(width, item.indent.length) : 0
    if (outdent && !take) continue
    const change: LineChange = outdent ? { at: 0, remove: take, insert: '' } : { at: 0, remove: 0, insert: ' '.repeat(width) }
    // The next item of the list the line leaves, to number that list again after.
    const left = siblingBelow(next.text.split('\n'), i, item.indent.length)
    next = changeLines(next, new Map([[i, change]]))
    if (item.number === undefined) continue
    // Moved, it starts at 1 or carries on from the item above it at its new depth.
    const restart = listItem(next.text.split('\n')[i])!
    next = changeLines(next, new Map([[i, { at: restart.indent.length, remove: String(restart.number).length, insert: '1' }]]))
    next = renumber(next, i)
    if (left !== undefined) {
      // Left first in its list, the next item takes the moved one's number; moved out, the items
      // after it are nested under it now, a new list from 1.
      if (!listAbove(next.text.split('\n'), left, item.indent.length)) {
        const it = listItem(next.text.split('\n')[left])!
        const from = outdent ? 1 : item.number
        next = changeLines(next, new Map([[left, { at: it.indent.length, remove: String(it.number).length, insert: String(from) }]]))
      }
      next = renumber(next, left)
    }
  }
  return next
}

// The next numbered item at a depth below line i, before the list ends.
function siblingBelow(lines: string[], i: number, depth: number): number | undefined {
  for (let j = i + 1; j < lines.length && lines[j].trim(); j++) {
    const indent = /^\s*/.exec(lines[j])![0].length
    if (indent < depth) return undefined
    if (indent === depth) return listItem(lines[j])?.number !== undefined ? j : undefined
  }
  return undefined
}

// Whether a numbered item at a depth comes before line i in the same list.
function listAbove(lines: string[], i: number, depth: number): boolean {
  for (let j = i - 1; j >= 0 && lines[j].trim(); j--) {
    const indent = /^\s*/.exec(lines[j])![0].length
    if (indent < depth) return false
    if (indent === depth) return listItem(lines[j])?.number !== undefined
  }
  return false
}
