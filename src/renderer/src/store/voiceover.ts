import { useEffect } from 'react'
import { create } from 'zustand'
import type { MediaItem, Project, Track } from '@shared/types'
import { snapToFrame } from '@shared/time'
import {
  DEFAULT_VOICEOVER_SETTINGS,
  encodePcm24,
  leadInPlan,
  TAKE_PEAK_RATE,
  VOICEOVER_BITS,
  VOICEOVER_FILE,
  type VoiceoverSettings
} from '@shared/voiceover'
import { Microphone, microphoneKey, type MicMessage } from '../engine/voiceover'
import { player } from '../engine/player'
import { createClip, uid } from '../lib/factory'
import { resolveOverlaps } from '../lib/timeline'
import { commit, select, useEditor } from './editor'
import { appendTrack, errorText } from './actions'
import { setVoiceMode, toast, useUi } from './ui'

/*
 * Recording voiceover takes. A take starts at the playhead (or the In point), plays the timeline
 * while the microphone records, and lands on an audio track as a WAV clip when it stops. The
 * microphone's samples are lined up with the playback clock (see captureFrame), so a word said on
 * cue sits on that cue.
 */

const SETTINGS_KEY = 'kificut.voiceover'
/** Samples are sent to the main process in pieces of about half a second (24-bit, 48 kHz). */
const FLUSH_BYTES = 72_000
/** Takes shorter than this (a stop pressed right away) are dropped. */
const MIN_TAKE_SECONDS = 0.2
export const VOICEOVER_TRACK_NAME = 'Voiceover'
const MIC_BLOCKED =
  'Kificut is not allowed to use the microphone. Turn it on in System Settings > Privacy & Security > Microphone.'

function loadSettings(): VoiceoverSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<VoiceoverSettings>
    return { ...DEFAULT_VOICEOVER_SETTINGS, ...saved }
  } catch {
    return { ...DEFAULT_VOICEOVER_SETTINGS }
  }
}

export const useVoiceoverSettings = create<VoiceoverSettings>(loadSettings)

useVoiceoverSettings.subscribe((settings) => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Remembering the settings is a convenience only.
  }
  void syncMicrophone()
})

export function updateVoiceoverSettings(patch: Partial<VoiceoverSettings>): void {
  useVoiceoverSettings.setState(patch)
}

export type VoiceoverPhase = 'idle' | 'preparing' | 'countdown' | 'recording' | 'saving'

interface VoiceoverState {
  phase: VoiceoverPhase
  /** Seconds left in the countdown. */
  countdown: number
  /** Where the take starts on the timeline. */
  start: number
  /** Where it stops on its own (the Out point), or null to stop by hand. */
  stopAt: number | null
  /** The audio track the take goes on; null for a new track. */
  trackId: string | null
  /** Seconds recorded. */
  elapsed: number
  /** Grows as peaks arrive, so the take on the timeline redraws. */
  peaks: number
  micOpen: boolean
  micError: string | null
}

export const useVoiceover = create<VoiceoverState>(() => ({
  phase: 'idle',
  countdown: 0,
  start: 0,
  stopAt: null,
  trackId: null,
  elapsed: 0,
  peaks: 0,
  micOpen: false,
  micError: null
}))

/** Peak levels of the take being recorded, TAKE_PEAK_RATE per second. */
const peaks: number[] = []

export function takePeaks(): readonly number[] {
  return peaks
}

/* The microphone, shared by the meter in the Voice tab and the take being recorded */

let mic: Microphone | null = null
let micUsers = 0
let micQueue: Promise<unknown> = Promise.resolve()
const levelListeners = new Set<(peak: number, rms: number) => void>()

function projectSampleRate(): number {
  return useEditor.getState().project?.settings.sampleRate ?? 48000
}

function micErrorText(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.'
  if (name === 'NotAllowedError') return MIC_BLOCKED
  if (name === 'NotReadableError') return 'The microphone is in use by another app or cannot be opened.'
  return errorText(error)
}

function closeMicrophone(): void {
  mic?.close()
  mic = null
  useVoiceover.setState({ micOpen: false })
  for (const listener of levelListeners) listener(0, 0)
}

/** Opens, reopens or closes the microphone to match the settings and whether anything uses it. */
function syncMicrophone(): Promise<Microphone | null> {
  const run = micQueue.then(async () => {
    const settings = useVoiceoverSettings.getState()
    const key = microphoneKey(settings, projectSampleRate())
    // A take keeps its microphone even if the settings change under it.
    if (mic && (micUsers === 0 || !mic.live || (mic.key !== key && !take))) closeMicrophone()
    if (micUsers > 0 && !mic) {
      try {
        // macOS asks once; getUserMedia alone would just fail there.
        if (!(await window.kificut.voiceover.allowMicrophone())) throw new Error(MIC_BLOCKED)
        const opened = await Microphone.open(settings, projectSampleRate())
        opened.onMessage = onMicMessage
        opened.onLost = onMicLost
        mic = opened
        useVoiceover.setState({ micOpen: true, micError: null })
      } catch (error) {
        useVoiceover.setState({ micOpen: false, micError: micErrorText(error) })
      }
    }
    return mic
  })
  micQueue = run.catch(() => undefined)
  return run
}

function onMicMessage(message: MicMessage): void {
  if (message.type === 'level') {
    for (const listener of levelListeners) listener(message.peak, message.rms)
  } else if (take) {
    if (message.type === 'audio') receive(take, message.samples)
    else take.resolveEnded()
  }
}

function onMicLost(): void {
  const current = take
  closeMicrophone()
  useVoiceover.setState({ micError: 'The microphone was disconnected.' })
  if (current && useVoiceover.getState().phase === 'recording') {
    current.note = 'The microphone was disconnected, so the take ends there.'
    current.resolveEnded()
    stopVoiceover()
  } else if (current) cancelVoiceover()
}

/** Keeps the microphone open while the calling component is shown, for its level meter. */
export function useMicrophone(): void {
  useEffect(() => {
    // A hidden window does not need the microphone (and the system would show it as in use).
    let holding = false
    const update = () => {
      if (holding === !document.hidden) return
      holding = !holding
      micUsers += holding ? 1 : -1
      void syncMicrophone()
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      document.removeEventListener('visibilitychange', update)
      if (holding) {
        micUsers--
        void syncMicrophone()
      }
    }
  }, [])
}

/** Calls back with the microphone's peak and RMS level, about 47 times a second. */
export function onMicLevel(listener: (peak: number, rms: number) => void): () => void {
  levelListeners.add(listener)
  return () => levelListeners.delete(listener)
}

/* Takes */

interface Take {
  mic: Microphone | null
  /** The file in the main process. */
  id: string | null
  projectId: string
  start: number
  stopAt: number | null
  trackId: string | null
  timers: number[]
  /** The microphone frame where the take starts, once the timeline plays. */
  frame: number | null
  playFrom: number
  playStarted: number
  muted: boolean
  ending: boolean
  frames: number
  pending: Uint8Array[]
  pendingBytes: number
  writes: Promise<void>
  failed: string | null
  note: string | null
  peakBucket: number
  peakCount: number
  ended: Promise<void>
  resolveEnded: () => void
  unsubscribe: () => void
}

let take: Take | null = null

export function isVoiceoverActive(): boolean {
  return useVoiceover.getState().phase !== 'idle'
}

/** The audio track a take goes on: the preferred one if usable, else the Voiceover track, else null for a new one. */
export function recordingTrack(project: Project, preferred: string | null): string | null {
  if (preferred === 'new') return null
  const usable = (t: Track) => t.kind === 'audio' && !t.locked
  const chosen = preferred ? project.tracks.find((t) => t.id === preferred) : undefined
  if (chosen && usable(chosen)) return chosen.id
  return project.tracks.find((t) => usable(t) && t.name === VOICEOVER_TRACK_NAME)?.id ?? null
}

export function hasInOut(project: Project): boolean {
  return project.inPoint !== null && project.outPoint !== null && project.outPoint > project.inPoint
}

/**
 * Starts a take, or stops (or cancels) the one in progress. Starting also shows Voice > Record,
 * which has the level meter and the buttons.
 */
export function toggleVoiceover(trackId?: string): void {
  const phase = useVoiceover.getState().phase
  if (phase === 'idle') {
    useUi.setState({ mediaTab: 'voice' })
    setVoiceMode('record')
    void startVoiceover(trackId)
  } else if (phase === 'recording') stopVoiceover()
  else if (phase !== 'saving') cancelVoiceover()
}

export async function startVoiceover(trackId?: string): Promise<void> {
  if (take || useVoiceover.getState().phase !== 'idle') return
  const editor = useEditor.getState()
  const project = editor.project
  if (!project) return
  if (editor.playing) player.pause()
  if (trackId) updateVoiceoverSettings({ track: trackId })
  const settings = useVoiceoverSettings.getState()
  const inOut = settings.range === 'in-out' && hasInOut(project)
  const start = inOut ? project.inPoint! : snapToFrame(useEditor.getState().playhead, project.settings.fps)
  const stopAt = inOut ? project.outPoint! : null

  let resolveEnded = () => {}
  const current: Take = {
    mic: null,
    id: null,
    projectId: project.id,
    start,
    stopAt,
    trackId: recordingTrack(project, settings.track),
    timers: [],
    frame: null,
    playFrom: start,
    playStarted: 0,
    muted: false,
    ending: false,
    frames: 0,
    pending: [],
    pendingBytes: 0,
    writes: Promise.resolve(),
    failed: null,
    note: null,
    peakBucket: 0,
    peakCount: 0,
    ended: new Promise<void>((resolve) => (resolveEnded = resolve)),
    resolveEnded: () => resolveEnded(),
    unsubscribe: () => {}
  }
  take = current
  micUsers++
  peaks.length = 0
  useVoiceover.setState({
    phase: 'preparing',
    start,
    stopAt,
    trackId: current.trackId,
    elapsed: 0,
    peaks: 0,
    countdown: settings.countdown
  })

  try {
    const opened = await syncMicrophone()
    if (!opened) throw new Error(useVoiceover.getState().micError ?? 'The microphone is not available.')
    if (take !== current) return
    current.mic = opened
    const file = await window.kificut.voiceover.begin({
      sampleRate: opened.sampleRate,
      channels: 1,
      bits: VOICEOVER_BITS
    })
    if (take !== current) {
      void window.kificut.voiceover.discard(file.id)
      return
    }
    current.id = file.id
  } catch (error) {
    if (take === current) {
      release(current)
      toast({ kind: 'error', title: 'Could not record a voiceover', message: errorText(error) })
    }
    return
  }

  const plan = leadInPlan(start, settings.countdown, settings.leadIn)
  const later = (seconds: number, run: () => void) =>
    current.timers.push(window.setTimeout(() => take === current && run(), seconds * 1000))
  useVoiceover.setState({ phase: settings.countdown > 0 ? 'countdown' : 'recording' })
  for (let s = 1; s < settings.countdown; s++)
    later(s, () => useVoiceover.setState({ countdown: settings.countdown - s }))
  later(plan.delay, () => play(current, plan.from, settings.hearProject, settings.syncOffset))
  if (settings.countdown > 0)
    later(settings.countdown, () => useVoiceover.setState({ phase: 'recording', countdown: 0 }))
}

/**
 * Plays the timeline from `from` and tells the microphone which frame the take starts on: the sound
 * made once the narrator sees and hears the start, moved by the user's timing setting (ms).
 */
function play(current: Take, from: number, hearProject: boolean, syncOffset: number): void {
  const microphone = current.mic!
  useEditor.setState({ playhead: from })
  if (!hearProject) {
    player.setProgramMuted(true)
    current.muted = true
  }
  player.play(1, { recording: true })
  current.playFrom = from
  current.playStarted = player.performanceTimeAt(from)
  const delay = player.outputLatency() - syncOffset / 1000
  const frame = microphone.frameAt(player.performanceTimeAt(current.start), delay)
  current.frame = frame
  microphone.begin(
    frame,
    current.stopAt === null
      ? null
      : frame + Math.round((current.stopAt - current.start) * microphone.sampleRate)
  )
  current.unsubscribe = useEditor.subscribe((state, prev) => {
    if (take !== current || current.ending) return
    const expected = current.playFrom + (performance.now() - current.playStarted) / 1000
    if (prev.playing && !state.playing) {
      // Paused with Space, K or the play button: the take ends where the playhead stopped.
      end(current, state.playhead)
    } else if (state.project?.id !== current.projectId) {
      end(current, expected)
    } else if (current.stopAt !== null && state.playhead >= current.stopAt) {
      end(current, current.stopAt)
    } else if (state.playhead !== prev.playhead && Math.abs(state.playhead - expected) > 0.5) {
      // Someone moved the playhead: the take ends where it was.
      end(current, expected)
    }
  })
}

/** Ends the take at timeline time `time`, or drops it when it had not started yet. */
function end(current: Take, time: number): void {
  if (take !== current || current.ending) return
  if (current.frame === null || time - current.start < MIN_TAKE_SECONDS) {
    cancelVoiceover()
    return
  }
  current.ending = true
  current.mic?.end(current.frame + Math.round((time - current.start) * current.mic.sampleRate))
  void finish(current, time)
}

/** Stops the take and adds it to the timeline. */
export function stopVoiceover(): void {
  const current = take
  if (!current) return
  if (useVoiceover.getState().phase !== 'recording') return cancelVoiceover()
  if (useEditor.getState().playing) player.pause()
  // Pausing ends the take through the playback watcher; this covers a take whose playback stopped.
  end(current, useEditor.getState().playhead)
}

/** Stops without keeping anything: cancels the countdown or throws the take away. */
export function cancelVoiceover(): void {
  const current = take
  if (!current) return
  current.ending = true
  current.mic?.cancel()
  stopPlayback(current)
  const id = current.id
  if (id) void current.writes.then(() => window.kificut.voiceover.discard(id)).catch(() => undefined)
  if (useEditor.getState().project?.id === current.projectId) useEditor.setState({ playhead: current.start })
  release(current)
}

function stopPlayback(current: Take): void {
  current.unsubscribe()
  current.timers.forEach((timer) => window.clearTimeout(timer))
  if (useEditor.getState().playing) player.pause()
  if (current.muted) player.setProgramMuted(false)
}

function release(current: Take): void {
  if (take !== current) return
  take = null
  micUsers--
  void syncMicrophone()
  peaks.length = 0
  useVoiceover.setState({ phase: 'idle', countdown: 0, elapsed: 0, peaks: 0 })
}

function receive(current: Take, samples: Float32Array): void {
  current.frames += samples.length
  const rate = current.mic?.sampleRate ?? projectSampleRate()
  const bucket = Math.max(1, Math.round(rate / TAKE_PEAK_RATE))
  for (const sample of samples) {
    const magnitude = Math.abs(sample)
    if (magnitude > current.peakBucket) current.peakBucket = magnitude
    if (++current.peakCount === bucket) {
      peaks.push(current.peakBucket)
      current.peakBucket = 0
      current.peakCount = 0
    }
  }
  current.pending.push(encodePcm24(samples))
  current.pendingBytes += samples.length * 3
  if (current.pendingBytes >= FLUSH_BYTES) flush(current)
  useVoiceover.setState({ elapsed: current.frames / rate, peaks: peaks.length })
}

function flush(current: Take): void {
  if (current.pendingBytes === 0 || !current.id || current.failed) return
  const data = new Uint8Array(current.pendingBytes)
  let offset = 0
  for (const piece of current.pending) {
    data.set(piece, offset)
    offset += piece.length
  }
  current.pending = []
  current.pendingBytes = 0
  const id = current.id
  current.writes = current.writes
    .then(() => window.kificut.voiceover.write(id, data))
    .catch((error: unknown) => {
      current.failed ??= errorText(error)
      if (take === current && !current.ending) stopVoiceover()
    })
}

async function finish(current: Take, time: number): Promise<void> {
  stopPlayback(current)
  if (current.stopAt !== null && time >= current.stopAt) useEditor.setState({ playhead: current.stopAt })
  useVoiceover.setState({ phase: 'saving' })
  // The take ends a little ahead of real time (it makes up for latency); wait for its last samples.
  await Promise.race([current.ended, new Promise((resolve) => setTimeout(resolve, 3000))])
  current.mic?.cancel()
  flush(current)
  const id = current.id!
  try {
    await current.writes
    if (current.failed) throw new Error(current.failed)
    const rate = current.mic?.sampleRate ?? projectSampleRate()
    const length = current.frames / rate
    if (length < MIN_TAKE_SECONDS) {
      // The timeline played long enough (end() drops shorter takes), but no sound came in.
      await window.kificut.voiceover.discard(id)
      toast({
        kind: 'error',
        title: 'Nothing was recorded',
        message: 'No sound came from the microphone. Check that it is connected, or choose another one.'
      })
      return
    }
    const path = await window.kificut.voiceover.finish(id)
    await place(current, path, length)
    if (current.note) toast({ kind: 'info', title: 'About the voiceover', message: current.note })
  } catch (error) {
    toast({ kind: 'error', title: 'The voiceover could not be saved', message: errorText(error) })
  } finally {
    release(current)
  }
}

/** Adds the take as a clip, replacing what it covers on its track. One undo step. */
async function place(current: Take, path: string, length: number): Promise<void> {
  const reveal = { label: 'Show in Folder', run: () => void window.kificut.recorder.reveal(path) }
  if (useEditor.getState().project?.id !== current.projectId) {
    toast({
      kind: 'info',
      title: 'Voiceover saved',
      message: 'The project closed while recording. The take is in Documents/Kificut/Recordings.',
      action: reveal
    })
    return
  }
  const [probe] = await window.kificut.media.probe([path])
  if (!probe?.ok || !probe.media) throw new Error(probe?.error ?? 'The recorded file could not be read.')
  const media: MediaItem = { id: uid('m'), ...probe.media }
  let clipId = ''
  let trackId = ''
  commit((draft) => {
    draft.media.push(media)
    const usable = draft.tracks.find((t) => t.id === current.trackId && t.kind === 'audio' && !t.locked)
    trackId = usable?.id ?? appendTrack(draft, 'audio')
    if (!usable && !draft.tracks.some((t) => t.name === VOICEOVER_TRACK_NAME)) {
      draft.tracks.find((t) => t.id === trackId)!.name = VOICEOVER_TRACK_NAME
    }
    const number = draft.media.filter((m) => VOICEOVER_FILE.test(m.path)).length
    const clip = createClip({
      kind: 'audio',
      mediaId: media.id,
      name: `Voiceover ${number}`,
      trackId,
      start: current.start,
      duration: Math.min(media.duration || length, length)
    })
    draft.clips.push(clip)
    resolveOverlaps(draft as Project, [clip.id])
    clipId = clip.id
  })
  select([clipId])
  // The next take goes on the same track, unless every take should get a new one.
  if (useVoiceoverSettings.getState().track !== 'new') updateVoiceoverSettings({ track: trackId })
}
