import type { MixRequest } from '@shared/ipc'
import { DISSOLVE_SHADER, transitionName, transitionShader } from '../store/library'
import { toast } from '../store/ui'
import { shaderValues, TransitionRunner } from './transition-gl'

/*
 * Mixes transition frames for the export. The main process renders the two clips with FFmpeg and
 * sends each pair of frames here; the transition's shader runs on them, the same as in the preview,
 * and the result goes back to be encoded.
 */

interface Surface {
  gl: WebGL2RenderingContext
  runner: TransitionRunner
  from: WebGLTexture
  to: WebGLTexture
  empty: WebGLTexture
  output: WebGLTexture
  framebuffer: WebGLFramebuffer
  width: number
  height: number
}

let surface: Surface | null | undefined
const reported = new Set<string>()

function texture(gl: WebGL2RenderingContext): WebGLTexture {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return t
}

function createSurface(): Surface | null {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false })
  if (!gl) return null
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const empty = texture(gl)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  const output = texture(gl)
  const framebuffer = gl.createFramebuffer()!
  return {
    gl,
    runner: new TransitionRunner(gl, DISSOLVE_SHADER),
    from: texture(gl),
    to: texture(gl),
    empty,
    output,
    framebuffer,
    width: 0,
    height: 0
  }
}

function resize(s: Surface, width: number, height: number): void {
  if (s.width === width && s.height === height) return
  const gl = s.gl
  gl.bindTexture(gl.TEXTURE_2D, s.output)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  gl.bindFramebuffer(gl.FRAMEBUFFER, s.framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.output, 0)
  s.width = width
  s.height = height
}

/** Without WebGL 2 every transition is a cross dissolve, done on the CPU in premultiplied color. */
function mixOnCpu(request: MixRequest): Uint8Array {
  const { from, to, progress } = request
  const out = new Uint8Array(request.width * request.height * 4)
  for (let i = 0; i < out.length; i += 4) {
    const fa = from ? from[i + 3] / 255 : 0
    const ta = to ? to[i + 3] / 255 : 0
    const a = fa * (1 - progress) + ta * progress
    for (let c = 0; c < 3; c++) {
      const premultiplied =
        (from ? from[i + c] * fa : 0) * (1 - progress) + (to ? to[i + c] * ta : 0) * progress
      out[i + c] = a > 0 ? Math.round(Math.min(255, premultiplied / a)) : 0
    }
    out[i + 3] = Math.round(a * 255)
  }
  return out
}

export function mixFrame(request: MixRequest): Uint8Array {
  if (surface === undefined) surface = createSurface()
  const s = surface
  const max = s?.gl.getParameter(s.gl.MAX_TEXTURE_SIZE) as number | undefined
  if (!s || !max || request.width > max || request.height > max) return mixOnCpu(request)

  const shader = transitionShader(request.type)
  if (!shader && !reported.has(request.type)) {
    reported.add(request.type)
    toast({
      kind: 'info',
      title: `${transitionName(request.type)} was exported as a cross dissolve`,
      message: 'It comes from GL Transitions, which is not installed. Install it in the Transitions tab.'
    })
  }
  const used = shader ?? DISSOLVE_SHADER
  const gl = s.gl
  resize(s, request.width, request.height)
  const upload = (target: WebGLTexture, data: Uint8Array | null): WebGLTexture => {
    if (!data) return s.empty
    gl.bindTexture(gl.TEXTURE_2D, target)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      request.width,
      request.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      data
    )
    return target
  }
  const from = upload(s.from, request.from)
  const to = upload(s.to, request.to)

  gl.bindFramebuffer(gl.FRAMEBUFFER, s.framebuffer)
  gl.viewport(0, 0, request.width, request.height)
  gl.disable(gl.BLEND)
  s.runner.draw({
    shader: used,
    values: shaderValues(used, request.params),
    from,
    to,
    progress: request.progress,
    width: request.width,
    height: request.height,
    straight: true,
    flip: true
  })
  const out = new Uint8Array(request.width * request.height * 4)
  gl.readPixels(0, 0, request.width, request.height, gl.RGBA, gl.UNSIGNED_BYTE, out)
  return out
}

let started = false

export function startExportMixer(): void {
  if (started) return
  started = true
  window.kificut.exporter.onMix((request) => {
    try {
      void window.kificut.exporter.mixed(request.id, mixFrame(request))
    } catch (error) {
      void window.kificut.exporter.mixed(request.id, {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  })
}
