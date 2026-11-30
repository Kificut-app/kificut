/*
 * Sound effects. Kificut's own are synthesized by the editor with @clipkit/sfx when first used (no
 * audio files ship with the app), the UI SFX library can be downloaded (src/shared/packs.ts), and
 * the user can add their own. All of them land in Documents/Kificut/Sounds.
 */

export type SynthName =
  | 'whoosh'
  | 'sweep'
  | 'impact'
  | 'subDrop'
  | 'braam'
  | 'riser'
  | 'downlifter'
  | 'pop'
  | 'tick'
  | 'glitch'
  | 'shimmer'
  | 'notification'
  | 'ding-correct'
  | 'buzzer-wrong'
  | 'power-up'
  | 'coin'

export interface SoundRecipe {
  synth: SynthName
  /** Seconds of the sound itself; a short reverb tail follows. */
  duration?: number
  /** Pitch in Hz. */
  tune?: number
  seed?: number
}

export type SoundCategory = 'Transitions' | 'Risers' | 'Impacts' | 'Interface' | 'Game'

export interface BuiltinSound {
  id: string
  name: string
  category: SoundCategory
  recipe: SoundRecipe
}

export const SOUND_CATEGORIES: SoundCategory[] = ['Transitions', 'Risers', 'Impacts', 'Interface', 'Game']

export const BUILTIN_SOUNDS: BuiltinSound[] = [
  {
    id: 'whoosh',
    name: 'Whoosh',
    category: 'Transitions',
    recipe: { synth: 'whoosh', duration: 0.5, tune: 220 }
  },
  {
    id: 'whoosh-fast',
    name: 'Fast Whoosh',
    category: 'Transitions',
    recipe: { synth: 'whoosh', duration: 0.28, tune: 330, seed: 11 }
  },
  {
    id: 'whoosh-slow',
    name: 'Slow Whoosh',
    category: 'Transitions',
    recipe: { synth: 'whoosh', duration: 0.9, tune: 165, seed: 12 }
  },
  {
    id: 'whoosh-deep',
    name: 'Deep Whoosh',
    category: 'Transitions',
    recipe: { synth: 'whoosh', duration: 0.6, tune: 90, seed: 13 }
  },
  {
    id: 'swish',
    name: 'Swish',
    category: 'Transitions',
    recipe: { synth: 'sweep', duration: 0.35, seed: 14 }
  },
  { id: 'sweep', name: 'Sweep', category: 'Transitions', recipe: { synth: 'sweep', duration: 0.7 } },
  { id: 'glitch', name: 'Glitch', category: 'Transitions', recipe: { synth: 'glitch', duration: 0.25 } },
  {
    id: 'glitch-stutter',
    name: 'Glitch Stutter',
    category: 'Transitions',
    recipe: { synth: 'glitch', duration: 0.6, tune: 160, seed: 15 }
  },
  { id: 'riser', name: 'Riser', category: 'Risers', recipe: { synth: 'riser', duration: 1.2 } },
  {
    id: 'riser-long',
    name: 'Long Riser',
    category: 'Risers',
    recipe: { synth: 'riser', duration: 2.5, tune: 180, seed: 16 }
  },
  { id: 'downlifter', name: 'Downlifter', category: 'Risers', recipe: { synth: 'downlifter', duration: 1 } },
  { id: 'shimmer', name: 'Shimmer', category: 'Risers', recipe: { synth: 'shimmer', duration: 1 } },
  { id: 'impact', name: 'Impact', category: 'Impacts', recipe: { synth: 'impact', duration: 0.3 } },
  {
    id: 'impact-heavy',
    name: 'Heavy Impact',
    category: 'Impacts',
    recipe: { synth: 'impact', duration: 0.5, tune: 110, seed: 17 }
  },
  { id: 'boom', name: 'Boom', category: 'Impacts', recipe: { synth: 'subDrop', duration: 0.8 } },
  { id: 'braam', name: 'Braam', category: 'Impacts', recipe: { synth: 'braam', duration: 1.6 } },
  { id: 'pop', name: 'Pop', category: 'Interface', recipe: { synth: 'pop' } },
  { id: 'pop-high', name: 'High Pop', category: 'Interface', recipe: { synth: 'pop', tune: 330, seed: 18 } },
  { id: 'tick', name: 'Tick', category: 'Interface', recipe: { synth: 'tick' } },
  { id: 'notification', name: 'Notification', category: 'Interface', recipe: { synth: 'notification' } },
  { id: 'ding', name: 'Ding', category: 'Interface', recipe: { synth: 'ding-correct' } },
  { id: 'wrong', name: 'Wrong Answer', category: 'Interface', recipe: { synth: 'buzzer-wrong' } },
  { id: 'power-up', name: 'Power Up', category: 'Game', recipe: { synth: 'power-up' } },
  { id: 'coin', name: 'Coin', category: 'Game', recipe: { synth: 'coin' } }
]

export function getBuiltinSound(id: string): BuiltinSound | undefined {
  return BUILTIN_SOUNDS.find((s) => s.id === id)
}

/** A sound the user added to My Sounds. */
export interface MySound {
  path: string
  name: string
  size: number
}
