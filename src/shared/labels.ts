// A card's labels as both apps show and change them: the pills on a card's face, their colour, the
// labels offered when one is added, and the filter a click on a pill sets. The desktop and the
// Android companion both use this, so a label looks, sorts and filters the same on either.
//
// A label's colour is a hue taken from its name, not data of the board: it is the same on every
// machine and needs nothing written. Each stylesheet turns the hue into a pill mixed with the
// window's own tokens, so it stays readable under any project theme. The hue ignores case, as the
// filter does, since a board treats `UI` and `ui` as one label.

import type { Card } from './types'

/** How many labels a card's face shows before the rest become a `+n`. */
export const FACE_LABELS = 3

/** A label's hue, 0 to 359, the same for every case of its name. */
export function labelHue(label: string): number {
  // FNV-1a: a cheap hash that spreads short, similar names (`ui`, `ux`) far apart.
  let h = 0x811c9dc5
  for (const ch of label.trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) % 360
}

/**
 * A card's labels in the order every view shows them: by name, ignoring case. The file keeps the
 * order they were added in, so showing them sorted rewrites nothing and stays a one-line diff.
 */
export function sortedLabels(labels: string[]): string[] {
  return [...labels].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b))
}

/** The labels a card's face shows, by name, and how many more it has. */
export function faceLabels(labels: string[], max = FACE_LABELS): { shown: string[]; more: number } {
  const sorted = sortedLabels(labels)
  // A single extra label is shown rather than a `+1` that takes about its room.
  if (sorted.length <= max + 1) return { shown: sorted, more: 0 }
  return { shown: sorted.slice(0, max), more: sorted.length - max }
}

/** The labels the board's live cards use, the most used first, then by name. */
export function boardLabels(cards: Pick<Card, 'labels' | 'archived'>[]): string[] {
  const uses = new Map<string, number>()
  for (const c of cards) if (!c.archived) for (const l of c.labels) uses.set(l, (uses.get(l) ?? 0) + 1)
  return [...uses.keys()].sort((a, b) => uses.get(b)! - uses.get(a)! || a.localeCompare(b))
}

/**
 * The board's labels to offer for a card, the most used first: the ones it doesn't have yet, in
 * any case, and holding the text typed so far, when there is some.
 */
export function offeredLabels(card: Pick<Card, 'labels'>, cards: Pick<Card, 'labels' | 'archived'>[], typed = ''): string[] {
  const has = new Set(card.labels.map(l => l.toLowerCase()))
  const q = typed.trim().toLowerCase()
  return boardLabels(cards).filter(l => !has.has(l.toLowerCase()) && (!q || l.toLowerCase().includes(q)))
}

/**
 * The label to add for what was typed: a label of the board's that differs only in case, so the
 * board keeps one spelling, or else the text as typed. Empty when there is nothing to add.
 */
export function labelToAdd(typed: string, cards: Pick<Card, 'labels' | 'archived'>[]): string {
  const name = typed.trim()
  if (!name) return ''
  const labels = boardLabels(cards)
  if (labels.includes(name)) return name
  return labels.find(l => l.toLowerCase() === name.toLowerCase()) ?? name
}

/**
 * The labels to offer for several cards at once (a selection's *Label*): the boards' labels, the
 * most used first, that hold the text typed so far, each with how many of the cards have it already.
 */
export function selectionLabels(
  picked: Pick<Card, 'labels'>[],
  cards: Pick<Card, 'labels' | 'archived'>[],
  typed = '',
): { label: string; have: number }[] {
  const q = typed.trim().toLowerCase()
  return boardLabels(cards)
    .filter(l => !q || l.toLowerCase().includes(q))
    .map(label => ({ label, have: picked.filter(c => c.labels.some(l => l.toLowerCase() === label.toLowerCase())).length }))
}

/** The card's labels with one added, unless it has it already in some case. */
export function withLabel(labels: string[], label: string): string[] {
  const name = label.trim()
  if (!name || labels.some(l => l.toLowerCase() === name.toLowerCase())) return labels
  return [...labels, name]
}

/** The filter text that finds the cards with exactly this label (`label:ui`, `label:"to do"`). */
export function labelFilter(label: string): string {
  return /[\s"]/.test(label) ? `label:"${label.replace(/"/g, '')}"` : `label:${label}`
}
