/** Source fields read by the HTML parser. The caller owns all other document data. */
export interface HtmlModuleDocument {
  html: string
  modules?: Record<string, string>
  /** Only files whose rewritten resource URLs differ from the common source, keyed by parser document. */
  moduleOverrides?: Record<string, Record<string, string>>
}

/** A compiler receives the document's source files and local resolution scopes. */
export interface ModuleCompilationInput {
  entry: string
  files: Readonly<Record<string, string>>
  moduleEntries?: readonly string[]
  htmlModuleBindings?: Readonly<Record<string, string>>
  htmlModuleDocuments?: readonly {
    namespace: string
    entries: readonly string[]
    bindings: Readonly<Record<string, string>>
    overrides?: Readonly<Record<string, string>>
  }[]
  options?: { preserveModules?: boolean; sourceMap?: boolean; minify?: boolean }
}

export interface CompiledJavaScriptModule {
  code: string
  /** String literal ranges in the emitted code. */
  imports: Array<{ start: number; end: number; path: string }>
  /** Local import.meta.url targets are graph dependencies too. */
  moduleUrls?: string[]
}

export interface ModuleCompilationDiagnostic {
  stage: 'compile' | 'load'
  severity: 'error' | 'warning'
  message: string
  file?: string
  line?: number
  column?: number
  lineText?: string
}

export type ModuleCompilationResult =
  | { status: 'ready'; artifact: { modules?: Record<string, CompiledJavaScriptModule>; diagnostics: readonly ModuleCompilationDiagnostic[] } }
  | { status: 'failed'; diagnostics: readonly ModuleCompilationDiagnostic[] }
