import { snapToFrame } from '@shared/time'
import { getBuiltinSound } from '@shared/sounds'
import { findFreeTrack, isRangeFree } from '../lib/timeline'
import { mediaUrl } from '../lib/media'
import { soundBuffer, soundSeconds, soundWav } from '../lib/sound-synth'
import { useEditor } from './editor'
import { addTrack, errorText, importPaths, placeMedia } from './actions'
import { useLibrary } from './library'
import { toast } from './ui'

/* Sound effects: where their files are, previews, and putting them on the timeline */

export type SoundSource =
  { kind: 'builtin'; id: string } | { kind: 'pack'; id: string } | { kind: 'mine'; path: string }

export function soundLabel(source: SoundSource): string {
  if (source.kind === 'builtin') return getBuiltinSound(source.id)?.name ?? source.id
  if (source.kind === 'pack') {
    const sound = useLibrary.getState().sounds.find((s) => s.id === source.id)
    return sound ? `${sound.name} (${sound.group})` : source.id
  }
  return useLibrary.getState().mySounds.find((s) => s.path === source.path)?.name ?? 'Sound'
}

/** Length in seconds, when it is known before the file is imported. */
export function soundDuration(source: SoundSource): number | null {
  if (source.kind === 'builtin') {
    const sound = getBuiltinSound(source.id)
    return sound ? soundSeconds(sound.recipe) : null
  }
  if (source.kind === 'pack')
    return useLibrary.getState().sounds.find((s) => s.id === source.id)?.duration ?? null
  return null
}

/** The file to import: Kificut's own sounds are rendered and saved the first time. */
export async function soundFile(source: SoundSource): Promise<string> {
  if (source.kind === 'builtin') {
    const sound = getBuiltinSound(source.id)
    if (!sound) throw new Error('Unknown sound.')
    return window.kificut.sounds.saveBuiltin(sound.name, soundWav(sound.recipe))
  }
  if (source.kind === 'pack') return window.kificut.sounds.usePack(source.id)
  return source.path
}

/**
 * Puts a sound on the timeline at a time. Sound effects are layered, so they never cover another
 * clip: when the given track is busy there, or none is given, the sound goes on the first audio
 * track that is free, or a new one.
 */
export async function placeSound(source: SoundSource, time?: number, trackId?: string | null): Promise<void> {
  try {
    const path = await soundFile(source)
    const [item] = await importPaths([path])
    const state = useEditor.getState()
    if (!item || !state.project) return
    const start = snapToFrame(Math.max(0, time ?? state.playhead), state.project.settings.fps)
    let track = trackId ?? null
    if (!track || !isRangeFree(state.project, track, start, start + item.duration)) {
      const free = findFreeTrack(state.project, 'audio', start, start + item.duration, false)
      track = free?.id ?? addTrack('audio')
    }
    placeMedia(item.id, start, track)
  } catch (error) {
    toast({ kind: 'error', title: 'The sound could not be added', message: errorText(error) })
  }
}

/* Listening before adding */

let context: AudioContext | null = null
let playing: { stop: () => void; key: string } | null = null
const listeners = new Set<(key: string | null) => void>()

function notify(key: string | null): void {
  for (const listener of listeners) listener(key)
}

export function onPreviewChange(listener: (key: string | null) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function soundKey(source: SoundSource): string {
  return source.kind === 'mine' ? `mine:${source.path}` : `${source.kind}:${source.id}`
}

export function stopPreview(): void {
  playing?.stop()
  playing = null
  notify(null)
}

/** Plays a sound once; playing it again while it plays stops it. */
export function previewSound(source: SoundSource): void {
  const key = soundKey(source)
  const again = playing?.key === key
  stopPreview()
  if (again) return
  const done = () => {
    if (playing?.key === key) {
      playing = null
      notify(null)
    }
  }
  if (source.kind === 'builtin') {
    const sound = getBuiltinSound(source.id)
    if (!sound) return
    context ??= new AudioContext()
    void context.resume()
    const node = context.createBufferSource()
    node.buffer = soundBuffer(context, sound.recipe)
    node.connect(context.destination)
    node.onended = done
    node.start()
    playing = { key, stop: () => node.stop() }
  } else {
    const path =
      source.kind === 'pack'
        ? useLibrary.getState().sounds.find((s) => s.id === source.id)?.file
        : source.path
    if (!path) return
    const audio = new Audio(mediaUrl(path))
    audio.onended = done
    audio.onerror = done
    void audio.play().catch(done)
    playing = { key, stop: () => audio.pause() }
  }
  notify(key)
}
