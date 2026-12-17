import { parentPort, workerData } from 'node:worker_threads'
import { ZodError } from 'zod'
import { UserFacingError } from '../../../shared/errors'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import { OfficePackage } from './officePackage'
import { hasOfficeFields } from './workspaceFieldsMarker'
import type { OfficeContentWorkerError, OfficeContentWorkerReply, OfficeContentWorkerRequest } from './officeContentWorker'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'

const fieldTools = () => require('./workspaceFields') as typeof import('./workspaceFields')

function inspect(bytes: Uint8Array, format: OfficeFormat) {
  const pkg = new OfficePackage(bytes)
  if (format === 'xlsx') return (require('./xlsxContent') as typeof import('./xlsxContent')).inspectXlsx(pkg)
  const content = format === 'docx' ? (require('./docxContent') as typeof import('./docxContent')).inspectDocx(pkg)
    : (require('./pptxContent') as typeof import('./pptxContent')).inspectPptx(pkg)
  // Keep the subscriptions pinned to this same editor snapshot, including after undo.
  if (hasOfficeFields(pkg)) content.workspaceFields = fieldTools().inspectOfficeFields(pkg).fields
  return content
}

function errorReply(error: unknown): OfficeContentWorkerError {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) }
  return { name: error.name, message: error.message, ...(error.stack ? { stack: error.stack } : {}),
    ...(error instanceof ZodError ? { issues: error.issues } : {}),
    ...(error instanceof OfficeDraftMergeConflict ? { mergeConflict: { location: error.location, reason: error.reason } } : {}),
    ...(error instanceof UserFacingError ? { title: error.title, suggestion: error.suggestion } : {}) }
}

const port = parentPort
if (!port) throw new Error('Office 处理入口只能由 Office worker 运行')
const receive = (request: OfficeContentWorkerRequest) => {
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
        : request.type === 'embeddedWorkbook' ? await (require('./embeddedWorkbookProjection') as typeof import('./embeddedWorkbookProjection')).projectEmbeddedWorkbook(request.request)
        : request.type === 'embeddedOffice' ? await (require('./embeddedOfficeProjection') as typeof import('./embeddedOfficeProjection')).projectEmbeddedOffice(request.request)
        : request.type === 'inspectFields' ? fieldTools().inspectOfficeFields(request.bytes)
        : request.type === 'applyFields' ? fieldTools().applyOfficeFields(request.bytes, request.edit)
        : inspect(request.bytes, request.format)
      port.postMessage({ ok: true, result } satisfies OfficeContentWorkerReply)
    } catch (error) {
      port.postMessage({ ok: false, error: errorReply(error) } satisfies OfficeContentWorkerReply)
    } finally {
      if (workerData?.reuse) port.once('message', receive)
      else port.close()
    }
  })()
}
port.once('message', receive)
