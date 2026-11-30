import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readTar, readTgz, safeTarPath } from './tar'
import { libraryFromPackage, soundsFromManifest } from './pack-contents'

/** A minimal tar writer for the tests: ustar headers, optional pax path records. */
function header(name: string, size: number, type = '0', prefix = ''): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('0000644\0', 100)
  h.write('0000000\0', 108)
  h.write('0000000\0', 116)
  h.write(size.toString(8).padStart(11, '0') + '\0', 124)
  h.write('00000000000\0', 136)
  h.write('        ', 148)
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  h.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return h
}

function entry(name: string, data: string | Buffer, type = '0', prefix = ''): Buffer {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  body.copy(padded)
  return Buffer.concat([header(name, body.length, type, prefix), padded])
}

function pax(path: string): Buffer {
  const record = ` path=${path}\n`
  let length = record.length + 2
  while (`${length}${record}`.length !== length) length++
  return entry('PaxHeader', `${length}${record}`, 'x')
}

function tar(...entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.alloc(1024)])
}

describe('readTar', () => {
  it('reads regular files, ustar prefixes and pax paths', () => {
    const long = `package/${'deep/'.repeat(30)}file.txt`
    const archive = tar(
      entry('package/a.json', '{"a":1}'),
      entry('package/dir/', '', '5'),
      entry('b.txt', 'bee', '0', 'package/sounds'),
      pax(long),
      entry('ignored-short-name', 'long one'),
      entry('package/link', '', '2')
    )
    const files = readTar(archive, () => true)
    expect(files.map((f) => f.path)).toEqual(['package/a.json', 'package/sounds/b.txt', long])
    expect(files[1].data.toString()).toBe('bee')
    expect(files[2].data.toString()).toBe('long one')
  })

  it('returns only selected files and refuses paths that leave the folder', async () => {
    const archive = tar(entry('../escape.txt', 'x'), entry('/abs.txt', 'x'), entry('package/ok.txt', 'ok'))
    const files = await readTgz(gzipSync(archive), (p) => p.endsWith('.txt'))
    expect(files.map((f) => f.path)).toEqual(['package/ok.txt'])
    expect(safeTarPath('package/./x/../y')).toBeNull()
    expect(safeTarPath('C:/x')).toBeNull()
    expect(safeTarPath('./package/x')).toBe('package/x')
  })
})

describe('pack contents', () => {
  it('keeps GL Transitions that need no extra textures, in plain ASCII', () => {
    const json = JSON.stringify([
      {
        name: 'CrossWarp',
        author: 'Eke Péter',
        license: 'MIT',
        tags: ['warp'],
        params: {},
        textures: [],
        glsl: '// Author: Eke Péter\nvec4 transition(vec2 p) { return getToColor(p); }'
      },
      { name: 'LumaWipe', glsl: 'x', textures: ['luma'], params: {} }
    ])
    const library = libraryFromPackage(json)
    expect(library.map((t) => t.name)).toEqual(['CrossWarp'])
    expect(library[0].glsl).toBe('// Author: Eke Pter\nvec4 transition(vec2 p) { return getToColor(p); }')
    expect(library[0].preview).toBe(0.3)
  })

  it('lists UI SFX sounds with their style and category', () => {
    const manifest = {
      packs: [{ name: 'glass', label: 'Glass' }],
      cues: [{ name: 'success', label: 'Success', category: 'feedback' }],
      categories: [{ id: 'feedback', label: 'Feedback' }],
      assets: [
        {
          pack: 'glass',
          cue: 'success',
          duration: 0.4,
          files: { ogg: { path: 'sounds/glass/success.ogg' } }
        },
        { pack: 'glass', cue: 'success', duration: 0.4, files: { ogg: { path: '../../evil.ogg' } } }
      ]
    }
    const { sounds, files } = soundsFromManifest(JSON.stringify(manifest))
    expect(files).toEqual(['sounds/glass/success.ogg'])
    expect(sounds).toEqual([
      {
        id: 'uisfx/glass/success',
        name: 'Success',
        group: 'Glass',
        category: 'Feedback',
        file: 'sounds/glass/success.ogg',
        duration: 0.4
      }
    ])
  })
})
