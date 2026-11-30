import { useEffect, useMemo, useState } from 'react'
import { FolderOpen, Pause, Play, Plus, Search } from 'lucide-react'
import { BUILTIN_SOUNDS, SOUND_CATEGORIES } from '@shared/sounds'
import { refreshMySounds, useLibrary } from '../../store/library'
import {
  onPreviewChange,
  placeSound,
  previewSound,
  soundDuration,
  soundKey,
  stopPreview,
  type SoundSource
} from '../../store/sounds'
import { endDrag, startDrag } from '../../lib/drag'
import { Button, IconButton, Select, cx } from '../ui/controls'
import { PackCard } from './PackCard'

const LIBRARY_PACK = 'uisfx'

function usePlaying(): string | null {
  const [key, setKey] = useState<string | null>(null)
  useEffect(() => {
    const off = onPreviewChange(setKey)
    return () => {
      off()
      stopPreview()
    }
  }, [])
  return key
}

function seconds(value: number | null): string {
  if (value === null) return ''
  return value < 10 ? `${value.toFixed(1)} s` : `${Math.round(value)} s`
}

export function SoundsPanel() {
  const [query, setQuery] = useState('')
  const [style, setStyle] = useState('Minimal')
  const playing = usePlaying()
  const packSounds = useLibrary((s) => s.sounds)
  const mySounds = useLibrary((s) => s.mySounds)
  const installed = useLibrary((s) => s.packs[LIBRARY_PACK]?.state === 'ready')
  const q = query.trim().toLowerCase()

  useEffect(() => {
    void refreshMySounds()
  }, [])

  const builtin = useMemo(
    () =>
      SOUND_CATEGORIES.map(
        (category) =>
          [
            category,
            BUILTIN_SOUNDS.filter((s) => s.category === category && (!q || s.name.toLowerCase().includes(q)))
          ] as const
      ).filter(([, list]) => list.length > 0),
    [q]
  )
  const styles = useMemo(() => [...new Set(packSounds.map((s) => s.group))], [packSounds])
  const library = useMemo(() => {
    const groups = new Map<string, typeof packSounds>()
    for (const sound of packSounds) {
      if (sound.group !== style) continue
      if (q && !sound.name.toLowerCase().includes(q) && !sound.category.toLowerCase().includes(q)) continue
      groups.set(sound.category, [...(groups.get(sound.category) ?? []), sound])
    }
    return [...groups]
  }, [packSounds, style, q])
  const mine = mySounds.filter((s) => !q || s.name.toLowerCase().includes(q))

  return (
    <div className="library-panel">
      <div className="media-bin__toolbar">
        <div className="search">
          <Search size={13} />
          <input
            placeholder="Search sounds"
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
        <p className="panel__hint">Drag onto the timeline, or click + to add at the playhead.</p>
        {builtin.map(([category, list]) => (
          <section key={category} className="library-section">
            <h4>{category}</h4>
            {list.map((sound) => (
              <SoundRow
                key={sound.id}
                source={{ kind: 'builtin', id: sound.id }}
                name={sound.name}
                playing={playing}
              />
            ))}
          </section>
        ))}

        <section className="library-section">
          <h4>My Sounds</h4>
          {mine.map((sound) => (
            <SoundRow
              key={sound.path}
              source={{ kind: 'mine', path: sound.path }}
              name={sound.name}
              playing={playing}
            />
          ))}
          {mySounds.length === 0 && (
            <p className="library-section__empty">
              Your own sound effects, kept in Documents/Kificut/Sounds.
            </p>
          )}
          <div className="library-section__actions">
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() =>
                void window.kificut.sounds.addMine().then((list) => useLibrary.setState({ mySounds: list }))
              }
            >
              Add Sounds
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<FolderOpen size={14} />}
              onClick={() => void window.kificut.sounds.openMine()}
            >
              Open Folder
            </Button>
          </div>
        </section>

        <section className="library-section">
          <h4>UI SFX</h4>
          {installed ? (
            <>
              <div className="library-section__style">
                <span>Style</span>
                <Select<string>
                  value={style}
                  options={styles.map((s) => ({ value: s, label: s }))}
                  onChange={(value) => setStyle(value)}
                />
              </div>
              {library.map(([category, list]) => (
                <div key={category} className="library-group">
                  <h5>{category}</h5>
                  {list.map((sound) => (
                    <SoundRow
                      key={sound.id}
                      source={{ kind: 'pack', id: sound.id }}
                      name={sound.name}
                      playing={playing}
                    />
                  ))}
                </div>
              ))}
              <PackCard id={LIBRARY_PACK} compact />
            </>
          ) : (
            <PackCard id={LIBRARY_PACK} />
          )}
        </section>
      </div>
    </div>
  )
}

function SoundRow({ source, name, playing }: { source: SoundSource; name: string; playing: string | null }) {
  const key = soundKey(source)
  const active = playing === key
  // Kificut's sounds are rendered once and cached, so this is cheap after the first time.
  const length = soundDuration(source)
  return (
    <div
      className={cx('sound-row', active && 'is-playing')}
      draggable
      onDragStart={(e) => startDrag(e, { type: 'sound', source, duration: length })}
      onDragEnd={endDrag}
    >
      <IconButton
        size="sm"
        tip={active ? 'Stop' : 'Listen'}
        active={active}
        onClick={() => previewSound(source)}
      >
        {active ? <Pause size={13} /> : <Play size={13} />}
      </IconButton>
      <span className="sound-row__name">{name}</span>
      <span className="sound-row__length">{seconds(length)}</span>
      <IconButton size="sm" tip="Add at playhead" onClick={() => void placeSound(source)}>
        <Plus size={14} />
      </IconButton>
    </div>
  )
}
