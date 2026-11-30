import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ExportSettings } from './export-formats'
import {
  buildLayerPlan,
  buildRenderPlan,
  planToArgs,
  planTransitions,
  plannedProgress,
  type RenderJob,
  type RenderPlan
} from './ffmpeg-graph'
import type { MediaItem, Project } from './types'
import { createClip, createProject } from '../renderer/src/lib/factory'

/*
 * The export path of a transition through the real FFmpeg: both clips rendered on their own past
 * their edges, mixed (here on the CPU as a cross dissolve, where the app uses the shader), encoded
 * losslessly and overlaid where the clips are hidden.
 */

const exe = process.platform === 'win32' ? '.exe' : ''
const ffmpeg = join(__dirname, '../../node_modules/ffmpeg-static', `ffmpeg${exe}`)
const available = existsSync(ffmpeg)
const W = 160
const H = 90
const FRAME = W * H * 4

let dir = ''
const media: MediaItem[] = []

function run(args: string[], input?: Buffer): Buffer {
  return execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], {
    input,
    maxBuffer: 1 << 28,
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

function source(name: string, color: string): MediaItem {
  const path = join(dir, `${name}.mp4`)
  run([
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=${W}x${H}:r=30:d=2`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    path
  ])
  return {
    id: name,
    kind: 'video',
    name: `${name}.mp4`,
    path,
    duration: 2,
    width: W,
    height: H,
    fps: 30,
    hasVideo: true,
    hasAudio: false,
    videoCodec: 'h264',
    audioCodec: null,
    container: 'mp4',
    size: 1
  }
}

function runRaw(plan: RenderPlan, name: string): Buffer {
  const script = join(dir, `${name}.txt`)
  writeFileSync(script, plan.filterGraph)
  return run(['-nostdin', ...plan.inputs.flat(), '-/filter_complex', script, ...plan.outputArgs, 'pipe:1'])
}

function pixel(frame: Buffer, x: number, y: number, channels = 4): number[] {
  const i = (y * W + x) * channels
  return [...frame.subarray(i, i + 3)]
}

describe.skipIf(!available)('transition export', () => {
  let project: Project
  let settings: ExportSettings

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kificut-transition-'))
    media.push(source('red', 'red'), source('blue', 'blue'))
    project = createProject('Transition', { width: 320, height: 180, fps: 30 })
    project.media.push(...media)
    const track = project.tracks[0].id
    project.clips.push(
      createClip({ trackId: track, kind: 'video', mediaId: 'red', start: 0, duration: 2 }),
      createClip({
        trackId: track,
        kind: 'video',
        mediaId: 'blue',
        start: 2,
        duration: 2,
        transitionIn: { type: 'dissolve', duration: 1 }
      })
    )
    settings = {
      format: 'mp4-h264',
      width: W,
      height: H,
      fps: 30,
      quality: 'high',
      audioBitrate: 128,
      start: 0,
      end: 4,
      outputPath: join(dir, 'out.mp4')
    }
  })

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('renders both clips past their edges, then overlays the mix where they are hidden', () => {
    const job: RenderJob = { project, settings, overlays: {} }
    const [planned] = planTransitions(project, settings)
    expect([planned.firstFrame, planned.frames]).toEqual([45, 30])

    const { from, to } = planned.resolved
    const a = runRaw(buildLayerPlan(job, from!, planned), 'from')
    const b = runRaw(buildLayerPlan(job, to!, planned), 'to')
    expect(a.length).toBe(planned.frames * FRAME)
    expect(b.length).toBe(planned.frames * FRAME)
    // Past the end of its source the red clip holds its last frame; the blue one holds its first.
    const last = a.subarray(29 * FRAME, 30 * FRAME)
    expect(pixel(last, 80, 45)[0]).toBeGreaterThan(230)
    expect(last[(45 * W + 80) * 4 + 3]).toBe(255)
    expect(pixel(b.subarray(0, FRAME), 80, 45)[2]).toBeGreaterThan(230)

    const mixed = Buffer.alloc(a.length)
    for (let i = 0; i < planned.frames; i++) {
      const p = plannedProgress(planned, settings, i)
      for (let j = i * FRAME; j < (i + 1) * FRAME; j++) mixed[j] = Math.round(a[j] * (1 - p) + b[j] * p)
    }
    const layer = join(dir, 'transition.mkv')
    run(
      [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${W}x${H}`,
        '-framerate',
        '30',
        '-i',
        'pipe:0',
        '-c:v',
        'ffv1',
        '-pix_fmt',
        'bgra',
        layer
      ],
      mixed
    )

    const plan = buildRenderPlan({
      ...job,
      transitions: [{ key: planned.resolved.key, path: layer, firstFrame: 45, frames: 30 }]
    })
    const script = join(dir, 'graph.txt')
    writeFileSync(script, plan.filterGraph)
    execFileSync(
      ffmpeg,
      planToArgs(plan, script, settings.outputPath, 7).filter((x) => x !== '-progress' && x !== 'pipe:1'),
      { stdio: 'pipe' }
    )
    const frames = run(['-i', settings.outputPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
    const size = W * H * 3
    expect(frames.length / size).toBe(120)
    const at = (frame: number) => pixel(frames.subarray(frame * size, (frame + 1) * size), 80, 45, 3)
    // Red before the transition, blue after it, and half of each at the cut.
    expect(at(30)[0]).toBeGreaterThan(220)
    expect(at(44)[0]).toBeGreaterThan(220)
    const middle = at(60)
    expect(middle[0]).toBeGreaterThan(100)
    expect(middle[0]).toBeLessThan(160)
    expect(middle[2]).toBeGreaterThan(100)
    expect(middle[2]).toBeLessThan(160)
    expect(at(75)[2]).toBeGreaterThan(220)
    expect(at(110)[2]).toBeGreaterThan(220)
  }, 120_000)
})
