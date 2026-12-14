import {
  closestCenter,
  closestCorners,
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { badgeChildren, badgeClass, cardBadges } from '@shared/badges'
import { boardFlow, isListEntry, moveInFlow, newListId } from '@shared/boardmeta'
import { between, freezeListColors, isDivider, listCompletes, listSort, reorderLists } from '@shared/cardfile'
import { imageUrl } from '@shared/images'
import { boardColumns, boardOrder, UNLISTED, type Columns } from '@shared/selection'
import type { BoardNode, Card, CodeCommit, FlowEntry, ListDef, LoadedBoard } from '@shared/types'
import { useShallow } from 'zustand/react/shallow'
import { useGrabScroll } from '../grabScroll'
import { cardMenu, listMenu } from '../menus'
import { actions, api, commitsFor, findNode, folderOf, listColor, NONE, useStore } from '../state'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { FaceLabels } from './Labels'

const COLUMN_LIMIT = 60
/** Drop zones in the tray that slides up while a card is dragged. */
const ZONE_UNLIST = 'zone:unlist'
const ZONE_ARCHIVE = 'zone:archive'
/**
 * How long a click on a card waits before it opens the card modal, for a second click to make it
 * a double-click (a rename) instead. Electron doesn't tell the system's setting; this is about the
 * shortest a desktop uses, so the open stays quick.
 */
const OPEN_DELAY_MS = 250
/** A list is dragged by its header; its sortable id is `col:<list id>`. */
const COL = 'col:'
/** A child board's preview is dragged by its header too: `colb:<folder>`. */
const BCOL = 'colb:'
/** A list of a child board's preview, among the board view's columns: `pv:<board key>\n<list id>`. */
const PV = 'pv:'
/** The drop target of a preview's list (its whole box, so a folded one takes a card too). */
const PV_DROP = 'pvd:'

const NO_NODES: BoardNode[] = []

/** A preview list's column key. */
function pvKey(boardPath: string, listId: string): string {
  return `${PV}${boardPath}\n${listId}`
}

/** Where a column of the board view puts a card: a board, and a list of it (null: the ideas). */
function columnTarget(boardPath: string, key: string): { path: string; list: string | null } {
  if (!key.startsWith(PV)) return { path: boardPath, list: key === UNLISTED ? null : key }
  const cut = key.indexOf('\n')
  return { path: key.slice(PV.length, cut), list: key.slice(cut + 1) }
}

/**
 * A Shift-click on a card of the board: selects the range up to it in the board's order as shown.
 * A context rather than a prop, so the order changing re-renders no card.
 */
const SelectRange = createContext<((id: string) => void) | null>(null)

const isColumnId = (id: unknown) => String(id).startsWith(COL) || String(id).startsWith(BCOL)

/**
 * A dragged list (or preview) only meets other lists and previews. A dragged card meets the tray's
 * zones when the pointer is inside one, otherwise the nearest card or list body.
 */
const collision: CollisionDetection = args => {
  const isZone = (id: unknown) => String(id).startsWith('zone:')
  if (isColumnId(args.active.id)) {
    return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(c => isColumnId(c.id)) })
  }
  const zones = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter(c => isZone(c.id)) })
  if (zones.length) return zones
  return closestCorners({
    ...args,
    droppableContainers: args.droppableContainers.filter(c => !isZone(c.id) && !isColumnId(c.id)),
  })
}

/**
 * The stretch from a child board's preview to the board itself: where the preview and its lists
 * stood when it was clicked, for the board's lists to grow from as it opens, and the list whose
 * title was clicked, for the board to scroll to. One at a time, and only for a moment, so a board
 * opened later some other way doesn't play it.
 */
let stretch: { path: string; origin: DOMRect | null; lists: Map<string, DOMRect>; list?: string; at: number } | null = null

/**
 * Opens a child board from its preview, its lists stretching from the preview's to their places,
 * and scrolled to `list` when one of the preview's list titles was the click.
 */
function openFromPreview(path: string, preview: HTMLElement | null, list?: string) {
  const lists = new Map<string, DOMRect>()
  let origin: DOMRect | null = null
  if (preview && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    preview.querySelectorAll<HTMLElement>(':scope > .preview-body > [data-flip]').forEach(el => lists.set(el.dataset.flip!, el.getBoundingClientRect()))
    origin = preview.getBoundingClientRect()
  }
  stretch = { path, origin, lists, list, at: performance.now() }
  void actions.openBoard(path, 'board')
}

/**
 * Brings a list of the board into view, centred when it fits, when it is out of view or only
 * partly in it: a list already shown whole stays where it is.
 */
function scrollToList(scroller: HTMLElement, list: string) {
  const el = [...scroller.querySelectorAll<HTMLElement>(':scope > .column[data-list]')].find(c => c.dataset.list === list)
  if (!el) return
  const box = scroller.getBoundingClientRect()
  const to = el.getBoundingClientRect()
  if (to.left >= box.left && to.right <= box.right) return
  const left = scroller.scrollLeft + to.left - box.left - Math.max(0, (box.width - to.width) / 2)
  scroller.scrollLeft = Math.max(0, Math.min(left, scroller.scrollWidth - scroller.clientWidth))
}

/**
 * Plays the stretch on a board view that just opened, when its preview was what opened it. The
 * scroll to the list clicked comes first, so the lists stretch to where they end up.
 */
function playStretch(path: string, scroller: HTMLElement | null) {
  const from = stretch
  if (!from || from.path !== path) return
  stretch = null
  if (!scroller || performance.now() - from.at > 1500) return
  if (from.list) scrollToList(scroller, from.list)
  if (!from.origin) return
  const origin = from.origin
  const duration = 480
  const easing = 'cubic-bezier(.22,.8,.24,1)'
  for (const el of scroller.querySelectorAll<HTMLElement>(':scope > .column, :scope > .board-preview')) {
    const to = el.getBoundingClientRect()
    const was = (el.dataset.list && from.lists.get(el.dataset.list)) || origin
    if (!to.width || !to.height) continue
    const shift = `translate(${was.left - to.left}px, ${was.top - to.top}px) scale(${was.width / to.width}, ${was.height / to.height})`
    el.animate([{ transform: shift, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }], { duration, easing })
    // Their cards come in once the lists have most of their size, rather than squeezed with them.
    for (const body of el.querySelectorAll(':scope > .column-body, :scope > .preview-body')) {
      body.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { duration })
    }
  }
}

export function KanbanView({ board, matches }: { board: LoadedBoard; matches: (c: Card) => boolean }) {
  const commits = useStore(s => s.commits[board.path])
  const selected = useStore(s => s.selected[board.path] ?? NONE)
  const collapsed = useStore(s => s.collapsed[board.path] ?? NONE)
  const node = useStore(s => findNode(s.tree, board.path))
  const [draft, setDraft] = useState<Columns | null>(null)
  /** The card being dragged. */
  const [activeId, setActiveId] = useState<string | null>(null)
  /**
   * Every card the drag moves, in board order: the dragged one alone, or the whole selection when
   * the card grabbed is part of it.
   */
  const [moving, setMoving] = useState<string[]>([])
  /** The list or preview being dragged by its header, as its sortable id. */
  const [activeColumn, setActiveColumn] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [adding, setAdding] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // A click on the board's empty space, between lists or below their cards, clears the
  // selection; a collapsed list is a header, and expands instead.
  const grab = useGrabScroll(scroller, target => target.closest('.column.collapsed') || actions.clearSelectionUnder(board.path))
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))

  useLayoutEffect(() => playStretch(board.path, scroller.current), [board.path])

  // The board's flow: its lists and child boards, archived ones left out of what is shown.
  const kids = node?.children ?? NO_NODES
  const folders = kids.map(k => folderOf(board.path, k.path)).join('\n')
  const flow = useMemo(() => boardFlow(board.meta, folders ? folders.split('\n') : []), [board.meta, folders])
  const kidOf = useMemo(() => new Map(kids.map(k => [folderOf(board.path, k.path), k])), [kids, board.path])
  const hidden = useCallback(
    (e: FlowEntry) => (isListEntry(e) ? !!board.meta.lists.find(l => l.id === e.list)?.archived : !!kidOf.get(e.board)?.archived),
    [board.meta.lists, kidOf],
  )
  const shownFlow = flow.filter(e => !hidden(e))
  const kidPaths = shownFlow.flatMap(e => (isListEntry(e) ? [] : [kidOf.get(e.board)!.path]))
  const kidBoards = useStore(useShallow(s => kidPaths.map(p => s.boards[p])))
  // The child boards' lists and cards come from their own files, loaded as the board shows them.
  const kidKeys = kidPaths.join('\n')
  useEffect(() => {
    for (const path of kidKeys ? kidKeys.split('\n') : []) {
      if (!useStore.getState().boards[path]) void actions.loadBoard(path).catch(() => {})
    }
  }, [kidKeys])

  /** The board and the child boards shown, by key: where a card is, and where it can go. */
  const boards = useMemo(() => {
    const out = new Map<string, LoadedBoard>([[board.path, board]])
    for (const kid of kidBoards) if (kid) out.set(kid.path, kid)
    return out
  }, [board, kidBoards])
  const byId = useMemo(() => {
    const out = new Map<string, Card>()
    for (const b of boards.values()) for (const c of b.cards) out.set(c.id, c)
    return out
  }, [boards])
  const homeOf = useMemo(() => {
    const out = new Map<string, string>()
    for (const b of boards.values()) for (const c of b.cards) out.set(c.id, b.path)
    return out
  }, [boards])
  const columns = useMemo(() => {
    const cols = boardColumns(board, matches)
    for (const kid of kidBoards) {
      if (!kid) continue
      const own = boardColumns(kid, matches)
      for (const list of kid.meta.lists) cols[pvKey(kid.path, list.id)] = own[list.id]
    }
    return cols
  }, [board, kidBoards, matches])
  const shown = draft ?? columns
  // The cards in the order a Shift-click's range runs: as shown, so not past a list's first 60.
  const order = useRef<string[]>([])
  order.current = useMemo(() => {
    const cut: Columns = {}
    for (const [key, ids] of Object.entries(columns)) cut[key] = ids.length > COLUMN_LIMIT && !expanded.has(key) ? ids.slice(0, COLUMN_LIMIT) : ids
    return boardOrder(board, cut, collapsed)
  }, [board, columns, collapsed, expanded])
  const selectRange = useCallback((id: string) => actions.selectRange(board.path, order.current, id), [board.path])

  const containerOf = (cols: Columns, id: string): string | undefined => {
    if (id.startsWith('list:')) return id.slice(5)
    if (id.startsWith(PV_DROP)) return id.slice(PV_DROP.length)
    return Object.keys(cols).find(key => cols[key].includes(id))
  }

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id)
    if (isColumnId(id)) {
      setActiveColumn(id)
      return
    }
    // A card of a child board drags its own board's selection, as it would on that board.
    const home = homeOf.get(id) ?? board.path
    const picked = home === board.path ? selected : (useStore.getState().selected[home] ?? NONE)
    const group = picked.includes(id) ? Object.values(columns).flat().filter(c => picked.includes(c)) : [id]
    setActiveId(id)
    setMoving(group)
    // The rest of the selection folds into the dragged card until the drop lays them out after it.
    const others = new Set(group.filter(c => c !== id))
    const cols: Columns = {}
    for (const [key, ids] of Object.entries(columns)) cols[key] = ids.filter(c => !others.has(c))
    setDraft(cols)
  }

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || !draft || String(over.id).startsWith('zone:') || isColumnId(active.id)) return
    const from = containerOf(draft, String(active.id))
    const to = containerOf(draft, String(over.id))
    if (!from || !to || from === to) return
    setDraft(cols => {
      if (!cols) return cols
      const next = { ...cols, [from]: cols[from].filter(id => id !== active.id), [to]: [...(cols[to] ?? [])] }
      const overIndex = next[to].indexOf(String(over.id))
      next[to].splice(overIndex < 0 ? next[to].length : overIndex, 0, String(active.id))
      return next
    })
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (isColumnId(active.id)) {
      setActiveColumn(null)
      if (over && isColumnId(over.id)) moveColumn(String(active.id), String(over.id))
      return
    }
    const cols = draft
    const group = moving
    setActiveId(null)
    setMoving([])
    setDraft(null)
    if (!cols || !over) return
    const id = String(active.id)
    const card = byId.get(id)
    if (!card) return
    const cards = group.map(c => byId.get(c)).filter((c): c is Card => !!c)
    const home = (c: Card) => homeOf.get(c.id) ?? board.path
    if (over.id === ZONE_UNLIST) {
      for (const c of cards) if (c.list !== null) void actions.updateCard(home(c), c.id, { list: null })
      return
    }
    if (over.id === ZONE_ARCHIVE) {
      void actions.archiveCards(cards.map(c => ({ path: home(c), id: c.id })))
      return
    }
    const to = containerOf(cols, id)
    if (!to) return
    let list = cols[to]
    const overId = String(over.id)
    if (!overId.startsWith('list:') && !overId.startsWith(PV_DROP) && list.includes(overId) && overId !== id) {
      list = arrayMove(list, list.indexOf(id), list.indexOf(overId))
    }
    const index = list.indexOf(id)
    const target = columnTarget(board.path, to)
    const targetBoard = boards.get(target.path)
    if (!targetBoard) return
    const sorted = target.list !== null && listSort(targetBoard.meta, targetBoard.meta.lists.find(l => l.id === target.list)) !== 'manual'
    if (cards.length > 1) {
      dropGroup(cards, target, sorted, list, index)
      return
    }
    const stays = home(card) === target.path && card.list === target.list
    if (stays && columns[to]?.indexOf(id) === index) return
    if (sorted && stays) {
      // Renumbering the list to keep the drop would rewrite (and restamp) every card in it.
      actions.toast('This list sorts itself; choose Sort cards by › Manual in its menu to order it by hand')
      return
    }
    // A sorted list places a card that lands in it itself; its pos only matters if it goes manual.
    const prev = sorted ? sortedEnd(target) : index > 0 ? byId.get(list[index - 1])?.pos : undefined
    const next = sorted ? undefined : index < list.length - 1 ? byId.get(list[index + 1])?.pos : undefined
    place(card, target, between(prev, next))
  }

  /** A card to a list of the board or of a child board: a change of its list, or a move of its file. */
  const place = (card: Card, target: { path: string; list: string | null }, pos: number) => {
    const from = homeOf.get(card.id) ?? board.path
    if (from === target.path) void actions.updateCard(from, card.id, { list: target.list, pos })
    else void actions.moveCard(from, card.id, target.path, target.list, pos)
  }

  /**
   * Lays a dragged selection out where its card was dropped, in the order the cards stood on the
   * board. `list` is the drop column without the rest of the selection and `index` the drop's place
   * in it. A sorted list takes the cards new to it at the end of its manual order and leaves the
   * ones already in it alone, as it does a single card.
   */
  const dropGroup = (
    cards: Card[],
    target: { path: string; list: string | null },
    sorted: boolean,
    list: string[],
    index: number,
  ) => {
    if (sorted && target.list !== null) {
      const arriving = cards.filter(c => c.list !== target.list || homeOf.get(c.id) !== target.path)
      if (!arriving.length) {
        actions.toast('This list sorts itself; choose Sort cards by › Manual in its menu to order it by hand')
        return
      }
      let pos = sortedEnd(target)
      for (const c of arriving) {
        pos = between(pos, undefined)
        place(c, target, pos)
      }
      return
    }
    let prev = index > 0 ? byId.get(list[index - 1])?.pos : undefined
    const next = index < list.length - 1 ? byId.get(list[index + 1])?.pos : undefined
    for (const c of cards) {
      prev = between(prev, next)
      place(c, target, prev)
    }
  }

  /** The highest pos in a list, so a card landing in a sorted one goes last in its manual order. */
  const sortedEnd = (target: { path: string; list: string | null }): number | undefined => {
    const pos = (boards.get(target.path)?.cards ?? []).filter(c => c.list === target.list && !c.archived).map(c => c.pos)
    return pos.length ? Math.max(...pos) : undefined
  }

  /**
   * Moves a list or a child board to where another one stood, archived ones keeping their places.
   * A board with no child boards and no flow written keeps to its lists alone, as before flows.
   */
  const moveColumn = (from: string, to: string) => {
    const key = (id: string) => (id.startsWith(BCOL) ? `board:${id.slice(BCOL.length)}` : `list:${id.slice(COL.length)}`)
    if (board.meta.children === undefined && flow.every(isListEntry)) {
      const lists = reorderLists(board.meta.lists, from.slice(COL.length), to.slice(COL.length))
      if (lists) void actions.setLists(board.path, lists)
      return
    }
    const moved = moveInFlow(flow, key(from), key(to), hidden)
    if (moved) void actions.setFlow(board.path, moved)
  }

  const listOf = new Map(board.meta.lists.map(l => [l.id, l]))
  const columnIds = shownFlow.map(e => (isListEntry(e) ? `${COL}${e.list}` : `${BCOL}${e.board}`))
  const draggedList = activeColumn?.startsWith(COL) ? listOf.get(activeColumn.slice(COL.length)) : undefined
  const draggedKid = activeColumn?.startsWith(BCOL) ? kidOf.get(activeColumn.slice(BCOL.length)) : undefined
  const draggedHome = activeId ? boards.get(homeOf.get(activeId) ?? board.path) : undefined

  const renderList = (list: ListDef & { unlisted?: boolean }) => {
    const ids = shown[list.id] ?? []
    if (collapsed.includes(list.id) && !activeId) {
      return (
        <CollapsedColumn
          key={list.id}
          board={board}
          list={list}
          count={ids.length}
          color={listColor(board, list.unlisted ? null : list.id)}
        />
      )
    }
    const limited = ids.length > COLUMN_LIMIT && !expanded.has(list.id) && !activeId
    const visible = limited ? ids.slice(0, COLUMN_LIMIT) : ids
    const ColumnKind = list.unlisted ? Column : SortableColumn
    return (
      <ColumnKind
        key={list.id}
        board={board}
        list={list}
        ids={ids}
        color={listColor(board, list.unlisted ? null : list.id)}
        adding={adding === list.id}
        setAdding={on => setAdding(on ? list.id : null)}
        renaming={renaming === list.id}
        setRenaming={on => setRenaming(on ? list.id : null)}
      >
        <SortableContext items={visible} strategy={verticalListSortingStrategy}>
          {visible.map(id => {
            const card = byId.get(id)
            return card ? <SortableCard key={id} board={board} card={card} commits={commits} selected={selected.includes(id)} /> : null
          })}
        </SortableContext>
        {limited && (
          <button className="show-more" onClick={() => setExpanded(s => new Set(s).add(list.id))}>
            Show all {ids.length}
          </button>
        )}
      </ColumnKind>
    )
  }

  return (
    <SelectRange.Provider value={selectRange}>
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        // dnd-kit focuses the dragged card again a moment after a drop, which blurred (and so
        // closed) an add-card field opened right after a drag.
        accessibility={{ restoreFocus: false }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => (setActiveId(null), setMoving([]), setActiveColumn(null), setDraft(null))}
      >
        <div className="kanban-wrap">
          <div className={`kanban${grab.grabbing ? ' grabbing' : ''}`} ref={scroller} {...grab.handlers}>
            {/* Ideas get a column only when there are some: it must never appear mid-drag and shift the board. */}
            {columns[UNLISTED].length > 0 && renderList({ id: UNLISTED, title: 'Map only (ideas)', unlisted: true })}
            <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
              {shownFlow.map(entry => {
                if (isListEntry(entry)) return renderList(listOf.get(entry.list)!)
                const kid = kidOf.get(entry.board)!
                return (
                  <BoardPreview
                    key={kid.path}
                    node={kid}
                    folder={entry.board}
                    board={boards.get(kid.path)}
                    columns={shown}
                    dragging={!!activeId}
                  />
                )
              })}
            </SortableContext>
            <AddListColumn board={board} flow={flow} />
          </div>
          <BoardScrollbar scroller={scroller} />
          <DragTray active={!!activeId} />
        </div>
        <DragOverlay dropAnimation={null}>
          {activeId && byId.get(activeId) && draggedHome ? (
            <div className={moving.length > 1 ? 'drag-stack' : undefined}>
              <CardFace board={draggedHome} card={byId.get(activeId)!} commits={commits} selected={false} dragging mini={draggedHome !== board} />
              {moving.length > 1 && <span className="drag-count">{moving.length}</span>}
            </div>
          ) : draggedList ? (
            <ColumnPreview
              title={draggedList.title}
              color={listColor(board, draggedList.id)}
              cards={(columns[draggedList.id] ?? []).map(id => byId.get(id)).filter((c): c is Card => !!c)}
            />
          ) : draggedKid ? (
            <div className="board-preview column-preview">
              <div className="preview-head">
                <span className="preview-open">
                  <Icon name="board" className="preview-icon" />
                  <span className="preview-title">{draggedKid.title}</span>
                </span>
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </SelectRange.Provider>
  )
}

/**
 * A child board in its parent's flow: its lists stacked, each folding by its caret (one that
 * completes its cards starts folded), with its cards as they look on the board, only narrower:
 * they open, select, drag and take right-clicks as on the board. A child's child is one card for
 * the board. The header opens the board, its lists stretching from here to their places, and
 * drags the preview along the flow.
 */
function BoardPreview({
  node,
  folder,
  board,
  columns,
  dragging,
}: {
  node: BoardNode
  folder: string
  board: LoadedBoard | undefined
  columns: Columns
  dragging: boolean
}) {
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({
    id: `${BCOL}${folder}`,
  })
  const box = useRef<HTMLElement | null>(null)
  const selected = useStore(s => s.selected[node.path] ?? NONE)
  const commits = useStore(s => s.commits[node.path])
  const folds = useStore(s => s.folds[node.path])
  const [adding, setAdding] = useState<string | null>(null)
  const grandkids = node.children
  const flow = useMemo(
    () => (board ? boardFlow(board.meta, grandkids.map(k => folderOf(node.path, k.path))) : []),
    [board, grandkids, node.path],
  )
  const lists = new Map((board?.meta.lists ?? []).map(l => [l.id, l]))
  const grandkidOf = new Map(grandkids.map(k => [folderOf(node.path, k.path), k]))
  const shownFlow = flow.filter(e => (isListEntry(e) ? !lists.get(e.list)?.archived : !grandkidOf.get(e.board)?.archived))
  const folded = (listId: string) => folds?.[listId] ?? (board ? listCompletes(board.meta, listId) : false)
  const dividers = new Set((board?.cards ?? []).filter(isDivider).map(c => c.id))
  // A Shift-click selects among the child board's cards as the preview shows them.
  const order = useRef<string[]>([])
  order.current = shownFlow.flatMap(e =>
    isListEntry(e) && !folded(e.list) ? (columns[pvKey(node.path, e.list)] ?? []).filter(id => !dividers.has(id)) : [],
  )
  const selectRange = useCallback((id: string) => actions.selectRange(node.path, order.current, id), [node.path])
  const count = board ? board.cards.filter(c => !c.archived && !isDivider(c) && c.list !== null).length : node.cardCount
  const open = (list?: string) => openFromPreview(node.path, box.current, list)
  const menu = (e: React.MouseEvent) => openContextMenu(e, previewMenu(node))
  const byId = new Map((board?.cards ?? []).map(c => [c.id, c]))

  return (
    <section
      ref={el => {
        setNodeRef(el)
        box.current = el
      }}
      className={`board-preview${isDragging ? ' lifted' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-board={node.path}
    >
      <div
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        className="preview-head"
        title="Drag to move the board along the flow"
        onContextMenu={menu}
      >
        <button className="preview-open" title={`Open ${node.title}`} onClick={() => open()}>
          <Icon name="board" className="preview-icon" />
          <span className="preview-title">{node.title}</span>
          <span className="preview-key">{node.key}</span>
          <span className="column-count">{count}</span>
        </button>
        <button className="icon-button small column-menu" aria-label={`${node.title} actions`} onClick={menu}>
          ⋯
        </button>
      </div>
      <SelectRange.Provider value={selectRange}>
        <div className="preview-body">
          {!board && <div className="muted small preview-loading">Loading…</div>}
          {board &&
            shownFlow.map(entry => {
              if (!isListEntry(entry)) {
                const kid = grandkidOf.get(entry.board)!
                return <BoardCard key={kid.path} node={kid} />
              }
              const list = lists.get(entry.list)!
              const ids = columns[pvKey(node.path, list.id)] ?? []
              return (
                <PreviewList
                  key={list.id}
                  board={board}
                  list={list}
                  ids={ids}
                  folded={folded(list.id)}
                  dragging={dragging}
                  adding={adding === list.id}
                  setAdding={on => setAdding(on ? list.id : null)}
                  onOpen={() => open(list.id)}
                >
                  <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                    {ids.map(id => {
                      const card = byId.get(id)
                      return card ? (
                        <SortableCard key={id} board={board} card={card} commits={commits} selected={selected.includes(id)} mini />
                      ) : null
                    })}
                  </SortableContext>
                </PreviewList>
              )
            })}
        </div>
      </SelectRange.Provider>
    </section>
  )
}

/** One list of a child board's preview: its caret folds it, its title opens the board. */
function PreviewList({
  board,
  list,
  ids,
  folded,
  dragging,
  adding,
  setAdding,
  onOpen,
  children,
}: {
  board: LoadedBoard
  list: ListDef
  ids: string[]
  folded: boolean
  dragging: boolean
  adding: boolean
  setAdding: (on: boolean) => void
  onOpen: () => void
  children: React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${PV_DROP}${pvKey(board.path, list.id)}` })
  const work = ids.filter(id => {
    const card = board.cards.find(c => c.id === id)
    return card && !isDivider(card)
  })
  const menu = (e: React.MouseEvent) => openContextMenu(e, listMenu(board, list, { addCard: () => setAdding(true), rename: onOpen }))
  // Folded, it still takes a card dropped on it, and shows it there while it is over it.
  const open = !folded || (dragging && isOver)
  return (
    <div ref={setNodeRef} className={`preview-list${isOver ? ' over' : ''}${folded ? ' folded' : ''}`} data-flip={list.id} data-list={list.id}>
      <div className="preview-list-head" style={{ borderLeftColor: listColor(board, list.id) }} onContextMenu={menu}>
        <button
          className="preview-fold"
          aria-expanded={!folded}
          aria-label={`${folded ? 'Unfold' : 'Fold'} ${list.title}`}
          onClick={() => actions.setFold(board.path, list.id, !folded)}
        >
          <Icon name="chevron-right" />
        </button>
        <button className="preview-list-title" title={`Open ${board.meta.title}`} onClick={onOpen}>
          {list.title}
        </button>
        <span className="column-count">{work.length}</span>
      </div>
      {open && ids.length > 0 && <div className="preview-cards">{children}</div>}
      {adding && <AddCard board={board} listId={list.id} onDone={() => setAdding(false)} />}
    </div>
  )
}

/** A child's child, in its parent's preview: its title and size; a click opens it. */
function BoardCard({ node }: { node: BoardNode }) {
  const lists = node.lists.filter(l => !l.archived).length
  return (
    <button
      className="board-card"
      data-board={node.path}
      title={`Open ${node.title}`}
      onClick={() => void actions.openBoard(node.path, 'board')}
      onContextMenu={e => openContextMenu(e, previewMenu(node))}
    >
      <span className="board-card-title">
        <Icon name="board" className="preview-icon" />
        <span>{node.title}</span>
      </span>
      <span className="board-card-size">
        {lists} list{lists === 1 ? '' : 's'} · {node.cardCount} card{node.cardCount === 1 ? '' : 's'}
      </span>
    </button>
  )
}

/** A child board's menu, on its preview or its card. */
function previewMenu(node: BoardNode): MenuItem[] {
  return [
    { heading: node.title },
    { label: 'Open', onSelect: () => void actions.openBoard(node.path, 'board') },
    { label: 'Open map', onSelect: () => void actions.openBoard(node.path, 'map') },
    { label: 'Open table', onSelect: () => void actions.openBoard(node.path, 'table') },
    'separator',
    { label: 'New board inside…', onSelect: () => actions.setModal({ kind: 'newBoard', parent: node.path }) },
    { label: 'Board settings…', onSelect: () => void actions.openSettings('board', { board: node.path }) },
    { label: 'Copy key', hint: node.key, onSelect: () => actions.copy(node.key) },
    'separator',
    { label: 'Archive board', hint: 'it leaves the flow', danger: true, onSelect: () => void actions.archiveBoard(node.path, true) },
  ]
}

/**
 * Whether a list is as tall as the board, so it runs into the terminal panel as if it went on
 * under it. A list grows or shrinks with its cards and with the board, so watch both.
 */
function useReachesBottom(column: HTMLElement | null) {
  const [full, setFull] = useState(false)
  useEffect(() => {
    const board = column?.parentElement
    if (!column || !board) return
    const check = () => setFull(column.getBoundingClientRect().bottom >= board.getBoundingClientRect().bottom - 1)
    const observer = new ResizeObserver(check)
    observer.observe(column)
    observer.observe(board)
    return () => observer.disconnect()
  }, [column])
  return full
}

/**
 * The board's sideways scrollbar, laid over its bottom edge. The board's own one would take a
 * strip of its height and leave tall lists stopping short of the terminal panel, so it is hidden
 * and this one mirrors it.
 */
function BoardScrollbar({ scroller }: { scroller: RefObject<HTMLDivElement | null> }) {
  const bar = useRef<HTMLDivElement>(null)
  const span = useRef<HTMLDivElement>(null)
  const measure = () => {
    const board = scroller.current
    if (!board || !bar.current || !span.current) return
    span.current.style.width = `${board.scrollWidth}px`
    const wasHidden = bar.current.hidden
    bar.current.hidden = board.scrollWidth <= board.clientWidth
    // Only when it appears: a scroll of the bar sets the board's in its scroll event, a frame
    // later, and a render between the two would put the bar back where the board still was. The
    // board's own scrolls reach the bar through `follow`.
    if (wasHidden && !bar.current.hidden) bar.current.scrollLeft = board.scrollLeft
  }
  // Lists are added, collapsed and moved in a render of the board, so measure after each one.
  useLayoutEffect(measure)
  useEffect(() => {
    const board = scroller.current
    if (!board) return
    const observer = new ResizeObserver(measure)
    observer.observe(board)
    const follow = () => bar.current && (bar.current.scrollLeft = board.scrollLeft)
    board.addEventListener('scroll', follow)
    return () => {
      observer.disconnect()
      board.removeEventListener('scroll', follow)
    }
  }, [scroller])
  return (
    <div
      className="kanban-scrollbar"
      ref={bar}
      hidden
      onScroll={e => scroller.current && (scroller.current.scrollLeft = e.currentTarget.scrollLeft)}
    >
      <div ref={span} />
    </div>
  )
}

/** Slides up from the bottom while a card is dragged: drop targets that are not lists. */
function DragTray({ active }: { active: boolean }) {
  return (
    <div className={`drag-tray${active ? ' up' : ''}`} aria-hidden={!active}>
      <TrayZone id={ZONE_UNLIST} label="Map only (idea)" hint="Takes it off the board, keeps it on the map" icon="◇" />
      <TrayZone id={ZONE_ARCHIVE} label="Archive" hint="Hides it; the project's archive, in its settings, restores it" icon="▣" danger />
    </div>
  )
}

function TrayZone({ id, label, hint, icon, danger }: { id: string; label: string; hint: string; icon: string; danger?: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <div ref={setNodeRef} className={`tray-zone${isOver ? ' over' : ''}${danger ? ' danger' : ''}`} data-zone={id}>
      <span className="tray-icon">{icon}</span>
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </div>
  )
}

type ColumnProps = {
  board: LoadedBoard
  list: ListDef & { unlisted?: boolean }
  ids: string[]
  color: string
  adding: boolean
  setAdding: (on: boolean) => void
  renaming: boolean
  setRenaming: (on: boolean) => void
  children: React.ReactNode
}

type DragHandle = {
  setNodeRef: (node: HTMLElement | null) => void
  setActivatorNodeRef: (node: HTMLElement | null) => void
  listeners: ReturnType<typeof useSortable>['listeners']
  attributes: ReturnType<typeof useSortable>['attributes']
  style: React.CSSProperties
  isDragging: boolean
}

/** A list column that moves when its header is dragged (not while its title is being edited). */
function SortableColumn(props: ColumnProps) {
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({
    id: `${COL}${props.list.id}`,
    disabled: props.renaming,
  })
  const drag: DragHandle = {
    setNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    style: { transform: CSS.Translate.toString(transform), transition },
    isDragging,
  }
  return <Column {...props} drag={drag} />
}

function Column({
  board,
  list,
  ids,
  color,
  adding,
  setAdding,
  renaming,
  setRenaming,
  children,
  drag,
}: ColumnProps & { drag?: DragHandle }) {
  const { setNodeRef, isOver } = useDroppable({ id: `list:${list.id}` })
  const [node, setNode] = useState<HTMLElement | null>(null)
  const full = useReachesBottom(node)
  const setDragNode = drag?.setNodeRef
  const ref = useCallback(
    (el: HTMLElement | null) => {
      setDragNode?.(el)
      setNode(el)
    },
    [setDragNode],
  )
  const work = ids.filter(id => {
    const card = board.cards.find(c => c.id === id)
    return card && !isDivider(card)
  })
  const menu = (e: React.MouseEvent) => {
    if (list.unlisted) return
    openContextMenu(e, listMenu(board, list, { addCard: () => setAdding(true), rename: () => setRenaming(true) }))
  }

  return (
    <div
      ref={ref}
      style={drag?.style}
      className={`column${full ? ' full' : ''}${isOver ? ' over' : ''}${drag?.isDragging ? ' lifted' : ''}`}
      data-list={list.id}
    >
      <div
        ref={drag?.setActivatorNodeRef}
        {...drag?.attributes}
        {...drag?.listeners}
        className={`column-head${drag ? ' draggable' : ''}`}
        style={{ borderTopColor: color }}
        title={drag && !renaming ? 'Drag to move the list; double-click to rename it' : undefined}
        onContextMenu={menu}
        onDoubleClick={e => {
          // Anywhere on the header but its button: the title alone is a line of text in its padding,
          // a narrow target next to a card, which answers a double-click anywhere on it.
          if (!list.unlisted && !renaming && !(e.target as HTMLElement).closest('button')) setRenaming(true)
        }}
      >
        {renaming ? (
          <RenameList board={board} list={list} onDone={() => setRenaming(false)} />
        ) : (
          <span className="column-title" title={list.title}>
            {list.title}
          </span>
        )}
        <span className="column-count">{work.length}</span>
        {!list.unlisted && (
          <button className="icon-button small column-menu" aria-label={`${list.title} actions`} onClick={menu}>
            ⋯
          </button>
        )}
      </div>
      <div className="column-body" ref={setNodeRef}>
        {children}
        {adding ? (
          <AddCard board={board} listId={list.id} onDone={() => setAdding(false)} />
        ) : (
          <button className="add-card" onClick={() => setAdding(true)}>
            + Add a card
          </button>
        )}
      </div>
    </div>
  )
}

function CollapsedColumn({ board, list, count, color }: { board: LoadedBoard; list: ListDef; count: number; color: string }) {
  const { setNodeRef: setDropRef } = useDroppable({ id: `list:${list.id}` })
  const { setNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: `${COL}${list.id}` })
  return (
    <button
      ref={node => {
        setDropRef(node)
        setNodeRef(node)
      }}
      {...attributes}
      {...listeners}
      className={`column collapsed${isDragging ? ' lifted' : ''}`}
      style={{ borderTopColor: color, transform: CSS.Translate.toString(transform), transition }}
      data-list={list.id}
      title={`Expand “${list.title}”`}
      onClick={() => actions.toggleCollapsed(board.path, list.id)}
      onContextMenu={e => openContextMenu(e, listMenu(board, list, { addCard: () => {}, rename: () => {} }))}
    >
      <span className="collapsed-count">{count}</span>
      <span className="collapsed-title">{list.title}</span>
    </button>
  )
}

/** What follows the pointer while a list is dragged: its header and its first cards. */
function ColumnPreview({ title, color, cards }: { title: string; color: string; cards: Card[] }) {
  const work = cards.filter(c => !isDivider(c))
  return (
    <div className="column column-preview">
      <div className="column-head" style={{ borderTopColor: color }}>
        <span className="column-title">{title}</span>
        <span className="column-count">{work.length}</span>
      </div>
      <div className="column-body">
        {work.slice(0, 4).map(card => (
          <div key={card.id} className="card">
            <div className="card-title">{card.title}</div>
          </div>
        ))}
        {work.length > 4 && <div className="muted small preview-more">+ {work.length - 4} more</div>}
      </div>
    </div>
  )
}

function RenameList({ board, list, onDone }: { board: LoadedBoard; list: ListDef; onDone: () => void }) {
  const [title, setTitle] = useState(list.title)
  const save = () => {
    const text = title.trim()
    onDone()
    if (!text || text === list.title) return
    void api.boards
      .updateMeta(board.path, { lists: board.meta.lists.map(l => (l.id === list.id ? { ...l, title: text } : l)) })
      .then(() => actions.loadBoard(board.path))
  }
  return (
    <input
      className="rename-list"
      autoFocus
      value={title}
      onFocus={e => e.target.select()}
      onChange={e => setTitle(e.target.value)}
      onBlur={save}
      onKeyDown={e => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        else if (e.key === 'Escape') {
          e.stopPropagation()
          setTitle(list.title)
          onDone()
        }
      }}
    />
  )
}

/**
 * The end of the flow: a new list, or a new child board. Either goes at the end, after the child
 * boards too; a list added by an older build goes after the last list instead.
 */
function AddListColumn({ board, flow }: { board: LoadedBoard; flow: FlowEntry[] }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ behavior: 'smooth', inline: 'end', block: 'nearest' })
  }, [open])

  const add = async () => {
    const text = title.trim()
    if (!text) return setOpen(false)
    const id = newListId(text, board.meta.lists)
    setTitle('')
    // Its colour is written down with it, so later moves never change it.
    const lists = freezeListColors([...board.meta.lists, { id, title: text }])
    const boards = board.meta.children !== undefined || !flow.every(isListEntry)
    await api.boards.updateMeta(board.path, boards ? { lists, children: [...flow, { list: id }] } : { lists })
    await actions.loadBoard(board.path)
  }

  return (
    <div className="column add-list" ref={ref}>
      {open ? (
        <div className="add-list-form">
          <input
            autoFocus
            placeholder="List title (Enter to add)"
            value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void add()
              else if (e.key === 'Escape') {
                e.stopPropagation()
                setOpen(false)
              }
            }}
            onBlur={() => (title.trim() ? void add().then(() => setOpen(false)) : setOpen(false))}
          />
        </div>
      ) : (
        <>
          <button className="add-list-button" onClick={() => setOpen(true)}>
            + Add a list
          </button>
          <button
            className="add-list-button add-board-button"
            title="A child board: it shows here, among the lists"
            onClick={() => actions.setModal({ kind: 'newBoard', parent: board.path })}
          >
            + Add a board
          </button>
        </>
      )}
    </div>
  )
}

function AddCard({ board, listId, onDone }: { board: LoadedBoard; listId: string; onDone: () => void }) {
  const [title, setTitle] = useState('')
  const submit = async () => {
    const text = title.trim()
    if (!text) return onDone()
    setTitle('')
    try {
      await api.cards.create(board.path, { title: text, list: listId === UNLISTED ? null : listId })
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  return (
    <div className="add-card-form">
      <textarea
        autoFocus
        rows={2}
        placeholder="Card title (Enter to add, Esc to stop)"
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void submit()
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            onDone()
          }
        }}
        onBlur={() => (title.trim() ? void submit().then(onDone) : onDone())}
      />
    </div>
  )
}

const SortableCard = memo(function SortableCard(props: {
  board: LoadedBoard
  card: Card
  commits: CodeCommit[] | undefined
  selected: boolean
  /** On a child board's preview: the same face, narrower. */
  mini?: boolean
}) {
  const [renaming, setRenaming] = useState(false)
  // Not draggable while its title is being edited, so selecting text in the field moves nothing.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.card.id,
    disabled: renaming,
  })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.35 : 1 }}
      {...attributes}
      {...listeners}
    >
      <CardFace {...props} renaming={renaming} setRenaming={setRenaming} />
    </div>
  )
})

/**
 * The title of a card being edited on the board, in the title's own place and look, so opening it
 * moves nothing. Enter or leaving it saves; Escape keeps the old one.
 */
function RenameCard({ board, card, onDone }: { board: LoadedBoard; card: Card; onDone: () => void }) {
  const [title, setTitle] = useState(card.title)
  const save = () => {
    const text = title.trim()
    onDone()
    if (text && text !== card.title) void actions.updateCard(board.path, card.id, { title: text })
  }
  return (
    <textarea
      className="card-title rename-card"
      autoFocus
      rows={1}
      value={title}
      onFocus={e => e.target.select()}
      onChange={e => setTitle(e.target.value)}
      onBlur={save}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          ;(e.target as HTMLTextAreaElement).blur()
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          setTitle(card.title)
          onDone()
        }
      }}
    />
  )
}

/**
 * The card's cover across the top of its face, no taller than a few lines of cards: a picked image
 * that is not here (not pulled yet, or gone) leaves the face as it was without one.
 */
function CardCover({ boardPath, src }: { boardPath: string; src: string }) {
  const url = imageUrl(boardPath, src)
  const [missing, setMissing] = useState(false)
  useEffect(() => setMissing(false), [url])
  if (!url || missing) return null
  return <img className="card-cover" src={url} alt="" draggable={false} onError={() => setMissing(true)} />
}

export function CardFace({
  board,
  card,
  commits,
  selected,
  dragging,
  mini,
  renaming,
  setRenaming,
}: {
  board: LoadedBoard
  card: Card
  commits: CodeCommit[] | undefined
  selected: boolean
  dragging?: boolean
  mini?: boolean
  renaming?: boolean
  setRenaming?: (on: boolean) => void
}) {
  const open = useStore(s => s.openCard?.boardPath === board.path && s.openCard.id === card.id)
  const selectRange = useContext(SelectRange)
  const menu = (e: React.MouseEvent) => openContextMenu(e, cardMenu(board, card))
  // A click opens the card once a double-click can no longer come of it; the second click of one
  // drops the open, so a rename never shows the modal first.
  const pendingOpen = useRef<ReturnType<typeof setTimeout>>(undefined)
  const cancelOpen = () => clearTimeout(pendingOpen.current)
  useEffect(() => cancelOpen, [])
  if (isDivider(card)) {
    return (
      <div
        className="divider-card"
        title={`${card.id} (divider)`}
        onClick={() => actions.openCard(board.path, card.id)}
        onContextMenu={menu}
      >
        <span />
      </div>
    )
  }
  const badges = cardBadges(card, board, { commits: commitsFor(commits, card).length })
  return (
    <div
      className={`card${mini ? ' mini' : ''}${selected ? ' selected' : ''}${open ? ' open' : ''}${dragging ? ' dragging' : ''}${card.complete ? ' complete' : ''}${renaming ? ' renaming' : ''}`}
      data-card={card.id}
      // Shift-click selects a range: without this the browser would select the text across it.
      onMouseDown={e => e.shiftKey && e.preventDefault()}
      onClick={e => {
        if (e.shiftKey && selectRange) selectRange(card.id)
        else if (e.ctrlKey || e.metaKey || e.shiftKey) actions.toggleSelected(board.path, card.id)
        // No rename here (the dragged face), or a click from the keyboard: open at once.
        else if (!setRenaming || renaming || e.detail === 0) actions.openCard(board.path, card.id)
        else {
          cancelOpen()
          if (e.detail === 1) pendingOpen.current = setTimeout(() => actions.openCard(board.path, card.id), OPEN_DELAY_MS)
        }
      }}
      onDoubleClick={e => {
        if (!setRenaming || e.ctrlKey || e.metaKey || e.shiftKey) return
        cancelOpen()
        setRenaming(true)
      }}
      onContextMenu={menu}
    >
      {card.cover && <CardCover boardPath={board.path} src={card.cover} />}
      {renaming && setRenaming ? (
        <RenameCard board={board} card={card} onDone={() => setRenaming(false)} />
      ) : (
        <div className="card-title">{card.title}</div>
      )}
      <FaceLabels boardPath={board.path} labels={card.labels} />
      <div className="card-meta">
        <span className="card-id">{card.id}</span>
        {badges.map(b => (
          <span key={b.key} className={badgeClass(b)} title={b.title}>
            {badgeChildren(b)}
          </span>
        ))}
      </div>
    </div>
  )
}
