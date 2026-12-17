import { Worker } from 'node:worker_threads'
import path from 'node:path'
import { ZodError, type ZodIssue } from 'zod'
import { UserFacingError } from '../../../shared/errors'
import type { OfficeContentInspection, OfficeContentRequest, OfficeContentResult, OfficeFormat } from '../../../shared/workbench/officeFiles'
import type { OfficeObjectEdit, OfficeObjectSourceInspection, OfficeObjectSourceTarget,
  OfficeScopedObjectSourceInspection, OfficeScopedObjectSourceTarget } from '../../../shared/workbench/officeObjectEdit'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import type { OfficeCandidateContent } from '../../../shared/workbench/officeCandidate'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import type { XlsxTrialSelection, XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import type { EmbeddedWorkbookRequest, EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import type { EmbeddedOfficeRequest, EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import type { OfficeFieldEdit, OfficeFieldInspection } from '../../../shared/workbench/officeFields'

import type { FlowImportResult } from '../../../shared/workbench/flowImportDesktop'

type FieldWrite = ReturnType<typeof import('./workspaceFields').applyOfficeFields>
export type OfficeContentWorkerRequest =
  | { type: 'importFlow'; filename: string; bytes: Uint8Array }
  | { type: 'apply'; bytes?: Uint8Array; request: OfficeContentRequest }
  | { type: 'applyObject'; bytes: Uint8Array; request: OfficeObjectEdit }
  | { type: 'inspectObject'; bytes: Uint8Array; request: OfficeObjectSourceTarget }
  | { type: 'inspect'; bytes: Uint8Array; format: OfficeFormat }
  | { type: 'xlsxTrialSeries'; bytes: Uint8Array; selection: XlsxTrialSelection }
  | { type: 'embeddedWorkbook'; request: EmbeddedWorkbookRequest }
  | { type: 'embeddedOffice'; request: EmbeddedOfficeRequest }
  | { type: 'inspectFields'; bytes: Uint8Array }
  | { type: 'applyFields'; bytes: Uint8Array; edit: OfficeFieldEdit }
  | { type: 'merge'; base: Uint8Array; proposed: OfficeContentResult; latest: Uint8Array; objectEdit?: OfficeObjectEdit }
  | { type: 'candidate'; base: Uint8Array; bytes: Uint8Array; plan: OfficeCandidateContent; selection?: OfficeCardTarget['selection'] }
export interface OfficeContentWorkerError {
  name: string; message: string; stack?: string; issues?: ZodIssue[]; title?: string; suggestion?: string
  mergeConflict?: { location: string; reason: string }
}
export type OfficeContentWorkerReply =
  | { ok: true; result: OfficeContentResult | OfficeContentInspection | OfficeObjectSourceInspection | FlowImportResult | XlsxTrialSeries | EmbeddedWorkbookResult | EmbeddedOfficeSnapshot | OfficeFieldInspection | FieldWrite }
  | { ok: false; error: OfficeContentWorkerError }

function createWorker(reuse: boolean): Worker {
  const entry = path.join(__dirname, `officeContentWorkerEntry${path.extname(__filename)}`)
  // Match the existing Main worker convention: tsx only for source execution;
  // packaged Electron uses the ordinary JS emitted by the existing build.
  return entry.endsWith('.ts')
    ? new Worker('const {workerData}=require("node:worker_threads"); require(workerData.loader); require(workerData.entry)', { eval: true, execArgv: [],
      workerData: { loader: require.resolve('tsx/cjs'), entry, reuse } })
    : new Worker(entry, { execArgv: [], workerData: { reuse } })
}

// Retain only loaded modules between nearby edits. A single operation owns the
// worker until its reply. Concurrent operations still start independently.
type OfficeWorker = { worker: Worker; current?: { reply(value: OfficeContentWorkerReply): void; fail(error: Error): void } }
let idle: { slot: OfficeWorker; timer: NodeJS.Timeout } | undefined

function takeIdle() {
  if (!idle) return
  clearTimeout(idle.timer)
  const { slot } = idle
  idle = undefined
  return slot
}

function acquire(reuse: boolean): OfficeWorker {
  const available = reuse && takeIdle()
  if (available) {
    available.worker.ref()
    return available
  }
  const worker = createWorker(reuse)
  const slot: OfficeWorker = { worker }
  const failed = (error: Error) => {
    if (idle?.slot === slot) takeIdle()
    slot.current?.fail(error)
  }
  worker.on('message', (reply: OfficeContentWorkerReply) => slot.current?.reply(reply))
  worker.on('error', failed)
  worker.once('exit', code => failed(new Error(`Office 处理进程未返回结果（exit ${code}）`)))
  return slot
}

function retire(slot?: OfficeWorker) {
  if (slot) void slot.worker.terminate().catch(() => undefined)
}

function park(slot: OfficeWorker) {
  retire(takeIdle())
  slot.worker.unref()
  const timer = setTimeout(() => {
    if (idle?.slot === slot) retire(takeIdle())
  }, 10_000)
  timer.unref()
  idle = { slot, timer }
}

function restoreError(value: OfficeContentWorkerError): Error {
  const constructors: Record<string, new(message: string) => Error> = { Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError }
  const error = value.mergeConflict ? new OfficeDraftMergeConflict(value.mergeConflict.location, value.mergeConflict.reason)
    : value.title !== undefined && value.suggestion !== undefined
    ? new UserFacingError(value.title, value.message, value.suggestion)
    : value.issues ? new ZodError(value.issues) : new (constructors[value.name] ?? Error)(value.message)
  error.name = value.name
  if (value.stack) error.stack = value.stack
  return error
}

/** File authority and publication never enter the worker. */
function run<T>(request: OfficeContentWorkerRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  // Trial selections can fan out into several calculations. Keep those and
  // independent import, compiler and publication jobs on one-shot workers.
  const reuse = request.type === 'embeddedWorkbook' ? !request.request.selection
    : request.type === 'embeddedOffice' || request.type === 'inspectFields' || request.type === 'applyFields' || request.type === 'inspect'
  return new Promise((resolve, reject) => {
    const slot = acquire(reuse)
    const finish = (complete: () => void, keep = false) => {
      if (!slot.current) return
      slot.current = undefined
      signal?.removeEventListener('abort', abort)
      if (keep) park(slot)
      else retire(slot)
      complete()
    }
    const abort = () => finish(() => reject(signal?.reason ?? new Error('Office 处理已取消')))
    slot.current = {
      fail: error => finish(() => reject(error)),
      reply: reply => {
        if (reply.ok) finish(() => resolve(reply.result as T), reuse)
        else finish(() => reject(restoreError(reply.error)))
      },
    }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) { abort(); return }
    // Structured cloning leaves FileArtifact/History's input buffer attached.
    try { slot.worker.postMessage(request) }
    catch (error) { finish(() => reject(error)) }
  })
}

export function importFlowDocumentOffThread(filename: string, bytes: Uint8Array, signal?: AbortSignal) {
  return run<FlowImportResult>({ type: 'importFlow', filename, bytes }, signal)
}
export function applyOfficeContentOffThread(bytes: Uint8Array | undefined, request: OfficeContentRequest, signal?: AbortSignal): Promise<OfficeContentResult> {
  return run<OfficeContentResult>({ type: 'apply', ...(bytes ? { bytes } : {}), request }, signal)
}
export function applyOfficeObjectEditOffThread(bytes: Uint8Array, request: OfficeObjectEdit, signal?: AbortSignal): Promise<OfficeContentResult> {
  return run<OfficeContentResult>({ type: 'applyObject', bytes, request }, signal)
}
export function inspectOfficeObjectSourceOffThread(bytes: Uint8Array, request: OfficeScopedObjectSourceTarget, signal?: AbortSignal): Promise<OfficeScopedObjectSourceInspection>
export function inspectOfficeObjectSourceOffThread(bytes: Uint8Array, request: OfficeObjectSourceTarget, signal?: AbortSignal): Promise<OfficeObjectSourceInspection>
export function inspectOfficeObjectSourceOffThread(bytes: Uint8Array, request: OfficeObjectSourceTarget, signal?: AbortSignal): Promise<OfficeObjectSourceInspection> {
  return run<OfficeObjectSourceInspection>({ type: 'inspectObject', bytes, request }, signal)
}
export function inspectOfficeContentOffThread(bytes: Uint8Array, format: OfficeFormat, signal?: AbortSignal): Promise<OfficeContentInspection> {
  return run<OfficeContentInspection>({ type: 'inspect', bytes, format }, signal)
}
export function calculateXlsxTrialSeriesOffThread(bytes: Uint8Array, selection: XlsxTrialSelection): Promise<XlsxTrialSeries> {
  return run<XlsxTrialSeries>({ type: 'xlsxTrialSeries', bytes, selection })
}
export function projectEmbeddedWorkbookOffThread(request: EmbeddedWorkbookRequest, signal?: AbortSignal): Promise<EmbeddedWorkbookResult> {
  return run<EmbeddedWorkbookResult>({ type: 'embeddedWorkbook', request }, signal)
}
export function projectEmbeddedOfficeOffThread(request: EmbeddedOfficeRequest, signal?: AbortSignal): Promise<EmbeddedOfficeSnapshot> {
  return run<EmbeddedOfficeSnapshot>({ type: 'embeddedOffice', request }, signal)
}
export function inspectOfficeFieldsOffThread(bytes: Uint8Array, signal?: AbortSignal): Promise<OfficeFieldInspection> {
  return run<OfficeFieldInspection>({ type: 'inspectFields', bytes }, signal)
}
export function applyOfficeFieldsOffThread(bytes: Uint8Array, edit: OfficeFieldEdit, signal?: AbortSignal): Promise<FieldWrite> {
  return run<FieldWrite>({ type: 'applyFields', bytes, edit }, signal)
}
export function mergeOfficeDraftOffThread(base: Uint8Array, proposed: OfficeContentResult, latest: Uint8Array,
  signal?: AbortSignal, objectEdit?: OfficeObjectEdit): Promise<OfficeContentResult> {
  return run<OfficeContentResult>({ type: 'merge', base, proposed, latest, objectEdit }, signal)
}
export function prepareOfficeFileCandidateOffThread(base: Uint8Array, bytes: Uint8Array, plan: OfficeCandidateContent,
  signal?: AbortSignal, selection?: OfficeCardTarget['selection']): Promise<OfficeContentResult> {
  return run<OfficeContentResult>({ type: 'candidate', base, bytes, plan, selection }, signal)
}
