import { useEffect, useRef } from 'react'
import { TAKE_PEAK_RATE } from '@shared/voiceover'
import { useEditor } from '../../store/editor'
import { takePeaks, useVoiceover } from '../../store/voiceover'

/**
 * The voiceover take being recorded, on its track: it grows with the playhead and draws the
 * waveform as the samples arrive. Only the part in view is drawn, so long takes stay cheap.
 */
export function TakeGhost({
  zoom,
  height,
  visibleLeft,
  visibleRight
}: {
  zoom: number
  height: number
  visibleLeft: number
  visibleRight: number
}) {
  const start = useVoiceover((s) => s.start)
  const phase = useVoiceover((s) => s.phase)
  const count = useVoiceover((s) => s.peaks)
  const playhead = useEditor((s) => s.playhead)
  const canvas = useRef<HTMLCanvasElement>(null)

  const running = phase === 'recording' || phase === 'saving'
  const width = running ? Math.max(0, (playhead - start) * zoom) : 0
  const left = start * zoom
  const segLeft = Math.max(0, Math.floor(visibleLeft - left))
  const segRight = Math.min(width, Math.ceil(visibleRight - left))
  const segWidth = Math.max(0, segRight - segLeft)

  useEffect(() => {
    const el = canvas.current
    if (!el || segWidth <= 0) return
    const dpr = window.devicePixelRatio || 1
    el.width = Math.ceil(segWidth * dpr)
    el.height = Math.ceil(height * dpr)
    const ctx = el.getContext('2d')!
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, segWidth, height)
    ctx.fillStyle = 'rgba(255, 190, 186, 0.8)'
    const peaks = takePeaks()
    const mid = height / 2
    for (let x = 0; x < segWidth; x++) {
      const i0 = Math.floor(((segLeft + x) / zoom) * TAKE_PEAK_RATE)
      const i1 = Math.max(i0 + 1, Math.ceil(((segLeft + x + 1) / zoom) * TAKE_PEAK_RATE))
      if (i0 >= peaks.length) break
      let peak = 0
      for (let i = i0; i < Math.min(i1, peaks.length); i++) if (peaks[i] > peak) peak = peaks[i]
      const h = Math.max(0.5, Math.min(1, Math.pow(peak, 0.75)) * (mid - 2))
      ctx.fillRect(x, mid - h, 1, h * 2)
    }
  }, [count, segLeft, segWidth, zoom, height])

  return (
    <div className="take-ghost" style={{ left, width, height }} aria-label="Voiceover being recorded">
      {segWidth > 0 && <canvas ref={canvas} style={{ left: segLeft, width: segWidth, height }} />}
      {width > 70 && <span className="take-ghost__label">Recording</span>}
    </div>
  )
}
