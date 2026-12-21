import { zip } from 'fflate'
import type { WebData } from '../../components/web/data'
import { portablePrograms, type CompileWebProgram } from '../../components/web/portablePrograms'
import { capturedClassicScript } from '../../components/web/authoredDocumentBootstrap'
import { localModulePath } from '../../components/web/moduleGraph'
import { resolveWebJavaScriptResources, resolveWebResourceBindings } from '../../components/web/resources'
import { isLinkableProgram, resolveProgramOriginal } from '../../core/course/embeddedProgram'
import { programCanvasEntry, programMemberWithBom } from '../../core/course/embeddedProgramFiles'
import { domTextOverrideRealmSource } from '../../player/lightEdit/domTextOverrides'
import { base64ToBytes } from '../../shared/base64'
import { documentRelativePathSchema } from '../../shared/document/resources'
import { equalComponentValue } from '../../shared/componentValue'
import { authorImageSources } from '../../shared/html/authorImageSources'
import { HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, type HtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { createHtmlSourceLocator, escapeHtmlAttribute } from '../../shared/html/htmlSourceLocator'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { encodePortableHtml } from '../../shared/html/sourceEncoding'
import { applyPageDraftStyle } from '../../shared/html/pageDraftStyle'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { portableWorkbookHtml, workbookDataFile, programWorkbookReadings } from '../../shared/workbench/workbookRuntime'
import { programRelativePath } from '../../shared/workbench/embeddedProgramFiles'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { bytesToDataUrl } from '../export/base64'
import { programMediaSources } from '../media/courseMediaSources'

type ProgramTarget = Pick<CapturedCourseTarget, 'project' | 'resources'>

/** Never read the current workspace here. The link may be paused, moved,
 * disconnected or newer than the last revision the author chose. */
async function readProgramOriginal(target: ProgramTarget, id: string) {
  const item = target.project.instances[id]
  const source = item && resolveProgramOriginal(target.project, item).authoring?.programOriginal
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

/** No source folder survived this import. Keep scripts editable, with
 * ordinary external script loading instead of a player-specific wrapper. */
function unpackClassicScripts(html: string, files: Record<string, Uint8Array>) {
  if (!/data-cw-(?:defer|async)|data-guoling-classic-source/i.test(html)) return html
  const { tokens } = scanHtmlSource(html), encoder = new TextEncoder()
  const used = new Set(Object.keys(files).map(path => path.toLowerCase()))
  let index = 0, cursor = 0, output = ''
  for (const [i, tag] of tokens.entries()) {
    if (tag.kind !== 'start-tag' || tag.name !== 'script') continue
    const close = tokens[i + (tokens[i + 1]?.kind === 'raw-text' ? 2 : 1)]
    if (close?.kind !== 'end-tag' || close.name !== 'script') continue
    const attrs = Object.fromEntries((tag.attributes ?? []).map(attr => [attr.name, attr.decodedValue ?? '']))
    const script = capturedClassicScript(attrs, html.slice(tag.span.end, close.span.start))
    if (!script) continue
    let path: string
    do { path = 'classic-' + ++index + '.js' } while (used.has(path))
    files[path] = encoder.encode(script.source)
    output += html.slice(cursor, tag.span.start) + script.opening + path + '"></script>'
    cursor = close.span.end
  }
  return output + html.slice(cursor)
}

/** A retained directory still names the original files. Project a replacement
 * into its media consumers only, leaving the files and other links intact. */
async function projectCanvasMedia(html: string, instance: ProgramTarget['project']['instances'][string],
  assets: ProgramTarget['project']['assets'], resourceUrl: (reference: string) => string) {
  const folder = instance.authoring?.programOriginal, overrides = instance.authoring?.resourceBindings
  if (!folder || !overrides) return html
  const bindings = (instance.data as WebData).resourceBindings ?? {}
  const changed = new Set<string>()
  for (const { reference } of programMediaSources(instance, assets)) {
    if (overrides[reference] && bindings[reference]) changed.add(reference)
  }
  if (!changed.size) return html
  const versions = new Map(folder.files.map(file => [file.path, assets[file.assetId]?.programFileVersion]))
  for (const tag of [...scanHtmlSource(html).tokens].reverse()) {
    if (tag.kind !== 'start-tag' || !['video', 'audio', 'source'].includes(tag.name ?? '')) continue
    const src = tag.attributes?.find(attribute => attribute.name === 'src')
    if (!src?.valueSpan || !src.decodedValue) continue
    const url = src.decodedValue.trim(), fragment = url.match(/#.*$/)?.[0] ?? ''
    let version: string | undefined
    const embedded = /^data:(?:audio|video)\/[^,]*;base64,([^#]+)/i.exec(url)
    if (embedded) {
      try { version = await resourceContentSha256Async(base64ToBytes(embedded[1])) }
      catch { continue } // An undecodable source was never bound at import.
    } else {
      const path = localModulePath(url.split(/[?#]/, 1)[0], folder.entry, true)
      if (path) version = versions.get(path)
    }
    const reference = 'cw-resource:' + version
    if (!version || !changed.has(reference)) continue
    const value = escapeHtmlAttribute(resourceUrl(reference) + fragment, src.quote || '"')
    html = html.slice(0, src.valueSpan.start) + (src.quote ? value : '"' + value + '"') + html.slice(src.valueSpan.end)
  }
  return html
}

/** Export a derived directory. Keep the retained source and the GLX history
 * intact. Use ordinary HTML where there is an exact field, and the existing
 * portable HTML consumer where a change depends on layout or program state. */
export async function programFilesWithCanvas(target: ProgramTarget, id: string, single = false, compile?: CompileWebProgram) {
  const item = target.project.instances[id]
  const instance = item && resolveProgramOriginal(target.project, item)
  if (!instance || !instance.authoring?.programOriginal && !isLinkableProgram(target.project, instance))
    throw new Error('请从当前工程选择网页程序。')
  const data = instance.data as WebData, encoder = new TextEncoder()
  // A built project runs its current HTML and JS, not the JSX sources retained
  // for editing. Apply the same canvas records to that projection at export.
  const original = !compile && instance.authoring?.programOriginal ? await readProgramOriginal(target, id) : undefined
  const canvas = original && programCanvasEntry(instance, target.resources.assets, 'materialize')
  if (original && !canvas) throw new Error('无法把当前程序的修改对应到网页原稿。可以单独取出采用时源码，或交付当前 GLX。')
  const files: Record<string, Uint8Array> = original?.files ?? Object.create(null)
  const name = original?.name ?? '网页源码', entry = original?.entry ?? 'index.html'
  const records: HtmlAuthoringRecords = structuredClone(instance.authoring?.records ?? {})
  const notices: string[] = []
  if (instance.childIds?.length)
    notices.push('此源码包仅包含当前网页程序。要保留同页的正文、空间或其他子对象，请交付 GLX 或整件网页。')
  if (instance.authoring?.programCameras?.length)
    notices.push('源码包不含工作台镜头。请用 GLX 或离线网页播放镜头路线。')
  if (instance.authoring?.programBookmarks?.length)
    notices.push('源码包不含讲解书签。请在 GLX 中查看。')
  const urls = new Map<string, string>()
  const assetUrl = (id: string) => {
    const bytes = target.resources.assets[id], mime = target.project.assets[id]?.mimeType
    if (!bytes || !mime) return
    if (!urls.has(id)) urls.set(id, bytesToDataUrl(bytes, mime))
    return urls.get(id)
  }
  const resourceUrl = (reference: string, image = false) => {
    if (!reference.startsWith('cw-resource:')) return reference
    const asset = instance.authoring?.resourceBindings?.[reference] ?? data.resourceBindings?.[reference]
    const url = asset && assetUrl(asset)
    if (!url || image && !url.startsWith('data:image/')) throw new Error('网页引用的资源不可用，请在工程中检查图片及样式。')
    return url
  }
  // Programs created directly in a GLX have current author HTML but no
  // imported folder. Resolve only this instance's actual source references.
  let html = canvas ? await projectCanvasMedia(canvas.text, instance, target.project.assets, resourceUrl) : data.html
  const scripts: Record<string, string> = Object.create(null)
  if (!original) {
    const projected = resolveWebResourceBindings(instance, assetUrl, message => notices.push(message), undefined, 'portable-source')
    html = (projected.data as WebData).html
    if (compile) html = html.replace(/^\uFEFF/, '')
    for (const [key, source] of Object.entries(data.modules ?? {})) {
      const path = localModulePath(key.split(/[?#]/, 1)[0], entry, true)
      if (!path || path === entry || !documentRelativePathSchema.safeParse(path).success || Object.hasOwn(files, path))
        throw new Error('无法为「' + key + '」确定唯一的网页模块路径。请核对当前程序。')
      const module = /\.css$/i.test(path) ? source.replace(/cw-resource:[a-zA-Z0-9_.-]+/g, reference => resourceUrl(reference))
        : resolveWebJavaScriptResources(source, reference => resourceUrl(reference), true)
      if (compile) scripts[key] = module
      else files[path] = encoder.encode(module)
    }
    if (!compile && data.modules && Object.keys(data.modules).length) notices.push('网页含模块，请从本地网页服务打开 index.html。')
  }
  // Translation is an increment on top of computed CSS, not a replacement
  // for a pre-existing translate declaration or a percentage anchor.
  const hasTranslate = /\btranslate\s*:/i.test(data.html + '\n' + (data.css ?? ''))
  const live = createHtmlSourceLocator(data.html)
  const relativeImages = authorImageSources()
  let hasRelativeImageEdits = false
  for (const file of instance.authoring?.programOriginal?.files ?? []) {
    const digest = target.project.assets[file.assetId]?.programFileVersion
    if (!digest || file.path === entry) continue
    relativeImages.add(programRelativePath(entry, file.path), digest)
  }
  for (const [key, record] of Object.entries(records)) {
    const { binding, overrides } = record
    if (record.kind === 'image' && binding.imageSource?.unresolved) {
      notices.push('图片「' + key + '」无法确认原件，已保留手改记录，未应用到其他图片。')
      if (overrides.src) overrides.src = resourceUrl(overrides.src, true)
      continue
    }
    if (binding.path[0]?.tag !== 'body' && binding.path[0]?.tag !== 'head')
      binding.path.unshift({ tag: 'body', index: 1 })
    const staticField = !binding.textSlot && !binding.context && Object.keys(record.scope ?? {}).every(name => name.startsWith('dom:'))
    const location = staticField && live.locateAuthorRecord(record, key)
    const original = location && createHtmlSourceLocator(html).locateAuthorRecord(record, key, record.kind === 'image')
    const located = location && original && equalComponentValue(location.path, original.path) &&
      equalComponentValue(original.scope, record.scope ?? {}) ? original : undefined
    if (record.kind === 'image') {
      // A directory still uses the original path. In a compiled document
      // the DOM and its edit record both use the inlined image URL.
      const path = relativeImages.path(binding.baseline)
      const relative = compile ? undefined : path
      if (!located && path === null) {
        notices.push('动态图片「' + key + '」有多份相同内容的源文件，无法确认原路径。源码包保留修改记录，请在浏览器核对图片位置与替换结果。')
        binding.imageSource = { unresolved: true }
      } else if (!located && relative) {
        binding.imageSource = { version: binding.baseline.slice('cw-resource:'.length).split('#', 1)[0] }
        hasRelativeImageEdits = true
      }
      binding.baseline = located ? located.value : relative ?? resourceUrl(binding.baseline, true)
      if (overrides.src) overrides.src = resourceUrl(overrides.src, true)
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
  if (hasRelativeImageEdits) notices.push('直接打开源码时，动态图片按路径应用修改。替换同名文件后，请用果铃导入或导出时核对图片版本。')
  if (remaining || html.includes(HTML_AUTHORING_DATA_ID)) {
    html = patchHtmlAuthoringRecords(html, records)
    if (remaining) notices.push(remaining + ' 处修改随网页编辑记录运行，请在浏览器核对。')
  }
  const readings = programWorkbookReadings(instance)
  if (readings) {
    const file = workbookDataFile(html, data.modules, entry, Object.keys(files))
    if (file && !single && !file.legacy && !JSON.parse(readings).error) {
      files[file.path] = encoder.encode(JSON.stringify(JSON.parse(readings), null, 2))
      html = file.source
      notices.push(file.path + ' 仅含已开放读数和试算结果，按网页原地址排列。解压后通过本地 HTTP 服务打开网页。')
    } else {
      const exported = portableWorkbookHtml(html, readings, !!file, single)
      html = exported.html
      notices.push(exported.notice)
      if (!single && file?.legacy) notices.push('网页还使用同步 workbook 接口，两种读法共用内联快照。仅用 fetch 读取时可取出独立 workbook.json。')
    }
  }
  // Match the authored document's cascade: project CSS precedes its own
  // stylesheets. The original relative links and their media stay editable.
  if (data.css) html = applyPageDraftStyle(html, data.css.replace(/cw-resource:[a-zA-Z0-9_.-]+/g, reference => resourceUrl(reference)))
  if (data.textOverrides?.length) {
    // The rules can refer to text the author's script has not produced yet.
    // Keep that script editable and use the same live text consumer as GLX.
    const at = scanHtmlSource(html).tokens.find(token => token.kind === 'end-tag' && token.name === 'body')?.span.start ?? html.length
    const rules = JSON.stringify(data.textOverrides, null, 2).replace(/</g, '\\u003c')
    const code = `(()=>{const rules=${rules};\nif(window.__cwPageTextOverrides){window.__cwPageTextOverrides.setRules(rules);return}\n` +
      domTextOverrideRealmSource() + 'createPageTextOverrides([document.documentElement],rules).applyAll()})();'
    html = html.slice(0, at) + '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>' + html.slice(at)
    notices.push('页面文字替换规则保留在入口文件末尾，脚本生成文字后仍会应用。')
  }
  for (const [path, text] of canvas?.changed ?? []) if (path !== entry) files[path] = encoder.encode(programMemberWithBom(files[path], text))
  if (compile) files[entry] = encodePortableHtml(await portablePrograms(id, html, Object.keys(scripts).length ? scripts : undefined, compile))
  else files[entry] = original ? encoder.encode(programMemberWithBom(files[entry], html)) : encodePortableHtml(unpackClassicScripts(html, files))
  return { name, entry, files, notices, urls }
}

export async function packProgramWithCanvas(target: ProgramTarget, id: string) {
  const { name, files, notices } = await programFilesWithCanvas(target, id)
  return { suggestedName: name + '（含画布修改）.zip', bytes: await archive(files), notices }
}

/** Keep the page's own viewport and media queries without the slide player. */
export async function standaloneProgramHtml(target: ProgramTarget, id: string, compile?: CompileWebProgram) {
  const { entry, files, notices, urls } = await programFilesWithCanvas(target, id, true, compile)
  if (Object.keys(files).length !== 1)
    throw new Error('此网页还需要其他文件。请使用「取出含画布修改的源码」保留完整目录。')
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(files[entry])
  return { html, notices, urls }
}

export async function expandProgramOriginal(target: ProgramTarget, id: string, files: WorkspaceFilesAPI,
  root: RegisteredWorkspaceRoot): Promise<{ path: string; count: number; projected?: boolean }> {
  const original = await readProgramOriginal(target, id)
  // Use the same editable files the source editor sees. Keep dynamic canvas
  // overrides and workbook bindings in GLX; exporting a portable snapshot here
  // would bake those changes into a second owner.
  const changed = programCanvasEntry(target.project.instances[id], target.resources.assets, 'materialize')?.changed
  for (const [path, text] of changed ?? []) {
    original.files[path] = new TextEncoder().encode(programMemberWithBom(original.files[path], text))
  }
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
      return { path: name + '/' + original.entry, count: inputs.length, ...(changed?.size && { projected: true }) }
  }
}
