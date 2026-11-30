import { DISSOLVE_SHADER } from '../store/library'
import { shaderValues, TransitionRunner, type TransitionShader } from './transition-gl'

/*
 * Small previews of transitions for the Transitions tab: two sample pictures mixed by the
 * transition's own shader on one shared canvas, then copied into each card's canvas.
 */

export const THUMB_WIDTH = 192
export const THUMB_HEIGHT = 108

interface Thumbs {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  runner: TransitionRunner
  from: WebGLTexture
  to: WebGLTexture
}

let thumbs: Thumbs | null | undefined

/** A warm evening scene and a cool mountain scene, so motion and blends are easy to read. */
function samplePicture(warm: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = THUMB_WIDTH
  canvas.height = THUMB_HEIGHT
  const ctx = canvas.getContext('2d')!
  const w = THUMB_WIDTH
  const h = THUMB_HEIGHT
  const sky = ctx.createLinearGradient(0, 0, 0, h)
  if (warm) {
    sky.addColorStop(0, '#3b1d5e')
    sky.addColorStop(0.55, '#e0604a')
    sky.addColorStop(1, '#f7b267')
  } else {
    sky.addColorStop(0, '#0f3b57')
    sky.addColorStop(0.6, '#2f8fa8')
    sky.addColorStop(1, '#bfe6e8')
  }
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, w, h)
  if (warm) {
    ctx.fillStyle = '#ffd98a'
    ctx.beginPath()
    ctx.arc(w * 0.68, h * 0.62, h * 0.17, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#2a1430'
    ctx.fillRect(0, h * 0.72, w, h * 0.28)
    ctx.fillStyle = '#41203f'
    for (let i = 0; i < 6; i++)
      ctx.fillRect(w * (0.06 + i * 0.15), h * (0.5 + (i % 3) * 0.06), w * 0.08, h * 0.3)
  } else {
    ctx.fillStyle = '#1d4d4f'
    ctx.beginPath()
    ctx.moveTo(0, h)
    ctx.lineTo(w * 0.22, h * 0.42)
    ctx.lineTo(w * 0.4, h * 0.66)
    ctx.lineTo(w * 0.62, h * 0.3)
    ctx.lineTo(w, h * 0.78)
    ctx.lineTo(w, h)
    ctx.fill()
    ctx.fillStyle = '#f2f7f5'
    ctx.beginPath()
    ctx.moveTo(w * 0.62, h * 0.3)
    ctx.lineTo(w * 0.555, h * 0.4)
    ctx.lineTo(w * 0.69, h * 0.41)
    ctx.fill()
  }
  return canvas
}

function texture(gl: WebGL2RenderingContext, source: TexImageSource): WebGLTexture {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  return t
}

function setup(): Thumbs | null {
  const canvas = document.createElement('canvas')
  canvas.width = THUMB_WIDTH
  canvas.height = THUMB_HEIGHT
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false })
  if (!gl) return null
  return {
    canvas,
    gl,
    runner: new TransitionRunner(gl, DISSOLVE_SHADER),
    from: texture(gl, samplePicture(true)),
    to: texture(gl, samplePicture(false))
  }
}

/** Draws a transition at a progress into a 2D canvas. False when previews are not available. */
export function drawThumb(
  target: CanvasRenderingContext2D,
  shader: TransitionShader,
  progress: number
): boolean {
  if (thumbs === undefined) thumbs = setup()
  if (!thumbs) return false
  const { gl, runner, canvas } = thumbs
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.viewport(0, 0, THUMB_WIDTH, THUMB_HEIGHT)
  gl.disable(gl.BLEND)
  runner.draw({
    shader,
    values: shaderValues(shader, undefined),
    from: thumbs.from,
    to: thumbs.to,
    progress,
    width: THUMB_WIDTH,
    height: THUMB_HEIGHT,
    straight: false,
    flip: false
  })
  target.drawImage(canvas, 0, 0, target.canvas.width, target.canvas.height)
  return true
}
