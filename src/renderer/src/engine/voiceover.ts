import { captureFrame, type VoiceoverSettings } from '@shared/voiceover'
import workletUrl from './voiceover-worklet.ts?worker&url'

/*
 * The microphone for voiceovers: a getUserMedia stream feeding an AudioWorklet (voiceover-worklet.ts)
 * in an AudioContext at the project's sample rate. MediaRecorder is not used because a take has to
 * start on an exact sample to line up with the timeline, and it should be lossless.
 */

export type MicMessage =
  { type: 'level'; peak: number; rms: number } | { type: 'audio'; samples: Float32Array } | { type: 'ended' }

export type MicSettings = Pick<
  VoiceoverSettings,
  'deviceId' | 'noiseSuppression' | 'echoCancellation' | 'autoGainControl'
>

export function microphoneKey(settings: MicSettings, sampleRate: number): string {
  return JSON.stringify([
    settings.deviceId,
    settings.noiseSuppression,
    settings.echoCancellation,
    settings.autoGainControl,
    sampleRate
  ])
}

export class Microphone {
  onMessage: ((message: MicMessage) => void) | null = null
  /** The device went away, for example a USB microphone was unplugged. */
  onLost: (() => void) | null = null

  private constructor(
    readonly key: string,
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly node: AudioWorkletNode,
    private readonly inputLatency: number
  ) {
    node.port.onmessage = (event: MessageEvent<MicMessage>) => this.onMessage?.(event.data)
    const track = stream.getAudioTracks()[0]
    track?.addEventListener('ended', () => this.onLost?.())
  }

  static async open(settings: MicSettings, sampleRate: number): Promise<Microphone> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: settings.deviceId ? { exact: settings.deviceId } : undefined,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: sampleRate },
        noiseSuppression: settings.noiseSuppression,
        echoCancellation: settings.echoCancellation,
        autoGainControl: settings.autoGainControl
      }
    })
    let context: AudioContext | null = null
    try {
      context = new AudioContext({ sampleRate, latencyHint: 'interactive' })
      await context.audioWorklet.addModule(workletUrl)
      const node = new AudioWorkletNode(context, 'kificut-voiceover', {
        numberOfInputs: 1,
        numberOfOutputs: 0
      })
      context.createMediaStreamSource(stream).connect(node)
      if (context.state !== 'running') await context.resume()
      const track = stream.getAudioTracks()[0]
      // Chromium reports the capture latency; 10 ms is typical where it does not.
      const latency = (track?.getSettings() as { latency?: number } | undefined)?.latency
      return new Microphone(
        microphoneKey(settings, sampleRate),
        stream,
        context,
        node,
        typeof latency === 'number' && latency >= 0 && latency < 1 ? latency : 0.01
      )
    } catch (error) {
      stream.getTracks().forEach((t) => t.stop())
      void context?.close()
      throw error
    }
  }

  get sampleRate(): number {
    return this.context.sampleRate
  }

  get live(): boolean {
    return this.stream.getAudioTracks()[0]?.readyState === 'live'
  }

  get label(): string {
    return this.stream.getAudioTracks()[0]?.label ?? ''
  }

  /** The frame holding the sound made at performance time `at` (ms), `delay` seconds later. */
  frameAt(at: number, delay: number): number {
    const context = this.context
    const contextLatency = context.baseLatency + (context.outputLatency || 0)
    const output = context.getOutputTimestamp()
    // Before the first output, the clock is only known from currentTime (which runs ahead).
    const stamp =
      output.performanceTime && output.contextTime !== undefined
        ? { contextTime: output.contextTime, performanceTime: output.performanceTime }
        : { contextTime: context.currentTime - contextLatency, performanceTime: performance.now() }
    return captureFrame(
      { stamp, sampleRate: context.sampleRate, contextLatency, inputLatency: this.inputLatency },
      at,
      delay
    )
  }

  /** Sends the take from `frame` on, up to `end` (exclusive) when given. */
  begin(frame: number, end: number | null): void {
    this.node.port.postMessage({ type: 'begin', frame, end })
  }

  /** Ends the take at `frame`; the worklet answers with 'ended' after the last samples. */
  end(frame: number): void {
    this.node.port.postMessage({ type: 'end', frame })
  }

  cancel(): void {
    this.node.port.postMessage({ type: 'cancel' })
  }

  close(): void {
    this.onMessage = null
    this.onLost = null
    this.node.port.postMessage({ type: 'close' })
    this.node.disconnect()
    this.stream.getTracks().forEach((t) => t.stop())
    void this.context.close()
  }
}
