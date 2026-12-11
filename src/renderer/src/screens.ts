// What each session's terminal shows, for the Conversation view to read: its ask's buttons only
// answer a menu read off the screen (src/shared/ptyinput.ts). Every session's xterm stays mounted
// while another view shows (SessionView.tsx), and goes on drawing what the program writes, so its
// screen is the program's own even when nobody looks at it. An xterm adds itself here while it is
// mounted; a session with none in this window has no screen to read, and so no buttons.

import type { Terminal } from '@xterm/xterm'

const terminals = new Map<string, Terminal>()
const listeners = new Map<string, Set<() => void>>()

const changed = (id: string) => {
  for (const listener of listeners.get(id) ?? []) listener()
}

/** Adds a session's xterm; the returned function takes it out again. */
export function addScreen(id: string, terminal: Terminal): () => void {
  terminals.set(id, terminal)
  const parsed = terminal.onWriteParsed(() => changed(id))
  changed(id)
  return () => {
    parsed.dispose()
    if (terminals.get(id) === terminal) {
      terminals.delete(id)
      changed(id)
    }
  }
}

/** The rows a session's terminal shows at its bottom (where the program draws), top to bottom. */
export function screenRows(id: string): string[] | undefined {
  const terminal = terminals.get(id)
  if (!terminal) return undefined
  const buffer = terminal.buffer.active
  const rows: string[] = []
  for (let i = 0; i < terminal.rows; i++) rows.push(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '')
  return rows
}

/**
 * The same rows as `screenRows`, with only their faint characters and a space in place of each
 * other one, so the two line up. Faint is what a TUI draws in a lower tone than what is typed: dim
 * (SGR 2), or a grey of its own true colours (Claude Code's secondary text, 153 in its dark theme
 * and 102 in its light one), never black or white. An inverse cell counts as faint too, as a TUI
 * may draw its cursor so on the suggestion's first character.
 */
export function screenFaint(id: string): string[] | undefined {
  const terminal = terminals.get(id)
  if (!terminal) return undefined
  const buffer = terminal.buffer.active
  const cell = buffer.getNullCell()
  const rows: string[] = []
  for (let i = 0; i < terminal.rows; i++) {
    const line = buffer.getLine(buffer.baseY + i)
    let row = ''
    for (let x = 0; line && x < line.length; x++) {
      line.getCell(x, cell)
      if (!cell.getWidth()) continue
      const chars = cell.getChars() || ' '
      row += cell.isDim() || cell.isInverse() || greyRgb(cell.getFgColor(), cell.isFgRGB()) ? chars : ' '.repeat(chars.length)
    }
    rows.push(row)
  }
  return rows
}

/** A true colour of the same red, green and blue, away from black and white. */
function greyRgb(colour: number, rgb: boolean): boolean {
  if (!rgb) return false
  const r = (colour >> 16) & 255
  const g = (colour >> 8) & 255
  const b = colour & 255
  return Math.max(r, g, b) - Math.min(r, g, b) <= 12 && r >= 60 && r <= 200
}

/**
 * Calls `listener` each time what a session's terminal shows may have changed, its xterm coming or
 * going included, so a view can listen before the xterm is there.
 */
export function onScreen(id: string, listener: () => void): () => void {
  let set = listeners.get(id)
  if (!set) listeners.set(id, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) listeners.delete(id)
  }
}
