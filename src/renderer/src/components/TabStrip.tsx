import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'

// The tabs of the tab bar (a project's, or a session's), reordered by dragging them sideways. The drag
// starts only past a few pixels, so a click, a middle click and a right click stay what they were;
// and only the primary button drags. While the pointer is out of the bar nothing is under it: the
// other tabs go back to their places, and a drop there puts the tab back where it was, unless it
// lands on the main area, which gives the project (or the session) a window of its own.

/**
 * The tabs of a bar, in the order given; `onReorder` gets their ids in the order dropped. A tab
 * dragged out of the bar onto `outside` (the main area) is `onDropOut`'s, and `onOverOutside` says
 * while the pointer is over it, for the drop to show where it lands.
 */
export function TabStrip({
  ids,
  bar,
  onReorder,
  outside,
  onOverOutside,
  onDropOut,
  children,
}: {
  ids: string[]
  bar: RefObject<HTMLElement | null>
  onReorder: (ids: string[]) => void
  outside?: () => HTMLElement | null
  onOverOutside?: (over: boolean) => void
  onDropOut?: (id: string) => void
  children: ReactNode
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const within = (box: DOMRect | undefined, at: { x: number; y: number } | null | undefined) =>
    !!box && !!at && at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom
  const collision: CollisionDetection = args => {
    if (!within(bar.current?.getBoundingClientRect(), args.pointerCoordinates)) return []
    return closestCenter(args)
  }
  // Where the pointer is: where the drag started, moved by the drag's delta.
  const pointer = (e: DragMoveEvent | DragEndEvent) => {
    const start = e.activatorEvent as PointerEvent | null
    return start && 'clientX' in start ? { x: start.clientX + e.delta.x, y: start.clientY + e.delta.y } : null
  }
  const overOutside = (e: DragMoveEvent | DragEndEvent) =>
    !within(bar.current?.getBoundingClientRect(), pointer(e)) && within(outside?.()?.getBoundingClientRect(), pointer(e))
  const onDragEnd = (e: DragEndEvent) => {
    onOverOutside?.(false)
    if (onDropOut && overOutside(e)) {
      onDropOut(String(e.active.id))
      return
    }
    const from = ids.indexOf(String(e.active.id))
    const to = e.over ? ids.indexOf(String(e.over.id)) : -1
    if (from >= 0 && to >= 0 && from !== to) onReorder(arrayMove(ids, from, to))
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragMove={e => onOverOutside?.(overOutside(e))}
      onDragEnd={onDragEnd}
      onDragCancel={() => onOverOutside?.(false)}
    >
      <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

/**
 * A tab of a `TabStrip`: its ref, its style (moved sideways only) and the listeners that start its
 * drag. The listeners alone, not dnd-kit's attributes: the tab keeps its own role.
 */
export function useTabDrag(id: string) {
  const { setNodeRef, node, listeners, transform, transition, isDragging } = useSortable({ id })
  // The dragged tab is drawn within its strip's content. A transform counts towards a scroll
  // container's overflow: let it past the last tab and the strip grows a scrollbar, and the drag's
  // autoscroll then scrolls it away from the other tabs. Measured in the first render of a drag,
  // while the tab is still untransformed, in the strip's content coordinates, so a scroll during
  // the drag doesn't move the bounds. Only the drawing is held: the drop still goes by the pointer.
  const span = useRef<{ min: number; max: number } | null>(null)
  if (!isDragging) span.current = null
  else if (!span.current && node.current?.parentElement) {
    const strip = node.current.parentElement
    const tab = node.current.getBoundingClientRect()
    const left = tab.left - strip.getBoundingClientRect().left - strip.clientLeft + strip.scrollLeft
    span.current = { min: -left, max: strip.scrollWidth - left - tab.width }
  }
  const x = transform && span.current ? Math.min(Math.max(transform.x, span.current.min), span.current.max) : transform?.x
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform && { ...transform, x: x ?? 0, y: 0 }),
    transition,
    position: 'relative',
    zIndex: isDragging ? 2 : undefined,
  }
  return { ref: setNodeRef, style, listeners, dragging: isDragging }
}
