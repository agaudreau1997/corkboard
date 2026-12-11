// A board moved within its project: *Move into board…* puts its folder, child boards and all,
// under another board of the same board repo, and *Move out to the top level* takes a child board
// back to the repo's root. This is the path logic both sides share: where the folder goes and what
// is refused (`planBoardMove`), the flows of the board it leaves and the board it joins
// (`flowWithout`, `flowWith`), and the board keys of everything that names the board or one under
// it, which a move changes as a move to another project does (`movedPath`, `rekeyRecord`).
//
// The card files move with the folder as they are: their ids, links and `after:` name cards, not
// boards, so nothing in them changes, and git sees each one renamed, not deleted and made again.

import { boardFlow, isListEntry } from './boardmeta'
import type { BoardMeta, FlowEntry } from './types'

/** Where a board's folder goes, and the boards whose flows change. Paths are in the board repo. */
export type BoardMovePlan = {
  from: string
  to: string
  /** The board it was a child of, and its folder there: its entry leaves that board's flow. */
  oldParent?: { path: string; folder: string }
  /** The board it goes into, and its folder there: its entry goes at the end of that flow. */
  newParent?: { path: string; folder: string }
}

/** The nearest board above `p` (a board may sit in a plain folder), if any. */
export function parentBoard(p: string, boards: Iterable<string>): string | undefined {
  const all = new Set(boards)
  for (let at = p; at.includes('/'); ) {
    at = at.slice(0, at.lastIndexOf('/'))
    if (all.has(at)) return at
  }
  return undefined
}

/** Whether `p` is `root` or a path under it. */
export function isUnder(p: string, root: string): boolean {
  return p === root || p.startsWith(`${root}/`)
}

/** A path once the folder `from` moved to `to`: the same for a path not under `from`. */
export function movedPath(p: string, from: string, to: string): string {
  return isUnder(p, from) ? to + p.slice(from.length) : p
}

/**
 * Where `from` goes when moved into the board `into` (null: out to the top level), or why it
 * can't: the main board stays where the project opens it, a board can't go into itself or a board
 * under it, and a move to where it already is is no move. The folder keeps its name, with `-2`,
 * `-3`... when the place has one by that name (`taken`: a folder there on disk).
 */
export function planBoardMove(
  from: string,
  into: string | null,
  opts: { boards: string[]; titleOf?: (p: string) => string; main?: string; taken?: (p: string) => boolean },
): BoardMovePlan {
  const { boards, main } = opts
  const title = (p: string) => `“${opts.titleOf?.(p) ?? p}”`
  if (!boards.includes(from)) throw new Error(`No board at ${from}.`)
  if (main !== undefined && from === main) throw new Error(`${title(from)} is the main board, so it can't be moved: pick another main board in its Project settings first.`)
  if (main !== undefined && isUnder(main, from)) {
    throw new Error(`${title(from)} holds the main board, ${title(main)}, so it can't be moved: pick another main board in its Project settings first.`)
  }
  const parent = parentBoard(from, boards)
  if (into !== null) {
    if (!boards.includes(into)) throw new Error(`No board at ${into}.`)
    if (isUnder(into, from)) throw new Error(`${title(from)} can't go into itself or one of its own child boards.`)
    if (parent === into) throw new Error(`${title(from)} is already in ${title(into)}.`)
  } else if (parent === undefined) {
    throw new Error(`${title(from)} is already at the top level.`)
  }
  const base = from.slice(from.lastIndexOf('/') + 1)
  const at = (name: string) => (into ? `${into}/${name}` : name)
  let to = at(base)
  for (let n = 2; boards.some(b => isUnder(b, to)) || opts.taken?.(to); n++) to = at(`${base}-${n}`)
  return {
    from,
    to,
    ...(parent !== undefined ? { oldParent: { path: parent, folder: from.slice(parent.length + 1) } } : {}),
    ...(into ? { newParent: { path: into, folder: to.slice(into.length + 1) } } : {}),
  }
}

/**
 * The `children` of a board a child board's folder left: its entry gone. Undefined when the board
 * has no flow written, which then has nothing to change.
 */
export function flowWithout(meta: Pick<BoardMeta, 'children'>, folder: string): FlowEntry[] | undefined {
  if (!Array.isArray(meta.children)) return undefined
  return meta.children.filter(e => isListEntry(e) || e.board !== folder)
}

/**
 * The `children` of a board a child board's folder joined: its entry at the end of the flow. A
 * board with no flow written lays its child boards out by title after its lists, so one with child
 * boards already gets its flow written as it is shown, then the new one, to put that one last;
 * one with none needs nothing written (undefined), as a new child board's folder goes at the end.
 * `others` are its other child boards' folders, in the order the board view lays them out.
 */
export function flowWith(meta: Pick<BoardMeta, 'lists' | 'children'>, folder: string, others: string[]): FlowEntry[] | undefined {
  const kids = others.filter(f => f !== folder)
  if (!Array.isArray(meta.children) && !kids.length) return undefined
  const flow = Array.isArray(meta.children) ? meta.children.filter(e => isListEntry(e) || e.board !== folder) : boardFlow(meta, kids)
  return [...flow, { board: folder }]
}

/** A record keyed by board key with the moved board's keys (and those under it) changed. */
export function rekeyRecord<T>(record: Record<string, T>, from: string, to: string): Record<string, T> {
  if (!Object.keys(record).some(k => isUnder(k, from))) return record
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [movedPath(k, from, to), v]))
}
