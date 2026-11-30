import type { LibraryTransition, PackSound } from '@shared/packs'

/* What Kificut keeps from each library's npm package. */

/** Only ASCII reaches the GPU driver; a few authors' names in comments are not. */
function asciiOnly(source: string): string {
  return [...source].filter((c) => c === '\t' || c === '\n' || c === '\r' || (c >= ' ' && c <= '~')).join('')
}

interface RawTransition {
  name: string
  author?: string
  license?: string
  description?: string
  tags?: string[]
  preview?: number
  params?: LibraryTransition['params']
  textures?: string[]
  glsl: string
}

/** The transitions Kificut can run: those that need no extra textures beyond the two pictures. */
export function libraryFromPackage(json: string): LibraryTransition[] {
  const all = JSON.parse(json) as RawTransition[]
  return all
    .filter((t) => typeof t.glsl === 'string' && typeof t.name === 'string' && !t.textures?.length)
    .map((t) => ({
      name: t.name,
      author: t.author ?? '',
      license: t.license ?? '',
      description: t.description ?? '',
      tags: t.tags ?? [],
      preview: typeof t.preview === 'number' ? t.preview : 0.3,
      params: t.params ?? {},
      glsl: asciiOnly(t.glsl)
    }))
}

interface UisfxManifest {
  packs: Array<{ name: string; label: string }>
  cues: Array<{ name: string; label: string; category: string }>
  categories: Array<{ id: string; label: string }>
  assets: Array<{ pack: string; cue: string; duration: number; files: { ogg?: { path: string } } }>
}

/** The sounds of UI SFX, with the files to keep. */
export function soundsFromManifest(json: string): { sounds: PackSound[]; files: string[] } {
  const manifest = JSON.parse(json) as UisfxManifest
  const styles = new Map(manifest.packs.map((p) => [p.name, p.label]))
  const cues = new Map(manifest.cues.map((c) => [c.name, c]))
  const categories = new Map(manifest.categories.map((c) => [c.id, c.label]))
  const sounds: PackSound[] = []
  const files: string[] = []
  for (const asset of manifest.assets) {
    const file = asset.files.ogg?.path
    const cue = cues.get(asset.cue)
    if (!file || !cue || !/^sounds\/[\w-]+\/[\w-]+\.ogg$/.test(file)) continue
    files.push(file)
    sounds.push({
      id: `uisfx/${asset.pack}/${asset.cue}`,
      name: cue.label,
      group: styles.get(asset.pack) ?? asset.pack,
      category: categories.get(cue.category) ?? cue.category,
      file,
      duration: asset.duration
    })
  }
  return { sounds, files }
}
