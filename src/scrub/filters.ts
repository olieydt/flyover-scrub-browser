/**
 * The handful of scipy.ndimage filters the scrubber uses, on matrices stored
 * frequency-major: value(bin, frame) = a[bin * frames + frame].
 */

/** Python's round(): ties go to the even neighbour. */
export function pyRound(x: number): number {
  const f = Math.floor(x)
  const d = x - f
  if (d < 0.5) return f
  if (d > 0.5) return f + 1
  return f % 2 === 0 ? f : f + 1
}

const clamp = (i: number, n: number) => (i < 0 ? 0 : i >= n ? n - 1 : i)

/** median_filter(size=(nf, 1), mode="nearest"), nf odd, writing only the first `outBins` rows. */
export function medianAcrossBins(a: Float64Array, bins: number, frames: number, nf: number, outBins: number): Float64Array {
  const out = new Float64Array(outBins * frames)
  const half = nf >> 1
  const win = new Float64Array(nf) // kept sorted; updated as the window slides
  for (let t = 0; t < frames; t++) {
    for (let j = 0; j < nf; j++) win[j] = a[clamp(j - half, bins) * frames + t]
    win.sort()
    out[t] = win[half]
    for (let k = 1; k < outBins; k++) {
      const gone = a[clamp(k - 1 - half, bins) * frames + t]
      const add = a[clamp(k + half, bins) * frames + t]
      let i = 0
      while (win[i] !== gone) i++
      while (i + 1 < nf && win[i + 1] < add) (win[i] = win[i + 1], i++)
      while (i > 0 && win[i - 1] > add) (win[i] = win[i - 1], i--)
      win[i] = add
      out[k * frames + t] = win[half]
    }
  }
  return out
}

/** uniform_filter1d along time, mode="nearest", in place. Same running sum as scipy. */
export function uniformAcrossTime(a: Float64Array, bins: number, frames: number, size: number): void {
  const half = size >> 1
  const line = new Float64Array(frames + size)
  for (let k = 0; k < bins; k++) {
    const o = k * frames
    for (let i = 0; i < frames + size - 1; i++) line[i] = a[o + clamp(i - half, frames)]
    let s = 0
    for (let i = 0; i < size; i++) s += line[i]
    s /= size
    a[o] = s
    for (let t = 1; t < frames; t++) {
      s += (line[t + size - 1] - line[t - 1]) / size
      a[o + t] = s
    }
  }
}

/** uniform_filter1d along frequency, mode="nearest", in place. */
export function uniformAcrossBins(a: Float64Array, bins: number, frames: number, size: number): void {
  const half = size >> 1
  const line = new Float64Array(bins + size)
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < bins + size - 1; i++) line[i] = a[clamp(i - half, bins) * frames + t]
    let s = 0
    for (let i = 0; i < size; i++) s += line[i]
    s /= size
    a[t] = s
    for (let k = 1; k < bins; k++) {
      s += (line[k + size - 1] - line[k - 1]) / size
      a[k * frames + t] = s
    }
  }
}

/** uniform_filter1d of a vector, mode="reflect" (edge value repeated: d c b a | a b c d). */
export function uniformReflect(a: Float64Array, size: number): Float64Array {
  const n = a.length
  const half = size >> 1
  const at = (i: number) => {
    const p = 2 * n
    i = ((i % p) + p) % p
    return a[i < n ? i : p - 1 - i]
  }
  const out = new Float64Array(n)
  let s = 0
  for (let i = 0; i < size; i++) s += at(i - half)
  s /= size
  out[0] = s
  for (let i = 1; i < n; i++) {
    s += (at(i + size - 1 - half) - at(i - 1 - half)) / size
    out[i] = s
  }
  return out
}

/** binary_dilation with a (2*pad+1, 3) block of ones. */
export function dilate(mask: Uint8Array, bins: number, frames: number, pad: number): Uint8Array {
  const wide = new Uint8Array(mask.length)
  for (let k = 0; k < bins; k++) {
    const o = k * frames
    for (let t = 0; t < frames; t++) {
      if (!mask[o + t]) continue
      wide[o + t] = 1
      if (t > 0) wide[o + t - 1] = 1
      if (t + 1 < frames) wide[o + t + 1] = 1
    }
  }
  const out = new Uint8Array(mask.length)
  for (let k = 0; k < bins; k++) {
    const lo = Math.max(0, k - pad), hi = Math.min(bins - 1, k + pad)
    for (let j = lo; j <= hi; j++)
      for (let t = 0; t < frames; t++) out[k * frames + t] |= wide[j * frames + t]
  }
  return out
}

export interface Components {
  /** 0 = background, otherwise 1..count */
  labels: Int32Array
  count: number
  firstBin: Int32Array
  lastBin: Int32Array
  firstFrame: Int32Array
  lastFrame: Int32Array
}

/** Connected components with 8-connectivity. */
export function label(mask: Uint8Array, bins: number, frames: number): Components {
  const labels = new Int32Array(mask.length)
  const parent: number[] = [0]
  const find = (x: number) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]]
    return x
  }
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      const i = k * frames + t
      if (!mask[i]) continue
      let l = 0
      const join = (n: number) => {
        if (!n) return
        if (!l) l = find(n)
        else {
          const r = find(n)
          if (r !== l) {
            if (r < l) (parent[l] = r, (l = r))
            else parent[r] = l
          }
        }
      }
      if (t > 0) join(labels[i - 1])
      if (k > 0) {
        if (t > 0) join(labels[i - frames - 1])
        join(labels[i - frames])
        if (t + 1 < frames) join(labels[i - frames + 1])
      }
      if (!l) {
        l = parent.length
        parent.push(l)
      }
      labels[i] = l
    }
  }
  const ids = new Int32Array(parent.length)
  let count = 0
  for (let i = 1; i < parent.length; i++) if (find(i) === i) ids[i] = ++count
  const firstBin = new Int32Array(count + 1).fill(bins)
  const lastBin = new Int32Array(count + 1).fill(-1)
  const firstFrame = new Int32Array(count + 1).fill(frames)
  const lastFrame = new Int32Array(count + 1).fill(-1)
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      const i = k * frames + t
      if (!labels[i]) continue
      const l = (labels[i] = ids[find(labels[i])])
      if (k < firstBin[l]) firstBin[l] = k
      if (k > lastBin[l]) lastBin[l] = k
      if (t < firstFrame[l]) firstFrame[l] = t
      if (t > lastFrame[l]) lastFrame[l] = t
    }
  }
  return { labels, count, firstBin, lastBin, firstFrame, lastFrame }
}
