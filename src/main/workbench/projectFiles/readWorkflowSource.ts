import { promises as fs } from 'node:fs'
import path from 'node:path'
import { marked } from 'marked'
import type { ToolRunGrant } from '../../../shared/workbench/tools'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import { applyPageDraftStyle } from '../../../shared/html/pageDraftStyle'
import { captureHtmlDirectoryClosure, readHtmlClosure, resolveSourceInputPath } from '../htmlImport/readHtmlClosure'
import type { WorkflowSource } from '../../../shared/workbench/toolPorts'
import type { ImportDiagnostic } from '../../../core/htmlImport/types'
import { readSourceClosure } from './sourceClosure'

function repairable(issues: ImportDiagnostic[]) {
  return issues.map(issue => ({ ...issue, repairable: true as const }))
}

const TEXT = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.md', '.markdown', '.txt', '.svg', '.vue'])
const SOURCE = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])

async function resolveProjectSourcePath(from: string, fileAccess: ToolRunGrant['fileAccess']) {
  const relativeRoot = fileAccess?.workspaceRoot ?? fileAccess?.assemblyRoot
  if (!fileAccess || !relativeRoot && (!fileAccess.assemblyReadRoots?.length || !path.isAbsolute(from)))
    throw new Error('按路径应用内容需要本任务的工作空间或装配目录。')
  const root = fileAccess.workspaceRoot ? (await resolveSourceInputPath(fileAccess.workspaceRoot)).filename : undefined
  const selected = await resolveSourceInputPath(relativeRoot ? path.resolve(relativeRoot, from) : from), filename = selected.filename
  const assemblyRoots = await Promise.all([...new Set([fileAccess.assemblyRoot, ...fileAccess.assemblyReadRoots ?? []]
    .filter((value): value is string => !!value))].map(async directory => (await resolveSourceInputPath(directory)).filename))
  const assemblyRoot = assemblyRoots.filter(directory => isInsideRoot(directory, filename)).sort((left, right) => right.length - left.length)[0]
  // These grants name individual run roots. Never join them through the common runs directory.
  const resourceRoot = assemblyRoot ?? (fileAccess.permission === 'full' ? path.parse(filename).root
    : root && isInsideRoot(root, filename) ? root : undefined)
  if (!resourceRoot) throw new Error('内容源文件位于本任务授权工作空间外，且不属于已提供的装配目录。')
  return { selected, resourceRoot }
}

/** Speaker notes stay in the current script. Only extracted screens enter media admission. */
export async function readPresentationScriptFile(from: string, fileAccess: ToolRunGrant['fileAccess'],
  currentSource?: (filename: string) => Promise<string | undefined>): Promise<{ markdown: string; directory: string }> {
  const { selected } = await resolveProjectSourcePath(from, fileAccess)
  if (!/\.(?:md|markdown)$/i.test(selected.filename)) throw new Error('pagesFrom 需要指向 Markdown 呈现脚本。')
  const opened = await currentSource?.(selected.filename)
  if (opened === undefined && selected.missing) throw selected.missing
  const markdown = opened ?? new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(selected.filename))
  return { markdown, directory: path.dirname(selected.filename) }
}

/** An inline page has no source file. Its explicit asset directory supplies only referenced local dependencies. */
export async function readInlinePageDraftInput(input: {
  content: string; assetBase: string; fileAccess: ToolRunGrant['fileAccess']
  currentSource?(filename: string): Promise<string | undefined>
  signal?: AbortSignal
}): Promise<WorkflowSource> {
  input.signal?.throwIfAborted()
  const { selected, resourceRoot } = await resolveProjectSourcePath(input.assetBase, input.fileAccess)
  // Resolve the permitted directory first, but let the parser identify what this page actually needs.
  const closure = await captureHtmlDirectoryClosure({ html: input.content, base: selected.filename, root: resourceRoot,
    currentSource: input.currentSource })
  const missing = new Set(closure.diagnostics.flatMap(issue => issue.reference &&
    (issue.code === 'missing-relative-resource' || issue.code === 'missing-relative-directory') ? [issue.reference] : []))
  let diagnostics = closure.diagnostics
  if (missing.size && (selected.missing || !(await fs.stat(selected.filename)).isDirectory())) {
    // Bound paths can be other documents or generic lesson-store names such as original.png.
    // Only the authored relative path identifies a resource for this page.
    diagnostics = diagnostics.filter(issue => issue.code !== 'resource-read' || !issue.reference || !missing.has(issue.reference))
      .map(issue => issue.code === 'missing-relative-resource' || issue.code === 'missing-relative-directory'
        ? { ...issue, message: `素材目录“${input.assetBase}”不可用，已保留引用“${issue.reference}”。请在本页补入素材或修正引用。装配时请将 assetBase 指向实际素材目录，工作区根目录可填“.”。` }
        : issue)
  }
  input.signal?.throwIfAborted()
  return { filename: 'page.html', text: input.content, bytes: new TextEncoder().encode(input.content),
    siblingFiles: closure.siblingFiles, diagnostics: repairable(diagnostics) }
}

/** Read-only source admission shares the task's actual file access and realpath closure. */
export async function readWorkflowSource(input: {
  from: string
  currentWorkbook?(filename: string): Promise<Uint8Array | undefined>
  fileAccess: ToolRunGrant['fileAccess']
  /** Host capture wins over disk; sourceHtml can be a captured independent page. */
  sourceHtml?: string
  sharedCss?: string
  currentSource?(filename: string): Promise<string | undefined>
  signal?: AbortSignal
}): Promise<WorkflowSource> {
  const { signal } = input
  signal?.throwIfAborted()
  const { selected, resourceRoot } = await resolveProjectSourcePath(input.from, input.fileAccess)
  const filename = selected.filename
  const extension = path.extname(filename).toLowerCase()
  const html = extension === '.html' || extension === '.htm'
  const opened = TEXT.has(extension) && (!html || input.sourceHtml === undefined || selected.missing)
    ? await input.currentSource?.(filename) : undefined
  const workbook = extension === '.xlsx' ? await input.currentWorkbook?.(filename) : undefined
  if (selected.missing && opened === undefined && !workbook) throw selected.missing
  const current = html && input.sourceHtml !== undefined ? input.sourceHtml : opened
  const bytes = workbook ?? (current === undefined ? new Uint8Array(await fs.readFile(filename, { signal })) : new TextEncoder().encode(current))
  const text = current ?? (html ? decodeHtmlSource(bytes).text : TEXT.has(extension) ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : undefined)
  if (html) {
    const styled = applyPageDraftStyle(text!, input.sharedCss)
    const closure = await readHtmlClosure({ htmlPath: filename, rootDir: resourceRoot,
      sourceHtml: styled, portableData: true, currentSource: input.currentSource })
    signal?.throwIfAborted()
    return { filename, bytes, text: styled, siblingFiles: closure.siblingFiles, diagnostics: repairable(closure.diagnostics) }
  }
  if (extension === '.css' || extension === '.md' || extension === '.markdown') {
    const closure = await readHtmlClosure({ htmlPath: filename, rootDir: resourceRoot,
      sourceHtml: extension === '.css' ? `<style>${text ?? ''}</style>` : await marked.parse(text ?? '', { async: false }), currentSource: input.currentSource })
    signal?.throwIfAborted()
    return { filename, bytes, text, siblingFiles: closure.siblingFiles, diagnostics: repairable(closure.diagnostics) }
  }
  if (SOURCE.has(extension) && text !== undefined) {
    const closure = await readSourceClosure({ filename,
      rootDir: resourceRoot, bytes, text, signal, currentSource: input.currentSource })
    signal?.throwIfAborted()
    return { filename, bytes, text, sourceEntry: closure.entry, siblingFiles: closure.files, diagnostics: repairable(closure.diagnostics) }
  }
  signal?.throwIfAborted()
  return { filename, bytes, ...(text !== undefined ? { text } : {}) }
}
