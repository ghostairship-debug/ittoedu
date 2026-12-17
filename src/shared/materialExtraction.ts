/** Extracted material is evidence of available content, never evidence of model reading. */
export interface MaterialFragment {
  id: string
  kind: 'text' | 'table' | 'image' | 'formula'
  locator: { part: string; page?: number; paragraph?: number }
  text?: string
  assetId?: string
}
export interface MaterialExtraction {
  version: 1
  extractorVersion: string
  format: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'text' | 'image'
  fragments: MaterialFragment[]
  assets: { id: string; mime: string; bytes: Uint8Array }[]
  gaps: { locator: MaterialFragment['locator']; reason: string; resolution?: { kind: 'read-page-image'; assetId: string } }[]
}
/** Batch size keeps extraction resumable; it is not a document page or byte quota. */
export const MATERIAL_EXTRACTION_LIMITS = { pages: 32 } as const

export interface LessonMaterialTarget { lessonId: string; rootPath: string }
export interface LessonMaterialRecord {
  version: 1
  id: string
  lessonId: string
  title: string
  createdAt: number
  sourceVersion: string
  extractionVersion: string
  sourcePath: string
  format: MaterialExtraction['format']
  extractorVersion: string
  fragments: MaterialFragment[]
  assets: { id: string; mime: string; path: string; version: string }[]
  gaps: MaterialExtraction['gaps']
}
export interface LessonMaterialRead {
  materialId: string
  sourceVersion: string
  extractionVersion: string
  readAt: number
  fragments: MaterialFragment[]
  assets: MaterialExtraction['assets']
}
export interface LessonMaterialList {
  records: LessonMaterialRecord[]
  diagnostics: { id: string; code: string; message: string }[]
}

/** A page is consumed before the next PDF page is rasterized. Not a persisted format. */
export interface PdfMaterialPage { page: number; total: number; material: MaterialExtraction }
export interface PdfMaterialSummary { streamed: true; totalPages: number; selectedPages: { from: number; to: number } }
