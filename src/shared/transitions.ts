import type { Clip, Project } from './types'

/*
 * Transitions between clips. A transition sits on a clip edge: `transitionIn` at its start,
 * `transitionOut` at its end. When another clip on the same track touches that edge, the transition
 * runs between the two clips, centered on the cut. Otherwise it brings the clip in from, or takes it
 * out to, whatever is below it.
 *
 * Every transition is a GL Transition (https://gl-transitions.com): a GLSL function of the outgoing
 * and incoming pictures and the progress. The preview runs it on the canvas; the export renders
 * both pictures with FFmpeg and runs the same shader on every frame, so they look the same.
 */

export type TransitionParamValue = number | boolean | number[]

export interface ClipTransition {
  /** A built-in id such as 'dissolve', or 'gl:<Name>' for one from the GL Transitions library. */
  type: string
  /** Seconds on the timeline. */
  duration: number
  /** Values that differ from the transition's defaults. */
  params?: Record<string, TransitionParamValue>
}

export type TransitionParamType =
  'float' | 'int' | 'bool' | 'vec2' | 'vec3' | 'vec4' | 'ivec2' | 'ivec3' | 'ivec4'

export interface TransitionParamDef {
  type: TransitionParamType
  default: TransitionParamValue
  label?: string
  min?: number
  max?: number
  step?: number
  /** The value is an RGB or RGBA color. */
  color?: boolean
  description?: string
  /** Offered as a choice between these values. */
  options?: Array<{ value: TransitionParamValue; label: string }>
}

export type TransitionCategory = 'Basic' | 'Wipe and slide' | 'Motion' | 'Shape' | 'Stylized'

export interface TransitionInfo {
  id: string
  name: string
  category: TransitionCategory | string
  description: string
  params: Record<string, TransitionParamDef>
  /** Progress of the frame that best shows the transition as a still picture. */
  preview: number
  source: 'builtin' | 'library'
  author?: string
  license?: string
  tags?: string[]
}

export const LIBRARY_PREFIX = 'gl:'
export const DEFAULT_TRANSITION_DURATION = 1
export const MIN_TRANSITION_DURATION = 0.1
export const MAX_TRANSITION_DURATION = 10

const DIRECTIONS: TransitionParamDef['options'] = [
  { value: [-1, 0], label: 'Left' },
  { value: [1, 0], label: 'Right' },
  { value: [0, 1], label: 'Up' },
  { value: [0, -1], label: 'Down' }
]

const direction = (value: [number, number], label = 'Direction'): TransitionParamDef => ({
  type: 'vec2',
  default: value,
  label,
  options: DIRECTIONS
})

const amount = (label: string, value: number, min = 0, max = 1, step = 0.01): TransitionParamDef => ({
  type: 'float',
  default: value,
  label,
  min,
  max,
  step
})

/** Kificut's own transitions. Their shaders are in the renderer (engine/transition-shaders.ts). */
export const BUILTIN_TRANSITIONS: TransitionInfo[] = [
  {
    id: 'dissolve',
    name: 'Cross Dissolve',
    category: 'Basic',
    description: 'The pictures blend into each other.',
    params: {},
    preview: 0.5,
    source: 'builtin'
  },
  {
    id: 'dipBlack',
    name: 'Dip to Black',
    category: 'Basic',
    description: 'Fades out to black, then in from black.',
    params: { color: { type: 'vec3', default: [0, 0, 0], label: 'Color', color: true } },
    preview: 0.35,
    source: 'builtin'
  },
  {
    id: 'dipWhite',
    name: 'Flash',
    category: 'Basic',
    description: 'A quick flash of light between the pictures.',
    params: {
      color: { type: 'vec3', default: [1, 1, 1], label: 'Color', color: true },
      glow: amount('Glow', 0.6)
    },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'blur',
    name: 'Blur',
    category: 'Basic',
    description: 'The first picture goes out of focus and the next comes into focus.',
    params: { strength: amount('Strength', 0.5) },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'wipe',
    name: 'Wipe',
    category: 'Wipe and slide',
    description: 'A straight edge moves across and reveals the next picture.',
    params: { direction: direction([1, 0]), softness: amount('Softness', 0.08, 0, 0.5) },
    preview: 0.45,
    source: 'builtin'
  },
  {
    id: 'push',
    name: 'Push',
    category: 'Wipe and slide',
    description: 'The next picture slides in and pushes the first one out.',
    params: { direction: direction([-1, 0]) },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'slide',
    name: 'Slide',
    category: 'Wipe and slide',
    description: 'The next picture slides in over the first one.',
    params: { direction: direction([-1, 0]) },
    preview: 0.45,
    source: 'builtin'
  },
  {
    id: 'split',
    name: 'Split',
    category: 'Wipe and slide',
    description: 'The first picture opens like two doors.',
    params: {
      vertical: { type: 'bool', default: false, label: 'Vertical' },
      softness: amount('Softness', 0.02, 0, 0.3)
    },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'whip',
    name: 'Whip Pan',
    category: 'Motion',
    description: 'A fast pan with motion blur, as if the camera swung to the next shot.',
    params: { direction: direction([-1, 0]), blur: amount('Blur', 0.6) },
    preview: 0.45,
    source: 'builtin'
  },
  {
    id: 'zoom',
    name: 'Zoom In',
    category: 'Motion',
    description: 'Rushes into the first picture and lands on the next.',
    params: { strength: amount('Strength', 0.6, 0.1, 2), blur: amount('Blur', 0.5) },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'spin',
    name: 'Spin',
    category: 'Motion',
    description: 'The picture turns and zooms into the next one.',
    params: {
      turns: amount('Turns', 0.5, -2, 2, 0.05),
      zoom: amount('Zoom', 0.5, 0, 2),
      blur: amount('Blur', 0.4)
    },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'circle',
    name: 'Circle',
    category: 'Shape',
    description: 'A circle opens from a point and reveals the next picture.',
    params: {
      center: { type: 'vec2', default: [0.5, 0.5], label: 'Center', min: 0, max: 1, step: 0.01 },
      softness: amount('Softness', 0.05, 0, 0.5)
    },
    preview: 0.45,
    source: 'builtin'
  },
  {
    id: 'clock',
    name: 'Clock Wipe',
    category: 'Shape',
    description: 'Sweeps around the center like the hand of a clock.',
    params: {
      clockwise: { type: 'bool', default: true, label: 'Clockwise' },
      softness: amount('Softness', 0.02, 0, 0.3)
    },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'pixelate',
    name: 'Pixelate',
    category: 'Stylized',
    description: 'Breaks into large blocks and comes back as the next picture.',
    params: { blocks: amount('Smallest Blocks', 24, 4, 120, 1) },
    preview: 0.4,
    source: 'builtin'
  },
  {
    id: 'glitch',
    name: 'Glitch',
    category: 'Stylized',
    description: 'Digital tearing and color splitting.',
    params: { strength: amount('Strength', 0.5) },
    preview: 0.5,
    source: 'builtin'
  },
  {
    id: 'lightLeak',
    name: 'Light Leak',
    category: 'Stylized',
    description: 'A warm burst of light, like film exposed at the end of a roll.',
    params: {
      color: { type: 'vec3', default: [1, 0.55, 0.2], label: 'Color', color: true },
      intensity: amount('Intensity', 0.8)
    },
    preview: 0.45,
    source: 'builtin'
  },
  {
    id: 'ripple',
    name: 'Ripple',
    category: 'Stylized',
    description: 'Waves spread out from the center as the pictures change.',
    params: { amplitude: amount('Amplitude', 0.5), waves: amount('Waves', 20, 2, 60, 1) },
    preview: 0.5,
    source: 'builtin'
  }
]

const BUILTIN_BY_ID = new Map(BUILTIN_TRANSITIONS.map((t) => [t.id, t]))

export function builtinTransition(id: string): TransitionInfo | undefined {
  return BUILTIN_BY_ID.get(id)
}

export function isLibraryTransition(type: string): boolean {
  return type.startsWith(LIBRARY_PREFIX)
}

/** "CrossWarp" -> "Cross Warp", "GlitchDisplace" -> "Glitch Displace". */
export function libraryTransitionName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
}

/** A parameter's value for this transition: the clip's own value or the default. */
export function paramValue(
  info: TransitionInfo | undefined,
  transition: ClipTransition,
  key: string
): TransitionParamValue | undefined {
  return transition.params?.[key] ?? info?.params[key]?.default
}

/** A transition read from a project file, or null when it is not a valid one. */
export function normalizeTransition(raw: unknown): ClipTransition | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Record<string, unknown>
  if (typeof t.type !== 'string' || !t.type.trim()) return null
  const duration = Number(t.duration)
  if (!Number.isFinite(duration) || duration <= 0) return null
  const out: ClipTransition = {
    type: t.type,
    duration: Math.min(MAX_TRANSITION_DURATION, Math.max(MIN_TRANSITION_DURATION, duration))
  }
  if (t.params && typeof t.params === 'object' && !Array.isArray(t.params)) {
    const params: Record<string, TransitionParamValue> = {}
    for (const [key, value] of Object.entries(t.params as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) params[key] = value
      else if (typeof value === 'boolean') params[key] = value
      else if (Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        params[key] = value as number[]
      }
    }
    if (Object.keys(params).length) out.params = params
  }
  return out
}

/* Where transitions happen */

export type TransitionEdge = 'in' | 'out'

export interface ResolvedTransition {
  /** Stable for the same pair of clips, used to cache preview resources. */
  key: string
  trackId: string
  /** The outgoing clip, or null when the clip comes in from what is below. */
  from: Clip | null
  /** The incoming clip, or null when the clip goes out to what is below. */
  to: Clip | null
  /** The clip and edge that hold the transition. */
  owner: { clipId: string; edge: TransitionEdge }
  transition: ClipTransition
  /** Timeline seconds where it begins and ends. */
  start: number
  end: number
  /** The cut, or the clip edge. */
  at: number
}

const EPSILON = 1e-4

function isVisualClip(clip: Clip): boolean {
  return clip.kind !== 'audio'
}

/**
 * Every transition in the project that has room to run, with its time window. A transition between
 * two clips lasts at most as long as the shorter clip; one on a free edge at most half its clip, so
 * the transitions at both ends of a clip never overlap.
 */
export function resolveTransitions(project: Project): ResolvedTransition[] {
  const result: ResolvedTransition[] = []
  const frame = 1 / (project.settings.fps || 30)
  const tolerance = frame / 2
  const byTrack = new Map<string, Clip[]>()
  for (const clip of project.clips) {
    if (!isVisualClip(clip)) continue
    const list = byTrack.get(clip.trackId)
    if (list) list.push(clip)
    else byTrack.set(clip.trackId, [clip])
  }

  for (const [trackId, clips] of byTrack) {
    const track = project.tracks.find((t) => t.id === trackId)
    if (!track || track.kind !== 'video') continue
    clips.sort((a, b) => a.start - b.start)
    const touching = (a: Clip, b: Clip) => Math.abs(a.start + a.duration - b.start) <= tolerance

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i]
      const prev = i > 0 && touching(clips[i - 1], clip) ? clips[i - 1] : null
      const next = i + 1 < clips.length && touching(clip, clips[i + 1]) ? clips[i + 1] : null
      const end = clip.start + clip.duration

      if (clip.transitionIn && clip.transitionIn.duration > EPSILON) {
        const t = clip.transitionIn
        if (prev) {
          const d = Math.min(t.duration, prev.duration, clip.duration)
          if (d >= frame - EPSILON) {
            result.push({
              key: `${trackId}:${prev.id}>${clip.id}`,
              trackId,
              from: prev,
              to: clip,
              owner: { clipId: clip.id, edge: 'in' },
              transition: t,
              start: clip.start - d / 2,
              end: clip.start + d / 2,
              at: clip.start
            })
          }
        } else {
          const d = Math.min(t.duration, clip.duration / 2)
          if (d >= frame - EPSILON) {
            result.push({
              key: `${trackId}:>${clip.id}`,
              trackId,
              from: null,
              to: clip,
              owner: { clipId: clip.id, edge: 'in' },
              transition: t,
              start: clip.start,
              end: clip.start + d,
              at: clip.start
            })
          }
        }
      }

      // At a cut where the next clip has a transition of its own, that one wins.
      const taken = Boolean(next?.transitionIn && next.transitionIn.duration > EPSILON)
      if (clip.transitionOut && clip.transitionOut.duration > EPSILON && !taken) {
        const t = clip.transitionOut
        if (next) {
          const d = Math.min(t.duration, clip.duration, next.duration)
          if (d >= frame - EPSILON) {
            result.push({
              key: `${trackId}:${clip.id}>${next.id}`,
              trackId,
              from: clip,
              to: next,
              owner: { clipId: clip.id, edge: 'out' },
              transition: t,
              start: end - d / 2,
              end: end + d / 2,
              at: end
            })
          }
        } else {
          const d = Math.min(t.duration, clip.duration / 2)
          if (d >= frame - EPSILON) {
            result.push({
              key: `${trackId}:${clip.id}>`,
              trackId,
              from: clip,
              to: null,
              owner: { clipId: clip.id, edge: 'out' },
              transition: t,
              start: end - d,
              end,
              at: end
            })
          }
        }
      }
    }
  }
  return result
}

/** 0 at the start of the transition and 1 at its end. */
export function transitionProgress(resolved: ResolvedTransition, time: number): number {
  const length = resolved.end - resolved.start
  if (length <= 0) return 1
  return Math.min(1, Math.max(0, (time - resolved.start) / length))
}

/**
 * The part of a clip drawn on its own: its length minus the windows of its transitions, where the
 * transition draws it instead.
 */
export function ownSpan(clip: Clip, transitions: ResolvedTransition[]): [number, number] {
  let start = clip.start
  let end = clip.start + clip.duration
  for (const t of transitions) {
    if (t.to?.id === clip.id) start = Math.max(start, t.end)
    if (t.from?.id === clip.id) end = Math.min(end, t.start)
  }
  return [start, Math.max(start, end)]
}

/**
 * The time range a clip's picture is needed in: its own length plus the part of a transition that
 * runs past its edges, where the clip shows its next frames or holds its first or last one.
 */
export function neededSpan(clip: Clip, transitions: ResolvedTransition[]): [number, number] {
  let start = clip.start
  let end = clip.start + clip.duration
  for (const t of transitions) {
    if (t.to?.id === clip.id) start = Math.min(start, t.start)
    if (t.from?.id === clip.id) end = Math.max(end, t.end)
  }
  return [start, end]
}

/**
 * A transition replaces the fade on its edge, so a clip's fades are dropped where it has one. The
 * preview and the export both draw clips through this.
 */
export function withoutTransitionFades(clip: Clip, transitions: ResolvedTransition[]): Clip {
  let fadeIn = clip.fadeIn
  let fadeOut = clip.fadeOut
  for (const t of transitions) {
    if (t.to?.id === clip.id) fadeIn = 0
    if (t.from?.id === clip.id) fadeOut = 0
  }
  return fadeIn === clip.fadeIn && fadeOut === clip.fadeOut ? clip : { ...clip, fadeIn, fadeOut }
}

/**
 * The cut or free edge nearest to a time on a track, for dropping a transition. Returns the clip
 * and edge that would hold it, preferring the incoming clip at a cut.
 */
export function nearestEdge(
  project: Project,
  trackId: string,
  time: number,
  maxDistance: number
): { clipId: string; edge: TransitionEdge; at: number } | null {
  const frame = 1 / (project.settings.fps || 30)
  const clips = project.clips
    .filter((c) => c.trackId === trackId && isVisualClip(c))
    .sort((a, b) => a.start - b.start)
  let best: { clipId: string; edge: TransitionEdge; at: number } | null = null
  let bestDistance = maxDistance
  for (const clip of clips) {
    const end = clip.start + clip.duration
    const startDistance = Math.abs(time - clip.start)
    if (startDistance <= bestDistance) {
      best = { clipId: clip.id, edge: 'in', at: clip.start }
      bestDistance = startDistance
    }
    const next = clips.find((c) => Math.abs(c.start - end) <= frame / 2)
    const endDistance = Math.abs(time - end)
    // At a cut the incoming clip holds the transition, so its start edge is enough.
    if (!next && endDistance < bestDistance) {
      best = { clipId: clip.id, edge: 'out', at: end }
      bestDistance = endDistance
    }
  }
  return best
}
