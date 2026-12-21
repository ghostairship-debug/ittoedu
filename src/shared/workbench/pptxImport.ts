import { z } from 'zod'
import type { DocumentModel } from './document'
import { SLIDE_CANVAS_MAX, SLIDE_CANVAS_MIN, SLIDE_CANVAS_PRESETS, type SlideCanvasSize } from '../slideCanvas'

/** Physical units cancel out. Desktop inspections use points, the isolated parser uses EMU. */
export function fitPptxCanvas(width: number, height: number): SlideCanvasSize {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error('页面宽高必须大于零')
  const ratio = width / height
  const preset = SLIDE_CANVAS_PRESETS.find(candidate => Math.abs(candidate.width / candidate.height - ratio) < 0.01)
  if (preset) return { width: preset.width, height: preset.height }
  const fit = (value: number) => Math.max(SLIDE_CANVAS_MIN, Math.min(SLIDE_CANVAS_MAX, Math.round(value)))
  return ratio >= 1 ? { width: 1280, height: fit(1280 / ratio) } : { width: fit(1280 * ratio), height: 1280 }
}

export interface PptxImportIssue { page?: number; type: string; message: string }
export interface PreparedPptxCourse { model: Extract<DocumentModel, { kind: 'text' }>; suggestedName: string; issues: readonly PptxImportIssue[] }

const common = { requestId: z.uuid(), bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array), filename: z.string().min(1) }
export const pptxImportBuildSchema = z.object({ ...common, mode: z.literal('course') }).strict()
export type PptxImportBuildInput = z.infer<typeof pptxImportBuildSchema>
export const pptxImportCancelSchema = z.object({ requestId: z.uuid() }).strict()
export type PptxImportBuildResult = { mode: 'course'; course: PreparedPptxCourse }
export type PptxImportConversionInput = PptxImportBuildInput
export type PptxImportConversionReply =
  | { requestId: string; status: 'converted'; mode: 'course'; canvas: SlideCanvasSize; issues?: PptxImportIssue[] }
  | { requestId: string; status: 'failed'; reason: string }
