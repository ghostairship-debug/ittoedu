import path from 'node:path'
import type { AgentFileContext } from '../../../core/tools/AgentFileTools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostService } from '../DocumentHostService'
import { portableHtmlWarnings, preparePortableHtml } from '../htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'
import { readViteExportProject, usesViteTransforms } from '../htmlImport/viteExport'
import { sourceResourceFiles } from '../documentSourceResources'
import { htmlNavigationPaths } from '../selectedExport'

/** Use the same current document and local dependency capture as manual
 * export. A grant to a single external file gives no access to neighbours.
 * The interactive Vite fallback is intentionally left to the author. */
export async function buildHtmlDocumentDelivery(host: DocumentHostService, snapshot: DocumentSnapshot, access?: AgentFileContext,
  options?: { readerProfile?: 'safe' | 'enhanced'; signal?: AbortSignal }) {
  const { documentId, epoch, revision, model, binding } = snapshot
  if (model.kind !== 'text' || access?.permission === 'read-only') throw new Error('请先选择已授权的 HTML 文档。')
  const base = binding.kind === 'file' ? path.dirname(binding.path) : undefined
  let inRoot = !base
  if (base && access) {
    try { await host.agentFiles.authorizeTaskInput(access, base); inRoot = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'file-not-authorized') throw error }
  }
  const captured = inRoot
    ? await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
      bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
    : { filename: 'index.html', text: model.source, closure: await captureHtmlClosure({ html: model.source, portableData: true,
      readRelative: async relative => {
        if (!access || !base) return
        return (await host.agentFiles.readCurrentMaterial(access, path.resolve(base, relative))).bytes
      } }) }
  const warnings = portableHtmlWarnings(captured.closure)
  // Only the interactive exporter can ask the author to run the project.
  // A single-file grant does not cover the neighbouring manifest.
  if (binding.kind === 'file' && (inRoot
    ? await readViteExportProject(binding.path, captured.closure)
    : path.basename(binding.path).toLowerCase() === 'index.html' && usesViteTransforms(captured.closure, 'single-file', warnings)))
    throw new Error('这个网页需要 Vite 构建，尚未导出。请在网页标签中点击“导出离线网页”，确认构建或选择已有构建。')
  const bytes = await preparePortableHtml(captured, warnings, options)
  // Describe this exact capture after successful packaging. Never reread the workspace
  // or infer runtime behaviour from the absence of unresolved static references.
  const files = captured.closure.siblingFiles
  const sample = [...files.keys()].slice(0, 6).map(name => name.length > 48 ? '…' + name.slice(-47) : name)
  const names = sample.length ? '（' + sample.join('、') + (files.size > sample.length ? '等' : '') + '）' : ''
  const offlineHtml = warnings.length
    ? `已内嵌 ${files.size} 个本地依赖${names}。静态分析发现 ${warnings.length} 项提示，请查看 warnings 并核对运行效果。`
    : `已内嵌 ${files.size} 个本地依赖${names}。静态分析未发现需联网的资源，运行效果须另行验证。`
  // A normal export can use open drafts. A host delivery pinned to a saved
  // revision must also check the bytes actually captured from those drafts.
  function matchesSavedSources() {
    const files = sourceResourceFiles(model.resources)
    if (files.size !== captured.closure.siblingFiles.size) return false
    for (const [name, expected] of files) {
      const actual = captured.closure.siblingFiles.get(name)
      if (!actual || Buffer.compare(actual, expected) !== 0
        || base && host.registry.findOpenFile(path.resolve(base, name))?.readIdentity().dirty) return false
    }
    return true
  }
  const sourcePaths = base ? Array.from(files.keys(), name => path.resolve(base, name)) : []
  const navigationPaths = binding.kind === 'file' ? htmlNavigationPaths(binding.path, captured.text, files) : []
  return { bytes, warnings, offlineHtml, matchesSavedSources, sourcePaths, navigationPaths }
}
