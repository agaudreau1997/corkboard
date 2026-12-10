// A board's `board.json`: how a change is made to it and how it is said. The desktop's store and
// the companion both write the file through `patchMeta` and `metaText`, so its keys keep their
// order (a change is a small diff, and keys a newer build added survive), and both make a new
// list's id with `newListId`: a slug of its first title, unique among the board's lists, never
// changed by a rename (cards name their list by it). `describeBoardChange` says what changed for
// the commit, in the words of `describeCardChange`: the desktop's auto-commit and the companion's
// writes use it, so a board change reads the same in the log whichever made it.

import { LIST_SORTS, listColorAt, listCompletes, listSort, slugify } from './cardfile'
import type { BoardMeta, BoardRun, ListDef } from './types'

/** `base`, or `base-2`, `base-3`, ... : the first not already a list of the board. */
export function uniqueListId(base: string, lists: Pick<ListDef, 'id'>[]): string {
  let id = base
  for (let n = 2; lists.some(l => l.id === id); n++) id = `${base}-${n}`
  return id
}

/** The id of a new list titled `title`: its slug, unique among the board's lists. */
export function newListId(title: string, lists: Pick<ListDef, 'id'>[]): string {
  return uniqueListId(slugify(title), lists)
}

/** The meta with a patch applied: the key never changes, and an unset or empty value is dropped. */
export function patchMeta<T extends BoardMeta>(meta: T, patch: Partial<BoardMeta>): T {
  const next = { ...meta, ...patch, key: meta.key } as T
  for (const [k, v] of Object.entries(next)) if (v === undefined || v === '') delete (next as Record<string, unknown>)[k]
  return next
}

/** The text of a `board.json`, as the store writes it. */
export function metaText(meta: BoardMeta): string {
  return `${JSON.stringify(meta, null, 2)}\n`
}

/** A board.json's text as an object; undefined when it is not one. */
export function parseMetaText(text: string): BoardMeta | undefined {
  try {
    const meta: unknown = JSON.parse(text)
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
    return { ...(meta as BoardMeta), lists: Array.isArray((meta as BoardMeta).lists) ? (meta as BoardMeta).lists : [] }
  } catch {
    return undefined
  }
}

/** What changed between two versions of a board's `board.json`, one commit line each. */
export function describeBoardChange(dir: string, before: BoardMeta | undefined, now: BoardMeta | undefined): string[] {
  if (!before || !now) return [`Edit board ${dir}`]
  const lines: string[] = []
  const on = ` on ${dir}`
  if (before.title !== now.title) lines.push(`Rename board ${dir}: ${now.title}`)
  if (!before.archived && now.archived) lines.push(`Archive board ${dir}`)
  if (before.archived && !now.archived) lines.push(`Restore board ${dir}`)
  const was = new Map(before.lists.map((l, i) => [l.id, { list: l, color: listColorAt(before.lists, i) }]))
  const is = new Map(now.lists.map((l, i) => [l.id, { list: l, color: listColorAt(now.lists, i) }]))
  for (const [id, { list, color }] of is) {
    const old = was.get(id)
    if (!old) {
      lines.push(`Add list ${list.title}${on}`)
      continue
    }
    if (old.list.title !== list.title) lines.push(`Rename list ${old.list.title} → ${list.title}${on}`)
    if (!old.list.archived && list.archived) lines.push(`Archive list ${list.title}${on}`)
    if (old.list.archived && !list.archived) lines.push(`Restore list ${list.title}${on}`)
    // The sort the list was given, not the one it shows: a new done list isn't a re-sort.
    const sort = listSort(now, list)
    if ((old.list.sort ?? 'unset') !== (list.sort ?? 'unset')) lines.push(`Sort ${list.title} by ${LIST_SORTS.find(s => s.id === sort)?.label ?? sort}${on}`)
    if (old.color.toLowerCase() !== color.toLowerCase()) lines.push(`Recolour list ${list.title}${on}`)
    // A flag set or cleared, not a new done list taking the default over: the flow says that.
    const completed = listCompletes(before, id)
    if (old.list.complete !== list.complete && completed !== listCompletes(now, id)) {
      lines.push(`${completed ? 'Stop completing' : 'Complete'} the cards of ${list.title}${on}`)
    }
  }
  for (const [id, { list }] of was) if (!is.has(id)) lines.push(`Remove list ${list.title}${on}`)
  const order = (lists: ListDef[]) => lists.filter(l => was.has(l.id) && is.has(l.id)).map(l => l.id).join()
  if (order(before.lists) !== order(now.lists)) lines.push(`Reorder the lists${on}`)
  for (const role of ['doing', 'done'] as const) {
    const from = before.flow?.[role]
    const to = now.flow?.[role]
    if (from === to) continue
    const title = now.lists.find(l => l.id === to)?.title ?? to
    if (role === 'doing') lines.push(to ? `Tackling moves cards to ${title}${on}` : `Tackling leaves cards where they are${on}`)
    else lines.push(to ? `Finished cards go to ${title}${on}` : `Finished cards stay where they are${on}`)
  }
  describeRun(lines, before.run, now.run, '', on)
  // The other repos' runs, by name; a repo added or removed takes its run along unsaid.
  const runs = (meta: BoardMeta) => new Map((Array.isArray(meta.repos) ? meta.repos.slice(1) : []).map(r => [r?.name, r?.run]))
  const wasRuns = runs(before)
  for (const [name, run] of runs(now)) if (wasRuns.has(name)) describeRun(lines, wasRuns.get(name), run, ` in ${name}`, on)
  return lines.length ? lines : [`Edit board ${dir}`]
}

/** A run command's change, for one repo of the board (`where`: empty for the main one). */
function describeRun(lines: string[], before: BoardRun | undefined, now: BoardRun | undefined, where: string, on: string) {
  const run = { before: before?.command ?? '', now: now?.command ?? '' }
  if (run.before !== run.now) lines.push(run.now ? `Run ${run.now}${where}${on}` : `Remove the run command${where}${on}`)
  else if (run.now && !before?.close !== !now?.close) lines.push(`${now?.close ? 'Close' : 'Keep'} the run's tab${where} when it ends${on}`)
}

/**
 * The board's lists with one of them made to complete its cards, or not. The lists that do are
 * written out as flags once any is, so marking a second list keeps the done list that counted by
 * default; and when none would, the done list gets `complete: false`, or the default comes back.
 */
export function setListComplete(meta: Pick<BoardMeta, 'lists' | 'flow'>, id: string, on: boolean): ListDef[] {
  const completes = new Set(meta.lists.filter(l => listCompletes(meta, l.id)).map(l => l.id))
  if (on) completes.add(id)
  else completes.delete(id)
  const done = meta.flow?.done
  return meta.lists.map(list => {
    const { complete: _, ...rest } = list
    if (completes.has(list.id)) return { ...rest, complete: true }
    if (!completes.size && list.id === done) return { ...rest, complete: false }
    return rest
  })
}

/**
 * Both boards' lists once `listId` moves from `from` to the end of `to`'s lists as `id`. Its
 * `complete` flag is not copied, since one flag switches off the target's default done list (and
 * a moved default done list carries no flag at all): the list completes its cards on `to` if it
 * did on `from`, written there through `setListComplete`; and the lists left on `from` complete
 * as they did before, which taking away the only flagged list would otherwise change.
 */
export function moveListDefs(
  from: Pick<BoardMeta, 'lists' | 'flow'>,
  listId: string,
  to: Pick<BoardMeta, 'lists' | 'flow'>,
  id: string,
): { from: ListDef[]; to: ListDef[] } {
  const list = from.lists.find(l => l.id === listId)
  if (!list) throw new Error(`No list ${listId}`)
  const { complete, ...moved } = list
  const completes = listCompletes(from, listId)
  const added = [...to.lists, { ...moved, id }]
  const left = completes || complete !== undefined ? setListComplete(from, listId, false) : from.lists
  return {
    from: left.filter(l => l.id !== listId),
    to: completes ? setListComplete({ lists: added, flow: to.flow }, id, true) : added,
  }
}

/**
 * The lists a board's settings dialog saves, from the ones it holds. Only the title, the order, the
 * archive flag and the complete flag are the dialog's to change: every other key a list has — its
 * colour, its sort, one a newer build or a hand edit wrote — is the list's own and comes back out
 * untouched. A list the dialog added (one `saved` has no id for) is named here, from its title as
 * saved; an existing id never changes, since its cards name it.
 */
export function savedLists(edited: ListDef[], saved: Pick<ListDef, 'id'>[]): ListDef[] {
  const known = new Set(saved.map(l => l.id))
  const lists: ListDef[] = []
  for (const list of edited) {
    const id = known.has(list.id) ? list.id : newListId(list.title, [...lists, ...saved])
    const next: ListDef = { ...list, id, title: list.title.trim() || id }
    // A restored list is left with no `archived` at all, not one set to nothing.
    if (!next.archived) delete next.archived
    lists.push(next)
  }
  return lists
}
