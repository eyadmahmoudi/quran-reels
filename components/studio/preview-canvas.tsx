'use client'

import { useEffect, useRef } from 'react'
import type { Verse } from '@/lib/quran-types'
import { drawVerseStill, loadBackgroundImage, loadReelFonts, type ReelStyle } from '@/lib/reel-renderer'

const WIDTH = 540
const HEIGHT = 960

interface PreviewCanvasProps {
  style: ReelStyle
  verse: Verse | undefined
}

export function PreviewCanvas({ style, verse }: PreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Kept between settings, so a change does not restart the animation.
  const startedAt = useRef<number | null>(null)

  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d', { alpha: false })
    if (!ctx) return

    let cancelled = false
    let frame: number | null = null
    let image: HTMLImageElement | null = null
    let imageReady = false
    const start = (startedAt.current ??= performance.now())

    const draw = () => drawVerseStill(ctx, WIDTH, style, image, verse, performance.now() - start)
    const animate = () => {
      draw()
      frame = requestAnimationFrame(animate)
    }

    void loadBackgroundImage(style.background).then((loaded) => {
      if (cancelled) return
      image = loaded
      imageReady = true
      if (style.background.type === 'animated') animate()
      else draw()
    })
    // A still background is drawn once, so draw it again with the real fonts.
    void loadReelFonts(style.calligraphyStyle).then(() => {
      if (!cancelled && imageReady && frame === null) draw()
    })

    return () => {
      cancelled = true
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [style, verse])

  return <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} className="block h-full w-full" />
}
