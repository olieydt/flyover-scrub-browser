/** Double-precision FFTs of any size. Frames are 0.25 s, so sizes such as 11026 (44.1 kHz) are not powers of two. */

export interface ComplexFFT {
  readonly n: number
  /** In-place forward transform. */
  forward(re: Float64Array, im: Float64Array): void
}

function factorize(n: number): number[] | null {
  const out: number[] = []
  for (const p of [4, 2, 3, 5, 7]) while (n % p === 0) (out.push(p), (n /= p))
  return n === 1 ? out : null
}

/** Stockham autosort, for sizes whose prime factors are 2, 3, 5 and 7. */
class SmoothFFT implements ComplexFFT {
  private wr: Float64Array
  private wi: Float64Array
  private tr: Float64Array
  private ti: Float64Array

  constructor(readonly n: number, private factors: number[]) {
    this.wr = new Float64Array(n)
    this.wi = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      this.wr[i] = Math.cos((2 * Math.PI * i) / n)
      this.wi[i] = -Math.sin((2 * Math.PI * i) / n)
    }
    this.tr = new Float64Array(n)
    this.ti = new Float64Array(n)
  }

  forward(re: Float64Array, im: Float64Array): void {
    const { n, wr, wi } = this
    let xr = re, xi = im, yr = this.tr, yi = this.ti
    let stride = 1
    let len = n
    const ar = new Float64Array(7)
    const ai = new Float64Array(7)
    for (const r of this.factors) {
      const m = len / r
      const rot = n / r
      for (let p = 0; p < m; p++) {
        const tw = p * stride
        for (let q = 0; q < stride; q++) {
          if (r === 4) {
            const i0 = q + stride * p, i1 = i0 + stride * m, i2 = i1 + stride * m, i3 = i2 + stride * m
            const s0r = xr[i0] + xr[i2], s0i = xi[i0] + xi[i2]
            const d0r = xr[i0] - xr[i2], d0i = xi[i0] - xi[i2]
            const s1r = xr[i1] + xr[i3], s1i = xi[i1] + xi[i3]
            const d1r = xr[i1] - xr[i3], d1i = xi[i1] - xi[i3]
            const o = q + stride * 4 * p
            yr[o] = s0r + s1r
            yi[o] = s0i + s1i
            let vr = d0r + d1i, vi = d0i - d1r
            yr[o + stride] = vr * wr[tw] - vi * wi[tw]
            yi[o + stride] = vr * wi[tw] + vi * wr[tw]
            vr = s0r - s1r
            vi = s0i - s1i
            yr[o + 2 * stride] = vr * wr[2 * tw] - vi * wi[2 * tw]
            yi[o + 2 * stride] = vr * wi[2 * tw] + vi * wr[2 * tw]
            vr = d0r - d1i
            vi = d0i + d1r
            yr[o + 3 * stride] = vr * wr[3 * tw] - vi * wi[3 * tw]
            yi[o + 3 * stride] = vr * wi[3 * tw] + vi * wr[3 * tw]
            continue
          }
          for (let j = 0; j < r; j++) {
            const i = q + stride * (p + m * j)
            ar[j] = xr[i]
            ai[j] = xi[i]
          }
          for (let k = 0; k < r; k++) {
            let sr = ar[0], si = ai[0]
            for (let j = 1; j < r; j++) {
              const w = ((j * k) % r) * rot
              sr += ar[j] * wr[w] - ai[j] * wi[w]
              si += ar[j] * wi[w] + ai[j] * wr[w]
            }
            const w = k * tw
            const o = q + stride * (r * p + k)
            yr[o] = sr * wr[w] - si * wi[w]
            yi[o] = sr * wi[w] + si * wr[w]
          }
        }
      }
      ;[xr, yr] = [yr, xr]
      ;[xi, yi] = [yi, xi]
      stride *= r
      len = m
    }
    if (xr !== re) {
      re.set(xr)
      im.set(xi)
    }
  }
}

/** Bluestein's algorithm, for sizes with large prime factors. */
class BluesteinFFT implements ComplexFFT {
  private inner: ComplexFFT
  private m: number
  private cr: Float64Array
  private ci: Float64Array
  private br: Float64Array
  private bi: Float64Array
  private ar: Float64Array
  private ai: Float64Array

  constructor(readonly n: number) {
    let m = 1
    while (m < 2 * n - 1) m *= 2
    this.m = m
    this.inner = createFFT(m)
    this.cr = new Float64Array(n)
    this.ci = new Float64Array(n)
    this.br = new Float64Array(m)
    this.bi = new Float64Array(m)
    this.ar = new Float64Array(m)
    this.ai = new Float64Array(m)
    let sq = 0 // k*k mod 2n, kept as an exact integer so the chirp stays accurate
    for (let k = 0; k < n; k++) {
      const a = (Math.PI * sq) / n
      this.cr[k] = Math.cos(a)
      this.ci[k] = -Math.sin(a)
      sq = (sq + 2 * k + 1) % (2 * n)
      this.br[k] = this.cr[k]
      this.bi[k] = -this.ci[k]
      if (k) {
        this.br[m - k] = this.br[k]
        this.bi[m - k] = this.bi[k]
      }
    }
    this.inner.forward(this.br, this.bi)
  }

  forward(re: Float64Array, im: Float64Array): void {
    const { n, m, cr, ci, br, bi, ar, ai } = this
    ar.fill(0)
    ai.fill(0)
    for (let k = 0; k < n; k++) {
      ar[k] = re[k] * cr[k] - im[k] * ci[k]
      ai[k] = re[k] * ci[k] + im[k] * cr[k]
    }
    this.inner.forward(ar, ai)
    for (let k = 0; k < m; k++) {
      const r = ar[k] * br[k] - ai[k] * bi[k]
      const i = ar[k] * bi[k] + ai[k] * br[k]
      // Swapped parts turn the next forward transform into an inverse one.
      ar[k] = i
      ai[k] = r
    }
    this.inner.forward(ar, ai)
    for (let k = 0; k < n; k++) {
      const r = ai[k] / m
      const i = ar[k] / m
      re[k] = r * cr[k] - i * ci[k]
      im[k] = r * ci[k] + i * cr[k]
    }
  }
}

export function createFFT(n: number): ComplexFFT {
  const factors = factorize(n)
  return factors ? new SmoothFFT(n, factors) : new BluesteinFFT(n)
}

/** Real transform of even size n, computed with one complex transform of size n/2. */
export class RealFFT {
  private fft: ComplexFFT
  private h: number
  private wr: Float64Array
  private wi: Float64Array
  private zr: Float64Array
  private zi: Float64Array

  constructor(readonly n: number) {
    if (n % 2) throw new Error('RealFFT needs an even size')
    const h = (this.h = n / 2)
    this.fft = createFFT(h)
    this.wr = new Float64Array(h + 1)
    this.wi = new Float64Array(h + 1)
    for (let k = 0; k <= h; k++) {
      this.wr[k] = Math.cos((2 * Math.PI * k) / n)
      this.wi[k] = -Math.sin((2 * Math.PI * k) / n)
    }
    this.zr = new Float64Array(h)
    this.zi = new Float64Array(h)
  }

  /** Writes bins 0..count-1 of the spectrum of `x` to outRe/outIm. */
  forward(x: Float64Array, outRe: Float64Array, outIm: Float64Array, count: number): void {
    const { h, zr, zi, wr, wi } = this
    for (let i = 0; i < h; i++) {
      zr[i] = x[2 * i]
      zi[i] = x[2 * i + 1]
    }
    this.fft.forward(zr, zi)
    for (let k = 0; k < count; k++) {
      const a = k === h ? 0 : k
      const b = k === 0 || k === h ? 0 : h - k
      const er = (zr[a] + zr[b]) / 2, ei = (zi[a] - zi[b]) / 2
      const or = (zi[a] + zi[b]) / 2, oi = (zr[b] - zr[a]) / 2
      outRe[k] = er + or * wr[k] - oi * wi[k]
      outIm[k] = ei + or * wi[k] + oi * wr[k]
    }
  }

  /** Inverse of a half spectrum (n/2+1 bins; overwrites nothing), scaled like numpy's irfft. */
  inverse(re: Float64Array, im: Float64Array, out: Float64Array): void {
    const { h, zr, zi, wr, wi } = this
    for (let k = 0; k < h; k++) {
      const b = h - k
      // numpy ignores the imaginary part of the first and last bin
      const ai = k === 0 ? 0 : im[k]
      const bi = b === h ? 0 : im[b]
      const er = (re[k] + re[b]) / 2, ei = (ai - bi) / 2
      const dr = (re[k] - re[b]) / 2, di = (ai + bi) / 2
      const or = dr * wr[k] + di * wi[k]
      const oi = di * wr[k] - dr * wi[k]
      // z = e + i*o, with parts swapped so the forward transform inverts it
      zi[k] = er - oi
      zr[k] = ei + or
    }
    this.fft.forward(zr, zi)
    for (let i = 0; i < h; i++) {
      out[2 * i] = zi[i] / h
      out[2 * i + 1] = zr[i] / h
    }
  }
}
