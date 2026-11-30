import { describe, expect, it } from 'vitest'
import type { MediaItem } from '@shared/types'
import { createClip, createProject } from './factory'
import { parseProjectFile, toProjectFile } from './project-io'

describe('project files', () => {
  it('keep transitions and transparent video through a save and open', () => {
    const project = createProject('Round trip')
    const track = project.tracks[0].id
    const media: MediaItem = {
      id: 'm',
      kind: 'video',
      name: 'cutout.webm',
      path: '/media/cutout.webm',
      duration: 4,
      width: 640,
      height: 360,
      fps: 30,
      hasVideo: true,
      hasAudio: false,
      videoCodec: 'vp9',
      audioCodec: null,
      container: 'webm',
      size: 1,
      alpha: true
    }
    project.media.push(media)
    project.clips.push(
      createClip({
        trackId: track,
        kind: 'video',
        mediaId: 'm',
        start: 0,
        duration: 4,
        transitionIn: { type: 'wipe', duration: 0.5, params: { direction: [0, 1], softness: 0.2 } },
        transitionOut: { type: 'gl:CrossWarp', duration: 1 }
      })
    )
    const opened = parseProjectFile(JSON.parse(JSON.stringify(toProjectFile(project))))
    expect(opened.clips[0].transitionIn).toEqual({
      type: 'wipe',
      duration: 0.5,
      params: { direction: [0, 1], softness: 0.2 }
    })
    expect(opened.clips[0].transitionOut).toEqual({ type: 'gl:CrossWarp', duration: 1 })
    expect(opened.media[0].alpha).toBe(true)
  })

  it('drop transitions that are not valid', () => {
    const project = createProject('Broken')
    const file = JSON.parse(JSON.stringify(toProjectFile(project)))
    file.project.clips = [
      {
        id: 'c',
        trackId: project.tracks[0].id,
        kind: 'video',
        start: 0,
        duration: 2,
        transitionIn: { type: '', duration: 1 },
        transitionOut: { type: 'push', duration: 99, params: { direction: 'left', blur: 0.5 } }
      }
    ]
    const clip = parseProjectFile(file).clips[0]
    expect(clip.transitionIn).toBeUndefined()
    expect(clip.transitionOut).toEqual({ type: 'push', duration: 10, params: { blur: 0.5 } })
  })
})
