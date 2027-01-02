import path from 'node:path'
import type { AgentFileContext } from '../../../core/tools/AgentFileTools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostService } from '../DocumentHostService'
import { htmlWebPackage } from './htmlWebPackage'
import { portableHtmlWarnings, preparePortableHtml } from '../htmlImport/preparePortableHtml'
import { packageHtmlModules } from '../htmlImport/packagedModules'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'
import { readViteExportProject, usesViteTransforms } from '../htmlImport/viteExport'
import { sourceResourceFiles } from '../documentSourceResources'
import { htmlNavigationPaths } from '../selectedExport'

// Only saved-revision delivery is pinned to the old table. A dirty script
// can legitimately change both the bytes and the set of imported files.
export function htmlCaptureStatus(host: DocumentHostService, snapshot: DocumentSnapshot,
  captured: ReadonlyMap<string, Uint8Array>) {
  const base = snapshot.binding.kind === 'file' ? path.dirname(snapshot.binding.path) : undefined
  let draft = snapshot.dirty
  if (base) for (const [name, bytes] of captured) {
    const session = host.registry.findOpenFile(path.resolve(base, name))
    if (!session?.readIdentity().dirty) continue
    const { model } = session.read()
    if (model.kind !== 'text' || Buffer.compare(Buffer.from(model.source), bytes)) return 'mismatch'
    draft = true
  }
  if (draft) return 'draft'
  const saved = sourceResourceFiles(snapshot.model.resources)
  if (saved.size !== captured.size) return 'mismatch'
  for (const [name, expected] of saved) {
    const actual = captured.get(name)
    if (!actual || Buffer.compare(actual, expected)) return 'mismatch'
  }
  return 'saved'
}

/** Use the same current document and local dependency capture as manual
 * export. A grant to a single external file gives no access to neighbours.
 * The interactive Vite fallback is intentionally left to the author. */
export async function buildHtmlDocumentDelivery(host: DocumentHostService, snapshot: DocumentSnapshot, access?: AgentFileContext,
  options?: { archive?: boolean; readerProfile?: 'safe' | 'enhanced'; signal?: AbortSignal }) {
  const { documentId, epoch, revision, model, binding } = snapshot
  if (model.kind !== 'text' || access?.permission === 'read-only') throw new Error('请先选择已授权的 HTML 文档。')
  const base = binding.kind === 'file' ? path.dirname(binding.path) : undefined
  let inRoot = !base
  if (base && access) {
    try { await host.agentFiles.authorizeTaskInput(access, base); inRoot = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'file-not-authorized') throw error }
  }
  const text = model.source
  const captured = inRoot
    ? await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
      bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
    : { filename: 'index.html', text, closure: await captureHtmlClosure({ html: text, portableData: true,
      readRelative: async relative => {
        if (!access || !base) return
        return (await host.agentFiles.readCurrentMaterial(access, path.resolve(base, relative))).bytes
      } }) }
  const warnings: string[] = []
  // Only the interactive exporter can ask the author to run the project.
  // A single-file grant does not cover the neighbouring manifest.
  if (binding.kind === 'file' && (inRoot
    ? await readViteExportProject(binding.path, captured.closure)
    : path.basename(binding.path).toLowerCase() === 'index.html' && usesViteTransforms(captured.closure, 'single-file', warnings)))
    throw new Error('这个网页需要 Vite 构建，尚未导出。请在网页标签中点击“导出离线网页”，确认构建或选择已有构建。')
  let archive
  if (options?.archive) {
    const missing = captured.closure.diagnostics.find(issue => issue.code === 'missing-relative-resource' || issue.code === 'resource-read')
    if (missing) throw new Error('网页包缺少文件 ' + missing.reference)
    const held = sourceResourceFiles(model.resources)
    const readFile = async (relative: string) => {
      if (held.has(relative)) return held.get(relative)
      if (!access || !base) return
      return (await host.agentFiles.readCurrentMaterial(access, path.resolve(base, relative))).bytes
    }
    const readModule = (files: ReadonlyMap<string, Uint8Array>) => async (filePath: string) => {
      const bytes = files.get(filePath) ?? await readFile(filePath).catch(() => undefined)
      return bytes ? new TextDecoder().decode(bytes) : captured.closure.modules?.[filePath]
    }
    const entryPath = binding.kind === 'file' ? binding.path : undefined
    const topHtml = await packageHtmlModules(captured.text, undefined, entryPath, {
      readModule: readModule(captured.closure.siblingFiles),
    })
    archive = await htmlWebPackage(topHtml, captured.closure.siblingFiles, readFile,
      (subPath, subHtml, files) => packageHtmlModules(subHtml, undefined,
        base ? path.resolve(base, subPath) : entryPath, {
          baseDir: path.posix.dirname(subPath) === '.' ? '' : path.posix.dirname(subPath),
          readModule: readModule(files),
        }))
    if (archive.launcher) warnings.push('解压后请双击“' + archive.launcher + '”打开，关闭命令窗口即可停止本地服务。')
    warnings.push(...archive.warnings, ...portableHtmlWarnings(captured.closure))
  }
  const bytes = archive?.bytes ?? await preparePortableHtml(captured, warnings, options)
  // Describe this exact capture after successful packaging. Never reread the workspace
  // or infer runtime behaviour from the absence of unresolved static references.
  const files = archive?.files ?? captured.closure.siblingFiles
  const sample = [...files.keys()].slice(0, 6).map(name => name.length > 48 ? '…' + name.slice(-47) : name)
  const names = sample.length ? '（' + sample.join('、') + (files.size > sample.length ? '等' : '') + '）' : ''
  const offlineHtml = archive ? `网页包包含 index.html 和 ${files.size} 个相对文件${names}。解压后双击 ${archive.launcher ?? 'index.html'}。` : warnings.length
    ? `已内嵌 ${files.size} 个本地依赖${names}。静态分析发现 ${warnings.length} 项提示，请查看 warnings 并核对运行效果。`
    : `已内嵌 ${files.size} 个本地依赖${names}。静态分析未发现需联网的资源，运行效果须另行验证。`
  // A normal export can use open drafts. A host delivery pinned to a saved
  // revision must also check the bytes actually captured from those drafts.
  const matchesSavedSources = () => htmlCaptureStatus(host, snapshot, files) === 'saved'
  const sourcePaths = base ? Array.from(files.keys(), name => path.resolve(base, name)) : []
  const navigationPaths = binding.kind === 'file' ? htmlNavigationPaths(binding.path, captured.text, files) : []
  return { bytes, warnings, offlineHtml, matchesSavedSources, sourcePaths, navigationPaths }
}
