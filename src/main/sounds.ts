import { app, dialog, type BrowserWindow } from 'electron'
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { MySound } from '@shared/sounds'
import { packSoundFile } from './packs'

/*
 * Sound effects live in Documents/Kificut/Sounds, so the files a project uses stay put and are easy
 * to find: Kificut's own sounds are written there when first used, a downloaded library's sounds are
 * copied there when first used, and "My Sounds" holds the user's own.
 */

const AUDIO_EXTENSIONS = new Set([
  '.wav',
  '.mp3',
  '.ogg',
  '.oga',
  '.opus',
  '.flac',
  '.m4a',
  '.aac',
  '.aif',
  '.aiff',
  '.webm'
])

export function soundsDir(): string {
  return join(app.getPath('documents'), 'Kificut', 'Sounds')
}

function mySoundsDir(): string {
  return join(soundsDir(), 'My Sounds')
}

function cleanName(name: string): string {
  return (
    name
      .replace(/[^\w\-() ]+/g, '')
      .trim()
      .slice(0, 60) || 'Sound'
  )
}

/** Writes one of Kificut's own sounds, rendered by the editor, unless it is already there. */
export async function saveBuiltinSound(name: string, wav: Uint8Array): Promise<string> {
  const dir = join(soundsDir(), 'Kificut')
  await mkdir(dir, { recursive: true })
  const target = join(dir, `${cleanName(name)}.wav`)
  // The sounds are rendered the same way every time, so a file of the same size is the same sound.
  const existing = await stat(target).catch(() => null)
  if (existing?.size !== wav.byteLength) {
    await writeFile(target, Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength))
  }
  return target
}

/** Copies a sound from a downloaded library next to the others and returns where it is. */
export async function usePackSound(id: string): Promise<string> {
  const found = await packSoundFile(id)
  if (!found) throw new Error('That sound library is not installed.')
  const { sound, path } = found
  const [pack] = id.split('/')
  const dir = join(soundsDir(), pack === 'uisfx' ? 'UI SFX' : cleanName(pack), cleanName(sound.group))
  await mkdir(dir, { recursive: true })
  const target = join(dir, `${cleanName(sound.name)}${extname(sound.file)}`)
  if (!existsSync(target)) await copyFile(path, target)
  return target
}

export async function listMySounds(): Promise<MySound[]> {
  const dir = mySoundsDir()
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const sounds: MySound[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
    const path = join(dir, entry.name)
    const info = await stat(path).catch(() => null)
    if (info) sounds.push({ path, name: basename(entry.name, extname(entry.name)), size: info.size })
  }
  return sounds.sort((a, b) => a.name.localeCompare(b.name))
}

/** Asks for audio files and copies them into My Sounds. */
export async function addMySounds(win: BrowserWindow | null): Promise<MySound[]> {
  const options: Electron.OpenDialogOptions = {
    title: 'Add Sounds',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS].map((e) => e.slice(1)) }]
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return listMySounds()
  const dir = mySoundsDir()
  await mkdir(dir, { recursive: true })
  for (const source of result.filePaths) {
    const ext = extname(source)
    const stem = cleanName(basename(source, ext))
    let target = join(dir, `${stem}${ext}`)
    for (let i = 2; existsSync(target); i++) target = join(dir, `${stem} ${i}${ext}`)
    await copyFile(source, target)
  }
  return listMySounds()
}

export async function openMySoundsFolder(): Promise<string> {
  const dir = mySoundsDir()
  await mkdir(dir, { recursive: true })
  return dir
}
