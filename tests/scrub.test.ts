/** Behaviour where the port deliberately differs from Python, plus the building blocks. */
import { describe, expect, it } from 'vitest'
import { createFFT, RealFFT } from '../src/scrub/fft'
import { pyRound } from '../src/scrub/filters'
import { secureNoise } from '../src/scrub/noise'
import { scrub, scrubChannel } from '../src/scrub/scrub'

const noise = (n: number, level = 0.1) => {
  const a = new Float64Array(n)
  secureNoise(a)
  return a.map((v) => v * level)
}

describe('FFT', () => {
  it.each([1, 2, 12, 37, 149, 1000, 5513])('matches a direct DFT at size %i', (n) => {
    const re = noise(n), im = noise(n)
    const a = re.slice(), b = im.slice()
    createFFT(n).forward(a, b)
    for (const k of new Set([0, 1 % n, (n / 2) | 0, n - 1])) {
      let sr = 0, si = 0
      for (let j = 0; j < n; j++) {
        const p = (-2 * Math.PI * ((j * k) % n)) / n
        sr += re[j] * Math.cos(p) - im[j] * Math.sin(p)
        si += re[j] * Math.sin(p) + im[j] * Math.cos(p)
      }
      expect(Math.hypot(a[k] - sr, b[k] - si)).toBeLessThan(1e-9)
    }
  })
  it.each([12000, 11026, 2000, 5512])('real transform round-trips at size %i', (n) => {
    const x = noise(n)
    const f = new RealFFT(n)
    const re = new Float64Array(n / 2 + 1), im = new Float64Array(n / 2 + 1), y = new Float64Array(n)
    f.forward(x, re, im, n / 2 + 1)
    f.inverse(re, im, y)
    expect(x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0)).toBeLessThan(1e-12)
  })
})

it('rounds like Python', () => {
  expect([0.5, 1.5, 2.5, 2756.5, 5512.5, 2.4, 2.6].map(pyRound)).toEqual([0, 2, 2, 2756, 5512, 2, 3])
})

it('noise is standard normal and never repeats', () => {
  const a = noise(200000, 1), b = noise(200000, 1)
  const mean = a.reduce((s, v) => s + v, 0) / a.length
  const sd = Math.sqrt(a.reduce((s, v) => s + (v - mean) ** 2, 0) / a.length)
  expect(Math.abs(mean)).toBeLessThan(0.02)
  expect(Math.abs(sd - 1)).toBeLessThan(0.02)
  expect(Array.from(a.slice(0, 8))).not.toEqual(Array.from(b.slice(0, 8)))
})

describe('deliberate differences from the original', () => {
  it('survives sound followed by digital silence (the original returns NaN)', () => {
    const x = noise(48000 * 20)
    x.fill(0, 48000 * 5, 48000 * 15)
    const { audio } = scrubChannel(x, 48000)
    expect(audio.every(Number.isFinite)).toBe(true)
    let quiet = 0
    for (let i = 48000 * 7; i < 48000 * 13; i++) quiet = Math.max(quiet, Math.abs(audio[i]))
    expect(quiet).toBeLessThan(1e-3)
  })
  it.each([0, 1, 100, 5000, 11999])('handles a clip of %i samples', (n) => {
    const { audio } = scrubChannel(noise(n), 48000)
    expect(audio.length).toBe(n)
    expect(audio.every(Number.isFinite)).toBe(true)
  })
  it('gives each run different noise', () => {
    const x = noise(48000 * 3)
    const a = scrubChannel(x, 48000).audio, b = scrubChannel(x, 48000).audio
    expect(a.some((v, i) => Math.abs(v - b[i]) > 1e-3)).toBe(true)
  })
})

it('scrubs every channel and prevents clipping', () => {
  const l = noise(48000 * 3, 0.5), r = noise(48000 * 3, 0.01)
  const out = scrub([l, r], 48000).channels
  for (const [i, c] of [l, r].entries()) expect(out[i].some((v, j) => Math.abs(v - c[j]) > 1e-4)).toBe(true)
  expect(out[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(1 + 1e-12)
})
