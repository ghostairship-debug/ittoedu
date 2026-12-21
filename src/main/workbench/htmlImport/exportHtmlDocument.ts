import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { UserFacingError } from '../../../shared/errors'
import type { HtmlDocumentExportRequest } from '../../../shared/workbench/htmlDocumentExport'
import { writeHtmlFile } from '../../fileDialogs'
import type { DocumentHostService } from '../DocumentHostService'
import { captureViteExport, type HtmlBuildControl } from './viteExport'
import { portableHtmlWarnings, preparePortableHtml } from './preparePortableHtml'

export async function exportHtmlDocument(window: BrowserWindow, documents: DocumentHostService,
  input: HtmlDocumentExportRequest, control?: HtmlBuildControl) {
  const capture = (build?: string, frozenEntry?: string) => documents.captureHtmlExport(input, build, frozenEntry).catch(error => {
    throw new UserFacingError('未能读取网页当前稿', error instanceof Error ? error.message : '文档不可用。', '请确认网页及所需文件仍可用后重试。')
  })
  let captured = await capture(), bytes: Uint8Array
  let build: Awaited<ReturnType<typeof captureViteExport>>
  const warnings: string[] = []
  const options = { readerProfile: input.readerProfile, signal: control?.signal }
  try { bytes = await preparePortableHtml(captured, warnings, options) }
  catch (error) {
    if (!(error instanceof UserFacingError)) throw error
    build = await captureViteExport(window, documents, input, captured.sourcePath, capture, control)
    if (build === undefined) throw error
    if (build === null || control?.signal.aborted) return null
    captured = build.captured
    warnings.length = 0
    bytes = await preparePortableHtml(captured, warnings, options)
  }
  if (control?.signal.aborted) return null
  const { filename, sourcePath, closure } = captured
  const sourcePaths = documents.registry.listIdentities().flatMap(({ binding }) => binding.kind === 'file' ? [binding.path] : [])
  if (sourcePath) {
    sourcePaths.push(sourcePath)
    if (build) sourcePaths.push(build.entry)
    for (const name of closure.siblingFiles.keys()) sourcePaths.push(path.resolve(path.dirname(build?.entry ?? sourcePath), name))
  }
  const result = await writeHtmlFile(window, path.parse(filename).name + ' - 离线.html', {
    bytes, sourcePaths, existingBuildRoot: build?.existingBuildRoot,
  }, sourcePath)
  if (!result) return null
  if (build) warnings.unshift(build.status)
  if (captured.notice) warnings.push((build?.fresh ? '新构建中' : '已有构建中') + captured.notice)
  warnings.push(...portableHtmlWarnings(closure))
  return warnings.length ? { ...result, warning: warnings.join(' ') } : result
}
