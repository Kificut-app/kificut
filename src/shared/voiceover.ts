/*
 * Recording a voiceover from a microphone while the timeline plays. The editor window captures the
 * microphone with an AudioWorklet (src/renderer/src/engine/voiceover.ts) and streams 24-bit PCM to
 * the main process (src/main/voiceover.ts), which writes it to a WAV file in the recordings folder.
 */

export const VOICEOVER_BITS = 24
export const WAV_HEADER_BYTES = 44
/** Peaks per second kept for the waveform drawn while recording. */
export const TAKE_PEAK_RATE = 100

export interface WavFormat {
  sampleRate: number
  channels: number
  bits: number
}

export interface VoiceoverSettings {
  /** null for the system's default microphone. */
  deviceId: string | null
  noiseSuppression: boolean
  echoCancellation: boolean
  autoGainControl: boolean
  /** Seconds of countdown before recording starts; 0 for none. */
  countdown: number
  /** Plays the timeline before the start during the countdown, so the narrator can come in on cue. */
  leadIn: boolean
  /** Plays the project's sound while recording. */
  hearProject: boolean
  /** Start at the playhead and stop by hand, or record exactly from the In to the Out point. */
  range: 'playhead' | 'in-out'
  /** The audio track recorded on last; a new track when null or gone, every take on a new one when 'new'. */
  track: string | null
  /**
   * Milliseconds to move takes by, earlier when negative, on top of the latency Kificut makes up for
   * by itself. For setups that report their delay wrongly, such as Bluetooth headphones.
   */
  syncOffset: number
}

export const DEFAULT_VOICEOVER_SETTINGS: VoiceoverSettings = {
  deviceId: null,
  noiseSuppression: true,
  // Echo cancellation colours the voice; it is only worth it with speakers instead of headphones.
  echoCancellation: false,
  autoGainControl: false,
  countdown: 3,
  leadIn: true,
  hearProject: true,
  range: 'playhead',
  track: null,
  syncOffset: 0
}

export function isWavFormat(value: unknown): value is WavFormat {
  const f = value as WavFormat
  return (
    !!f &&
    Number.isInteger(f.sampleRate) &&
    f.sampleRate >= 8000 &&
    f.sampleRate <= 192000 &&
    (f.channels === 1 || f.channels === 2) &&
    (f.bits === 16 || f.bits === 24)
  )
}

function blockAlign(format: WavFormat): number {
  return format.channels * (format.bits / 8)
}

/** The 44 byte header of a PCM WAV file holding `dataBytes` of samples. */
export function wavHeader(format: WavFormat, dataBytes: number): Uint8Array {
  const bytes = new Uint8Array(WAV_HEADER_BYTES)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  const align = blockAlign(format)
  text(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, format.channels, true)
  view.setUint32(24, format.sampleRate, true)
  view.setUint32(28, format.sampleRate * align, true)
  view.setUint16(32, align, true)
  view.setUint16(34, format.bits, true)
  text(36, 'data')
  view.setUint32(40, dataBytes, true)
  return bytes
}

/** Reads the format from a header written by wavHeader, or null when it is not one. */
export function readWavHeader(bytes: Uint8Array): WavFormat | null {
  if (bytes.length < WAV_HEADER_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (text(0) !== 'RIFF' || text(8) !== 'WAVE' || text(12) !== 'fmt ' || text(36) !== 'data') return null
  const format = {
    sampleRate: view.getUint32(24, true),
    channels: view.getUint16(22, true),
    bits: view.getUint16(34, true)
  }
  return view.getUint16(20, true) === 1 && isWavFormat(format) ? format : null
}

/** The sample bytes in a file of this size, without a partly written last sample. */
export function wavDataBytes(fileBytes: number, format: WavFormat): number {
  const align = blockAlign(format)
  return Math.max(0, Math.floor((fileBytes - WAV_HEADER_BYTES) / align) * align)
}

/** Mono float samples as little endian 24-bit PCM. */
export function encodePcm24(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 3)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff)
    out[i * 3] = v & 0xff
    out[i * 3 + 1] = (v >> 8) & 0xff
    out[i * 3 + 2] = (v >> 16) & 0xff
  }
  return out
}

/** "2026-12-01 14.05.33 Voiceover.wav", or with a number when that name is taken. */
export function voiceoverFileName(stamp: string, copy = 1): string {
  return copy > 1 ? `${stamp} Voiceover ${copy}.wav` : `${stamp} Voiceover.wav`
}

export const VOICEOVER_FILE = / Voiceover( \d+)?\.wav$/

/**
 * When the timeline starts playing during a countdown of `countdown` seconds, so the playhead
 * reaches `start` just as the countdown ends: `from` is where it starts playing and `delay` how many
 * seconds into the countdown. Without a lead-in it starts at `start` when the countdown ends. Near
 * the beginning of the timeline the lead-in is shorter and playback waits.
 */
export function leadInPlan(
  start: number,
  countdown: number,
  leadIn: boolean
): { from: number; delay: number } {
  const seconds = Math.max(0, countdown)
  if (!leadIn || seconds === 0) return { from: start, delay: seconds }
  const from = Math.max(0, start - seconds)
  return { from, delay: seconds - (start - from) }
}

export interface CaptureClock {
  /** AudioContext.getOutputTimestamp() of the microphone's context. */
  stamp: { contextTime: number; performanceTime: number }
  sampleRate: number
  /** Seconds the microphone's context processes ahead of what it plays (baseLatency + outputLatency). */
  contextLatency: number
  /** Seconds from the microphone to the worklet (the track's latency setting). */
  inputLatency: number
}

/**
 * The frame of the microphone's AudioContext that holds the sound made at performance time `at`
 * (milliseconds) plus `delay` seconds. The context's clock is related to performance time by its
 * output timestamp; a sound reaches the worklet `inputLatency` after it is made, and the worklet
 * runs `contextLatency` ahead of the output. `delay` is how late the narrator sees and hears the
 * timeline (the player's output latency), so a word said on cue lands on that cue.
 */
export function captureFrame(clock: CaptureClock, at: number, delay: number): number {
  const heard = clock.stamp.contextTime + (at - clock.stamp.performanceTime) / 1000 + delay
  return Math.round((heard + clock.contextLatency + clock.inputLatency) * clock.sampleRate)
}

/** Peak level as dBFS, -100 for silence. */
export function toDecibels(level: number): number {
  return level > 0 ? Math.max(-100, 20 * Math.log10(level)) : -100
}
