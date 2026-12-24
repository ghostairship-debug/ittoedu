import type { SharedPageSource } from '../../core/v2/sharedPageSource'
import type { OutlineEntry, PageStructure } from './htmlPageStructure'
import { readPageControls, type PageAnalysisRequest } from './pageAnalysisJob'

// Serialize requests before cloning the HTML. Superseded revisions waiting
// behind another document never copy their media to a worker.
let pending = Promise.resolve()
let worker: Worker | undefined
let release: ReturnType<typeof setTimeout> | undefined

function stop() {
  worker?.terminate()
  worker = undefined
}

function analyze(request: PageAnalysisRequest, signal?: AbortSignal) {
  const task = pending.then(async () => {
    signal?.throwIfAborted()
    if (typeof Worker === 'undefined') return readPageControls(request)
    clearTimeout(release)
    try {
      const current = worker ??= new Worker(new URL('./pageAnalysisWorker.ts', import.meta.url), { type: 'module' })
      return await new Promise<ReturnType<typeof readPageControls>>((resolve, reject) => {
        current.onmessage = event => resolve(event.data)
        current.onmessageerror = current.onerror = reject
        current.postMessage(request)
      })
    } catch {
      // Some embedded webviews cannot start a module worker.
      stop()
      signal?.throwIfAborted()
      return readPageControls(request)
    } finally {
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        release = setTimeout(stop, 10000)
      }
    }
  })
  pending = task.then(() => {}, () => {})
  return task.then(value => { signal?.throwIfAborted(); return value })
}

export function analyzeSharedPages(source: string, signal?: AbortSignal) {
  return analyze({ kind: 'shared', source }, signal) as Promise<Omit<SharedPageSource, 'update'> | undefined>
}

export function analyzeHtmlPages(source: string, items: readonly OutlineEntry[], signal: AbortSignal) {
  return analyze({ kind: 'html', source, items }, signal) as Promise<Omit<PageStructure, 'update'> | undefined>
}
