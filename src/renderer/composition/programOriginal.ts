import { zip } from 'fflate'
import type { WebData } from '../../components/web/data'
import { programCanvasEntry } from '../../core/course/embeddedProgramFiles'
import { documentRelativePathSchema } from '../../shared/document/resources'
import { equalComponentValue } from '../../shared/componentValue'
import { HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, type HtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { bytesToDataUrl } from '../export/base64'

type ProgramTarget = Pick<CapturedCourseTarget, 'project' | 'resources'>

/** Never read the current workspace here. The link may be paused, moved,
 * disconnected or newer than the last revision the author chose. */
async function readProgramOriginal(target: ProgramTarget, id: string) {
  const source = target.project.instances[id]?.authoring?.programOriginal
  if (!source) throw new Error('此程序未保留采用时的原文件，可查看当前工程中的程序代码。')
  const files: Record<string, Uint8Array> = Object.create(null)
  for (const file of source.files) {
    const { path, assetId } = file
    const asset = target.project.assets[assetId], bytes = target.resources.assets[assetId]
    if (!documentRelativePathSchema.safeParse(path).success || Object.hasOwn(files, path))
      throw new Error('网页原件中的文件路径无效或重复。')
    if (!bytes || !asset?.programFileVersion || await resourceContentSha256Async(bytes) !== asset.programFileVersion)
      throw new Error('工程中缺少完整的「' + path + '」。请从本地版本取出对应的网页来源。')
    files[path] = bytes
  }
  if (!Object.hasOwn(files, source.entry)) throw new Error('工程未保存该网页的入口文件。')
  const name = source.entry.split('/').at(-1)!.replace(/\.html?$/i, '')
  return { files, name, entry: source.entry }
}

function archive(files: Record<string, Uint8Array>) {
  return new Promise<Uint8Array>((resolve, reject) => {
    zip(files, { level: 1 }, (error, data) => error ? reject(error) : resolve(data))
  })
}

export async function packProgramOriginal(target: ProgramTarget, id: string) {
  const { files, name } = await readProgramOriginal(target, id)
  return { suggestedName: name + '（采用时源码）.zip', bytes: await archive(files) }
}

/** Export a derived directory. Keep the retained source and the GLX history
 * intact. Use ordinary HTML where there is an exact field, and the existing
 * portable HTML consumer where a change depends on layout or program state. */
export async function packProgramWithCanvas(target: ProgramTarget, id: string) {
  const { files, name, entry } = await readProgramOriginal(target, id)
  const instance = target.project.instances[id], data = instance.data as WebData
  const canvas = programCanvasEntry(instance, target.resources.assets)
  if (!canvas) throw new Error('无法把当前程序的修改对应到网页原稿。可以单独取出采用时源码，或交付当前 GLX。')
  let html = canvas.text
  const records: HtmlAuthoringRecords = structuredClone(instance.authoring?.records ?? {})
  const notices: string[] = []
  const imageUrl = (reference: string) => {
    if (!reference.startsWith('cw-resource:')) return reference
    const asset = instance.authoring?.resourceBindings?.[reference] ?? data.resourceBindings?.[reference]
    const bytes = asset && target.resources.assets[asset], mime = asset && target.project.assets[asset]?.mimeType
    if (!bytes || !mime?.startsWith('image/')) throw new Error('网页引用的图片不可用，请在工程中检查图片。')
    return bytesToDataUrl(bytes, mime)
  }
  // Translation is an increment on top of computed CSS, not a replacement
  // for a pre-existing translate declaration or a percentage anchor.
  const hasTranslate = /\btranslate\s*:/i.test(data.html + '\n' + (data.css ?? ''))
  const live = createHtmlSourceLocator(data.html)
  for (const [key, record] of Object.entries(records)) {
    const { binding, overrides } = record
    if (binding.path[0]?.tag !== 'body' && binding.path[0]?.tag !== 'head')
      binding.path.unshift({ tag: 'body', index: 1 })
    const staticField = !binding.textSlot && !binding.context && Object.keys(record.scope ?? {}).every(name => name.startsWith('dom:'))
    const location = staticField && live.locateAuthorRecord(record, key)
    const original = location && createHtmlSourceLocator(html).locateAuthorRecord(record, key, record.kind === 'image')
    const located = location && original && equalComponentValue(location.path, original.path) &&
      equalComponentValue(original.scope, record.scope ?? {}) ? original : undefined
    if (record.kind === 'image') {
      binding.baseline = located ? located.value : imageUrl(binding.baseline)
      if (overrides.src) overrides.src = imageUrl(overrides.src)
    }
    if (!located) continue
    const { style, geometry, text, src } = overrides
    const patch = { ...style }
    if (geometry) {
      if (hasTranslate || Object.keys(geometry).some(name => name !== 'translateX' && name !== 'translateY')) continue
      patch.translate = (geometry.translateX ?? 0) + 'px ' + (geometry.translateY ?? 0) + 'px'
    }
    const target = { kind: 'element' as const, from: located.elementSpan.start, to: located.elementSpan.end }
    const commands: HtmlSourceEditLeafCommand[] = []
    if (text !== undefined && located.valueSpan)
      commands.push({ type: 'text', target: { kind: 'text', from: located.valueSpan.start, to: located.valueSpan.end }, text })
    if (src !== undefined) {
      if (binding.path.some(step => step.tag === 'picture')) continue
      commands.push({ type: 'attributes', target, patch: { src, srcset: null } })
    }
    if (Object.keys(patch).length) commands.push({ type: 'style', target, patch })
    if (!commands.length) continue
    const edited = applyHtmlSourceEdit(html, { type: 'batch', commands })
    if (edited.ok) { html = edited.source; delete records[key] }
  }
  const remaining = Object.keys(records).length
  if (remaining || html.includes(HTML_AUTHORING_DATA_ID)) {
    html = patchHtmlAuthoringRecords(html, records)
    if (remaining) notices.push(remaining + ' 处修改随网页编辑记录运行，请在浏览器核对。')
  }
  if (instance.authoring?.workbookProgram || instance.authoring?.workbookSnapshot)
    notices.push('此源码不含工程内工作簿服务，联动请使用 GLX 或导出读者网页。')
  if (data.css || data.textOverrides?.length) notices.push('工程另设的附加样式和页面文字替换不在源码中。')
  const bytes = files[entry], bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  files[entry] = new TextEncoder().encode((bom ? '\uFEFF' : '') + html)
  return { suggestedName: name + '（含画布修改）.zip', bytes: await archive(files), notices }
}

export async function expandProgramOriginal(target: ProgramTarget, id: string, files: WorkspaceFilesAPI,
  root: RegisteredWorkspaceRoot): Promise<{ path: string; count: number }> {
  const original = await readProgramOriginal(target, id)
  const inputs = Object.entries(original.files).map(([name, bytes]) => ({ name, bytes: Uint8Array.from(bytes) }))
  const { workspaceId, rootEntryId } = root
  // Only a successful, exclusive mkdir gives us the destination. Never merge with a listed directory.
  for (let index = 1; ; index++) {
    const suffix = '（源码）' + (index === 1 ? '' : ' (' + index + ')')
    const name = original.name.slice(0, 200 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
    const created = await files({ type: 'mkdir', operationId: crypto.randomUUID(), workspaceId, targetDirectoryId: rootEntryId, name })
    const folder = created.items[0]
    if (created.status === 'failed' && (folder?.error?.code === 'same-name-conflict' || folder?.error?.code === 'EEXIST')) continue
    if (created.status !== 'success' || folder?.status !== 'success' || !folder.entryId)
      throw new Error('未能新建「' + name + '」，未关联网页。' + (folder?.error?.message ?? ''))
    try {
      const result = await files({ type: 'import-files', operationId: crypto.randomUUID(), workspaceId,
        targetDirectoryId: folder.entryId, files: inputs })
      const failure = result.items.find(item => item.status !== 'success')
      if (result.status !== 'success' || failure) throw new Error(failure?.error?.message ?? '未完成全部文件的写入。')
    } catch (error) {
      throw new Error('网页源码未完整展开，未关联此目录。已写入的副本保留在「' + name + '」。' +
        (error instanceof Error ? error.message : String(error)), { cause: error })
    }
    return { path: name + '/' + original.entry, count: inputs.length }
  }
}
