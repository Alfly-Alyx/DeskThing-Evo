import { useEffect, useRef, useState } from 'react'
import { fallbackTextTone, getArtworkDrawRect, getRegionTextTone } from './artworkContrast.js'

const fallback = { metadata: fallbackTextTone, clock: fallbackTextTone }

export function useArtworkContrast(artwork: string | null, fit: 'cover' | 'contain', contentKey: string) {
  const container = useRef<HTMLElement>(null)
  const resample = useRef<(() => void) | null>(null)
  const [contrast, setContrast] = useState(fallback)

  useEffect(() => {
    setContrast(fallback)
    if (!artwork) return
    let stopped = false
    // A failed CORS request must never hide or replace the displayed artwork.
    const image = new Image()
    image.crossOrigin = 'anonymous'
    const sample = () => {
      const element = container.current
      if (stopped || !element || !image.naturalWidth || !element.clientWidth || !element.clientHeight) return
      const canvas = document.createElement('canvas')
      const scale = 96 / Math.max(element.clientWidth, element.clientHeight)
      canvas.width = Math.max(1, Math.round(element.clientWidth * scale))
      canvas.height = Math.max(1, Math.round(element.clientHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) return
      const rect = getArtworkDrawRect(image.naturalWidth, image.naturalHeight, canvas.width, canvas.height, fit)
      if (!rect) return
      try {
        context.fillStyle = '#101010'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, rect.x, rect.y, rect.width, rect.height)
        const region = (selector: string) => {
          const pixels: number[] = []
          const viewport = element.getBoundingClientRect()
          const scaleX = canvas.width / viewport.width
          const scaleY = canvas.height / viewport.height
          for (const paragraph of Array.from(element.querySelectorAll(selector))) {
            const bounds = paragraph.getBoundingClientRect()
            const range = document.createRange()
            range.selectNodeContents(paragraph)
            // A paragraph spans the screen; its text ranges cover only the
            // actual glyph lines. Clip lines hidden by the two-line limit.
            for (const line of Array.from(range.getClientRects())) {
              const left = Math.max(viewport.left, bounds.left, line.left)
              const top = Math.max(viewport.top, bounds.top, line.top)
              const right = Math.min(viewport.right, bounds.right, line.right)
              const bottom = Math.min(viewport.bottom, bounds.bottom, line.bottom)
              if (right <= left || bottom <= top) continue
              const x = Math.max(0, Math.min(canvas.width - 1, Math.floor((left - viewport.left) * scaleX)))
              const y = Math.max(0, Math.min(canvas.height - 1, Math.floor((top - viewport.top) * scaleY)))
              const width = Math.max(1, Math.min(canvas.width - x, Math.ceil((right - left) * scaleX)))
              const height = Math.max(1, Math.min(canvas.height - y, Math.ceil((bottom - top) * scaleY)))
              pixels.push(...context.getImageData(x, y, width, height).data)
            }
          }
          return getRegionTextTone(pixels)
        }
        setContrast({
          metadata: region('.album-cover__metadata p'),
          clock: region('.album-cover__clock')
        })
      } catch {
        // Some external artwork servers forbid reading pixels; keep safe contrast.
        setContrast(fallback)
      }
    }
    resample.current = sample
    image.onload = sample
    image.onerror = () => { if (!stopped) setContrast(fallback) }
    image.src = artwork
    window.addEventListener('resize', sample)
    return () => {
      stopped = true
      image.onload = null
      image.onerror = null
      resample.current = null
      window.removeEventListener('resize', sample)
    }
  }, [artwork, fit])

  // Track/clock text can change while the cover stays the same. Reuse its pixels.
  useEffect(() => { resample.current?.() }, [contentKey])

  return { container, contrast }
}
