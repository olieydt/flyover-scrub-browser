/** Proof that the TypeScript port does what the Python does, stage by stage. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scrubChannel, type ScrubConfig, type ScrubTrace } from '../src/scrub/scrub'

const DIR = join(__dirname, 'fixtures')
if (!existsSync(join(DIR, 'index.json'))) throw new Error('No fixtures. Run: npm run fixtures')
const index = JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8')) as { cases: string[] }

const f64 = (p: string) => {
  const b = readFileSync(p)
  return new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}

export function load(name: string) {
  const d = join(DIR, name)
  const meta = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8'))
  return {
    meta,
    x: f64(join(d, 'x.f64')), y: f64(join(d, 'y.f64')), nre: f64(join(d, 'nre.f64')), nim: f64(join(d, 'nim.f64')),
    floor: f64(join(d, 'floor.f64')), ridge: readFileSync(join(d, 'ridge.u8')), replaced: readFileSync(join(d, 'replaced.u8')),
  }
}

function run(fx: ReturnType<typeof load>, extra: Partial<ScrubConfig> = {}) {
  const c = fx.meta.config
  const config: Partial<ScrubConfig> = { ...extra }
  if (c.keep_stationary_tones) config.keepStationaryTones = true
  if (c.band) config.band = c.band
  let trace!: ScrubTrace
  let call = 0
  const r = scrubChannel(fx.x, fx.meta.sr, {
    config,
    noise: (out) => void out.set((call++ === 0 ? fx.nre : fx.nim).subarray(0, out.length)),
    onTrace: (t) => (trace = t),
  })
  return { ...r, trace }
}

const maxDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]))
  return m
}

const table: string[] = []

describe.each(index.cases)('%s', (name) => {
  const fx = load(name)
  const r = run(fx)
  const { lo, hi, frames } = fx.meta

  it('uses the same time-frequency grid', () => {
    expect(r.trace.frames).toBe(frames)
    expect(r.trace.inBand).toEqual([lo, hi])
    expect(r.trace.bins).toBeLessThanOrEqual(fx.meta.K)
  })
  it('estimates the same noise floor', () => {
    let rel = 0
    for (let i = lo * frames; i < hi * frames; i++) rel = Math.max(rel, Math.abs(r.trace.floor[i] - fx.floor[i]) / fx.floor[i])
    expect(rel).toBeLessThan(1e-9)
  })
  it('finds exactly the same ridges and replaces exactly the same bins', () => {
    let ridge = 0
    let replaced = 0
    for (let i = lo * frames; i < hi * frames; i++) {
      if (r.trace.ridgeMask[i] !== fx.ridge[i]) ridge++
      if (r.trace.replaced[i] !== fx.replaced[i]) replaced++
    }
    expect({ ridge, replaced }).toEqual({ ridge: 0, replaced: 0 })
    expect(r.report.ridgesFound).toBe(fx.meta.ridges)
    expect(r.report.replacedFraction).toBeCloseTo(fx.meta.replacedFraction, 12)
    expect(r.report.ridgeFraction).toBeCloseTo(fx.meta.ridgeFraction, 12)
  })
  it('outputs the same audio', () => {
    const d = maxDiff(r.audio, fx.y)
    const changed = maxDiff(fx.x, fx.y)
    table.push(`${name.padEnd(24)} ${String(fx.meta.sr).padStart(6)} Hz   max |TS - Python| = ${d.toExponential(1)}   (scrub itself changed up to ${changed.toExponential(1)})`)
    if (name === index.cases.at(-1)) console.log('\n' + table.join('\n'))
    expect(d).toBeLessThan(1e-9)
  })
})

describe('the comparison itself can fail', () => {
  const fx = load('flyover-48000')
  it.each([
    ['foreground threshold 12 -> 11.9 dB', { foregroundDb: 11.9 }],
    ['ridge length 1.5 -> 1.4 s', { ridgeMinS: 1.4 }],
    ['ridge threshold 4 -> 4.2 dB', { ridgeDb: 4.2 }],
    ['floor smoothing 3 -> 2.9 s', { floorTimeS: 2.85 }],
    ['band top 2000 -> 1990 Hz', { band: [20, 1990] as [number, number] }],
  ])('%s is detected', (_n, extra) => {
    expect(maxDiff(run(fx, extra).audio, fx.y)).toBeGreaterThan(1e-5)
  })
})
