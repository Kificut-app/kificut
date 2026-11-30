import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { BUILTIN_TRANSITIONS, type TransitionInfo } from '@shared/transitions'
import { transitionShader, useLibrary } from '../../store/library'
import { applyTransitionAtPlayhead } from '../../store/transitions'
import { endDrag, startDrag } from '../../lib/drag'
import { drawThumb, THUMB_HEIGHT, THUMB_WIDTH } from '../../engine/transition-thumbs'
import { PackCard } from './PackCard'

const CATEGORY_ORDER = ['Basic', 'Wipe and slide', 'Motion', 'Shape', 'Stylized']
const LIBRARY_PACK = 'gl-transitions'

function matches(t: TransitionInfo, query: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  return (
    t.name.toLowerCase().includes(q) ||
    t.description.toLowerCase().includes(q) ||
    (t.tags ?? []).some((tag) => tag.includes(q))
  )
}

export function TransitionsPanel() {
  const [query, setQuery] = useState('')
  const library = useLibrary((s) => s.transitions)
  const installed = useLibrary((s) => s.packs[LIBRARY_PACK]?.state === 'ready')

  const builtin = useMemo(() => {
    const groups = new Map<string, TransitionInfo[]>()
    for (const t of BUILTIN_TRANSITIONS) {
      if (!matches(t, query)) continue
      groups.set(t.category, [...(groups.get(t.category) ?? []), t])
    }
    return CATEGORY_ORDER.filter((c) => groups.has(c)).map((c) => [c, groups.get(c)!] as const)
  }, [query])

  const extra = useMemo(
    () =>
      [...library.values()]
        .map((t) => t.info)
        .filter((t) => matches(t, query))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [library, query]
  )

  return (
    <div className="library-panel">
      <div className="media-bin__toolbar">
        <div className="search">
          <Search size={13} />
          <input
            placeholder="Search transitions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Escape') setQuery('')
            }}
          />
        </div>
      </div>
      <div className="library-panel__body">
        <p className="panel__hint">Drag onto a cut between two clips, or click to add at the playhead.</p>
        {builtin.map(([category, items]) => (
          <section key={category} className="library-section">
            <h4>{category}</h4>
            <div className="transition-grid">
              {items.map((t) => (
                <TransitionCard key={t.id} info={t} />
              ))}
            </div>
          </section>
        ))}
        <section className="library-section">
          <h4>GL Transitions</h4>
          {installed ? (
            <>
              <div className="transition-grid">
                {extra.map((t) => (
                  <TransitionCard key={t.id} info={t} />
                ))}
              </div>
              {extra.length === 0 && query && (
                <p className="media-bin__none">No transitions match "{query}".</p>
              )}
              <PackCard id={LIBRARY_PACK} compact />
            </>
          ) : (
            <PackCard id={LIBRARY_PACK} />
          )}
        </section>
        {builtin.length === 0 && !installed && query && (
          <p className="media-bin__none">No transitions match "{query}".</p>
        )}
      </div>
    </div>
  )
}

function TransitionCard({ info }: { info: TransitionInfo }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState(false)
  const [visible, setVisible] = useState(false)

  // Previews are drawn once the card scrolls into view, so a long library opens quickly.
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    const shader = transitionShader(info.id)
    if (!visible || !ctx || !shader) return
    if (!hover) {
      drawThumb(ctx, shader, info.preview)
      return
    }
    // While hovered, play it: hold the first picture, run the transition, hold the second.
    let frame = 0
    const began = performance.now()
    const tick = () => {
      const t = ((performance.now() - began) / 1800) % 1
      drawThumb(ctx, shader, Math.min(1, Math.max(0, (t - 0.15) / 0.65)))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [visible, hover, info.id, info.preview])

  return (
    <button
      type="button"
      className="transition-card"
      draggable
      data-tip={info.description || info.name}
      onDragStart={(e) => startDrag(e, { type: 'transition', transitionType: info.id })}
      onDragEnd={endDrag}
      onClick={() => applyTransitionAtPlayhead(info.id)}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <canvas ref={canvas} width={THUMB_WIDTH} height={THUMB_HEIGHT} />
      <span>{info.name}</span>
    </button>
  )
}
