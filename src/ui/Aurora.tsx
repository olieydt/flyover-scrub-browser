import { memo } from 'react'
import './aurora.css'

/** Fixed golden-ratio scatter: irregular, but the same on every load. */
const scatter = (i: number, salt: number) => (i * 0.618034 + salt) % 1

/** One layer of soft vertical streaks as a single gradient, so faint layers don't stack into visible bands. */
function streaks(layer: number, count: number, rgb: string, alpha: number) {
  const slot = 100 / count
  const stops = [`rgb(${rgb} / 0) 0%`]
  for (let i = 0; i < count; i++) {
    const k = layer * 31 + i
    const half = slot * (0.28 + 0.2 * scatter(k, 0.59))
    const centre = slot * (i + 0.5) + (slot / 2 - half) * (scatter(k, 0.13) * 2 - 1)
    const strength = alpha * (0.45 + 0.55 * scatter(k, 0.37))
    for (const [at, a] of [[-1, 0], [-0.64, 0.15], [-0.36, 0.5], [0, 1], [0.36, 0.5], [0.64, 0.15], [1, 0]])
      stops.push(`rgb(${rgb} / ${(strength * a).toFixed(4)}) ${(centre + half * at).toFixed(2)}%`)
  }
  stops.push(`rgb(${rgb} / 0) 100%`)
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

const LAYERS = [
  { background: streaks(0, 8, '128 172 226', 0.2), reach: 88, seconds: 34 },
  { background: streaks(1, 7, '5 8 13', 0.6), reach: 100, seconds: 43 },
  { background: streaks(2, 6, '150 178 232', 0.15), reach: 70, seconds: 55 },
]

const CLOUDS = Array.from({ length: 5 }, (_, i) => ({
  left: `${-15 + 95 * scatter(i, 0.71)}%`,
  top: `${-25 + 75 * scatter(i, 0.09)}%`,
  width: `${45 + 25 * scatter(i, 0.21)}%`,
  height: `${45 + 20 * scatter(i, 0.44)}%`,
  animationDuration: `${40 + 20 * scatter(i, 0.47)}s`,
  animationDelay: `${-40 * scatter(i, 0.33)}s`,
}))

/** Decorative page background. Animates only transform and opacity; still under reduced motion. */
export const Aurora = memo(function Aurora() {
  return (
    <div className="aurora" aria-hidden="true">
      {CLOUDS.map((style, i) => <div key={i} className="aurora-cloud" style={style} />)}
      {LAYERS.map((l, i) => (
        <div
          key={i}
          className="aurora-streaks"
          style={{
            background: l.background,
            maskImage: `linear-gradient(180deg, black 0%, black 25%, transparent ${l.reach}%)`,
            animationDuration: `${l.seconds}s`,
            animationDelay: `${-l.seconds * scatter(i, 0.83)}s`,
            animationDirection: i % 2 ? 'reverse' : 'normal',
          }}
        />
      ))}
      <div className="aurora-wave" />
      <div className="aurora-dither" />
    </div>
  )
})
