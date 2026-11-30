import { app, BrowserWindow, net } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { IPC } from '@shared/ipc'
import {
  getPack,
  PACKS,
  type LibraryTransition,
  type PackInfo,
  type PackSound,
  type PackStatus
} from '@shared/packs'
import { downloadVerified, type FetchLike } from './download'
import { readTgz } from './tar'
import { libraryFromPackage, soundsFromManifest } from './pack-contents'

/*
 * Installs the optional transition and sound libraries (src/shared/packs.ts). The npm package file is
 * downloaded, checked against its SHA-512, and only what Kificut uses is kept: one JSON file of
 * shaders for GL Transitions, the Ogg files and a list of them for UI SFX, and the licenses.
 */

const fetchWithNet: FetchLike = (url, init) => net.fetch(url, init)
const MARKER = 'pack.json'
const TRANSITIONS_FILE = 'transitions.json'
const SOUNDS_FILE = 'sounds.json'

interface Marker {
  version: string
  installedAt: string
}

const active = new Map<string, { controller: AbortController; status: PackStatus }>()
const failures = new Map<string, string>()

export function packsDir(): string {
  return join(app.getPath('userData'), 'packs')
}

export function packDir(pack: PackInfo): string {
  return join(packsDir(), pack.id)
}

function broadcast(status: PackStatus): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.packsStatus, status)
}

async function readMarker(pack: PackInfo): Promise<Marker | null> {
  try {
    return JSON.parse(await readFile(join(packDir(pack), MARKER), 'utf8')) as Marker
  } catch {
    return null
  }
}

export async function packStatus(id: string): Promise<PackStatus> {
  const pack = getPack(id)
  if (!pack) return { id, state: 'error', received: 0, total: 0, error: 'Unknown library.' }
  const running = active.get(id)
  if (running) return running.status
  const marker = await readMarker(pack)
  if (marker?.version === pack.version) return { id, state: 'ready', received: pack.size, total: pack.size }
  const error = failures.get(id)
  if (error) return { id, state: 'error', received: 0, total: pack.size, error }
  return { id, state: 'absent', received: 0, total: pack.size }
}

export async function listPacks(): Promise<PackStatus[]> {
  return Promise.all(PACKS.map((p) => packStatus(p.id)))
}

/** Keeps what Kificut uses from the package and writes the list it reads. */
async function unpack(pack: PackInfo, tgz: Buffer): Promise<void> {
  const dir = packDir(pack)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const write = async (path: string, data: Buffer | string) => {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), data)
  }

  if (pack.id === 'gl-transitions') {
    const files = await readTgz(tgz, (p) => p === 'package/gl-transitions.json' || p === 'package/LICENSE')
    const json = files.find((f) => f.path === 'package/gl-transitions.json')
    if (!json) throw new Error('The GL Transitions package has no gl-transitions.json.')
    const library = libraryFromPackage(json.data.toString('utf8'))
    if (library.length === 0) throw new Error('The GL Transitions package has no transitions.')
    await write(TRANSITIONS_FILE, JSON.stringify(library))
    const license = files.find((f) => f.path === 'package/LICENSE')
    if (license) await write('LICENSE', license.data)
  } else if (pack.id === 'uisfx') {
    const meta = await readTgz(tgz, (p) => p === 'package/manifest.json')
    if (!meta.length) throw new Error('The UI SFX package has no manifest.json.')
    const { sounds, files } = soundsFromManifest(meta[0].data.toString('utf8'))
    const wanted = new Set(files.map((f) => `package/${f}`))
    const extracted = await readTgz(
      tgz,
      (p) => wanted.has(p) || p === 'package/LICENSE' || p === 'package/LICENSE-AUDIO'
    )
    for (const file of extracted) await write(file.path.replace(/^package\//, ''), file.data)
    const present = new Set(extracted.map((f) => f.path.replace(/^package\//, '')))
    await write(SOUNDS_FILE, JSON.stringify(sounds.filter((s) => present.has(s.file))))
  }

  const marker: Marker = { version: pack.version, installedAt: new Date().toISOString() }
  await write(MARKER, JSON.stringify(marker, null, 2))
}

export async function installPack(id: string): Promise<PackStatus> {
  const pack = getPack(id)
  if (!pack) throw new Error('Unknown library.')
  if (active.has(id)) return active.get(id)!.status
  const current = await packStatus(id)
  if (current.state === 'ready') return current

  const controller = new AbortController()
  const status: PackStatus = { id, state: 'downloading', received: 0, total: pack.size }
  active.set(id, { controller, status })
  failures.delete(id)
  broadcast(status)

  const archive = join(packsDir(), `${pack.id}-${pack.version}.tgz`)
  let lastSent = 0
  try {
    await downloadVerified(
      { url: pack.url, dest: archive, size: pack.size, digest: pack.sha512, kind: 'sha512' },
      fetchWithNet,
      controller.signal,
      (count) => {
        status.received = Math.max(0, status.received + count)
        if (Date.now() - lastSent > 150) {
          lastSent = Date.now()
          broadcast({ ...status })
        }
      }
    )
    status.state = 'installing'
    broadcast({ ...status })
    await unpack(pack, await readFile(archive))
    active.delete(id)
    const done = await packStatus(id)
    broadcast(done)
    return done
  } catch (error) {
    active.delete(id)
    await rm(packDir(pack), { recursive: true, force: true }).catch(() => undefined)
    if (controller.signal.aborted) {
      const absent: PackStatus = { id, state: 'absent', received: 0, total: pack.size }
      broadcast(absent)
      return absent
    }
    const message = error instanceof Error ? error.message : String(error)
    failures.set(id, message)
    const failed: PackStatus = { id, state: 'error', received: 0, total: pack.size, error: message }
    broadcast(failed)
    return failed
  } finally {
    await rm(archive, { force: true }).catch(() => undefined)
  }
}

export function cancelPack(id: string): void {
  active.get(id)?.controller.abort(new Error('Cancelled'))
}

export async function removePack(id: string): Promise<PackStatus> {
  const pack = getPack(id)
  if (!pack) throw new Error('Unknown library.')
  cancelPack(id)
  await rm(packDir(pack), { recursive: true, force: true })
  failures.delete(id)
  const status = await packStatus(id)
  broadcast(status)
  return status
}

export async function libraryTransitions(): Promise<LibraryTransition[]> {
  const pack = getPack('gl-transitions')!
  if ((await packStatus(pack.id)).state !== 'ready') return []
  try {
    return JSON.parse(await readFile(join(packDir(pack), TRANSITIONS_FILE), 'utf8')) as LibraryTransition[]
  } catch {
    return []
  }
}

export async function packSounds(): Promise<PackSound[]> {
  const pack = getPack('uisfx')!
  if ((await packStatus(pack.id)).state !== 'ready') return []
  try {
    return JSON.parse(await readFile(join(packDir(pack), SOUNDS_FILE), 'utf8')) as PackSound[]
  } catch {
    return []
  }
}

/** The file of a sound from a downloaded library, or null when it is not installed. */
export async function packSoundFile(id: string): Promise<{ sound: PackSound; path: string } | null> {
  const [packId] = id.split('/')
  const pack = getPack(packId)
  if (!pack) return null
  const sound = (await packSounds()).find((s) => s.id === id)
  return sound ? { sound, path: join(packDir(pack), sound.file) } : null
}
