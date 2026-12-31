import type { HtmlModuleDocument } from '../../shared/html/modules/contracts'

export interface ExtractedResourceOrigin {
  kind: 'data-uri' | 'relative'
  context: 'html-attr' | 'srcset' | 'css-url' | 'js-string' | 'unknown'
  /** data URI 只保留前 64 个字符。 */
  reference: string
  /** Actual captured member, relative to the entry even for nested scripts. */
  path?: string
}

export interface ExtractedResource {
  /** sha256 hex */
  key: string
  mediaType: string
  bytes: Uint8Array
  origins: ExtractedResourceOrigin[]
}

export interface RemoteReference {
  url: string
  context: 'html-attr' | 'srcset' | 'css-url' | 'js-string' | 'unknown'
  usage: 'image' | 'media' | 'script' | 'stylesheet' | 'font' | 'unknown'
}

/** Identified passive consumers, retained separately from embedded asset delivery URLs. */
export interface HtmlResourceSource {
  url: string
  usage: 'image' | 'media' | 'stylesheet' | 'font'
}

export interface ImportDiagnostic {
  level: 'info' | 'warning' | 'error'
  code: string
  message: string
  reference?: string
  /** UTF-16 offset in the entry HTML for an inline script syntax error. */
  scriptOffset?: number
}

export interface ExtractHtmlResourcesInput {
  /** Save preparation can reuse dependency facts across changes to proven
   * display text. Offsets are for this exact input only. */
  collectTextRanges?: boolean
  /** Standalone webpages can carry literal reads of local data alongside scripts. */
  portableData?: boolean
  /** Pure syntax/proof only, scoped by the caller to one authorized capture. */
  javascriptAnalysisCache?: import('./extractHtmlResources').JavaScriptAnalysisCache
  onJavaScriptAnalysis?(cacheHit: boolean): void
  html: string
  /** 键为相对 HTML 所在目录的规范化路径，`/` 分隔。 */
  siblingFiles?: ReadonlyMap<string, Uint8Array>
  /** References already owned by this same project; never filesystem authority. */
  resourceReferences?: ReadonlyMap<string, { bytes: Uint8Array; mediaType: string }>
  /** The confined capture owner tracks directory reads within this one capture. */
  closedDirectories?: ReadonlySet<string>
  /** Directory enumeration returns the stored spelling, even for a case-insensitive lookup. */
  caseInsensitiveFiles?: boolean
}

export interface ExtractHtmlResourcesResult extends HtmlModuleDocument {
  textRanges?: Array<{ start: number; end: number }>
  /** Actual normalized local dependencies, including unresolved references. */
  localReferences: string[]
  /** CSV and raw text module URLs include their query and fragment. File reads use localReferences. */
  csvImports?: string[]
  /** Portable classic scripts can import alongside ES entries in the same document. */
  classicImports?: Record<string, Record<string, string>>
  resources: ExtractedResource[]
  remoteReferences: RemoteReference[]
  diagnostics: ImportDiagnostic[]
}
