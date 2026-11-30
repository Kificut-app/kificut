import {
  braam,
  downlifter,
  encodeWav,
  finish,
  glitch,
  impact,
  pop,
  renderSfx,
  riser,
  shimmer,
  subDrop,
  sweep,
  tick,
  whoosh
} from '@clipkit/sfx'
import type { SoundRecipe } from '@shared/sounds'

/*
 * Renders Kificut's own sound effects with @clipkit/sfx. The synthesis is deterministic, so the same
 * recipe gives the same file on every computer and nothing needs to ship with the app.
 */

interface Stereo {
  left: Float32Array
  right: Float32Array
  sampleRate: number
}

const PEAK = 0.89

function raw(recipe: SoundRecipe): Stereo {
  const o = { duration: recipe.duration, tune: recipe.tune, seed: recipe.seed }
  switch (recipe.synth) {
    case 'whoosh':
      return whoosh(o)
    case 'sweep':
      return sweep(o)
    case 'impact':
      return impact(o)
    case 'subDrop':
      return subDrop(o)
    case 'braam':
      return braam(o)
    case 'riser':
      return riser(o)
    case 'downlifter':
      return downlifter(o)
    case 'pop':
      return pop(o)
    case 'tick':
      return tick(o)
    case 'glitch':
      return glitch(o)
    case 'shimmer':
      return shimmer(o)
    default:
      return renderSfx(recipe.synth, { tune: recipe.tune, seed: recipe.seed, finish: false }) ?? whoosh(o)
  }
}

const cache = new Map<string, Stereo>()

/** The finished sound, peaking just under full scale so every sound starts at a usable level. */
export function synthesize(recipe: SoundRecipe): Stereo {
  const key = JSON.stringify(recipe)
  const cached = cache.get(key)
  if (cached) return cached
  const sound = finish(raw(recipe))
  let peak = 0
  for (const channel of [sound.left, sound.right]) {
    for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]))
  }
  if (peak > 0) {
    const gain = PEAK / peak
    for (const channel of [sound.left, sound.right]) {
      for (let i = 0; i < channel.length; i++) channel[i] *= gain
    }
  }
  cache.set(key, sound)
  return sound
}

export function soundSeconds(recipe: SoundRecipe): number {
  const sound = synthesize(recipe)
  return sound.left.length / sound.sampleRate
}

export function soundWav(recipe: SoundRecipe): Uint8Array {
  return encodeWav(synthesize(recipe))
}

export function soundBuffer(context: BaseAudioContext, recipe: SoundRecipe): AudioBuffer {
  const sound = synthesize(recipe)
  const buffer = context.createBuffer(2, sound.left.length, sound.sampleRate)
  buffer.copyToChannel(sound.left as Float32Array<ArrayBuffer>, 0)
  buffer.copyToChannel(sound.right as Float32Array<ArrayBuffer>, 1)
  return buffer
}
