// The worker is inlined so it runs from a blob: URL and inherits this page's
// Content Security Policy. A worker loaded from a file would not, and could reach the network.
import ScrubWorker from './worker?worker&inline'
import type { FromWorker } from './worker'

export function startJob(file: File, onMessage: (m: FromWorker) => void) {
  const worker = new ScrubWorker()
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    if (e.data.type === 'cleaned') worker.terminate()
    else onMessage(e.data)
  }
  worker.onerror = (e) => onMessage({ type: 'error', message: `Something went wrong: ${e.message || 'the worker stopped'}` })
  worker.postMessage(file)
  return {
    /** Deletes the temporary result and stops the worker. */
    dispose() {
      worker.postMessage('clean')
      setTimeout(() => worker.terminate(), 2000)
    },
    cancel: () => worker.terminate(),
  }
}
