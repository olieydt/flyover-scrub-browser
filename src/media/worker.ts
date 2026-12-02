import { scrubVideo, UserError, type PipelineResult, type Stage } from './pipeline'
import { openDestination, type Destination } from './storage'

export type FromWorker =
  | { type: 'progress'; stage: Stage; p: number }
  | { type: 'done'; blob: Blob; result: PipelineResult }
  | { type: 'error'; message: string }
  | { type: 'cleaned' }

const send = (m: FromWorker) => postMessage(m)
let dest: Destination | null = null

onmessage = async (e: MessageEvent<File | 'clean'>) => {
  if (e.data === 'clean') {
    await dest?.discard()
    return send({ type: 'cleaned' })
  }
  let last = 0
  let lastStage = ''
  try {
    dest = await openDestination()
    const result = await scrubVideo(e.data, dest.target, (stage, p) => {
      const now = performance.now()
      if (stage === lastStage && p < 1 && now - last < 60) return
      last = now
      lastStage = stage
      send({ type: 'progress', stage, p })
    })
    send({ type: 'done', blob: await dest.finish(result.mimeType), result })
  } catch (err) {
    await dest?.discard()
    if (!(err instanceof UserError)) console.error(err)
    const message =
      err instanceof UserError ? err.message
      : err instanceof RangeError ? 'This video is too long for the memory this browser allows.'
      : `Something went wrong: ${err instanceof Error ? err.message : String(err)}`
    send({ type: 'error', message })
  }
}
