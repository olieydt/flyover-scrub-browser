import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { Aurora } from './Aurora'
import { Spectrogram } from './Spectrogram'
import type { PipelineResult, Stage } from '../media/pipeline'

type Job = { dispose(): void; cancel(): void }

type State =
  | { at: 'idle' }
  | { at: 'working'; file: File; stage: Stage; p: number }
  | { at: 'done'; file: File; url: string; size: number; result: PipelineResult }
  | { at: 'failed'; file: File; message: string }

const STAGES: Record<Stage, string> = { decode: 'Reading audio', scrub: 'Scrubbing audio', write: 'Writing video' }

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)

/** One number for the whole job; scrubbing is most of the work. */
const overall = (stage: Stage, p: number) => (stage === 'decode' ? 0.15 * p : stage === 'scrub' ? 0.15 + 0.65 * p : 0.8 + 0.2 * p)

export function App() {
  const [state, setState] = useState<State>({ at: 'idle' })
  const [over, setOver] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const job = useRef<Job | null>(null)
  const url = useRef<string | null>(null)

  const clear = useCallback(() => {
    job.current?.dispose()
    job.current = null
    if (url.current) URL.revokeObjectURL(url.current)
    url.current = null
  }, [])

  const start = useCallback(
    async (file: File) => {
      clear()
      setState({ at: 'working', file, stage: 'decode', p: 0 })
      let startJob: typeof import('../media/client').startJob
      try {
        ;({ startJob } = await import('../media/client'))
      } catch {
        return setState({ at: 'failed', file, message: 'Part of this page failed to load. Reload the page and try again.' })
      }
      job.current = startJob(file, (m) => {
        if (m.type === 'progress') setState({ at: 'working', file, stage: m.stage, p: m.p })
        else if (m.type === 'error') setState({ at: 'failed', file, message: m.message })
        else if (m.type === 'done') {
          url.current = URL.createObjectURL(m.blob)
          setState({ at: 'done', file, url: url.current, size: m.blob.size, result: m.result })
        }
      })
    },
    [clear],
  )

  const reset = () => {
    if (state.at === 'working') job.current?.cancel()
    clear()
    setState({ at: 'idle' })
  }

  useEffect(() => {
    if (state.at !== 'working') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [state.at])

  const busy = state.at === 'working'
  const drop = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      if (!busy) setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setOver(false)
      const f = e.dataTransfer.files[0]
      if (f && !busy) void start(f)
    },
  }

  return (
    <div className="page" {...drop}>
      <Aurora />
      <main>
        <header>
          <h1>flyover scrub</h1>
          <p>Planes you can't even hear can reveal where you filmed. This removes their sound.</p>
        </header>

        <section className="panel" data-over={over || undefined} aria-live={busy ? 'off' : 'polite'}>
          {state.at === 'idle' && (
            <button type="button" className="drop" onClick={() => picker.current?.click()}>
              <Spectrogram progress={0.5} labels />
              <span className="prompt">
                <span className="lead">{over ? 'Drop to start' : 'Choose a video'}</span>
                <span className="dim">or drop it anywhere</span>
              </span>
            </button>
          )}

          {state.at === 'working' && <Spectrogram progress={overall(state.stage, state.p)} />}

          {state.at !== 'idle' && (
            <div className="row">
              <span className="file">{state.file.name}</span>
              <span className="dim">{size(state.file.size)}</span>
            </div>
          )}

          {state.at === 'working' && (
            <div className="status">
              <span
                className="percent"
                role="progressbar"
                aria-label={STAGES[state.stage]}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor(overall(state.stage, state.p) * 100)}
              >
                {Math.floor(overall(state.stage, state.p) * 100)}%
              </span>
              <span className="dim">{STAGES[state.stage]}</span>
              <button type="button" className="plain" onClick={reset}>Cancel</button>
            </div>
          )}

          {state.at === 'done' && (
            <>
              <video src={state.url} controls playsInline />
              <dl>
                {state.result.audio ? (
                  <>
                    <dt>background replaced</dt>
                    <dd className="num">{Math.round((100 * state.result.audio.reduce((s, r) => s + r.replacedFraction, 0)) / state.result.audio.length)}%</dd>
                    <dt>tones removed</dt>
                    <dd className="num">{Math.max(...state.result.audio.map((r) => r.ridgesFound))}</dd>
                  </>
                ) : (
                  <>
                    <dt>audio</dt>
                    <dd>none in this file</dd>
                  </>
                )}
                <dt>picture</dt>
                <dd>copied, not re-encoded</dd>
                <dt>metadata</dt>
                <dd>removed{state.result.droppedTracks > 0 ? `, with ${state.result.droppedTracks} extra track${state.result.droppedTracks > 1 ? 's' : ''}` : ''}</dd>
              </dl>
              <div className="actions">
                <a className="primary" href={state.url} download={`scrubbed.${state.result.extension}`}>
                  Download <span className="num">{size(state.size)}</span>
                </a>
                <button type="button" className="plain" onClick={reset}>Scrub another</button>
              </div>
            </>
          )}

          {state.at === 'failed' && (
            <>
              <p className="error">{state.message}</p>
              <div className="actions">
                <button type="button" className="plain" onClick={reset}>Choose another video</button>
              </div>
            </>
          )}
          <input
            ref={picker}
            id="file"
            type="file"
            accept="video/*,.mkv,.mov"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void start(f)
            }}
          />
        </section>

        <footer>
          {state.at !== 'done' && <ul>
            <li>Nothing is uploaded</li>
            <li>Picture untouched</li>
            <li>Metadata removed</li>
          </ul>}
          <details>
            <summary>How it works, and what it can't hide</summary>
            <p>
              Background sound from 20 to 2000 Hz is replaced with matching noise, and long steady tones are removed,
              including power-grid hum. Speech and other foreground sound is kept.
            </p>
            <p>
              It can't hide what is seen or said. Aircraft sound under loud, continuous speech may survive, so treat this
              as strong protection rather than a guarantee.
            </p>
            <p>
              Based on <a href="https://github.com/lizTheDeveloper/flyover-scrub" rel="noreferrer" target="_blank">flyover-scrub</a>. Thank you,{' '}
              <a href="https://github.com/lizTheDeveloper" rel="noreferrer" target="_blank">@lizTheDeveloper</a>.
            </p>
          </details>
          <p className="source">
            <a href="https://github.com/olieydt/flyover-scrub-browser" rel="noreferrer" target="_blank">Source code</a>
          </p>
        </footer>
      </main>
    </div>
  )
}
