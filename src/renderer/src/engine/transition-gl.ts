import type { TransitionParamDef, TransitionParamValue } from '@shared/transitions'

/*
 * Runs a GL Transition between two textures. The preview draws to the screen; the export draws into
 * a texture and reads it back. Both use the same wrapper, so a transition looks the same in both.
 *
 * Textures keep the top row of the picture in row 0, like everything else in the engine.
 */

export interface TransitionShader {
  /** Cache key, the transition type. */
  key: string
  glsl: string
  params: Record<string, TransitionParamDef>
}

export interface TransitionDraw {
  shader: TransitionShader
  values: Record<string, TransitionParamValue>
  from: WebGLTexture
  to: WebGLTexture
  progress: number
  /** Output size in pixels. */
  width: number
  height: number
  /** Inputs hold straight alpha and the output should too (the export). Otherwise premultiplied. */
  straight: boolean
  /** Output rows from the top, for reading the result back. */
  flip: boolean
}

const VERTEX = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const HEADER = `
precision highp float;
uniform sampler2D from;
uniform sampler2D to;
uniform float progress;
uniform float ratio;
uniform vec2 _size;
uniform bool _straight;
uniform bool _flip;
vec4 _read(sampler2D tex, vec2 uv) {
  vec4 c = texture2D(tex, vec2(uv.x, 1.0 - uv.y));
  return _straight ? vec4(c.rgb * c.a, c.a) : c;
}
vec4 getFromColor(vec2 uv) { return _read(from, uv); }
vec4 getToColor(vec2 uv) { return _read(to, uv); }
`

const FOOTER = `
void main() {
  vec2 uv = gl_FragCoord.xy / _size;
  if (_flip) uv.y = 1.0 - uv.y;
  vec4 c = clamp(transition(uv), 0.0, 1.0);
  c.rgb = min(c.rgb, vec3(c.a));
  gl_FragColor = _straight ? (c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0)) : c;
}`

interface Compiled {
  program: WebGLProgram
  locations: Map<string, WebGLUniformLocation | null>
}

/** Fills in parameters the clip does not set from their defaults. */
export function shaderValues(
  shader: TransitionShader,
  values: Record<string, TransitionParamValue> | undefined
): Record<string, TransitionParamValue> {
  const out: Record<string, TransitionParamValue> = {}
  for (const [key, def] of Object.entries(shader.params)) {
    const value = values?.[key]
    out[key] = value ?? def.default
  }
  return out
}

export class TransitionRunner {
  private compiled = new Map<string, Compiled | null>()
  private buffer: WebGLBuffer
  private vao: WebGLVertexArrayObject
  private fallback: Compiled | null = null
  /** Transitions that did not compile, with the reason, so they are reported once. */
  readonly failures = new Map<string, string>()

  constructor(
    private gl: WebGL2RenderingContext,
    private fallbackShader: TransitionShader
  ) {
    // Its own vertex array, so the compositor's attribute setup is left alone.
    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    this.buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'The shader did not compile.'
      gl.deleteShader(shader)
      throw new Error(log)
    }
    return shader
  }

  private build(shader: TransitionShader): Compiled {
    const gl = this.gl
    const vertex = this.compileShader(gl.VERTEX_SHADER, VERTEX)
    const fragment = this.compileShader(gl.FRAGMENT_SHADER, HEADER + shader.glsl + FOOTER)
    const program = gl.createProgram()!
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.bindAttribLocation(program, 0, 'a_pos')
    gl.linkProgram(program)
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'The shader did not link.'
      gl.deleteProgram(program)
      throw new Error(log)
    }
    return { program, locations: new Map() }
  }

  /** The compiled program for a transition, or the fallback when it does not compile. */
  private programFor(shader: TransitionShader): { compiled: Compiled; shader: TransitionShader } {
    if (!this.compiled.has(shader.key)) {
      try {
        this.compiled.set(shader.key, this.build(shader))
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.failures.set(shader.key, reason)
        console.warn(`Transition ${shader.key} did not compile, using a cross dissolve.`, reason)
        this.compiled.set(shader.key, null)
      }
    }
    const compiled = this.compiled.get(shader.key)
    if (compiled) return { compiled, shader }
    this.fallback ??= this.build(this.fallbackShader)
    return { compiled: this.fallback, shader: this.fallbackShader }
  }

  /** Compiles a transition ahead of time. Returns the compile error, if any. */
  check(shader: TransitionShader): string | null {
    this.programFor(shader)
    return this.failures.get(shader.key) ?? null
  }

  private location(compiled: Compiled, name: string): WebGLUniformLocation | null {
    if (!compiled.locations.has(name)) {
      compiled.locations.set(name, this.gl.getUniformLocation(compiled.program, name))
    }
    return compiled.locations.get(name)!
  }

  private setParam(compiled: Compiled, name: string, def: TransitionParamDef, value: TransitionParamValue) {
    const gl = this.gl
    const loc = this.location(compiled, name)
    if (!loc) return
    const list = Array.isArray(value) ? value : [Number(value)]
    const numbers = list.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) || 0))
    switch (def.type) {
      case 'float':
        gl.uniform1f(loc, numbers[0] ?? 0)
        break
      case 'int':
      case 'bool':
        gl.uniform1i(loc, Math.round(numbers[0] ?? 0))
        break
      case 'vec2':
        gl.uniform2f(loc, numbers[0] ?? 0, numbers[1] ?? 0)
        break
      case 'vec3':
        gl.uniform3f(loc, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0)
        break
      case 'vec4':
        gl.uniform4f(loc, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 1)
        break
      case 'ivec2':
        gl.uniform2i(loc, numbers[0] ?? 0, numbers[1] ?? 0)
        break
      case 'ivec3':
        gl.uniform3i(loc, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0)
        break
      case 'ivec4':
        gl.uniform4i(loc, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0)
        break
    }
  }

  /**
   * Draws into the bound framebuffer, with the viewport already set to the output size. Leaves
   * blending as the caller set it.
   */
  draw(job: TransitionDraw): void {
    const gl = this.gl
    const { compiled, shader } = this.programFor(job.shader)
    gl.useProgram(compiled.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, job.from)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, job.to)
    gl.uniform1i(this.location(compiled, 'from'), 0)
    gl.uniform1i(this.location(compiled, 'to'), 1)
    gl.uniform1f(this.location(compiled, 'progress'), job.progress)
    gl.uniform1f(this.location(compiled, 'ratio'), job.width / Math.max(1, job.height))
    gl.uniform2f(this.location(compiled, '_size'), job.width, job.height)
    gl.uniform1i(this.location(compiled, '_straight'), job.straight ? 1 : 0)
    gl.uniform1i(this.location(compiled, '_flip'), job.flip ? 1 : 0)
    const values = shader === job.shader ? job.values : {}
    for (const [key, def] of Object.entries(shader.params)) {
      this.setParam(compiled, key, def, values[key] ?? def.default)
    }

    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE0)
  }

  destroy(): void {
    for (const compiled of this.compiled.values()) if (compiled) this.gl.deleteProgram(compiled.program)
    if (this.fallback) this.gl.deleteProgram(this.fallback.program)
    this.compiled.clear()
    this.gl.deleteBuffer(this.buffer)
    this.gl.deleteVertexArray(this.vao)
  }
}
