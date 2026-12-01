import { ipcMain, systemPreferences, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { access, mkdir, open, readdir, rename, rm, stat, statfs, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { recordingStamp } from '@shared/recording'
import {
  isWavFormat,
  readWavHeader,
  voiceoverFileName,
  WAV_HEADER_BYTES,
  wavDataBytes,
  wavHeader,
  type WavFormat
} from '@shared/voiceover'
import { recordingsFolder } from './recorder'

/*
 * Voiceover takes, main process side. The editor window sends the microphone's samples as 24-bit
 * PCM while it records; they are appended to a WAV file whose header is completed when the take
 * ends. Until then the file is named .part.wav, so a take cut short by a crash is found and
 * completed at the next start (recoverVoiceovers).
 */

/** Recording stops being offered below this much free space; a minute of voice takes about 9 MB. */
const MIN_FREE_BYTES = 200e6

interface Take {
  part: string
  final: string
  handle: FileHandle
  format: WavFormat
  bytes: number
  owner: WebContents
  /** Writes and the final step run in order. */
  queue: Promise<unknown>
}

const takes = new Map<string, Take>()
/** Windows whose takes are completed when they go away. */
const watched = new WeakSet<WebContents>()

/** On macOS the system asks once for permission to use the microphone. */
export async function allowMicrophone(): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true
  return systemPreferences.askForMediaAccess('microphone')
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** A file name in the folder that neither a finished nor an unfinished take uses. */
async function freeName(folder: string, stamp: string): Promise<string> {
  for (let copy = 1; ; copy++) {
    const final = join(folder, voiceoverFileName(stamp, copy))
    if (!(await exists(final)) && !(await exists(partOf(final)))) return final
  }
}

function partOf(final: string): string {
  return final.replace(/\.wav$/, '.part.wav')
}

/** Writes the real sizes into the header and gives the file its final name. */
async function complete(take: Take): Promise<string> {
  const header = wavHeader(take.format, wavDataBytes(WAV_HEADER_BYTES + take.bytes, take.format))
  await take.handle.write(header, 0, header.length, 0)
  await take.handle.close()
  await rename(take.part, take.final)
  return take.final
}

function owned(owner: WebContents, id: string): Take {
  const take = takes.get(id)
  if (!take || take.owner !== owner) throw new Error('This voiceover take is not being recorded.')
  return take
}

function enqueue<T>(take: Take, step: () => Promise<T>): Promise<T> {
  const next = take.queue.then(step)
  take.queue = next.catch(() => undefined)
  return next
}

/** Keeps what was recorded when the window that records goes away (closed, crashed or reloaded). */
async function completeAll(owner: WebContents): Promise<void> {
  for (const [id, take] of [...takes]) {
    if (take.owner !== owner) continue
    takes.delete(id)
    await enqueue(take, async () => {
      if (take.bytes === 0) {
        await take.handle.close()
        await rm(take.part, { force: true })
      } else await complete(take)
    }).catch(() => undefined)
  }
}

export async function beginTake(
  owner: WebContents,
  format: WavFormat
): Promise<{ id: string; path: string }> {
  if (!isWavFormat(format)) throw new Error('Unsupported recording format.')
  // A take still open from this window was left behind by a reload.
  await completeAll(owner)
  const folder = recordingsFolder()
  await mkdir(folder, { recursive: true })
  const free = await statfs(folder).then(
    (info) => info.bavail * info.bsize,
    () => null
  )
  if (free !== null && free < MIN_FREE_BYTES) {
    throw new Error(
      `There is not enough free disk space to record (${Math.round(free / 1e6)} MB left in ${folder}).`
    )
  }
  const final = await freeName(folder, recordingStamp(new Date()))
  const part = partOf(final)
  const handle = await open(part, 'wx')
  try {
    const header = wavHeader(format, 0)
    await handle.write(header, 0, header.length, 0)
  } catch (error) {
    await handle.close()
    await rm(part, { force: true })
    throw error
  }
  const id = randomUUID()
  takes.set(id, { part, final, handle, format, bytes: 0, owner, queue: Promise.resolve() })
  if (!watched.has(owner)) {
    watched.add(owner)
    owner.once('destroyed', () => void completeAll(owner))
    owner.on('render-process-gone', () => void completeAll(owner))
  }
  return { id, path: final }
}

export function writeTake(owner: WebContents, id: string, data: Uint8Array): Promise<void> {
  const take = owned(owner, id)
  return enqueue(take, async () => {
    await take.handle.write(data, 0, data.length, WAV_HEADER_BYTES + take.bytes)
    take.bytes += data.length
  })
}

/** Completes the file and returns its path. */
export function finishTake(owner: WebContents, id: string): Promise<string> {
  const take = owned(owner, id)
  takes.delete(id)
  return enqueue(take, async () => {
    if (take.bytes === 0) {
      await take.handle.close()
      await rm(take.part, { force: true })
      throw new Error('Nothing was recorded.')
    }
    return complete(take)
  })
}

export function discardTake(owner: WebContents, id: string): Promise<void> {
  const take = owned(owner, id)
  takes.delete(id)
  return enqueue(take, async () => {
    await take.handle.close()
    await rm(take.part, { force: true })
  })
}

/** Completes takes left unfinished by a crash or a forced quit. Returns the saved files. */
export async function recoverVoiceovers(): Promise<string[]> {
  const folder = recordingsFolder()
  const names = await readdir(folder).catch(() => [] as string[])
  const saved: string[] = []
  for (const name of names) {
    const match = /^(.* Voiceover(?: \d+)?)\.part\.wav$/.exec(name)
    if (!match) continue
    const part = join(folder, name)
    if ([...takes.values()].some((t) => t.part === part)) continue
    try {
      const handle = await open(part, 'r+')
      try {
        const head = new Uint8Array(WAV_HEADER_BYTES)
        await handle.read(head, 0, head.length, 0)
        const format = readWavHeader(head)
        const size = (await stat(part)).size
        // Less than a tenth of a second is not worth keeping.
        if (
          !format ||
          wavDataBytes(size, format) < (format.sampleRate * format.channels * format.bits) / 80
        ) {
          await handle.close()
          await rm(part, { force: true })
          continue
        }
        const header = wavHeader(format, wavDataBytes(size, format))
        await handle.write(header, 0, header.length, 0)
      } finally {
        await handle.close().catch(() => undefined)
      }
      let final = join(folder, `${match[1]}.wav`)
      for (let copy = 2; await exists(final); copy++) final = join(folder, `${match[1]} (${copy}).wav`)
      await rename(part, final)
      saved.push(final)
    } catch {
      // Left as it is; the next start tries again.
    }
  }
  return saved
}

export function registerVoiceoverIpc(): void {
  ipcMain.handle(IPC.voiceoverMicrophone, () => allowMicrophone())
  ipcMain.handle(IPC.voiceoverBegin, (event, format: WavFormat) => beginTake(event.sender, format))
  ipcMain.handle(IPC.voiceoverWrite, (event, id: string, data: Uint8Array) =>
    writeTake(event.sender, id, data)
  )
  ipcMain.handle(IPC.voiceoverFinish, (event, id: string) => finishTake(event.sender, id))
  ipcMain.handle(IPC.voiceoverDiscard, (event, id: string) => discardTake(event.sender, id))
}
