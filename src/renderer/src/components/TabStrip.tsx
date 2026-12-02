import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'

// The tabs of a bar (the boards', the terminals'), reordered by dragging them sideways. The drag
// starts only past a few pixels, so a click, a middle click and a right click stay what they were;
// and only the primary button drags. While the pointer is out of the bar nothing is under it: the
// other tabs go back to their places, and a drop there puts the tab back where it was.

/** The tabs of a bar, in the order given; `onReorder` gets their ids in the order dropped. */
export function TabStrip({
  ids,
  bar,
  onReorder,
  children,
}: {
  ids: string[]
  bar: RefObject<HTMLElement | null>
  onReorder: (ids: string[]) => void
  children: ReactNode
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const collision: CollisionDetection = args => {
    const box = bar.current?.getBoundingClientRect()
    const at = args.pointerCoordinates
    if (!box || !at || at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom) return []
    return closestCenter(args)
  }
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = ids.indexOf(String(active.id))
    const to = over ? ids.indexOf(String(over.id)) : -1
    if (from >= 0 && to >= 0 && from !== to) onReorder(arrayMove(ids, from, to))
  }
  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={onDragEnd}>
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
