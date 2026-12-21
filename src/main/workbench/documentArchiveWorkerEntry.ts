import { parentPort } from 'node:worker_threads'
import type { DurableDocumentState } from '../../shared/workbench/document'
import type { DocumentArchiveReply } from './documentArchiveWorker'
import { DocumentJournalCodec } from './documentJournalCodec'
import { recordDocumentJournalPayload } from './documentJournalRecord'

/** Only worker-owned output may be transferred. Preserve exact byte views even
 * if the codec later returns a slice rather than its current compact buffers. */
function outputBytes(bytes: Uint8Array): Uint8Array {
  return bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes : Uint8Array.from(bytes)
}

const port = parentPort
if (!port) throw new Error('恢复日志编码入口只能由后台线程运行')
port.once('message', (state: DurableDocumentState) => {
  try {
    const prepared = new DocumentJournalCodec().prepare('checkpoint', state)
    const bytes = outputBytes(recordDocumentJournalPayload(prepared.payload))
    port.postMessage({ ok: true, result: bytes } satisfies DocumentArchiveReply, [bytes.buffer as ArrayBuffer])
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause))
    port.postMessage({ ok: false, error: { name: error.name, message: error.message, stack: error.stack } } satisfies DocumentArchiveReply)
  } finally { port.close() }
})
