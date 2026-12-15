import { parentPort } from 'node:worker_threads'
import { ZodError } from 'zod'
import { UserFacingError } from '../../../shared/errors'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import { OfficePackage } from './officePackage'
import type { OfficeContentWorkerError, OfficeContentWorkerReply, OfficeContentWorkerRequest } from './officeContentWorker'

function errorReply(error: unknown): OfficeContentWorkerError {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) }
  return { name: error.name, message: error.message, ...(error.stack ? { stack: error.stack } : {}),
    ...(error instanceof ZodError ? { issues: error.issues } : {}),
    ...(error instanceof OfficeDraftMergeConflict ? { mergeConflict: { location: error.location, reason: error.reason } } : {}),
    ...(error instanceof UserFacingError ? { title: error.title, suggestion: error.suggestion } : {}) }
}

const port = parentPort
if (!port) throw new Error('Office 处理入口只能由 Office worker 运行')
port.once('message', (request: OfficeContentWorkerRequest) => {
  void (async () => {
    try {
      // Each operation remains isolated, but it need not load every editor and
      // merge/compiler path before a simple inspection can return.
      const result = request.type === 'importFlow' ? await (require('./flowDocumentImport') as typeof import('./flowDocumentImport')).importFlowDocument(request.filename, request.bytes)
        : request.type === 'apply' ? await (require('./OfficeContentService') as typeof import('./OfficeContentService')).applyOfficeContent(request.bytes, request.request)
        : request.type === 'applyObject' ? await (require('./officeObjectCompiler') as typeof import('./officeObjectCompiler')).applyOfficeObjectEdit(request.bytes, request.request)
        : request.type === 'inspectObject' ? (require('./officeObjectCompiler') as typeof import('./officeObjectCompiler')).inspectOfficeObjectSource(request.bytes, request.request)
        : request.type === 'merge' ? await (require('./officeDraftMerge') as typeof import('./officeDraftMerge')).mergeOfficeContent(request.base, request.proposed, request.latest, request.objectEdit)
        : request.type === 'candidate' ? await (require('./officeFileCandidate') as typeof import('./officeFileCandidate')).prepareOfficeFileCandidate(request.base, request.bytes, request.plan, request.selection)
        : request.type === 'xlsxTrialSeries' ? await (require('./xlsxTrialSeries') as typeof import('./xlsxTrialSeries')).calculateXlsxTrialSeries(new OfficePackage(request.bytes), request.selection)
        : request.format === 'docx' ? (require('./docxContent') as typeof import('./docxContent')).inspectDocx(new OfficePackage(request.bytes))
        : request.format === 'xlsx' ? (require('./xlsxContent') as typeof import('./xlsxContent')).inspectXlsx(new OfficePackage(request.bytes))
        : (require('./pptxContent') as typeof import('./pptxContent')).inspectPptx(new OfficePackage(request.bytes))
      port.postMessage({ ok: true, result } satisfies OfficeContentWorkerReply)
    } catch (error) {
      port.postMessage({ ok: false, error: errorReply(error) } satisfies OfficeContentWorkerReply)
    } finally { port.close() }
  })()
})
