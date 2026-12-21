import { Worker } from 'node:worker_threads'
import path from 'node:path'
import type { DurableDocumentState } from '../../shared/workbench/document'

export type DocumentArchiveReply =
  | { ok: true; result: Uint8Array }
  | { ok: false; error: { message: string; name: string; stack?: string } }

function createWorker(): Worker {
  const entry = path.join(__dirname, `documentArchiveWorkerEntry${path.extname(__filename)}`)
  // Keep the existing Main worker launch convention: source tests use tsx;
  // compiled Electron runs the emitted JS without a development loader.
  return entry.endsWith('.ts')
    ? new Worker('const {workerData}=require("node:worker_threads"); require(workerData.loader); require(workerData.entry)', { eval: true, execArgv: [],
      workerData: { loader: require.resolve('tsx/cjs'), entry } })
    : new Worker(entry, { execArgv: [] })
}

/** One fixed input owns one short-lived worker. File and document publication
 * remain with Main; shared Session/History buffers are never transferred. */
export function createDocumentJournalCheckpoint(state: DurableDocumentState, signal?: AbortSignal): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new DOMException('恢复日志编码已取消', 'AbortError')); return }
    let worker: Worker
    try { worker = createWorker() }
    catch (error) { reject(error); return }
    let settled = false
    const finish = (complete: () => void) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      complete()
      void worker.terminate().catch(() => undefined)
    }
    const abort = () => finish(() => reject(signal?.reason ?? new DOMException('恢复日志编码已取消', 'AbortError')))
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('message', (reply: DocumentArchiveReply) => finish(() => {
      if (reply.ok) resolve(reply.result)
      else reject(Object.assign(new Error(reply.error.message), reply.error))
    }))
    worker.once('error', error => finish(() => reject(error)))
    worker.once('exit', code => finish(() => reject(new Error(`恢复日志编码进程未返回结果（exit ${code}）`))))
    try { worker.postMessage(state) }
    catch (error) { finish(() => reject(error)) }
  })
}
