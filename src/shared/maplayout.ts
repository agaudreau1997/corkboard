// The map view's geometry: every list has a backdrop (an "area") its cards sit on, and cards are
// laid out inside it in columns, top to bottom, the way the board shows them.

import type { BoardMap, Card, MapArea, MapNodePos } from './types'

export const NODE_W = 230
export const COL_W = 250
export const GAP = 14
export const AREA_PAD = 16
export const AREA_HEAD = 40
export const AREA_GAP = 60
export const AREA_MIN_W = NODE_W + AREA_PAD * 2
export const AREA_MIN_H = 140
/** A new backdrop grows its columns to about this height before starting another one. */
export const AREA_DEFAULT_H = 720

/** A map node is 230 px wide, about 32 characters a line, at most four lines of title. */
export function estimateHeight(card: Pick<Card, 'title'>): number {
  const lines = Math.min(4, Math.max(1, Math.ceil(card.title.length / 32)))
  return 36 + lines * 18
}

/**
 * Lays cards out inside a backdrop: columns filled top to bottom. The columns are as tall as the
 * backdrop allows, or taller when its width cannot hold enough of them; the backdrop then grows
 * to what the cards take (never shrinks below its own size).
 */
export function layoutArea(area: MapArea, cards: Pick<Card, 'id' | 'title'>[]): { area: MapArea; nodes: Record<string, MapNodePos> } {
  const heights = cards.map(estimateHeight)
  const total = heights.reduce((sum, h) => sum + h + GAP, 0)
  const fitCols = Math.max(1, Math.floor((area.w - AREA_PAD * 2 + (COL_W - NODE_W)) / COL_W))
  const roomH = Math.max(area.h - AREA_HEAD - AREA_PAD, Math.max(0, ...heights) + GAP)
  const colH = Math.max(roomH, Math.ceil(total / fitCols))
  const nodes: Record<string, MapNodePos> = {}
  let col = 0
  let y = 0
  let tallest = 0
  cards.forEach((card, i) => {
    const h = heights[i]
    if (y > 0 && y + h > colH) {
      col++
      y = 0
    }
    nodes[card.id] = { x: area.x + AREA_PAD + col * COL_W, y: area.y + AREA_HEAD + y }
    y += h + GAP
    tallest = Math.max(tallest, y)
  })
  const usedW = AREA_PAD * 2 + (cards.length ? (col + 1) * COL_W - (COL_W - NODE_W) : NODE_W)
  const usedH = AREA_HEAD + AREA_PAD + tallest
  return {
    area: { ...area, w: Math.max(area.w, usedW, AREA_MIN_W), h: Math.max(area.h, usedH, AREA_MIN_H) },
    nodes,
  }
}

/** The smallest backdrop around a list's cards (with room for its header). */
export function fitArea(area: MapArea, positions: MapNodePos[], heights: number[]): MapArea {
  if (!positions.length) return { ...area, w: AREA_MIN_W, h: AREA_MIN_H }
  const left = Math.min(...positions.map(p => p.x)) - AREA_PAD
  const top = Math.min(...positions.map(p => p.y)) - AREA_HEAD
  const right = Math.max(...positions.map(p => p.x + NODE_W)) + AREA_PAD
  const bottom = Math.max(...positions.map((p, i) => p.y + heights[i])) + AREA_PAD
  return { x: left, y: top, w: Math.max(AREA_MIN_W, right - left), h: Math.max(AREA_MIN_H, bottom - top) }
}

/**
 * A backdrop grown (never shrunk) to hold every card at its position, with the padding around
 * them and the header above, so a card placed by hand or by another machine never sticks out.
 */
export function growArea(area: MapArea, positions: MapNodePos[], heights: number[]): MapArea {
  if (!positions.length) return area
  const left = Math.min(area.x, ...positions.map(p => p.x - AREA_PAD))
  const top = Math.min(area.y, ...positions.map(p => p.y - AREA_HEAD))
  const right = Math.max(area.x + area.w, ...positions.map(p => p.x + NODE_W + AREA_PAD))
  const bottom = Math.max(area.y + area.h, ...positions.map((p, i) => p.y + heights[i] + AREA_PAD))
  if (left === area.x && top === area.y && right === area.x + area.w && bottom === area.y + area.h) return area
  return { ...area, x: left, y: top, w: right - left, h: bottom - top }
}

/** The backdrop under a point, the smallest when several overlap. */
export function areaAt(areas: Record<string, MapArea>, point: MapNodePos, among?: Set<string>): string | undefined {
  let best: string | undefined
  let bestSize = Infinity
  for (const [listId, a] of Object.entries(areas)) {
    if (among && !among.has(listId)) continue
    if (point.x < a.x || point.x > a.x + a.w || point.y < a.y || point.y > a.y + a.h) continue
    const size = a.w * a.h
    if (size < bestSize) {
      best = listId
      bestSize = size
    }
  }
  return best
}

/**
 * The map as the view draws it: every shown list gets a backdrop (a saved one, or a new one laid
 * out to the right of the rest), and every card a position (its saved one, or its place in its
 * backdrop's layout). Each backdrop then grows to hold its list's cards wherever they are; the
 * grown size is only drawn, and saved with the next change to the map. Ideas (no list) get no
 * backdrop: they stack to the left.
 */
export function resolveLayout(
  map: BoardMap,
  lists: { id: string }[],
  cards: Pick<Card, 'id' | 'title' | 'list'>[],
): { areas: Record<string, MapArea>; nodes: Record<string, MapNodePos> } {
  const areas: Record<string, MapArea> = {}
  const nodes: Record<string, MapNodePos> = {}
  const saved = map.areas ?? {}

  /** Places a list's cards in its backdrop and grows the backdrop around them. */
  const place = (listId: string, area: MapArea, inList: Pick<Card, 'id' | 'title'>[]) => {
    const laid = layoutArea(area, inList).nodes
    for (const card of inList) nodes[card.id] = map.nodes[card.id] ?? laid[card.id]
    areas[listId] = growArea(area, inList.map(c => nodes[c.id]), inList.map(estimateHeight))
  }

  // Saved backdrops first, so the new ones go to the right of them as they are drawn.
  for (const list of lists) {
    if (saved[list.id]) place(list.id, saved[list.id], cards.filter(c => c.list === list.id))
  }
  const placed = Object.values(areas)
  let x = placed.length ? Math.max(...placed.map(a => a.x + a.w)) + AREA_GAP : 0
  const top = placed.length ? Math.min(...placed.map(a => a.y)) : 0

  for (const list of lists) {
    if (saved[list.id]) continue
    // A backdrop of its own size for a list that has none yet, after the others.
    const inList = cards.filter(c => c.list === list.id)
    const sized = layoutArea({ x, y: top, w: AREA_MIN_W, h: AREA_DEFAULT_H }, inList)
    place(list.id, { ...sized.area, h: inList.length ? sized.area.h : AREA_MIN_H }, inList)
    x = areas[list.id].x + areas[list.id].w + AREA_GAP
  }

  const ideas = cards.filter(c => c.list === null)
  const minX = Math.min(0, ...Object.values(areas).map(a => a.x))
  let y = top
  for (const card of ideas) {
    nodes[card.id] = map.nodes[card.id] ?? { x: minX - COL_W - AREA_GAP, y }
    y += estimateHeight(card) + GAP
  }
  return { areas, nodes }
}

/** A child board's backdrop on its parent's map: room for its title above, padding around. */
export const BOARD_HEAD = 44
export const BOARD_PAD = 18
/** Between the backdrops laid out side by side inside a board's. */
export const NEST_GAP = 22

/** A child board as its parent's map nests it: its lists' cards and its own child boards, in its flow. */
export type NestedBoard = {
  path: string
  flow: ({ list: string; cards: Pick<Card, 'id' | 'title'>[] } | { board: NestedBoard })[]
}

/** Where a nested board's parts go: its backdrop, its lists' (by `<board path>\n<list id>`), its cards. */
export type NestedLayout = {
  boards: Record<string, MapArea>
  lists: Record<string, MapArea>
  nodes: Record<string, MapNodePos>
}

/**
 * Lays a child board out at (x, y) on its parent's map, the way its board view shows it: its
 * lists' backdrops side by side in its flow, each holding its cards in columns, and its own child
 * boards nested the same way, however deep. The board's backdrop is as big as what it holds. The
 * places are worked out each time, not saved: the parent's map.json keeps its own cards only.
 */
export function layoutNested(board: NestedBoard, x: number, y: number, out: NestedLayout = { boards: {}, lists: {}, nodes: {} }): NestedLayout {
  let left = x + BOARD_PAD
  let bottom = y + BOARD_HEAD + AREA_MIN_H
  for (const entry of board.flow) {
    const top = y + BOARD_HEAD
    let area: MapArea
    if ('list' in entry) {
      const laid = layoutArea({ x: left, y: top, w: AREA_MIN_W, h: AREA_DEFAULT_H }, entry.cards)
      area = { ...laid.area, h: entry.cards.length ? laid.area.h : AREA_MIN_H }
      out.lists[`${board.path}\n${entry.list}`] = area
      Object.assign(out.nodes, laid.nodes)
    } else {
      layoutNested(entry.board, left, top, out)
      area = out.boards[entry.board.path]
    }
    left = area.x + area.w + NEST_GAP
    bottom = Math.max(bottom, area.y + area.h)
  }
  const right = board.flow.length ? left - NEST_GAP : x + BOARD_PAD + AREA_MIN_W
  out.boards[board.path] = { x, y, w: right + BOARD_PAD - x, h: bottom + BOARD_PAD - y }
  return out
}
