import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { imageDirectoryEntries } from '../../../core/htmlImport/resourceMedia'
import { cssUrlReferences } from '../../../shared/composition/projectReferences'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { DocumentResources } from '../../../shared/workbench/document'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { childRequirementsBrief } from '../delegation/nativeTaskRequirements'
import { withGlxReaderWindow } from '../delivery/GlxReaderCheck'
import { resourcePath, sourceResourceFiles } from '../documentSourceResources'
import { inspectPosterPage, type PageRenderIssue, type PageRenderReport } from '../glx/posterAssembly'
import { preparePortableHtml } from '../htmlImport/preparePortableHtml'
import { packageHtmlModules, type RawTextReader } from '../htmlImport/packagedModules'
import { captureHtmlClosure, isHtmlDirectoryImage } from '../htmlImport/readHtmlClosure'
import { imageResultReference, inlinePageImages } from '../images/imageResultSources'
import { attachedPageImages, pageImageReader } from './directHtml'
import type { AttachmentService } from '../attachments/AttachmentService'
import type { EffectivePageDraft } from './effectivePageDraft'

/** Workflow workers also run as host-delegated children. A user's own
 * instruction (including a workflow task) is never a source manifest. */
function hasFrozenImageMaterial(record: ExecutionRunRecord) {
  if (!record.delegatedBy) return false
  try {
    const sources = childRequirementsBrief(record, record.delegatedBy.runId)?.sources
    return Array.isArray(sources) && sources.some(source =>
      typeof source?.mimeType === 'string' && (source.mimeType.startsWith('image/')
        || source.mimeType === 'application/octet-stream' && /\.(?:jpe?g|png|webp|gif)$/i.test(String(source.path ?? source.name ?? ''))))
  } catch { return false }
}

type PageImages = { materials?: AttachmentService; assigned?: boolean; original?: DocumentResources; selectedPage?: DocumentResources }
async function standaloneHtmlSource(root: string, file: string, html: string,
  attachments: Awaited<ReturnType<typeof attachedPageImages>> = [], images?: PageImages) {
  let original = images?.selectedPage && sourceResourceFiles(images.selectedPage)
  const selectedImages = new Map(attachments.map(image => [image.path, image]))
  const readRelative = async (reference: string) => {
    if (!isHtmlDirectoryImage(reference)) return
    const target = path.resolve(path.dirname(file), reference)
    if (!isInsideRoot(root, file) || !isInsideRoot(root, target) || path.isAbsolute(reference))
      throw new Error('图片路径越出授权工作空间')
    // An assigned name identifies the picture supplied to the author.
    // For ordinary writes keep existing workspace references authoritative.
    const selected = selectedImages.get(reference)
    if (images?.assigned && selected) return selected.read()
    if (images?.selectedPage && original?.has(reference)) return original.get(reference)
    const relative = path.relative(root, target).split(path.sep).join('/')
    const filename = await resourcePath(root, relative, { rejectSymlinks: true })
    try { return await readFile(filename) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (selected) return selected.read()
      if (images?.original) {
        original ??= sourceResourceFiles(images.original)
        if (original.has(reference)) return original.get(reference)
      }
      throw error
    }
  }
  // Keep linked scripts and styles from the selected page with its images.
  // The closure includes only references used by the new manuscript.
  const closure = await captureHtmlClosure({ html, portableData: true, readRelative, siblingFiles: original,
    readRelativeDirectory: async directory => {
      // A script can select a picture by name. Supply only the page's own
      // candidates, never every file in a same-named workspace directory.
      if (images?.original) original ??= sourceResourceFiles(images.original)
      const paths = [...(original?.keys() ?? []), ...selectedImages.keys()]
      const files = new Map<string, Uint8Array>()
      for (const { path } of imageDirectoryEntries(paths, directory, directory + '/')) {
        const bytes = await readRelative(path)
        if (bytes) files.set(path, bytes)
      }
      return files
    } })
  const unreadable = closure.diagnostics.filter(item => item.code === 'resource-read')
  if (unreadable.length) throw new Error('未写入单文件 HTML。' + unreadable.map(item => item.message).join('、'))
  if (!closure.siblingFiles.size) return html
  const bytes = await preparePortableHtml({ filename: file, text: html, closure }, [], { readerProfile: 'uncompressed' })
  return new TextDecoder().decode(bytes)
}

/** Preflight supplies an absolute destination. The original call remains the
 * operation identity, including for an open document or a multi-edit patch. */
export async function prepareHtmlDelivery(record: ExecutionRunRecord, inlinedHtmlFiles: Set<string>,
  file: string | undefined, call: ModelToolCall, copy?: string, unresolvedRefs?: string[], readText?: RawTextReader,
  images?: PageImages) {
  if (!file || !/\.html?$/i.test(file) || call.name !== 'file.write' && call.name !== 'file.patch') return
  const input = call.input as { mode?: string; content?: string; inlineImages?: boolean }
  const create = input.mode === 'create'
  const key = normalizeWorkspacePath(file)
  const inline = input.inlineImages === true || (input.inlineImages === undefined && !create && inlinedHtmlFiles.has(key))
  const root = record.input.workspaceRoot
  let inlined = false
  const inlineHtmlImages = inline && root && !unresolvedRefs?.length ? async (filename: string, html: string) => {
    const packed = await standaloneHtmlSource(root, filename, html,
      await attachedPageImages(record.input, images?.materials, images?.selectedPage ?? images?.original), images)
    inlined ||= packed !== html
    return packed
  } : undefined
  // The editor already resolves result handles in the context of each edit.
  let source = copy
  if (create && input.content !== undefined) {
    source ??= await inlinePageImages(input.content, pageImageReader(record.input, images?.materials), undefined, !!unresolvedRefs,
      unresolvedRefs && new Set(unresolvedRefs.map(ref => imageResultReference(ref)!)))
    if (copy === undefined) source = await packageHtmlModules(source, readText && root && isInsideRoot(root, file)
      ? relative => readText(path.resolve(path.dirname(file), relative)) : undefined)
    inlined = source !== (copy ?? input.content)
    if (inlineHtmlImages) source = await inlineHtmlImages(file, source)
  }
  return {
    source, inlineHtmlImages, get inlined() { return inlined },
    committed() {
      if (inline) inlinedHtmlFiles.add(key)
      else inlinedHtmlFiles.delete(key)
    },
  }
}

export function trackedHtmlDelivery(record: ExecutionRunRecord, inlinedHtmlFiles: Set<string>, file: string) {
  return inlinedHtmlFiles.has(normalizeWorkspacePath(file)) || record.tools.some(tool => {
    if (tool.call.name !== 'file.write' && tool.call.name !== 'file.patch' && tool.call.name !== 'file.save') return false
    const data = tool.result?.kind === 'read' ? tool.result.data as { path?: string; pageInspection?: HtmlDeliveryReport } : undefined
    return data?.pageInspection && sameWorkspacePath(data.path, file)
  })
}

export interface HtmlDeliveryReport extends PageRenderReport {
  status: 'passed' | 'failed' | 'unverified'
  detail?: string
}

function describe(issue: PageRenderIssue) {
  switch (issue.kind) {
    case 'missing-required-image': return '缺少可见的必用主图'
    case 'image-load-failed': return '图片加载失败：' + issue.target
    case 'clipped-text': return '文字不可见或被裁切：' + issue.target
    case 'text-overlap': return '文字明显重叠：' + issue.target + '、' + issue.other
  }
}

/** Check the saved bytes in isolation, without opening an editor, moving the
 * current action target, or initiating an assistant turn. */
async function inspectDelivery(record: ExecutionRunRecord, draft: EffectivePageDraft, signal: AbortSignal,
  mustStayInlined: boolean, requiredImage: boolean): Promise<HtmlDeliveryReport> {
  let visibleImages = 0
  const issues: PageRenderIssue[] = []
  const { tokens } = scanHtmlSource(draft.source)
  const tags = tokens.filter(tag => tag.kind === 'start-tag')
  const images = tags.filter(tag => tag.name === 'img' || tag.name === 'image')
  const backgrounds = tokens.flatMap(token => {
    const css = token.rawKind === 'style' ? draft.source.slice(token.span.start, token.span.end)
      : token.attributes?.find(attr => attr.name === 'style')?.decodedValue
    return css ? cssUrlReferences(css, true).filter(({ reference }) => !reference.startsWith('#')) : []
  })
  if (requiredImage && !images.length && !backgrounds.length && !tags.some(tag => tag.name === 'script'))
    issues.push({ kind: 'missing-required-image', target: '主图' })
  const measure = /position\s*:\s*(absolute|fixed)/i.test(draft.source) || tags.some(tag => tag.name === 'text' || tag.name === 'time'
    || tag.attributes?.some(attr => attr.name === 'id' && /^(?:date|remaining)$|-date$/.test(attr.decodedValue ?? '')))
  // A project's original text stays relative. The isolated reader sees a
  // temporary copy only, and cannot resolve any remaining external URLs.
  let linked = images.some(tag => tag.attributes?.some(attr => ['src', 'href', 'xlink:href'].includes(attr.name)
    && attr.decodedValue && !/^data:image\//i.test(attr.decodedValue)))
    || backgrounds.some(({ reference }) => isHtmlDirectoryImage(reference))
  let preview = draft.source
  if (linked && mustStayInlined) {
    issues.push({ kind: 'image-load-failed', target: '未内嵌的相对路径图片' })
  } else if (linked && !draft.missing.length && record.input.workspaceRoot) {
    preview = await standaloneHtmlSource(record.input.workspaceRoot, draft.path, preview).catch(() => preview)
    linked = preview === draft.source
  }
  let unverified = linked
  const needsImage = requiredImage && !issues.length && !linked
  if (measure || needsImage || (images.length || backgrounds.length) && !linked) {
    const script = '(' + inspectPosterPage.toString() + ')(' + JSON.stringify({ requiredImage: needsImage }) + ')'
    try {
      const rendered = await withGlxReaderWindow(preview, { signal }, script, async (_, result) => result as PageRenderReport)
      issues.push(...rendered.issues)
      visibleImages = rendered.visibleImages
    } catch {
      // Keep confirmed missing images even if the browser is unavailable.
      unverified = true
    }
  }
  if (issues.length) return { status: 'failed', issues, visibleImages, detail: linked && mustStayInlined
    ? '单文件 HTML 仍有未内嵌的相对路径图片，请通过 path 写入或开启内嵌后重新保存。' : issues.map(describe).join('。') }
  // Missing disk references remain in the write receipt's missing[] field.
  return unverified || draft.missing.length
    ? { status: 'unverified', issues, visibleImages, detail: '网页已保存，未能核实渲染结果。' } : { status: 'passed', issues, visibleImages }
}

export async function inspectSavedHtml(record: ExecutionRunRecord, draft: EffectivePageDraft, signal: AbortSignal, mustStayInlined = false,
  requiredImage = hasFrozenImageMaterial(record)) {
  if (draft.receipt?.kind !== 'read') return
  const pageInspection = await inspectDelivery(record, draft, signal, mustStayInlined, requiredImage)
  Object.assign(draft.receipt.data as object, { pageInspection })
}
