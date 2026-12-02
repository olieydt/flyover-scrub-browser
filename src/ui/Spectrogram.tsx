import { useEffect, useRef } from 'react'

const CELL = 5
const ROWS = 40
const GROUND = [23, 28, 37], BLUE = [98, 138, 184], WARM = [236, 205, 154]

/** Fixed pattern, so the picture doesn't flicker between frames. */
function hash(x: number, y: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * An illustration of what the scrubber does: an aircraft's falling harmonics in
 * background noise, before on the left and after on the right. The
 * line moves leftward as `progress` goes from 0 to 1. It is not the user's audio.
 */
export function Spectrogram({ progress, labels = false }: { progress: number; labels?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const draw = () => {
      const cols = Math.ceil(canvas.clientWidth / CELL)
      if (!cols) return // not laid out, or just removed
      canvas.width = cols
      canvas.height = ROWS
      const ctx = canvas.getContext('2d')!
      const img = ctx.createImageData(cols, ROWS)
      const cut = (1 - progress) * cols
      for (let x = 0; x < cols; x++) {
        // Doppler: high while approaching, low once past
        const doppler = 1 - 0.2 * Math.tanh(((x / cols) * 2 - 0.5) * 2.6)
        for (let y = 0; y < ROWS; y++) {
          const f = ROWS - 0.5 - y
          let line = 0
          if (x < cut) for (let k = 1; k <= 4; k++) line = Math.max(line, Math.exp(-(((f - 6 * k * doppler) / 0.75) ** 2)) * (1.1 - 0.17 * k))
          const noise = hash(x, y) ** 2 * 0.36
          const v = Math.min(1, noise + line * (0.75 + 0.35 * hash(y, x + 999)))
          const i = (y * cols + x) * 4
          for (let c = 0; c < 3; c++) img.data[i + c] = v < 0.5 ? GROUND[c] + (BLUE[c] - GROUND[c]) * v * 2 : BLUE[c] + (WARM[c] - BLUE[c]) * (v - 0.5) * 2
          img.data[i + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [progress])
  return (
    <span className="spectro" aria-hidden="true">
      <canvas ref={ref} />
      {progress > 0 && progress < 1 && <i style={{ left: `${(1 - progress) * 100}%` }} />}
      {labels && <b>before</b>}
      {labels && <b className="after">after</b>}
    </span>
  )
}
