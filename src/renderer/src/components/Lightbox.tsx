// A card's images, one at a time, full size over the whole window on a dark scrim: the cover
// banner crops a picture to a strip and the description shrinks it to its column, so this is
// where one is seen clearly. Opened from an image of the description, the banner, or a cover's
// magnifier in the picker; the arrows step through the card's other images (`cardGallery`).
//
// It is put on the page's body rather than inside the card modal, whose scrim contains its
// layout (a container query) and would hold a fixed box to itself. Its keys are heard before the
// window's own: Escape here closes the picture, not the card under it.
//
// The Conversation view opens it too, on the images pasted into a message: those are `data:` URLs
// of the transcript, shown as they are, with no board to find them in.

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { imageName, imageUrl } from '@shared/images'
import { Icon } from './Icon'

export function Lightbox({ boardPath, images, start, onClose }: { boardPath?: string; images: string[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start)
  const [missing, setMissing] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const count = images.length
  const index = Math.min(Math.max(at, 0), count - 1)
  const src = images[index]
  const inline = !!src?.startsWith('data:')
  const url = !src ? undefined : inline ? src : boardPath ? imageUrl(boardPath, src) : undefined
  const name = inline ? `Image ${index + 1}` : imageName(src ?? '')
  const step = (by: number) => count > 1 && setAt(i => (i + by + count) % count)

  useEffect(() => setMissing(false), [url])

  // The focus comes in with it and goes back where it was (the image or the magnifier clicked).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.focus()
    return () => before?.focus?.()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
      if (e.key !== 'Escape' && !by) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (by) step(by)
      else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  if (!src) return null
  return createPortal(
    <div
      ref={box}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Image ${index + 1} of ${count}`}
      tabIndex={-1}
      // Kept from the card modal it belongs to in React's tree: a click here is not on its backdrop.
      onPointerDown={e => e.stopPropagation()}
      onClick={e => {
        e.stopPropagation()
        if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('lb-stage')) onClose()
      }}
    >
      <div className="lb-bar">
        <span className="lb-name" title={inline ? undefined : src}>
          {name}
        </span>
        <span className="lb-count">
          {index + 1} of {count}
        </span>
        <button className="lb-close" aria-label="Close the image" title="Close (Escape)" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="lb-stage">
        {url && !missing ? (
          <img key={url} src={url} alt={name} onError={() => setMissing(true)} />
        ) : (
          <p className="lb-missing">
            Image not here yet: <code>{inline ? name : src}</code>
          </p>
        )}
      </div>
      {count > 1 && (
        <>
          <button className="lb-step lb-prev" aria-label="Previous image" title="Previous (←)" onClick={() => step(-1)}>
            <Icon name="chevron-left" />
          </button>
          <button className="lb-step lb-next" aria-label="Next image" title="Next (→)" onClick={() => step(1)}>
            <Icon name="chevron-right" />
          </button>
        </>
      )}
    </div>,
    document.body,
  )
}
