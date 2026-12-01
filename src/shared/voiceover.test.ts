import { describe, expect, it } from 'vitest'
import {
  captureFrame,
  encodePcm24,
  leadInPlan,
  readWavHeader,
  toDecibels,
  VOICEOVER_FILE,
  voiceoverFileName,
  wavDataBytes,
  wavHeader
} from './voiceover'

const mono24 = { sampleRate: 48000, channels: 1, bits: 24 }

describe('wavHeader', () => {
  it('describes 24-bit mono PCM and reads back', () => {
    const header = wavHeader(mono24, 300)
    const view = new DataView(header.buffer)
    expect(header.length).toBe(44)
    expect(String.fromCharCode(...header.subarray(0, 4))).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(336)
    expect(view.getUint32(28, true)).toBe(144000)
    expect(view.getUint16(32, true)).toBe(3)
    expect(view.getUint32(40, true)).toBe(300)
    expect(readWavHeader(header)).toEqual(mono24)
  })

  it('rejects other files', () => {
    expect(readWavHeader(new Uint8Array(44))).toBeNull()
    expect(readWavHeader(wavHeader(mono24, 0).subarray(0, 20))).toBeNull()
  })
})

describe('wavDataBytes', () => {
  it('drops a partly written last sample', () => {
    expect(wavDataBytes(44 + 3 * 100 + 2, mono24)).toBe(300)
    expect(wavDataBytes(44 + 4 * 10 + 3, { sampleRate: 48000, channels: 2, bits: 16 })).toBe(40)
    expect(wavDataBytes(20, mono24)).toBe(0)
  })
})

describe('encodePcm24', () => {
  it('writes little endian samples and clamps', () => {
    const bytes = encodePcm24(new Float32Array([0, 1, -1, 0.5, 2, -2]))
    const read = (i: number) => {
      const v = bytes[i * 3] | (bytes[i * 3 + 1] << 8) | (bytes[i * 3 + 2] << 16)
      return v & 0x800000 ? v - 0x1000000 : v
    }
    expect(bytes.length).toBe(18)
    expect([0, 1, 2, 3, 4, 5].map(read)).toEqual([0, 0x7fffff, -0x800000, 0x400000, 0x7fffff, -0x800000])
  })
})

describe('voiceoverFileName', () => {
  it('numbers names that are taken and matches its own names only', () => {
    expect(voiceoverFileName('2026-12-01 14.05.33')).toBe('2026-12-01 14.05.33 Voiceover.wav')
    expect(voiceoverFileName('2026-12-01 14.05.33', 2)).toBe('2026-12-01 14.05.33 Voiceover 2.wav')
    expect(VOICEOVER_FILE.test(voiceoverFileName('x', 3))).toBe(true)
    expect(VOICEOVER_FILE.test('Voiceover Heart - Hello.wav')).toBe(false)
  })
})

describe('leadInPlan', () => {
  it('plays the seconds before the start during the countdown', () => {
    expect(leadInPlan(10, 3, true)).toEqual({ from: 7, delay: 0 })
  })

  it('waits near the beginning of the timeline', () => {
    expect(leadInPlan(1, 3, true)).toEqual({ from: 0, delay: 2 })
    expect(leadInPlan(0, 3, true)).toEqual({ from: 0, delay: 3 })
  })

  it('starts at the start when the countdown ends without a lead-in', () => {
    expect(leadInPlan(10, 3, false)).toEqual({ from: 10, delay: 3 })
    expect(leadInPlan(10, 0, true)).toEqual({ from: 10, delay: 0 })
  })
})

describe('captureFrame', () => {
  const clock = {
    stamp: { contextTime: 2, performanceTime: 10_000 },
    sampleRate: 48000,
    contextLatency: 0.04,
    inputLatency: 0.01
  }

  it('maps performance time onto the context clock', () => {
    // 500 ms after the stamp the output plays context time 2.5; the worklet is 40 ms ahead and the
    // sound made then reaches it 10 ms later.
    expect(captureFrame(clock, 10_500, 0)).toBe(Math.round(2.55 * 48000))
  })

  it('takes what the narrator says once they see and hear the cue', () => {
    expect(captureFrame(clock, 10_500, 0.03) - captureFrame(clock, 10_500, 0)).toBe(1440)
  })
})

describe('toDecibels', () => {
  it('converts levels', () => {
    expect(toDecibels(1)).toBe(0)
    expect(toDecibels(0.5)).toBeCloseTo(-6.02, 2)
    expect(toDecibels(0)).toBe(-100)
  })
})
