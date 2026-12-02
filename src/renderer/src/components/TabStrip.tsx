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
import type { CSSProperties, ReactNode, RefObject } from 'react'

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
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id })
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform && { ...transform, y: 0 }),
    transition,
    position: 'relative',
    zIndex: isDragging ? 2 : undefined,
  }
  return { ref: setNodeRef, style, listeners, dragging: isDragging }
}
