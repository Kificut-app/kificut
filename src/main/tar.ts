import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'

/*
 * Reads the files out of a .tgz, such as an npm package. Only regular files are returned, and only
 * those `select` asks for; links and devices are skipped. Supports ustar names with a prefix, pax
 * path records and GNU long names, which is everything npm writes.
 */

const unzip = promisify(gunzip)
const BLOCK = 512

export interface TarFile {
  path: string
  data: Buffer
}

function text(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
}

function octal(block: Buffer, start: number, length: number): number {
  const value = text(block, start, length).trim()
  return value ? parseInt(value, 8) : 0
}

/** The "path" record of a pax extended header, if it has one. */
function paxPath(data: Buffer): string | null {
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = parseInt(data.subarray(offset, space).toString('utf8'), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq > 0 && record.slice(0, eq) === 'path') return record.slice(eq + 1)
    offset += length
  }
  return null
}

/** Rejects paths that could leave the folder they are extracted to. */
export function safeTarPath(path: string): string | null {
  const clean = path.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return null
  const parts = clean.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.some((p) => p === '..')) return null
  return parts.join('/')
}

export function readTar(tar: Buffer, select: (path: string) => boolean): TarFile[] {
  const files: TarFile[] = []
  let offset = 0
  let longName: string | null = null
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((b) => b === 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = offset + BLOCK
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'x') {
      longName = paxPath(data) ?? longName
      continue
    }
    if (type === 'L') {
      longName = text(data, 0, data.length)
      continue
    }
    if (type === 'g') continue

    let name = text(header, 0, 100)
    if (text(header, 257, 5) === 'ustar') {
      const prefix = text(header, 345, 155)
      if (prefix) name = `${prefix}/${name}`
    }
    if (longName) name = longName
    longName = null

    if (type !== '0' && type !== '\0' && type !== '7') continue
    const path = safeTarPath(name)
    if (!path || !select(path)) continue
    files.push({ path, data: Buffer.from(data) })
  }
  return files
}

export async function readTgz(tgz: Buffer, select: (path: string) => boolean): Promise<TarFile[]> {
  return readTar(await unzip(tgz), select)
}
