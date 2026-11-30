/*
 * Kificut's own transitions, written as GL Transitions (https://gl-transitions.com/spec): each
 * defines `vec4 transition(vec2 uv)` from `getFromColor`, `getToColor`, `progress` and `ratio`, with
 * (0, 0) at the bottom left. Colors are premultiplied, so a picture with transparency, such as a
 * picture in picture, blends correctly with the tracks below it.
 *
 * GLSL ES 1.00, so the same code also runs where only WebGL 1 is available.
 */

const COMMON = `
bool inside(vec2 p) { return p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0; }
vec2 mirror(vec2 v) { vec2 m = mod(v, 2.0); return mix(m, 2.0 - m, step(1.0, m)); }
float ease(float t) { return t * t * (3.0 - 2.0 * t); }
float edgeMask(float pos, float edge, float softness) {
  return softness > 0.0001 ? 1.0 - smoothstep(edge - softness, edge, pos) : step(pos, edge);
}
`

export const BUILTIN_SHADERS: Record<string, string> = {
  dissolve: `
vec4 transition(vec2 uv) {
  return mix(getFromColor(uv), getToColor(uv), progress);
}`,

  dipBlack: `
uniform vec3 color; // = vec3(0.0, 0.0, 0.0)
vec4 transition(vec2 uv) {
  vec4 a = getFromColor(uv);
  vec4 b = getToColor(uv);
  // The dip covers the pictures, not the tracks below them.
  float cover = max(a.a, b.a);
  vec4 c = vec4(color * cover, cover);
  if (progress < 0.5) return mix(a, c, smoothstep(0.0, 0.45, progress));
  return mix(c, b, smoothstep(0.55, 1.0, progress));
}`,

  dipWhite: `
uniform vec3 color; // = vec3(1.0, 1.0, 1.0)
uniform float glow; // = 0.6
vec4 transition(vec2 uv) {
  vec4 a = getFromColor(uv);
  vec4 b = getToColor(uv);
  vec4 base = mix(a, b, smoothstep(0.4, 0.6, progress));
  float cover = max(a.a, b.a);
  float flash = pow(1.0 - abs(progress * 2.0 - 1.0), 1.5);
  // Bright parts of the picture light up first.
  float lum = dot(base.rgb, vec3(0.299, 0.587, 0.114));
  float k = clamp(flash * (1.0 + glow * lum), 0.0, 1.0);
  return mix(base, vec4(color * cover, cover), k);
}`,

  blur: `
uniform float strength; // = 0.5
const int TAPS = 24;
vec2 tap(int i, float r) {
  float a = float(i) * 2.39996323;
  float d = sqrt((float(i) + 0.5) / float(TAPS)) * r;
  return vec2(cos(a), sin(a) * ratio) * d;
}
vec4 transition(vec2 uv) {
  float r = strength * 0.05 * sin(progress * 3.14159265);
  float k = smoothstep(0.3, 0.7, progress);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < TAPS; i++) {
    vec2 q = uv + tap(i, r);
    sum += mix(getFromColor(q), getToColor(q), k);
  }
  return sum / float(TAPS);
}`,

  wipe: `
uniform vec2 direction; // = vec2(1.0, 0.0)
uniform float softness; // = 0.08
vec4 transition(vec2 uv) {
  vec2 d = normalize(direction);
  float pos = dot(uv - 0.5, d) / (abs(d.x) + abs(d.y)) + 0.5;
  float m = edgeMask(pos, progress * (1.0 + softness), softness);
  return mix(getFromColor(uv), getToColor(uv), m);
}`,

  push: `
uniform vec2 direction; // = vec2(-1.0, 0.0)
vec4 transition(vec2 uv) {
  float e = ease(progress);
  vec2 a = uv - direction * e;
  vec2 b = uv - direction * (e - 1.0);
  if (inside(a)) return getFromColor(a);
  if (inside(b)) return getToColor(b);
  return vec4(0.0);
}`,

  slide: `
uniform vec2 direction; // = vec2(-1.0, 0.0)
vec4 transition(vec2 uv) {
  vec2 b = uv - direction * (ease(progress) - 1.0);
  vec4 under = getFromColor(uv);
  if (!inside(b)) return under;
  vec4 over = getToColor(b);
  return over + under * (1.0 - over.a);
}`,

  split: `
uniform bool vertical; // = false
uniform float softness; // = 0.02
vec4 transition(vec2 uv) {
  float x = vertical ? uv.y : uv.x;
  float gap = ease(progress) * 0.5;
  float m = edgeMask(abs(x - 0.5), gap, softness);
  // The two halves of the first picture slide apart.
  float shift = gap * sign(x - 0.5);
  vec2 a = vertical ? vec2(uv.x, uv.y - shift) : vec2(uv.x - shift, uv.y);
  return mix(getFromColor(a), getToColor(uv), m);
}`,

  whip: `
uniform vec2 direction; // = vec2(-1.0, 0.0)
uniform float blur; // = 0.6
const int SAMPLES = 20;
vec4 at(float pos, vec2 uv) {
  vec2 a = uv - direction * pos;
  vec2 b = uv - direction * (pos - 1.0);
  if (inside(a)) return getFromColor(a);
  if (inside(b)) return getToColor(b);
  return vec4(0.0);
}
vec4 transition(vec2 uv) {
  float p = progress;
  // Cubic ease in and out: most of the travel happens around the middle.
  float e = p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(2.0 - 2.0 * p, 3.0) / 2.0;
  float speed = p < 0.5 ? 12.0 * p * p : 12.0 * (1.0 - p) * (1.0 - p);
  float streak = blur * 0.12 * speed;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < SAMPLES; i++) {
    float k = (float(i) / float(SAMPLES - 1) - 0.5) * streak;
    sum += at(clamp(e + k, 0.0, 1.0), uv);
  }
  return sum / float(SAMPLES);
}`,

  zoom: `
uniform float strength; // = 0.6
uniform float blur; // = 0.5
const int SAMPLES = 12;
vec4 zoomed(vec2 uv, float s, float b, bool next) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < SAMPLES; i++) {
    float k = s * (1.0 + b * float(i) / float(SAMPLES - 1));
    vec2 q = 0.5 + (uv - 0.5) / k;
    sum += next ? getToColor(q) : getFromColor(q);
  }
  return sum / float(SAMPLES);
}
vec4 transition(vec2 uv) {
  float p = progress;
  float qa = min(1.0, p * 2.0);
  float qb = max(0.0, p * 2.0 - 1.0);
  float sa = 1.0 + strength * qa * qa;
  float sb = 1.0 + strength * (1.0 - qb) * (1.0 - qb);
  float b = blur * 0.2 * (1.0 - abs(2.0 * p - 1.0));
  float k = smoothstep(0.42, 0.58, p);
  vec4 a = k < 1.0 ? zoomed(uv, sa, b, false) : vec4(0.0);
  vec4 c = k > 0.0 ? zoomed(uv, sb, b, true) : vec4(0.0);
  return mix(a, c, k);
}`,

  spin: `
uniform float turns; // = 0.5
uniform float zoom; // = 0.5
uniform float blur; // = 0.4
const int SAMPLES = 12;
vec2 turn(vec2 uv, float angle, float scale) {
  vec2 p = (uv - 0.5) * vec2(ratio, 1.0);
  float c = cos(angle);
  float s = sin(angle);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) / scale;
  return mirror(p / vec2(ratio, 1.0) + 0.5);
}
vec4 transition(vec2 uv) {
  float p = progress;
  float total = turns * 6.28318531;
  float angle = total * ease(p);
  float scale = 1.0 + zoom * sin(3.14159265 * p);
  float spread = blur * 0.5 * abs(total) * sin(3.14159265 * p) / 6.28318531;
  float k = smoothstep(0.4, 0.6, p);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < SAMPLES; i++) {
    float o = (float(i) / float(SAMPLES - 1) - 0.5) * spread;
    // The next picture finishes the turn, so it lands upright.
    vec4 a = getFromColor(turn(uv, angle + o, scale));
    vec4 b = getToColor(turn(uv, angle - total + o, scale));
    sum += mix(a, b, k);
  }
  return sum / float(SAMPLES);
}`,

  circle: `
uniform vec2 center; // = vec2(0.5, 0.5)
uniform float softness; // = 0.05
vec4 transition(vec2 uv) {
  vec2 aspect = vec2(ratio, 1.0);
  float far = length(max(center, 1.0 - center) * aspect);
  float r = progress * (far + softness);
  float m = edgeMask(length((uv - center) * aspect), r, softness);
  return mix(getFromColor(uv), getToColor(uv), m);
}`,

  clock: `
uniform bool clockwise; // = true
uniform float softness; // = 0.02
vec4 transition(vec2 uv) {
  vec2 d = (uv - 0.5) * vec2(ratio, 1.0);
  // 0 at twelve o'clock, growing clockwise to 1.
  float a = fract(atan(d.x, d.y) / 6.28318531);
  if (!clockwise) a = 1.0 - a;
  float m = edgeMask(a, progress * (1.0 + softness), softness);
  return mix(getFromColor(uv), getToColor(uv), m);
}`,

  pixelate: `
uniform float blocks; // = 24.0
vec4 transition(vec2 uv) {
  float peak = 1.0 - abs(2.0 * progress - 1.0);
  float across = blocks / max(peak * peak, 0.0005);
  vec2 grid = vec2(across, across / ratio);
  vec2 q = (floor(uv * grid) + 0.5) / grid;
  return mix(getFromColor(q), getToColor(q), smoothstep(0.45, 0.55, progress));
}`,

  glitch: `
uniform float strength; // = 0.5
float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }
vec4 pick(bool next, vec2 q) { return next ? getToColor(q) : getFromColor(q); }
vec4 transition(vec2 uv) {
  float p = progress;
  float amount = strength * (1.0 - abs(2.0 * p - 1.0));
  float beat = floor(p * 14.0);
  float slice = floor(uv.y * 28.0);
  // Each slice switches to the next picture at its own moment.
  bool next = p > 0.2 + 0.6 * rand(vec2(slice, 3.7));
  float jump = step(0.55, rand(vec2(beat, slice * 0.37))) * (rand(vec2(slice, beat)) - 0.5);
  vec2 q = vec2(fract(uv.x + jump * 0.35 * amount), uv.y);
  vec2 split = vec2(0.035 * amount, 0.0);
  vec4 c = pick(next, q);
  vec4 r = pick(next, q + split);
  vec4 b = pick(next, q - split);
  return vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a)));
}`,

  lightLeak: `
uniform vec3 color; // = vec3(1.0, 0.55, 0.2)
uniform float intensity; // = 0.8
vec4 transition(vec2 uv) {
  float p = progress;
  float peak = sin(3.14159265 * p);
  vec2 c = mix(vec2(-0.2, 1.1), vec2(1.2, -0.1), p);
  vec2 d = (uv - c) * vec2(ratio, 1.0);
  float light = exp(-dot(d, d) * 1.6) * peak * intensity;
  float wash = peak * peak * intensity * 0.55;
  vec4 base = mix(getFromColor(uv), getToColor(uv), smoothstep(0.35, 0.65, p));
  // Screen blend in premultiplied color.
  vec3 add = clamp(color * (light + wash), 0.0, 1.0);
  return vec4(base.rgb + add * (base.a - base.rgb), base.a);
}`,

  ripple: `
uniform float amplitude; // = 0.5
uniform float waves; // = 20.0
vec4 transition(vec2 uv) {
  float p = progress;
  vec2 d = (uv - 0.5) * vec2(ratio, 1.0);
  float dist = length(d);
  vec2 dir = dist > 0.0 ? d / dist : vec2(0.0);
  float wave = sin(dist * waves - p * 30.0);
  vec2 offset = dir * wave * amplitude * 0.03 * sin(3.14159265 * p) / vec2(ratio, 1.0);
  vec2 q = mirror(uv + offset);
  return mix(getFromColor(q), getToColor(q), smoothstep(0.3, 0.7, p));
}`
}

export function builtinShader(id: string): string | undefined {
  const body = BUILTIN_SHADERS[id]
  return body === undefined ? undefined : COMMON + body
}
