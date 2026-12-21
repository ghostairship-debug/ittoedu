import type { PptxImportConversionInput, PptxImportConversionReply } from '../../../shared/workbench/pptxImport'
import { inspectPptxCourse } from '../../project/pptxCourseCreation'

declare global {
  interface Window {
    pptxImportWorkerAPI?: { run(convert: (input: PptxImportConversionInput) => Promise<PptxImportConversionReply>): void }
  }
}

const api = window.pptxImportWorkerAPI
if (!api) throw new Error('PPTX 转换 worker 服务尚未连接')
api.run(async input => {
  return { requestId: input.requestId, status: 'converted', mode: 'course', ...await inspectPptxCourse(input.bytes) }
})
