import type { TransitionParamType, TransitionParamValue } from './transitions'

/*
 * Optional libraries of transitions and sounds, downloaded on request so the app stays small. Each is
 * an npm package pinned to one version and checked against the SHA-512 the npm registry publishes.
 * Only the files Kificut uses are kept, in <userData>/packs/<id>.
 */

export type PackKind = 'transitions' | 'sounds'

export interface PackInfo {
  id: string
  kind: PackKind
  name: string
  description: string
  /** What the user gets, such as "337 transitions". */
  contents: string
  npm: string
  version: string
  url: string
  /** Download size in bytes. */
  size: number
  /** SHA-512 of the package file, hex. The registry's integrity field, decoded. */
  sha512: string
  license: string
  homepage: string
}

export const PACKS: PackInfo[] = [
  {
    id: 'gl-transitions',
    kind: 'transitions',
    name: 'GL Transitions',
    description:
      'The open collection of transitions from gl-transitions.com: 3D flips and folds, page curls, liquid and light effects, shapes and patterns.',
    contents: '337 transitions',
    npm: 'gl-transitions',
    version: '3.4.0',
    url: 'https://registry.npmjs.org/gl-transitions/-/gl-transitions-3.4.0.tgz',
    size: 3711209,
    sha512:
      'f46863bb3c5504dfb5691d30653830fefd72bb9b3b1ee4e85b7110bed9f8e95f1550db52f469348f95b706ee52faa3132e82f8ccca39e23606a0642de0f9ce7e',
    license: 'MIT (two transitions BSD)',
    homepage: 'https://gl-transitions.com'
  },
  {
    id: 'uisfx',
    kind: 'sounds',
    name: 'UI SFX',
    description:
      'Interface sounds for screen recordings, tutorials and app demos: clicks, toggles, pops, swipes, notifications and success sounds, each in 12 styles.',
    contents: '936 sounds',
    npm: 'uisfx',
    version: '0.4.0',
    url: 'https://registry.npmjs.org/uisfx/-/uisfx-0.4.0.tgz',
    size: 7913252,
    sha512:
      '5bcf7537be42d3d72fa5a35e0a13feec188fd18a795526eb21c46066fce91544f7a3fd83c59a913a651c5f9d28c5ec8c9d8e07ab1bb88c47e39dd554a6685e11',
    license: 'CC0 1.0 (sounds), MIT (code)',
    homepage: 'https://uisfx.com'
  }
]

export function getPack(id: string): PackInfo | undefined {
  return PACKS.find((p) => p.id === id)
}

export type PackState = 'absent' | 'downloading' | 'installing' | 'ready' | 'error'

export interface PackStatus {
  id: string
  state: PackState
  received: number
  total: number
  error?: string
}

/** One transition from the GL Transitions library, as Kificut stores it. */
export interface LibraryTransition {
  name: string
  author: string
  license: string
  description: string
  tags: string[]
  preview: number
  params: Record<
    string,
    {
      type: TransitionParamType
      default: TransitionParamValue
      min?: number
      max?: number
      step?: number
      color?: boolean
      description?: string
    }
  >
  glsl: string
}

/** One sound from a downloaded library. */
export interface PackSound {
  /** `<pack>/<style>/<cue>`, stable across versions of the pack. */
  id: string
  name: string
  /** The sound's style in the pack, such as "Glass". */
  group: string
  /** What it is for, such as "Feedback". */
  category: string
  /** File inside the pack folder. */
  file: string
  duration: number
}
