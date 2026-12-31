import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { UserFacingError } from '../../../shared/errors'
import type { HtmlDocumentExportRequest } from '../../../shared/workbench/htmlDocumentExport'
import { writeHtmlFile } from '../../fileDialogs'
import type { DocumentHostService } from '../DocumentHostService'
import { captureViteExport, usesViteTransforms, type HtmlBuildControl } from './viteExport'
import { portableHtmlWarnings, preparePortableHtml } from './preparePortableHtml'
import { htmlNavigationPaths } from '../selectedExport'

type HtmlCapture = Awaited<ReturnType<DocumentHostService['captureHtmlExport']>>

function capturedPaths(page: HtmlCapture, build?: string) {
  const entry = build ?? page.sourcePath
  if (!entry) return []
  return [entry, ...Array.from(page.closure.siblingFiles.keys(), name => path.resolve(path.dirname(entry), name))]
}

export function htmlSourcePaths(documents: DocumentHostService, page: HtmlCapture, build?: string) {
  const paths = capturedPaths(page, build)
  if (build && page.sourcePath) paths.push(page.sourcePath)
  for (const { binding } of documents.registry.listIdentities()) if (binding.kind === 'file') paths.push(binding.path)
  return paths
}

export async function exportHtmlDocument(window: BrowserWindow, documents: DocumentHostService,
  input: HtmlDocumentExportRequest, control?: HtmlBuildControl) {
  const navigationPaths: string[] = []
  const capture = async (build?: string, frozenEntry?: string) => {
    const page = await documents.captureHtmlExport(input, build, frozenEntry).catch(error => {
      throw new UserFacingError('未能读取网页当前稿', error instanceof Error ? error.message : '文档不可用。', '请确认网页及所需文件仍可用后重试。')
    })
    // A build replaces the bytes to package. Both it and the author's
    // original page can have local children that must remain untouched.
    const entry = build ?? page.sourcePath
    if (entry) navigationPaths.push(...htmlNavigationPaths(entry, page.text, page.closure.siblingFiles))
    return page
  }
  const original = await capture()
  let captured = original, bytes: Uint8Array | undefined
  let build: Awaited<ReturnType<typeof captureViteExport>>
  const warnings: string[] = []
  const options = { readerProfile: input.readerProfile, signal: control?.signal }
  let directError: UserFacingError | undefined
  if (!captured.sourcePath || path.basename(captured.sourcePath).toLowerCase() !== 'index.html' || !usesViteTransforms(captured.closure)) {
    try { bytes = await preparePortableHtml(captured, warnings, options) }
    catch (error) {
      if (!(error instanceof UserFacingError)) throw error
      directError = error
    }
  }
  if (!bytes) {
    build = await captureViteExport(window, documents, input, captured.sourcePath, capture, control)
    if (build === null || control?.signal.aborted) return null
    if (build) captured = build.captured
    else if (directError) throw directError
    warnings.length = 0
    bytes = await preparePortableHtml(captured, warnings, options)
  }
  if (control?.signal.aborted) return null
  const { filename, sourcePath, closure } = captured
  const sourcePaths = htmlSourcePaths(documents, captured, build?.entry)
  if (build) sourcePaths.push(...capturedPaths(original))
  const result = await writeHtmlFile(window, path.parse(filename).name + ' - 离线.html', {
    bytes, sourcePaths, navigationPaths, existingBuildRoot: build?.existingBuildRoot, signal: control?.signal,
  }, sourcePath)
  if (!result) return null
  if (build) warnings.unshift(build.status)
  if (captured.notice) warnings.push((build?.fresh ? '新构建中' : '已有构建中') + captured.notice)
  warnings.push(...portableHtmlWarnings(closure))
  return warnings.length ? { ...result, warning: warnings.join(' ') } : result
}
