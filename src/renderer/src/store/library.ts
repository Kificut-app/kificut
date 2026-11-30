import { create } from 'zustand'
import { getPack, type LibraryTransition, type PackSound, type PackStatus } from '@shared/packs'
import {
  BUILTIN_TRANSITIONS,
  builtinTransition,
  LIBRARY_PREFIX,
  libraryTransitionName,
  type TransitionInfo
} from '@shared/transitions'
import type { MySound } from '@shared/sounds'
import { builtinShader } from '../engine/transition-shaders'
import type { TransitionShader } from '../engine/transition-gl'
import { toast } from './ui'

/*
 * The downloadable libraries (transitions and sounds) and the user's own sounds, kept in sync with
 * the main process.
 */

interface LibraryState {
  packs: Record<string, PackStatus>
  /** Installed GL Transitions, by type id ('gl:<Name>'). */
  transitions: Map<string, { info: TransitionInfo; shader: TransitionShader }>
  sounds: PackSound[]
  mySounds: MySound[]
}

export const useLibrary = create<LibraryState>(() => ({
  packs: {},
  transitions: new Map(),
  sounds: [],
  mySounds: []
}))

function toInfo(t: LibraryTransition): { info: TransitionInfo; shader: TransitionShader } {
  const id = `${LIBRARY_PREFIX}${t.name}`
  const params: TransitionInfo['params'] = {}
  for (const [key, p] of Object.entries(t.params)) {
    params[key] = {
      type: p.type,
      default: p.default,
      min: p.min,
      max: p.max,
      step: p.step,
      color: p.color,
      description: p.description,
      label: libraryTransitionName(key.charAt(0).toUpperCase() + key.slice(1)).replace(/_/g, ' ')
    }
  }
  return {
    info: {
      id,
      name: libraryTransitionName(t.name),
      category: 'GL Transitions',
      description: t.description,
      params,
      preview: t.preview,
      source: 'library',
      author: t.author,
      license: t.license,
      tags: t.tags
    },
    shader: { key: id, glsl: t.glsl, params }
  }
}

async function loadTransitions(): Promise<void> {
  const list = await window.kificut.packs.transitions()
  useLibrary.setState({ transitions: new Map(list.map((t) => [`${LIBRARY_PREFIX}${t.name}`, toInfo(t)])) })
}

async function loadSounds(): Promise<void> {
  useLibrary.setState({ sounds: await window.kificut.packs.sounds() })
}

export async function refreshMySounds(): Promise<void> {
  useLibrary.setState({ mySounds: await window.kificut.sounds.mine() })
}

let started = false

export function startLibrarySync(): void {
  if (started) return
  started = true
  void window.kificut.packs.list().then((list) => {
    useLibrary.setState({ packs: Object.fromEntries(list.map((s) => [s.id, s])) })
    if (list.some((s) => s.id === 'gl-transitions' && s.state === 'ready')) void loadTransitions()
    if (list.some((s) => s.id === 'uisfx' && s.state === 'ready')) void loadSounds()
  })
  void refreshMySounds()
  window.kificut.packs.onStatus((status) => {
    const before = useLibrary.getState().packs[status.id]
    useLibrary.setState((s) => ({ packs: { ...s.packs, [status.id]: status } }))
    const pack = getPack(status.id)
    if (status.state === 'ready' || status.state === 'absent') {
      if (pack?.kind === 'transitions') void loadTransitions()
      if (pack?.kind === 'sounds') void loadSounds()
    }
    if (before && before.state !== 'ready' && status.state === 'ready' && pack) {
      toast({
        kind: 'success',
        title: `${pack.name} is installed`,
        message: `${pack.contents} are ready to use.`
      })
    } else if (status.state === 'error' && before?.state !== 'error' && pack) {
      toast({ kind: 'error', title: `${pack.name} could not be installed`, message: status.error })
    }
  })
}

export function installPack(id: string): void {
  void window.kificut.packs.install(id)
}

export function cancelPack(id: string): void {
  void window.kificut.packs.cancel(id)
}

export function removePack(id: string): void {
  void window.kificut.packs.remove(id)
}

/* Looking up transitions */

const builtinShaders = new Map<string, TransitionShader>()

/** The fallback for a transition that is missing or does not compile. */
export const DISSOLVE_SHADER: TransitionShader = {
  key: 'dissolve',
  glsl: builtinShader('dissolve')!,
  params: {}
}

export function transitionInfo(type: string): TransitionInfo | undefined {
  return builtinTransition(type) ?? useLibrary.getState().transitions.get(type)?.info
}

/** The shader for a transition type, or null when its library is not installed. */
export function transitionShader(type: string): TransitionShader | null {
  const builtin = builtinTransition(type)
  if (builtin) {
    let shader = builtinShaders.get(type)
    if (!shader) {
      shader = { key: type, glsl: builtinShader(type) ?? DISSOLVE_SHADER.glsl, params: builtin.params }
      builtinShaders.set(type, shader)
    }
    return shader
  }
  return useLibrary.getState().transitions.get(type)?.shader ?? null
}

/** Built-in transitions first, then the library's, sorted by name. */
export function allTransitions(): TransitionInfo[] {
  const library = [...useLibrary.getState().transitions.values()]
    .map((t) => t.info)
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...BUILTIN_TRANSITIONS, ...library]
}

/** A readable name, also for a library transition that is not installed. */
export function transitionName(type: string): string {
  return (
    transitionInfo(type)?.name ??
    (type.startsWith(LIBRARY_PREFIX) ? libraryTransitionName(type.slice(LIBRARY_PREFIX.length)) : type)
  )
}
