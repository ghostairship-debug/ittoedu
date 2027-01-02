import { z } from 'zod'
import { deliveryScopeSchema } from '../v2/glxDeliveryScope'
import { exportFormats, type DocumentDeliveryServicePort, type SaveReceipt } from '../../shared/workbench/toolPorts'
import { animationOptionsSchema, keepUntil, pictureFrom } from '../../shared/workbench/videoExport'
import type { DeliveryExportRequest, DeliveryExportReceipt as ExportReceipt } from '../../shared/workbench/documentDelivery'
import type { ToolResult } from '../../shared/workbench/tools'
import type { DocumentSaveExpectedDocument } from '../../shared/workbench/documentSave'

export const fileSaveInputSchema = z.object({
  target: z.string().min(1).max(200).optional(),
  destination: z.string().min(1).max(1024).optional(),
}).strict()

export const documentExportInputSchema = z.object({
  target: z.string().min(1).max(200).optional(),
  format: z.enum(exportFormats).optional(),
  destination: z.string().min(1).max(1024).optional(),
  options: animationOptionsSchema.partial().extend({
    pictureFrom, keepUntil,
    scope: deliveryScopeSchema.optional(),
    readerProfile: z.enum(['safe', 'enhanced']).optional().describe('GLX v2 或独立 HTML 的读者网页保护。增强档加载自检失败时自动回退安全档。'),
  }).strict().optional(),
}).strict()

/** One explicit save/export intent. The Gateway supplies an omitted current target. */
export const taskFinishDeliverySchema = documentExportInputSchema.partial({ target: true, format: true })
export type TaskFinishDelivery = z.infer<typeof taskFinishDeliverySchema>

// A bundled delivery has a host-pinned revision. Ordinary document.export
// and task.delivery keep their original, narrower input schemas.
const bundledExport = z.strictObject({
  format: z.literal('html-offline'), reuseDestination: z.literal(true),
  destination: documentExportInputSchema.shape.destination,
})

export interface DocumentDeliveryToolContext {
  runId: string
  operationId: string
  requestDigest: string
  /** Main-only version accepted by a Workflow delivery gate; never a model argument. */
  expectedDocument?: DocumentSaveExpectedDocument
  resolveHandle(handle: string | undefined, access: 'write'): Promise<{ documentId: string; epoch: string; revision: number } | null>
  signal?: AbortSignal
}

export interface TaskFinishDeliveryContext extends Pick<DocumentDeliveryToolContext, 'runId' | 'operationId' | 'requestDigest' | 'signal'> {
  current(target?: string): Promise<{ documentId: string; epoch: string; revision: number } | null>
}

export function documentDeliveryReceiptResult(receipt: SaveReceipt | ExportReceipt): ToolResult {
  return receipt.status === 'saved' || receipt.status === 'written' || receipt.status === 'generated'
    ? { kind: 'read', data: receipt }
    : { kind: 'error', code: receipt.status === 'rejected' ? 'delivery-rejected' : 'delivery-failed', message: receipt.reason ?? '保存或导出失败', data: receipt }
}

/** Target protocols stay with their callers; this owner performs the same mechanical delivery. */
export async function executeResolvedDocumentDelivery(service: DocumentDeliveryServicePort,
  context: Pick<DocumentDeliveryToolContext, 'runId' | 'operationId' | 'requestDigest' | 'signal' | 'expectedDocument'>,
  target: { documentId: string; epoch: string; revision: number }, input: Omit<TaskFinishDelivery, 'target'> & { reuseDestination?: true }): Promise<ToolResult> {
  context.signal?.throwIfAborted()
  const common = { runId: context.runId, operationId: context.operationId, requestDigest: context.requestDigest,
    documentId: target.documentId, epoch: target.epoch, destination: input.destination }
  const receipt = input.format
    ? await service.export({ ...common, revision: target.revision, format: input.format, options: input.options,
      ...(input.reuseDestination && { reuseDestination: true }),
      ...(context.expectedDocument && { expectedRevision: context.expectedDocument.revision }) } satisfies DeliveryExportRequest)
    : await service.save({ ...common, baseRevision: target.revision })
  return documentDeliveryReceiptResult(receipt)
}

export async function executeTaskFinishDelivery(service: DocumentDeliveryServicePort, context: TaskFinishDeliveryContext,
  raw: unknown): Promise<ToolResult> {
  const parsed = taskFinishDeliverySchema.safeParse(raw)
  if (!parsed.success) return { kind: 'error', code: 'invalid-input', message: '保存或导出参数无效：' + parsed.error.issues.map(issue => issue.message).join('；') }
  const known = await service.lookup(context)
  if (known) return documentDeliveryReceiptResult(known)
  context.signal?.throwIfAborted()
  const target = await context.current(parsed.data.target)
  if (!target) return { kind: 'error', code: 'target-not-found', message: '当前目标文档不存在或没有写入授权' }
  return executeResolvedDocumentDelivery(service, context, target, parsed.data)
}

export async function executeDocumentDeliveryTool(
  service: DocumentDeliveryServicePort, context: DocumentDeliveryToolContext,
  name: 'file.save' | 'document.export', raw: unknown,
): Promise<ToolResult> {
  const parsed = name === 'file.save' ? fileSaveInputSchema.safeParse(raw)
    : context.expectedDocument && raw && typeof raw === 'object' && 'reuseDestination' in raw
      ? bundledExport.safeParse(raw) : documentExportInputSchema.safeParse(raw)
  if (!parsed.success) return { kind: 'error', code: 'invalid-input',
    message: name === 'document.export' && raw && typeof raw === 'object' && 'format' in raw
      && !documentExportInputSchema.shape.format.safeParse(raw.format).success
      ? 'GLX 工程支持 html-offline、html-online、web-package、mp4、gif，独立 HTML 支持 html-offline、web-package、mp4、playback-html、gif。GIF 用 options.startTime 和 duration 选段，默认循环无声。原件保存请使用 file.save。'
      : '保存或导出参数无效：' + parsed.error.issues.map(issue => issue.message).join('；') }
  const existing = await service.lookup({ runId: context.runId, operationId: context.operationId, requestDigest: context.requestDigest })
  if (existing) return documentDeliveryReceiptResult(existing)
  context.signal?.throwIfAborted()
  const target = await context.resolveHandle('target' in parsed.data ? parsed.data.target : undefined, 'write')
  if (!target) return { kind: 'error', code: 'target-not-found', message: '目标文档不存在或没有写入授权' }
  const expected = context.expectedDocument
  // Saving must still address the current draft. A pinned reader can export
  // the exact retained revision even after the author continued editing it.
  if (expected && (target.documentId !== expected.documentId || target.epoch !== expected.epoch
    || name === 'file.save' && target.revision !== expected.revision))
    return { kind: 'error', code: 'save-version-changed', message: name === 'document.export'
      ? '工程在保存后有改动，未导出其他版本。' : '文档已不是验收时确认的版本，未保存；请重新读取并确认后保存' }
  const delivery: TaskFinishDelivery = parsed.data
  return executeResolvedDocumentDelivery(service, context, target, name === 'document.export'
    ? { ...delivery, format: delivery.format ?? 'html-offline' } : delivery)
}
