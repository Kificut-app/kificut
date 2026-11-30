import { describe, expect, it } from 'vitest'
import type { Clip, Project } from './types'
import {
  BUILTIN_TRANSITIONS,
  libraryTransitionName,
  nearestEdge,
  neededSpan,
  ownSpan,
  resolveTransitions,
  transitionProgress,
  withoutTransitionFades
} from './transitions'
import { createClip, createProject } from '../renderer/src/lib/factory'
import { BUILTIN_SHADERS } from '../renderer/src/engine/transition-shaders'

function setup(): { project: Project; track: string; clip: (fields: Partial<Clip>) => Clip } {
  const project = createProject('Transitions')
  const track = project.tracks.find((t) => t.kind === 'video')!.id
  const clip = (fields: Partial<Clip>) => {
    const c = createClip({ trackId: track, kind: 'video', start: 0, duration: 4, ...fields })
    project.clips.push(c)
    return c
  }
  return { project, track, clip }
}

describe('resolveTransitions', () => {
  it('centers a transition on the cut between two clips', () => {
    const { project, clip } = setup()
    const a = clip({ start: 0, duration: 4 })
    const b = clip({ start: 4, duration: 4, transitionIn: { type: 'dissolve', duration: 1 } })
    const [t] = resolveTransitions(project)
    expect(t.from?.id).toBe(a.id)
    expect(t.to?.id).toBe(b.id)
    expect([t.start, t.end, t.at]).toEqual([3.5, 4.5, 4])
    expect(transitionProgress(t, 4)).toBe(0.5)
  })

  it('brings a clip in from below when nothing touches its start', () => {
    const { project, clip } = setup()
    clip({ start: 0, duration: 2 })
    const b = clip({ start: 3, duration: 4, transitionIn: { type: 'wipe', duration: 1 } })
    const [t] = resolveTransitions(project)
    expect(t.from).toBeNull()
    expect(t.to?.id).toBe(b.id)
    expect([t.start, t.end]).toEqual([3, 4])
  })

  it('takes a clip out at its end', () => {
    const { project, clip } = setup()
    const a = clip({ start: 1, duration: 4, transitionOut: { type: 'dipBlack', duration: 1.5 } })
    const [t] = resolveTransitions(project)
    expect(t.from?.id).toBe(a.id)
    expect(t.to).toBeNull()
    expect([t.start, t.end]).toEqual([3.5, 5])
  })

  it('keeps transitions inside the clips they join', () => {
    const { project, clip } = setup()
    clip({ start: 0, duration: 0.6 })
    clip({ start: 0.6, duration: 4, transitionIn: { type: 'push', duration: 3 } })
    clip({ start: 10, duration: 1, transitionIn: { type: 'push', duration: 3 } })
    const [cut, free] = resolveTransitions(project)
    expect(cut.end - cut.start).toBeCloseTo(0.6)
    expect(free.end - free.start).toBeCloseTo(0.5)
  })

  it('lets the incoming clip win at a cut where both clips have one', () => {
    const { project, clip } = setup()
    clip({ start: 0, duration: 4, transitionOut: { type: 'wipe', duration: 1 } })
    clip({ start: 4, duration: 4, transitionIn: { type: 'zoom', duration: 1 } })
    const list = resolveTransitions(project)
    expect(list).toHaveLength(1)
    expect(list[0].transition.type).toBe('zoom')
  })

  it('uses the outgoing clip at a cut when only it has one', () => {
    const { project, clip } = setup()
    clip({ start: 0, duration: 4, transitionOut: { type: 'wipe', duration: 1 } })
    const b = clip({ start: 4, duration: 4 })
    const [t] = resolveTransitions(project)
    expect(t.to?.id).toBe(b.id)
    expect(t.owner.edge).toBe('out')
  })

  it('ignores audio clips and audio tracks', () => {
    const { project } = setup()
    const audio = project.tracks.find((t) => t.kind === 'audio')!.id
    project.clips.push(
      createClip({
        trackId: audio,
        kind: 'audio',
        start: 0,
        duration: 4,
        transitionIn: { type: 'dissolve', duration: 1 }
      })
    )
    expect(resolveTransitions(project)).toEqual([])
  })

  it('skips transitions shorter than a frame', () => {
    const { project, clip } = setup()
    clip({ start: 0, duration: 0.01, transitionIn: { type: 'dissolve', duration: 1 } })
    expect(resolveTransitions(project)).toEqual([])
  })
})

describe('spans and fades', () => {
  it('splits a clip into what it draws itself and what the transitions need', () => {
    const { project, clip } = setup()
    const a = clip({ start: 0, duration: 4, fadeIn: 0.5, fadeOut: 0.5 })
    clip({ start: 4, duration: 4, transitionIn: { type: 'dissolve', duration: 1 }, fadeIn: 1 })
    const list = resolveTransitions(project)
    expect(ownSpan(a, list)).toEqual([0, 3.5])
    expect(neededSpan(a, list)).toEqual([0, 4.5])
    const faded = withoutTransitionFades(a, list)
    expect([faded.fadeIn, faded.fadeOut]).toEqual([0.5, 0])
    expect(withoutTransitionFades(project.clips[1], list).fadeIn).toBe(0)
  })
})

describe('nearestEdge', () => {
  it('picks the incoming clip at a cut and the end of the last clip', () => {
    const { project, track, clip } = setup()
    clip({ start: 0, duration: 4 })
    const b = clip({ start: 4, duration: 4 })
    expect(nearestEdge(project, track, 4.2, 0.5)).toEqual({ clipId: b.id, edge: 'in', at: 4 })
    expect(nearestEdge(project, track, 7.9, 0.5)).toEqual({ clipId: b.id, edge: 'out', at: 8 })
    expect(nearestEdge(project, track, 6, 0.5)).toBeNull()
  })
})

describe('built-in transitions', () => {
  it('each have a shader and settings the shader declares', () => {
    for (const t of BUILTIN_TRANSITIONS) {
      const glsl = BUILTIN_SHADERS[t.id]
      expect(glsl, t.id).toBeTruthy()
      expect(glsl).toContain('vec4 transition(vec2 uv)')
      for (const key of Object.keys(t.params))
        expect(glsl, `${t.id}.${key}`).toMatch(new RegExp(`uniform \\w+ ${key};`))
    }
  })

  it('names library transitions readably', () => {
    expect(libraryTransitionName('CrossWarp')).toBe('Cross Warp')
    expect(libraryTransitionName('GlitchDisplace')).toBe('Glitch Displace')
    expect(libraryTransitionName('CMYKHalftone')).toBe('CMYK Halftone')
  })
})
