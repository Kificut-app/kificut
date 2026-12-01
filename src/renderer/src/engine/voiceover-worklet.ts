/*
 * Runs on the audio thread of the microphone's AudioContext (see voiceover.ts). It mixes the input
 * to mono, reports levels for the meter, and while a take records, sends the samples from an exact
 * frame on. The last two seconds are kept in a ring, so a take can start at a frame that has
 * already passed by the time the message arrives.
 */

declare const currentFrame: number
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

type Command =
  | { type: 'begin'; frame: number; end: number | null }
  | { type: 'end'; frame: number }
  | { type: 'cancel' }
  | { type: 'close' }

const RING_SECONDS = 2
const CHUNK_SECONDS = 0.1
/** About 21 ms at 48 kHz, so the meter moves smoothly. */
const LEVEL_FRAMES = 1024

class VoiceoverProcessor extends AudioWorkletProcessor {
  private ring = new Float32Array(Math.ceil(sampleRate * RING_SECONDS))
  private chunk = new Float32Array(Math.round(sampleRate * CHUNK_SECONDS))
  private filled = 0
  /** The next frame to send while a take records, otherwise null. */
  private next: number | null = null
  private end = Infinity
  private peak = 0
  private squares = 0
  private counted = 0
  private open = true

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<Command>) => this.command(event.data)
  }

  private command(command: Command): void {
    if (command.type === 'begin') {
      this.next = command.frame
      this.end = command.end ?? Infinity
      this.filled = 0
    } else if (command.type === 'end') {
      if (this.next !== null) this.end = Math.max(this.next, command.frame)
    } else if (command.type === 'cancel') {
      this.next = null
      this.filled = 0
    } else this.open = false
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0] ?? []
    const frames = channels[0]?.length ?? 128
    const size = this.ring.length
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (const channel of channels) sum += channel[i]
      const value = channels.length > 0 ? sum / channels.length : 0
      this.ring[(currentFrame + i) % size] = value
      const magnitude = Math.abs(value)
      if (magnitude > this.peak) this.peak = magnitude
      this.squares += value * value
    }
    this.counted += frames
    if (this.counted >= LEVEL_FRAMES) {
      this.port.postMessage({ type: 'level', peak: this.peak, rms: Math.sqrt(this.squares / this.counted) })
      this.peak = 0
      this.squares = 0
      this.counted = 0
    }
    if (this.next !== null) this.send(currentFrame + frames)
    return this.open
  }

  /** Sends every frame of the take up to `available` (exclusive), in chunks. */
  private send(available: number): void {
    const size = this.ring.length
    const oldest = available - size
    const stop = Math.min(available, this.end)
    let next = this.next!
    while (next < stop) {
      // Frames from before the ring (or before the context started) are silence.
      this.chunk[this.filled++] = next < oldest || next < 0 ? 0 : this.ring[next % size]
      next++
      if (this.filled === this.chunk.length) this.flush()
    }
    this.next = next
    if (next >= this.end) {
      this.flush()
      this.next = null
      this.port.postMessage({ type: 'ended' })
    }
  }

  private flush(): void {
    if (this.filled === 0) return
    const samples = this.chunk.slice(0, this.filled)
    this.port.postMessage({ type: 'audio', samples }, [samples.buffer])
    this.filled = 0
  }
}

registerProcessor('kificut-voiceover', VoiceoverProcessor)

export {}
