import { z } from 'zod'
import { componentAuthorRecordSchema } from '../html/preview/contracts'
import { authorInlineGraphic } from '../html/inlineGraphic'
import type { ImageJobSnapshot } from './images'
import type { DocumentOperationResult } from './document'
import type { AssetSource } from '../contracts/media-v1'
const id = z.string().min(1).max(512), index = z.number().int().nonnegative()
const owner = { workspaceId: id, conversationId: id, runId: id, jobId: id }
const choiceRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('job'), ...owner, resourceId: id }).strict(),
  z.object({ kind: z.literal('workspace'), workspaceId: id, resourceId: id }).strict(),
])
export interface WorkspaceImageChoice {
  ref: z.infer<typeof choiceRef>
  kind: ImageJobSnapshot['operation'] | 'search' | 'agent'
  width: number
  height: number
  source?: AssetSource
}
export const imageApplyTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('glx-page'), pageId: id }),
  z.strictObject({ kind: z.literal('glx-block'), pageId: id, blockId: id }),
  z.strictObject({ kind: z.literal('html-author-field'), authorKey: id, field: z.literal('src'),
    record: componentAuthorRecordSchema.refine(record => record.kind === 'image' && !authorInlineGraphic(record), '请选择一张可替换的图片'),
    source: z.strictObject({ from: index, to: index, quote: z.enum(['"', "'", '']).optional() }).refine(value => value.to >= value.from).optional() }),
])
export const imageApplyCaptureSchema = z.object({ documentId: id, epoch: id, revision: index, address: imageApplyTargetSchema, label: z.string().min(1).max(1024) }).strict()
export type ImageApplyCapture = z.infer<typeof imageApplyCaptureSchema>
export const imageInsertionFrameSchema = z.object({
  x: z.number().finite(), y: z.number().finite(),
  width: z.number().finite().positive(), height: z.number().finite().positive(),
}).strict()
export type ImageInsertionFrame = z.infer<typeof imageInsertionFrameSchema>
const editorInput = z.strictObject({
  type: z.literal('from-editor'), workspaceId: id, conversationId: id, documentId: id, actionId: z.uuid(),
  mode: z.enum(['retouch', 'remove', 'cutout', 'expand', 'style', 'generate']),
  prompt: z.string().trim().max(32000),
  quality: z.enum(['auto', 'low', 'medium', 'high']),
  expandPercent: z.number().int().min(5).max(50).optional(),
  // Only compare the displayed route. Credentials and actual selection stay in Main.
  route: z.strictObject({ connectionId: id, connectionRevision: index, model: id }),
})
const editorRequest = editorInput.extend({ image: z.instanceof(Uint8Array).optional(), mask: z.instanceof(Uint8Array).optional() })
export const imageEditorReceiptSchema = editorInput.extend({ imageDigest: id.optional(), maskDigest: id.optional() })
export type ImageEditorRequest = z.infer<typeof editorRequest>
export const imageResultsRequestSchema = z.discriminatedUnion('type', [
  editorRequest,
  z.object({ type: z.literal('choices'), workspaceId: id }).strict(),
  z.object({ type: z.literal('read-choice'), ref: choiceRef, thumbnail: z.boolean() }).strict(),
  z.object({ type: z.literal('list'), workspaceId: id, conversationId: id }).strict(),
  z.object({ type: z.literal('read'), ...owner }).strict(),
  z.object({ type: z.literal('stop'), ...owner }).strict(),
  z.object({ type: z.literal('preview'), ...owner, resourceId: id }).strict(),
  z.object({ type: z.literal('apply'), ...owner, actionId: z.uuid(), resourceId: id, target: imageApplyCaptureSchema, frame: imageInsertionFrameSchema.optional() }).strict(),
  z.object({ type: z.literal('edit'), ...owner, actionId: z.uuid(), resourceId: id, prompt: z.string().trim().min(1).max(32000) }).strict(),
])
export type ImageResultOwner = Omit<Extract<z.infer<typeof imageResultsRequestSchema>, { type: 'read' }>, 'type'>
export interface ImageResultEvent { workspaceId: string; conversationId: string; runId: string; job: ImageJobSnapshot; source: 'builtin' | 'external-mcp'; userRequested?: boolean }
export interface ImageResultView extends ImageResultEvent { applications: { actionId: string; documentId: string; result: DocumentOperationResult }[] }
export interface ImageResultsDesktopAPI {
  fromEditor?(input: Omit<ImageEditorRequest, 'type'>): Promise<ImageResultView>
  choices?(workspaceId: string): Promise<WorkspaceImageChoice[]>
  readChoice?(ref: WorkspaceImageChoice['ref'], thumbnail: boolean): Promise<{ bytes: Uint8Array; mimeType: string }>
  list(input: Pick<ImageResultOwner, 'workspaceId' | 'conversationId'>): Promise<ImageResultView[]>
  read(input: ImageResultOwner): Promise<ImageResultView>
  stop(input: ImageResultOwner): Promise<ImageResultView>
  preview(input: ImageResultOwner & { resourceId: string }): Promise<{ bytes: Uint8Array; mimeType: string; width: number; height: number }>
  apply(input: ImageResultOwner & { actionId: string; resourceId: string; target: ImageApplyCapture; frame?: ImageInsertionFrame }): Promise<DocumentOperationResult>
  edit(input: ImageResultOwner & { actionId: string; resourceId: string; prompt: string }): Promise<ImageResultView>
  subscribe(listener: (event: ImageResultEvent) => void): () => void
}
