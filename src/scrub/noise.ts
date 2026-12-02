/** Fills an array with independent standard normal values. */
export type NoiseSource = (out: Float64Array) => void

/**
 * Normal noise from the operating system's secure generator (Box-Muller).
 * Predictable noise could be subtracted back out, so there is no seed.
 */
export const secureNoise: NoiseSource = (out) => {
  const buf = new Uint32Array(16384) // 65536 bytes, the most one call may ask for
  let used = buf.length
  for (let i = 0; i < out.length; i += 2) {
    if (used === buf.length) {
      crypto.getRandomValues(buf)
      used = 0
    }
    const u = (buf[used++] + 1) / 4294967296 // (0, 1]
    const v = buf[used++] / 4294967296
    const r = Math.sqrt(-2 * Math.log(u))
    out[i] = r * Math.cos(2 * Math.PI * v)
    if (i + 1 < out.length) out[i + 1] = r * Math.sin(2 * Math.PI * v)
  }
}
