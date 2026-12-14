import { useEffect, type RefObject } from 'react'

// A row of tabs with more tabs than fit scrolls sideways, but most mice only have an up-and-down
// wheel: over such a row the wheel scrolls it sideways instead, as in a browser's or an editor's
// tab bar. A row whose tabs all fit leaves the wheel alone, so the bar around it (the tab bar,
// when it has more rows than it shows) still scrolls up and down. A sideways scroll (a touchpad,
// a tilted wheel) is the row's own already and passes through as it is. The listener is added by
// hand, not as React's onWheel: React's is passive, and it could not stop the bar scrolling too.
// It is added again after every render, as the element may come and go (a view drawn empty first).

/** The wheel over `ref`'s element scrolls it sideways while it overflows that way. */
export function useWheelSideways(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
      if (el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      // A wheel counted in lines or pages, not pixels, is turned into pixels.
      const step = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1
      el.scrollLeft += e.deltaY * step
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })
}
