// A board's `board.json`: how a change is made to it and how it is said. The desktop's store and
// the companion both write the file through `patchMeta` and `metaText`, so its keys keep their
// order (a change is a small diff, and keys a newer build added survive), and both make a new
// list's id with `newListId`: a slug of its first title, unique among the board's lists, never
// changed by a rename (cards name their list by it). `describeBoardChange` says what changed for
// the commit, in the words of `describeCardChange`: the desktop's auto-commit and the companion's
// writes use it, so a board change reads the same in the log whichever made it.
//
// A board's flow is its lists and child boards in the order the board view lays them out
// (`children`). `lists` stays the list of record, written in the flow's order, since older builds
// read only it and keep `children` as a key they don't know. So the flow is reconciled with
// `lists` whenever it is read (`boardFlow`) and whenever the lists are written (`patchMeta`): a list
// an older build added goes after the list before it, one it removed leaves the flow, and a child
// board folder the flow doesn't name yet goes at the end.

import { freezeListColors, LIST_SORTS, listColorAt, listCompletes, listSort, slugify } from './cardfile'
import type { BoardMeta, BoardRun, FailuresList, FlowEntry, ListDef } from './types'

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

/**
 * The meta with a patch applied: the key never changes, and an unset or empty value is dropped. A
 * board with a flow keeps it in step: new lists take their place in it (a reorder of the lists
 * reorders the flow's list places, the boards staying where they are), and `lists` is written in
 * the flow's order, their colours written down first when that moves one.
 */
export function patchMeta<T extends BoardMeta>(meta: T, patch: Partial<BoardMeta>): T {
  const next = { ...meta, ...patch, key: meta.key } as T
  const given = patch.children !== undefined
  if (given || (patch.lists && meta.children !== undefined)) {
    const entries = given ? flowEntries(patch.children) : relist(flowEntries(meta.children), meta.lists, next.lists)
    next.children = placeLists(entries, next.lists)
    const ordered = listsInFlow(next.lists, next.children)
    if (ordered.some((l, i) => l !== next.lists[i])) next.lists = listsInFlow(freezeListColors(next.lists), next.children)
  }
  for (const [k, v] of Object.entries(next)) if (v === undefined || v === '') delete (next as Record<string, unknown>)[k]
  return next
}

/** Whether a flow entry is a list's (the others are a child board's). */
export function isListEntry(entry: FlowEntry): entry is { list: string } {
  return typeof (entry as { list?: unknown }).list === 'string'
}

/** A flow entry's key, unique in its flow: `list:<id>` or `board:<folder>`. */
export function entryKey(entry: FlowEntry): string {
  return isListEntry(entry) ? `list:${entry.list}` : `board:${entry.board}`
}

/**
 * A `children` key as it stands in the file: the entries that name a list or a board, each once,
 * as they are (a key in one that this build doesn't know stays with it).
 */
function flowEntries(children: unknown): FlowEntry[] {
  if (!Array.isArray(children)) return []
  const seen = new Set<string>()
  const out: FlowEntry[] = []
  for (const entry of children as unknown[]) {
    if (!entry || typeof entry !== 'object') continue
    const { list, board } = entry as { list?: unknown; board?: unknown }
    if (typeof list !== 'string' && typeof board !== 'string') continue
    const key = entryKey(typeof list === 'string' ? { list } : { board: board as string })
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry as FlowEntry)
  }
  return out
}

/**
 * The entries with the lists made to match `lists`: one no longer there leaves, and one the flow
 * doesn't name goes after the list before it in `lists` (the first one, at the start).
 */
function placeLists(entries: FlowEntry[], lists: Pick<ListDef, 'id'>[]): FlowEntry[] {
  const ids = new Set(lists.map(l => l.id))
  const out = entries.filter(e => !isListEntry(e) || ids.has(e.list))
  const placed = new Set(out.filter(isListEntry).map(e => e.list))
  lists.forEach((list, i) => {
    if (placed.has(list.id)) return
    const before = i ? out.findIndex(e => isListEntry(e) && e.list === lists[i - 1].id) : -1
    out.splice(before + 1, 0, { list: list.id })
    placed.add(list.id)
  })
  return out
}

/**
 * A flow's entries once its board's lists went from `before` to `after`: a reorder of the lists
 * both have puts the flow's list places in the new order, the child boards keeping theirs; the
 * flow's own order of the lists stands otherwise (an edit that only renamed or added one).
 */
function relist(entries: FlowEntry[], before: ListDef[], after: ListDef[]): FlowEntry[] {
  const now = new Set(after.map(l => l.id))
  const was = new Set(before.map(l => l.id))
  const kept = entries.filter(e => !isListEntry(e) || now.has(e.list))
  const both = (lists: ListDef[]) => lists.filter(l => was.has(l.id) && now.has(l.id)).map(l => l.id).join('\n')
  if (both(before) === both(after)) return kept
  const inFlow = new Map(kept.filter(isListEntry).map(e => [e.list, e]))
  const order = after.filter(l => inFlow.has(l.id)).map(l => inFlow.get(l.id)!)
  let k = 0
  return kept.map(e => (isListEntry(e) ? order[k++] : e))
}

/** The lists in the order the flow places them. */
function listsInFlow(lists: ListDef[], flow: FlowEntry[]): ListDef[] {
  const at = new Map<string, number>()
  flow.forEach((e, i) => isListEntry(e) && !at.has(e.list) && at.set(e.list, i))
  return [...lists].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity))
}

/**
 * A board's flow as the board view lays it out: `children` reconciled with the board's lists and
 * its child boards' folders (`boards`, relative to the board's own, in the order new ones go at
 * the end). Archived lists and boards are in it, in their places, for the view to leave out.
 */
export function boardFlow(meta: Pick<BoardMeta, 'lists' | 'children'>, boards: string[]): FlowEntry[] {
  const folders = new Set(boards)
  const out = placeLists(
    flowEntries(meta.children).filter(e => isListEntry(e) || folders.has(e.board)),
    meta.lists,
  )
  const named = new Set(out.filter(e => !isListEntry(e)).map(e => (e as { board: string }).board))
  for (const board of boards) if (!named.has(board)) out.push({ board })
  return out
}

/**
 * The flow once the entry `from` moves to where `to` stands. Hidden entries (archived lists and
 * boards) keep their places: the shown ones are reordered within the places they hold. null when
 * nothing moves.
 */
export function moveInFlow(flow: FlowEntry[], from: string, to: string, hidden: (e: FlowEntry) => boolean = () => false): FlowEntry[] | null {
  const shown = flow.filter(e => !hidden(e))
  const a = shown.findIndex(e => entryKey(e) === from)
  const b = shown.findIndex(e => entryKey(e) === to)
  if (a < 0 || b < 0 || a === b) return null
  const moved = [...shown]
  moved.splice(b, 0, ...moved.splice(a, 1))
  const slots = flow.flatMap((e, i) => (hidden(e) ? [] : [i]))
  const out = [...flow]
  moved.forEach((e, k) => (out[slots[k]] = e))
  return out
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
  else {
    // The lists in the same order, the child boards moved among them. Without a flow, the boards
    // came after the lists.
    const flow = (meta: BoardMeta) =>
      meta.children === undefined ? meta.lists.map(l => entryKey({ list: l.id })) : flowEntries(meta.children).map(entryKey)
    const from = flow(before)
    const to = flow(now)
    const common = (keys: string[], other: string[]) => keys.filter(k => other.includes(k)).join()
    const boardFirst = before.children === undefined && to.some((k, i) => k.startsWith('board:') && to.slice(i).some(x => x.startsWith('list:')))
    if (common(from, to) !== common(to, from) || boardFirst) lines.push(`Reorder the lists and boards${on}`)
  }
  for (const role of ['doing', 'done', 'failures'] as const) {
    const from = before.flow?.[role]
    const to = now.flow?.[role]
    if (from === to) continue
    const title = now.lists.find(l => l.id === to)?.title ?? to
    if (role === 'doing') lines.push(to ? `Tackling moves cards to ${title}${on}` : `Tackling leaves cards where they are${on}`)
    else if (role === 'done') lines.push(to ? `Finished cards go to ${title}${on}` : `Finished cards stay where they are${on}`)
    else lines.push(to ? `Known test failures go in ${title}${on}` : `Known test failures go in no list${on}`)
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

/**
 * The flow a board's settings dialog saves: a list the dialog added got its id with its title as it
 * was saved (`savedLists`, one list for each of `edited` in the same order), so a role given to it
 * follows it there. None at all for a board that gives its lists no role.
 */
export function savedFlow(flow: BoardMeta['flow'], edited: Pick<ListDef, 'id'>[], saved: Pick<ListDef, 'id'>[]): BoardMeta['flow'] {
  const ids = new Map(edited.map((l, i) => [l.id, saved[i]?.id ?? l.id]))
  const roles = Object.entries(flow ?? {}).flatMap(([role, id]) => (id ? [[role, ids.get(id) ?? id]] : []))
  return roles.length ? Object.fromEntries(roles) : undefined
}

/**
 * The known test failures list a board names itself (`flow.failures`), if it has one to use: a list
 * since removed or archived is none, or sessions would file cards nobody sees.
 */
export function failuresList(board: string, meta: Pick<BoardMeta, 'title' | 'lists' | 'flow'>): FailuresList | undefined {
  const list = meta.lists.find(l => l.id === meta.flow?.failures && !l.archived)
  return list && { board, boardTitle: meta.title, list: list.id, title: list.title }
}
