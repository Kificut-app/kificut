import { app, BrowserWindow, powerSaveBlocker } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExportProgress, ExportResult, ExportSettings } from '@shared/export-formats'
import {
  buildLayerPlan,
  buildRenderPlan,
  num,
  planToArgs,
  planTransitions,
  plannedProgress,
  type OverlayImage,
  type PlannedTransition,
  type RenderJob,
  type RenderPlan,
  type TransitionLayer
} from '@shared/ffmpeg-graph'
import { IPC, type ExportRequest, type MixRequest } from '@shared/ipc'
import { ffmpegMajorVersion, ffmpegPath, run } from './ffmpeg'

interface ActiveExport {
  child: ChildProcess | null
  /** FFmpeg processes of the transition being rendered. */
  helpers: Set<ChildProcess>
  cancelled: boolean
}

let active: ActiveExport | null = null

/* Transitions: FFmpeg renders both clips, the editor mixes them with the transition's shader */

const mixes = new Map<number, { resolve: (data: Uint8Array) => void; reject: (error: Error) => void }>()
let nextMix = 1
const MIX_TIMEOUT_MS = 60_000

export function resolveMix(id: number, result: Uint8Array | { error: string }): void {
  const pending = mixes.get(id)
  if (!pending) return
  mixes.delete(id)
  if (result instanceof Uint8Array) pending.resolve(result)
  else pending.reject(new Error(result.error || 'The transition could not be rendered.'))
}

function requestMix(win: BrowserWindow, request: Omit<MixRequest, 'id'>): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = nextMix++
    const timer = setTimeout(() => {
      mixes.delete(id)
      reject(new Error('The editor did not render a transition frame in time.'))
    }, MIX_TIMEOUT_MS)
    mixes.set(id, {
      resolve: (data) => {
        clearTimeout(timer)
        resolve(data)
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      }
    })
    win.webContents.send(IPC.exportMix, { id, ...request })
  })
}

/** Reads whole frames of raw video from an FFmpeg process. */
class FrameReader {
  private chunks: Buffer[] = []
  private buffered = 0
  private ended = false
  private errors = ''
  private wake: (() => void) | null = null
  private last: Buffer | null = null

  constructor(
    private child: ChildProcess,
    private frameBytes: number
  ) {
    child.stdout!.on('data', (chunk: Buffer) => {
      this.chunks.push(chunk)
      this.buffered += chunk.length
      if (this.buffered > 4 * frameBytes) child.stdout!.pause()
      this.notify()
    })
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (chunk: string) => (this.errors += chunk))
    child.on('close', () => {
      this.ended = true
      this.notify()
    })
    child.on('error', (error) => {
      this.errors += error.message
      this.ended = true
      this.notify()
    })
  }

  private notify(): void {
    this.wake?.()
    this.wake = null
  }

  /** The next frame. A source that ends early repeats its last frame. */
  async next(): Promise<Buffer> {
    while (this.buffered < this.frameBytes && !this.ended) {
      await new Promise<void>((resolve) => (this.wake = resolve))
    }
    if (this.buffered < this.frameBytes) {
      if (this.last) return this.last
      throw new Error(lastLines(this.errors) || 'FFmpeg could not render a clip of a transition.')
    }
    const joined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
    const frame = Buffer.from(joined.subarray(0, this.frameBytes))
    const rest = joined.subarray(this.frameBytes)
    this.chunks = rest.length ? [rest] : []
    this.buffered = rest.length
    if (this.buffered <= 4 * this.frameBytes) this.child.stdout!.resume()
    this.last = frame
    return frame
  }
}

function lastLines(stderr: string): string {
  return stderr.trim().split(/\r?\n/).slice(-2).join('\n')
}

function rawArgs(plan: RenderPlan, scriptPath: string, major: number | null): string[] {
  const script =
    major !== null && major >= 7 ? ['-/filter_complex', scriptPath] : ['-filter_complex_script', scriptPath]
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...plan.inputs.flat(),
    ...script,
    ...plan.outputArgs,
    'pipe:1'
  ]
}

async function renderTransition(
  job: RenderJob,
  planned: PlannedTransition,
  index: number,
  tempDir: string,
  win: BrowserWindow,
  state: ActiveExport,
  onFrame: () => void
): Promise<TransitionLayer> {
  const settings: ExportSettings = job.settings
  const width = Math.max(2, Math.round(settings.width / 2) * 2)
  const height = Math.max(2, Math.round(settings.height / 2) * 2)
  const frameBytes = width * height * 4
  const major = await ffmpegMajorVersion()
  const { resolved } = planned
  const spawnTracked = (args: string[], stdin: 'pipe' | 'ignore') => {
    const child = spawn(ffmpegPath(), args, { windowsHide: true, stdio: [stdin, 'pipe', 'pipe'] })
    state.helpers.add(child)
    child.on('close', () => state.helpers.delete(child))
    return child
  }

  const readers: Array<FrameReader | null> = []
  for (const [side, clip] of [
    ['from', resolved.from],
    ['to', resolved.to]
  ] as const) {
    if (!clip) {
      readers.push(null)
      continue
    }
    const plan = buildLayerPlan(job, clip, planned)
    const script = join(tempDir, `transition-${index}-${side}.txt`)
    await writeFile(script, plan.filterGraph, 'utf8')
    readers.push(new FrameReader(spawnTracked(rawArgs(plan, script, major), 'ignore'), frameBytes))
  }

  const out = join(tempDir, `transition-${index}.mkv`)
  const encoder = spawnTracked(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${width}x${height}`,
      '-framerate',
      num(settings.fps),
      '-i',
      'pipe:0',
      '-c:v',
      'ffv1',
      '-pix_fmt',
      'bgra',
      '-y',
      out
    ],
    'pipe'
  )
  let encoderErrors = ''
  encoder.stderr!.setEncoding('utf8')
  encoder.stderr!.on('data', (chunk: string) => (encoderErrors += chunk))
  encoder.stdin!.on('error', () => undefined)
  const encoded = new Promise<void>((resolve, reject) => {
    encoder.on('error', reject)
    encoder.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(lastLines(encoderErrors) || 'FFmpeg could not save a transition.'))
    )
  })
  encoded.catch(() => undefined)

  try {
    for (let i = 0; i < planned.frames; i++) {
      if (state.cancelled) throw new Error('Cancelled')
      const [from, to] = await Promise.all(readers.map((r) => (r ? r.next() : Promise.resolve(null))))
      const mixed = await requestMix(win, {
        type: resolved.transition.type,
        params: resolved.transition.params ?? {},
        width,
        height,
        progress: plannedProgress(planned, settings, i),
        from,
        to
      })
      if (mixed.byteLength !== frameBytes)
        throw new Error('A transition frame came back with the wrong size.')
      const stdin = encoder.stdin!
      if (!stdin.write(Buffer.from(mixed.buffer, mixed.byteOffset, mixed.byteLength))) {
        await new Promise<void>((resolve) => stdin.once('drain', () => resolve()))
      }
      onFrame()
    }
    encoder.stdin!.end()
    await encoded
  } finally {
    for (const child of [...state.helpers]) if (child !== state.child) child.kill()
  }
  return { key: resolved.key, path: out, firstFrame: planned.firstFrame, frames: planned.frames }
}

function friendlyError(stderr: string): string {
  const lines = stderr
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return 'FFmpeg stopped unexpectedly.'
  const permission = lines.find((l) => /permission denied/i.test(l))
  if (permission) return 'Kificut does not have permission to write to that location.'
  const space = lines.find((l) => /no space left/i.test(l))
  if (space) return 'The destination drive is out of space.'
  return lines.slice(-3).join('\n')
}

export async function startExport(request: ExportRequest, win: BrowserWindow | null): Promise<ExportResult> {
  if (active) return { ok: false, error: 'An export is already running.' }
  const job: ActiveExport = { child: null, helpers: new Set(), cancelled: false }
  active = job

  const started = Date.now()
  const tempDir = await mkdtemp(join(app.getPath('temp'), 'kificut-export-'))
  const blocker = powerSaveBlocker.start('prevent-app-suspension')
  const outputPath = request.settings.outputPath

  try {
    const overlays: Record<string, OverlayImage> = {}
    // Keys are clip ids, or a clip id with a suffix for mask, border and vignette images.
    let index = 0
    for (const [key, overlay] of Object.entries(request.overlays)) {
      const path = join(tempDir, `image-${index++}.png`)
      await writeFile(path, Buffer.from(overlay.png))
      overlays[key] = { path, width: overlay.width, height: overlay.height }
    }

    let lastSent = 0
    let buffer = ''
    const send = (progress: ExportProgress) => {
      win?.webContents.send(IPC.exportProgress, progress)
      win?.setProgressBar(progress.progress)
    }
    send({ progress: 0, time: 0, speed: null, etaSeconds: null })

    const renderJob: RenderJob = { project: request.project, settings: request.settings, overlays }
    // The editor's window draws the transitions; without it they become cuts.
    const planned = win ? planTransitions(request.project, request.settings) : []
    const exportFrames = Math.max(
      1,
      Math.round((request.settings.end - request.settings.start) * request.settings.fps)
    )
    const transitionFrames = planned.reduce((sum, p) => sum + p.frames, 0)
    const weight = (frames: number) => frames / (transitionFrames + exportFrames)
    let mixedFrames = 0
    // FFmpeg reports N/A for the time now and then; progress only moves forward.
    let renderedTime = 0
    const layers: TransitionLayer[] = []
    for (const [i, p] of planned.entries()) {
      layers.push(
        await renderTransition(renderJob, p, i, tempDir, win!, job, () => {
          mixedFrames++
          if (Date.now() - lastSent > 120) {
            lastSent = Date.now()
            const elapsed = (Date.now() - started) / 1000
            const progress = weight(mixedFrames) * 0.999
            send({
              progress,
              time: 0,
              speed: null,
              etaSeconds: progress > 0.02 ? (elapsed / progress) * (1 - progress) : null
            })
          }
        })
      )
      if (job.cancelled) break
    }
    if (job.cancelled) return { ok: false, cancelled: true }

    const plan = buildRenderPlan({ ...renderJob, transitions: layers })
    const scriptPath = join(tempDir, 'graph.txt')
    await writeFile(scriptPath, plan.filterGraph, 'utf8')
    const args = planToArgs(plan, scriptPath, outputPath, await ffmpegMajorVersion())

    const state: Record<string, string> = {}
    const result = await run(ffmpegPath(), args, {
      collectStdout: false,
      onSpawn: (child) => {
        job.child = child
        if (job.cancelled) child.kill()
      },
      onStdout: (chunk) => {
        buffer += chunk.toString()
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const eq = line.indexOf('=')
          if (eq > 0) state[line.slice(0, eq)] = line.slice(eq + 1).trim()
          if (!line.startsWith('progress=')) continue

          const micros = parseInt(state.out_time_us ?? state.out_time_ms ?? '0', 10)
          if (Number.isFinite(micros)) renderedTime = Math.max(renderedTime, micros / 1e6)
          const time = renderedTime
          const speed = parseFloat(state.speed ?? '') || null
          const progress = Math.min(
            0.999,
            weight(transitionFrames) + weight(exportFrames) * (time / plan.duration)
          )
          const elapsed = (Date.now() - started) / 1000
          const etaSeconds = progress > 0.02 ? (elapsed / progress) * (1 - progress) : null
          if (Date.now() - lastSent > 120) {
            lastSent = Date.now()
            send({ progress, time, speed, etaSeconds })
          }
        }
      }
    })

    if (job.cancelled) {
      await rm(outputPath, { force: true })
      return { ok: false, cancelled: true }
    }
    if (result.code !== 0) {
      await rm(outputPath, { force: true })
      return { ok: false, error: friendlyError(result.stderr) }
    }
    send({ progress: 1, time: plan.duration, speed: null, etaSeconds: 0 })
    return { ok: true, outputPath, elapsed: (Date.now() - started) / 1000 }
  } catch (error) {
    await rm(outputPath, { force: true }).catch(() => undefined)
    if (job.cancelled) return { ok: false, cancelled: true }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    for (const child of job.helpers) child.kill()
    powerSaveBlocker.stop(blocker)
    win?.setProgressBar(-1)
    active = null
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function cancelExport(): void {
  if (!active) return
  active.cancelled = true
  active.child?.kill()
  for (const child of active.helpers) child.kill()
}

export function isExporting(): boolean {
  return active !== null
}
