import type { Draft } from 'immer'
import { snapToFrame } from '@shared/time'
import type { Clip, Project } from '@shared/types'
import {
  DEFAULT_TRANSITION_DURATION,
  MAX_TRANSITION_DURATION,
  MIN_TRANSITION_DURATION,
  nearestEdge,
  type ClipTransition,
  type TransitionEdge
} from '@shared/transitions'
import { commit, selectTransition, useEditor } from './editor'
import { transitionName } from './library'
import { toast } from './ui'

/* Adding, changing and removing transitions */

const EPSILON = 1e-4

function neighbour(project: Project, clip: Clip, edge: TransitionEdge): Clip | null {
  const frame = 1 / project.settings.fps
  return (
    project.clips.find(
      (c) =>
        c.id !== clip.id &&
        c.trackId === clip.trackId &&
        c.kind !== 'audio' &&
        (edge === 'in'
          ? Math.abs(c.start + c.duration - clip.start) <= frame / 2
          : Math.abs(c.start - (clip.start + clip.duration)) <= frame / 2)
    ) ?? null
  )
}

/** The longest a transition on this edge can run. */
export function maxTransitionDuration(project: Project, clip: Clip, edge: TransitionEdge): number {
  const other = neighbour(project, clip, edge)
  const room = other ? Math.min(clip.duration, other.duration) : clip.duration / 2
  return Math.max(MIN_TRANSITION_DURATION, Math.min(MAX_TRANSITION_DURATION, room))
}

export function transitionAt(clip: Clip | undefined, edge: TransitionEdge): ClipTransition | null {
  return (edge === 'in' ? clip?.transitionIn : clip?.transitionOut) ?? null
}

/**
 * Puts a transition on a clip edge. At a cut the incoming clip holds it, and the outgoing clip's
 * own one is removed so there is only one.
 */
export function setTransition(clipId: string, edge: TransitionEdge, type: string, duration?: number): void {
  const project = useEditor.getState().project
  const clip = project?.clips.find((c) => c.id === clipId)
  if (!project || !clip || clip.kind === 'audio') return
  let target = { clip, edge }
  const other = neighbour(project, clip, edge)
  if (edge === 'out' && other) target = { clip: other, edge: 'in' }
  const existing = transitionAt(target.clip, target.edge)
  const max = maxTransitionDuration(project, target.clip, target.edge)
  const fps = project.settings.fps
  const length = Math.min(max, duration ?? existing?.duration ?? DEFAULT_TRANSITION_DURATION)
  const transition: ClipTransition = {
    type,
    duration: Math.max(1 / fps, snapToFrame(length, fps)),
    ...(existing?.type === type && existing.params ? { params: existing.params } : {})
  }
  commit((draft) => {
    const holder = draft.clips.find((c) => c.id === target.clip.id)
    if (!holder) return
    if (target.edge === 'in') holder.transitionIn = transition
    else holder.transitionOut = transition
    if (target.edge === 'in') {
      const before = draft.clips.find((c) => c.id === neighbour(project, target.clip, 'in')?.id)
      if (before) before.transitionOut = null
    }
  })
  selectTransition({ clipId: target.clip.id, edge: target.edge })
}

export function updateTransition(
  clipId: string,
  edge: TransitionEdge,
  recipe: (transition: Draft<ClipTransition>) => void,
  coalesceKey?: string
): void {
  commit((draft) => {
    const clip = draft.clips.find((c) => c.id === clipId)
    const transition = edge === 'in' ? clip?.transitionIn : clip?.transitionOut
    if (transition) recipe(transition)
  }, coalesceKey)
}

export function removeTransition(clipId: string, edge: TransitionEdge): void {
  commit((draft) => {
    const clip = draft.clips.find((c) => c.id === clipId)
    if (!clip) return
    if (edge === 'in') clip.transitionIn = null
    else clip.transitionOut = null
  })
}

export function removeSelectedTransition(): boolean {
  const selected = useEditor.getState().selectedTransition
  if (!selected) return false
  removeTransition(selected.clipId, selected.edge)
  return true
}

/** Drops a transition on the clip edge nearest a time on a track, as when it is dragged there. */
export function dropTransition(type: string, trackId: string, time: number, maxDistance: number): boolean {
  const project = useEditor.getState().project
  if (!project) return false
  const edge = nearestEdge(project, trackId, time, maxDistance)
  if (!edge) return false
  setTransition(edge.clipId, edge.edge, type)
  return true
}

/**
 * Adds a transition where the user is working: at the edge of the selected clip nearest the
 * playhead, or at the nearest cut on the top track with a clip at the playhead.
 */
export function applyTransitionAtPlayhead(type: string): boolean {
  const state = useEditor.getState()
  const project = state.project
  if (!project) return false
  const t = state.playhead
  const visual = (c: Clip) => c.kind !== 'audio'
  const selected = project.clips.filter((c) => state.selection.includes(c.id) && visual(c))
  const tracks = [...project.tracks].filter((tr) => tr.kind === 'video' && !tr.locked).reverse()
  const candidates: string[] = selected.length
    ? [...new Set(selected.map((c) => c.trackId))]
    : tracks
        .filter((tr) =>
          project.clips.some(
            (c) =>
              c.trackId === tr.id &&
              visual(c) &&
              c.start - EPSILON <= t &&
              t <= c.start + c.duration + EPSILON
          )
        )
        .map((tr) => tr.id)
  for (const trackId of candidates) {
    const clips = selected.filter((c) => c.trackId === trackId)
    const near = nearestEdge(project, trackId, t, Infinity)
    if (!near) continue
    // With a clip selected, use its own nearer edge.
    if (clips.length) {
      const clip = clips[0]
      const end = clip.start + clip.duration
      const edge: TransitionEdge = Math.abs(t - clip.start) <= Math.abs(t - end) ? 'in' : 'out'
      setTransition(clip.id, edge, type)
    } else {
      setTransition(near.clipId, near.edge, type)
    }
    return true
  }
  toast({
    kind: 'info',
    title: `Where should ${transitionName(type)} go?`,
    message: 'Drag it onto a cut between two clips, or select a clip and click it again.'
  })
  return false
}
