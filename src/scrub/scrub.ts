/**
 * TypeScript port of flyover_scrub/scrub.py
 * https://github.com/lizTheDeveloper/flyover-scrub @ ebeda9f
 * Copyright (c) 2026 lizTheDeveloper, MIT License (see THIRD_PARTY_LICENSES.txt).
 *
 * The maths matches the original step for step; tests/parity.test.ts checks every
 * stage against Python. The differences are:
 *
 *  1. Only the bins the algorithm can touch or look at are computed (about 8% of
 *     them at 48 kHz). The change to those bins is inverted and added to the input.
 *     STFT and inverse are linear, so this gives the same output as rebuilding
 *     everything, and sound outside the band is kept sample for sample.
 *  2. The local background power is clamped at zero. In the original, rounding
 *     error can make it slightly negative when sound is followed by digital
 *     silence, and the whole output turns into NaN.
 *  3. Clips shorter than one window are zero-padded; the original raises an error.
 *  4. Noise comes from a secure generator. Tests inject NumPy's noise instead.
 */

import { dilate, label, medianAcrossBins, pyRound, uniformAcrossBins, uniformAcrossTime, uniformReflect } from './filters'
import { RealFFT } from './fft'
import { secureNoise, type NoiseSource } from './noise'

export interface ScrubConfig {
  band: [number, number]
  windowS: number
  hopFrac: number
  floorFreqHz: number
  floorTimeS: number
  foregroundDb: number
  ridgeDb: number
  ridgeMinS: number
  ridgeMaxSlopeHzS: number
  ridgePadHz: number
  keepStationaryTones: boolean
  stationaryMaxDriftHz: number
}

export const DEFAULT_CONFIG: ScrubConfig = {
  band: [20, 2000],
  windowS: 0.25,
  hopFrac: 0.25,
  floorFreqHz: 120,
  floorTimeS: 3,
  foregroundDb: 12,
  ridgeDb: 4,
  ridgeMinS: 1.5,
  ridgeMaxSlopeHzS: 40,
  ridgePadHz: 8,
  keepStationaryTones: false,
  stationaryMaxDriftHz: 1.5,
}

export interface ScrubReport {
  replacedFraction: number
  ridgeFraction: number
  ridgesFound: number
}

/** Intermediate results, exposed so tests can compare each stage with Python. */
export interface ScrubTrace {
  bins: number
  frames: number
  inBand: [number, number]
  floor: Float64Array
  ridgeMask: Uint8Array
  replaced: Uint8Array
}

export interface ScrubOptions {
  config?: Partial<ScrubConfig>
  noise?: NoiseSource
  onProgress?: (fraction: number) => void
  onTrace?: (trace: ScrubTrace) => void
}

function findRidges(ratioDb: Float64Array, bins: number, frames: number, df: number, dt: number, cfg: ScrubConfig) {
  const peak = new Uint8Array(bins * frames)
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      const i = k * frames + t
      const v = ratioDb[i]
      if (v > cfg.ridgeDb && (k === 0 || v >= ratioDb[i - frames]) && (k === bins - 1 || v >= ratioDb[i + frames])) peak[i] = 1
    }
  }
  // Bridge one-frame dropouts (binary closing along time)
  const bridged = peak.slice()
  for (let k = 0; k < bins; k++) {
    const o = k * frames
    for (let t = 1; t < frames - 1; t++) {
      if (peak[o + t]) continue
      const left = peak[o + t - 1] || (t > 1 && peak[o + t - 2])
      const right = peak[o + t + 1] || (t + 2 < frames && peak[o + t + 2])
      const centre = peak[o + t - 1] || peak[o + t + 1]
      if (left && right && centre) bridged[o + t] = 1
    }
  }
  const c = label(bridged, bins, frames)
  const minFrames = Math.ceil(cfg.ridgeMinS / dt)
  const keep = new Uint8Array(c.count + 1)
  let found = 0
  for (let i = 1; i <= c.count; i++) {
    const tExtent = c.lastFrame[i] - c.firstFrame[i] + 1
    if (tExtent < minFrames) continue
    const fExtent = c.lastBin[i] - c.firstBin[i] + 1
    if (fExtent * df > cfg.ridgeMaxSlopeHzS * tExtent * dt + 6 * df) continue
    if (cfg.keepStationaryTones && fExtent * df <= cfg.stationaryMaxDriftHz + 2 * df) continue
    keep[i] = 1
    found++
  }
  for (let i = 0; i < peak.length; i++) peak[i] = keep[c.labels[i]]
  const pad = Math.max(1, pyRound(cfg.ridgePadHz / df))
  return { mask: dilate(peak, bins, frames, pad), found }
}

/** Scrubs one channel. Returns a new array of the same length. */
export function scrubChannel(x: Float32Array | Float64Array, sr: number, opts: ScrubOptions = {}): { audio: Float64Array; report: ScrubReport } {
  const cfg = { ...DEFAULT_CONFIG, ...opts.config }
  const progress = opts.onProgress ?? (() => {})

  let nper = pyRound(cfg.windowS * sr)
  nper += nper % 2
  const hop = Math.max(1, pyRound(nper * cfg.hopFrac))
  const half = nper / 2
  const dt = hop / sr
  const df = 1 / (nper * (1 / sr))

  // scipy.signal.stft: half a window of zeros either side, padded to whole hops
  const inner = Math.max(x.length, nper)
  let total = inner + 2 * half
  total += (hop - ((total - nper) % hop)) % hop
  const frames = (total - nper) / hop + 1

  const nyquistBins = half + 1
  const nf = Math.max(3, pyRound(cfg.floorFreqHz / df) | 1)
  const nt = Math.max(1, pyRound(cfg.floorTimeS / dt) | 1)
  let lo = 0
  while (lo < nyquistBins && lo * df < cfg.band[0]) lo++
  let hi = lo
  while (hi < nyquistBins && hi * df <= cfg.band[1]) hi++
  // Bins above `hi` are only needed as neighbours in the floor's median.
  const bins = Math.min(nyquistBins, hi + (nf >> 1))
  const cells = bins * frames

  const win = new Float64Array(nper)
  let winSum = 0
  for (let i = 0; i < nper; i++) winSum += win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nper)

  const fft = new RealFFT(nper)
  const seg = new Float64Array(nper)
  const fr = new Float64Array(nyquistBins)
  const fi = new Float64Array(nyquistBins)
  const zr = new Float64Array(cells)
  const zi = new Float64Array(cells)
  for (let t = 0; t < frames; t++) {
    const start = t * hop - half
    for (let i = 0; i < nper; i++) {
      const p = start + i
      seg[i] = p >= 0 && p < x.length ? x[p] * win[i] : 0
    }
    fft.forward(seg, fr, fi, bins)
    for (let k = 0; k < bins; k++) {
      zr[k * frames + t] = fr[k] / winSum
      zi[k * frames + t] = fi[k] / winSum
    }
    if (t % 64 === 0) progress((0.4 * t) / frames)
  }

  // Local noise floor: median across frequency, smoothed over time, in the log domain
  const power = new Float64Array(cells)
  const logMag = new Float64Array(cells)
  for (let i = 0; i < cells; i++) {
    power[i] = zr[i] * zr[i] + zi[i] * zi[i]
    logMag[i] = Math.log(Math.sqrt(power[i]) + 1e-12)
  }
  progress(0.45)
  const floor = medianAcrossBins(logMag, bins, frames, nf, hi)
  progress(0.55)
  uniformAcrossTime(floor, hi, frames, nt)
  for (let i = 0; i < floor.length; i++) floor[i] = Math.exp(floor[i])

  const ratioDb = logMag // reuse the buffer
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      const i = k * frames + t
      ratioDb[i] = k >= lo && k < hi ? 20 * Math.log10((Math.sqrt(power[i]) + 1e-12) / (floor[i] + 1e-12)) : -99
    }
  }
  const { mask: ridgeMask, found } = findRidges(ratioDb, bins, frames, df, dt, cfg)
  progress(0.6)

  // 0 = untouched, 1 = background, 2 = ridge
  const kind = new Uint8Array(cells)
  let replacedCount = 0
  let ridgeCount = 0
  for (let i = lo * frames; i < hi * frames; i++) {
    if (ridgeMask[i]) (kind[i] = 2, ridgeCount++)
    else if (ratioDb[i] < cfg.foregroundDb) kind[i] = 1
    if (kind[i]) replacedCount++
  }

  const num = new Float64Array(cells)
  const den = ratioDb // reuse again
  for (let i = 0; i < cells; i++) {
    const bg = kind[i] === 1 ? 1 : 0
    num[i] = bg ? power[i] : 0
    den[i] = bg
  }
  uniformAcrossBins(num, bins, frames, nf)
  uniformAcrossTime(num, bins, frames, nt)
  uniformAcrossBins(den, bins, frames, nf)
  uniformAcrossTime(den, bins, frames, nt)
  progress(0.65)

  const nr = new Float64Array(cells)
  const ni = new Float64Array(cells)
  const noise = opts.noise ?? secureNoise
  noise(nr)
  noise(ni)
  const pIn = new Float64Array(bins)
  const pOut = new Float64Array(bins)
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      const i = k * frames + t
      if (!kind[i]) continue
      let sigma: number
      if (kind[i] === 2) sigma = floor[i] / Math.sqrt(Math.log(2))
      else sigma = Math.sqrt(den[i] > 1e-3 ? Math.max(0, num[i]) / den[i] : (floor[i] * floor[i]) / Math.log(2))
      nr[i] *= sigma / Math.SQRT2
      ni[i] *= sigma / Math.SQRT2
      if (kind[i] === 1) {
        pIn[k] += power[i]
        pOut[k] += nr[i] * nr[i] + ni[i] * ni[i]
      }
    }
  }

  // Level corrections: one number per frequency for the whole file, nothing that varies in time
  const sIn = uniformReflect(pIn, nf)
  const sOut = uniformReflect(pOut, nf)
  for (let k = lo; k < hi; k++) {
    const gain = Math.sqrt(Math.max(sIn[k], 0) / Math.max(sOut[k], 1e-20))
    let pOrig = 0
    let pNew = 0
    const a = k * frames
    for (let i = a; i < a + frames; i++) {
      if (!kind[i]) continue
      if (kind[i] === 1) {
        nr[i] *= gain
        ni[i] *= gain
      }
      pOrig += power[i]
      pNew += nr[i] * nr[i] + ni[i] * ni[i]
    }
    const cap = Math.min(1, Math.sqrt(pOrig / Math.max(pNew, 1e-30)))
    for (let i = a; i < a + frames; i++) {
      if (!kind[i]) continue
      zr[i] = nr[i] * cap - zr[i] // from here on zr/zi hold the change, not the spectrum
      zi[i] = ni[i] * cap - zi[i]
    }
  }
  progress(0.7)

  // Overlap-add the change, normalised by the summed squared window as scipy's istft does
  const audio = Float64Array.from(x)
  const delta = new Float64Array(total)
  const norm = new Float64Array(total)
  for (let t = 0; t < frames; t++) {
    fr.fill(0)
    fi.fill(0)
    for (let k = lo; k < hi; k++) {
      const i = k * frames + t
      if (!kind[i]) continue
      fr[k] = zr[i] * winSum
      fi[k] = zi[i] * winSum
    }
    fft.inverse(fr, fi, seg)
    const o = t * hop
    for (let i = 0; i < nper; i++) {
      delta[o + i] += seg[i] * win[i]
      norm[o + i] += win[i] * win[i]
    }
    if (t % 64 === 0) progress(0.7 + (0.3 * t) / frames)
  }
  for (let i = 0; i < audio.length; i++) {
    const n = norm[i + half]
    audio[i] += delta[i + half] / (n > 1e-10 ? n : 1)
  }
  progress(1)

  opts.onTrace?.({ bins, frames, inBand: [lo, hi], floor, ridgeMask, replaced: kind.map((v) => (v ? 1 : 0)) })
  const inBandCells = Math.max(1, (hi - lo) * frames)
  return {
    audio,
    report: { replacedFraction: replacedCount / inBandCells, ridgeFraction: ridgeCount / inBandCells, ridgesFound: found },
  }
}

/** Scrubs every channel independently, then lowers the level if the result would clip. */
export function scrub(channels: (Float32Array | Float64Array)[], sr: number, opts: ScrubOptions = {}): { channels: Float64Array[]; reports: ScrubReport[] } {
  const reports: ScrubReport[] = []
  const out = channels.map((c, i) => {
    const r = scrubChannel(c, sr, { ...opts, onProgress: (p) => opts.onProgress?.((i + p) / channels.length) })
    reports.push(r.report)
    return r.audio
  })
  let peak = 0
  for (const c of out) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]))
  if (peak > 1) for (const c of out) for (let i = 0; i < c.length; i++) c[i] /= peak
  return { channels: out, reports }
}
