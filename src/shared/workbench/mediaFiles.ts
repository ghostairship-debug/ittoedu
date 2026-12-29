import { z } from 'zod'

/** Issued by the existing file owner. A changed path/binding or disk version invalidates it. */
export interface FileArtifactBinding { path: string; fileVersion: string; bindingVersion: number }
export interface MediaArtifactBindingChanged { before: FileArtifactBinding; binding: FileArtifactBinding; officeDraftSave?: boolean }

const fraction = z.number().finite().min(0).max(1)
const point = z.object({ x: fraction, y: fraction }).strict()
const rectangle = z.object({ x: fraction, y: fraction, width: fraction.positive(), height: fraction.positive() }).strict()
  .refine(value => value.x + value.width <= 1.000001 && value.y + value.height <= 1.000001, '选区超出页面')
const color = z.string().regex(/^#[\da-f]{6}$/i)
const quarterTurn = z.union([z.literal(90), z.literal(180), z.literal(270)])
const pageIndex = z.number().int().nonnegative()
const adjustment = z.number().finite().min(0).max(2)
const margin = z.number().int().min(0).max(4096)
const block = z.number().int().min(2).max(160)
// A painted mask is one gesture, even when it contains several disjoint areas.
const rectangles = z.array(rectangle).min(1)
export const maxPlacedImageBytes = 24 * 1024 * 1024
export const maxEditedImagePixels = 64_000_000
const placedImageBytes = z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= maxPlacedImageBytes)
export const mediaFileOperationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('glb.move'), node: z.number().int().nonnegative(),
    translation: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]) }).strict(),
  z.object({ type: z.literal('image.crop'), rectangle }).strict(),
  z.strictObject({ type: z.literal('image.recolor'), from: color, to: color, tolerance: z.int().min(0).max(255), rectangles: rectangles.optional() }),
  z.strictObject({ type: z.literal('image.resample'), width: z.int().positive(), height: z.int().positive() })
    .refine(op => op.width * op.height <= maxEditedImagePixels, '重采样后图片超过 6400 万像素，请缩小尺寸。'),
  z.strictObject({ type: z.literal('image.restore') }),
  z.object({ type: z.literal('image.rotate'), degrees: quarterTurn }).strict(),
  z.object({ type: z.literal('image.flip'), direction: z.enum(['horizontal', 'vertical']) }).strict(),
  z.object({ type: z.literal('image.adjust'), brightness: adjustment, saturation: adjustment, contrast: adjustment,
    hue: z.number().int().min(-180).max(180), rectangles: rectangles.optional() }).strict(),
  z.object({ type: z.literal('image.expand'), left: margin, top: margin, right: margin, bottom: margin, color,
    fill: z.enum(['background', 'copy', 'mirror']) }).strict().refine(op => op.left + op.top + op.right + op.bottom > 0),
  z.object({ type: z.literal('image.mosaic'), points: z.array(point).min(1).max(100000),
    strokeWidth: fraction.positive().max(0.4), block }).strict(),
  z.object({ type: z.literal('image.mosaic-region'), rectangles, block }).strict(),
  z.object({ type: z.literal('image.place'), rectangle, fit: z.enum(['contain', 'cover', 'fill']), opacity: fraction.positive(), bytes: placedImageBytes }).strict(),
  z.strictObject({ type: z.literal('image.replace-pixels'), bytes: placedImageBytes,
    expansion: z.strictObject({ left: margin, right: margin, top: margin, bottom: margin }).optional() }),
  // An embedded editor resolves this draft step to an original-file rebind,
  // never a resampled overlay on the previous bitmap.
  z.strictObject({ type: z.literal('image.replace-original'), filename: z.string().min(1),
    mimeType: z.string().min(1), bytes: z.instanceof(Uint8Array) }),
  z.object({ type: z.literal('image.rectangle'), rectangle, color, strokeWidth: z.number().finite().positive().max(0.1) }).strict(),
  z.object({ type: z.literal('image.ink'), points: z.array(point).min(2), color, strokeWidth: z.number().finite().positive().max(0.1) }).strict(),
  z.object({ type: z.literal('pdf.move-page'), from: pageIndex, to: pageIndex }).strict(),
  z.object({ type: z.literal('pdf.delete-page'), page: pageIndex }).strict(),
  z.object({ type: z.literal('pdf.rotate-page'), page: pageIndex, degrees: quarterTurn }).strict(),
  z.object({ type: z.literal('pdf.highlight'), page: pageIndex, rectangle, color }).strict(),
  z.object({ type: z.literal('pdf.highlight-region'), page: pageIndex, rectangles, color }).strict(),
  z.object({ type: z.literal('pdf.ink'), page: pageIndex, points: z.array(point).min(2), color,
    strokeWidth: z.number().finite().positive().max(0.1) }).strict(),
])
/** Image and page coordinates follow preceding edits. GLB positions are absolute in the node's parent space. */
export type MediaFileOperation = z.infer<typeof mediaFileOperationSchema>
export type MediaPoint = z.infer<typeof point>
export type MediaRectangle = z.infer<typeof rectangle>

export type MediaFileContent =
  | { kind: 'glb'; bytes: Uint8Array; mimeType: 'model/gltf-binary'; editable: true }
  | { kind: 'image'; bytes: Uint8Array; mimeType: string; width: number; height: number; editable: boolean; editReason?: string }
  | { kind: 'pdf'; bytes: Uint8Array; mimeType: 'application/pdf'; pages: Array<{ width: number; height: number; rotation: number }>; editable: true }
export interface MediaFileSnapshot { binding: FileArtifactBinding; content: MediaFileContent }
export interface MediaFileDraftInput { binding: FileArtifactBinding; operations: readonly MediaFileOperation[] }

export const fileArtifactBindingSchema = z.object({ path: z.string().min(1), fileVersion: z.string().min(1), bindingVersion: z.number().int().positive() }).strict()
const edit = { binding: fileArtifactBindingSchema, operations: z.array(mediaFileOperationSchema) }
export const mediaFileDraftInputSchema = z.object(edit).strict()
export const mediaFilesRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('media-file.preview-image'), bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array), ...edit }).strict(),
  z.object({ type: z.literal('media-file.open'), workspaceId: z.string().min(1), entryId: z.string().min(1) }).strict(),
  z.object({ type: z.literal('media-file.open-path'), path: z.string().min(1) }).strict(),
  z.object({ type: z.literal('media-file.preview'), ...edit }).strict(),
  z.object({ type: z.literal('media-file.save'), ...edit }).strict(),
  z.object({ type: z.literal('media-file.reload'), binding: fileArtifactBindingSchema }).strict(),
])
export type MediaFilesRequest = z.infer<typeof mediaFilesRequestSchema>
export interface MediaFileEditorPort {
  /** End only this derived preview; formal file data remains owned by Main. */
  release?(binding: FileArtifactBinding): Promise<void> | void
  preview(binding: FileArtifactBinding, operations: readonly MediaFileOperation[]): Promise<MediaFileSnapshot>
  save(binding: FileArtifactBinding, operations: readonly MediaFileOperation[]): Promise<MediaFileSnapshot>
  saveAs?(binding: FileArtifactBinding, operations: readonly MediaFileOperation[]): Promise<MediaFileSnapshot | null>
  /** Explicit discard/reload must obtain a fresh binding from the file owner. */
  reload(binding: FileArtifactBinding): Promise<MediaFileSnapshot>
}
