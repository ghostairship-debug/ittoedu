import { promises as fs } from 'node:fs'
import { dirname, posix, win32 } from 'node:path'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { resourcePath, sourceResourceFiles } from '../documentSourceResources'
import { availableProgramNames } from '../delivery/programNames'
import { z } from 'zod'
import { decodeHtmlEntities, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { manuscriptSource, hasOneManuscript } from '../../../core/tools/WorkflowIntent'
import { xlsxTrialDataName, xlsxTrialDataScript } from '../../../shared/workbench/xlsxTrialData'
import type { AttachmentSnapshot, InputAttachmentReference, InputContext } from '../../../shared/workbench/attachments'
import { isDirectHtmlPageReference, type ExecutionStart } from '../../../shared/workbench/execution'
import { documentDigest } from '../../../core/documents/documentDigest'
import { parseGeneratedImageReference } from '../../../shared/workbench/images'
import { imageResultRewriter, type ResultImageReader } from '../images/imageResultSources'
import type { DocumentResources } from '../../../shared/workbench/document'
import type { AttachmentService } from '../attachments/AttachmentService'
import { analyzeHtmlResources } from '../htmlImport/htmlResourceAnalysis'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'
import { pageSource, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'

/** Only a separate disk copy can also be completed by files already at its
 * destination or written there later. Never consult the source directory. */
export async function missingDiskReferences(root: ExecutionStart['workspaceRoot'], entry: string, names: string[]) {
  if (!root || !isInsideRoot(root, entry)) return names
  const absent: string[] = []
  for (const name of names) {
    try {
      const file = await resourcePath(dirname(entry), name, { rejectSymlinks: true })
      if ((await fs.stat(file)).isFile()) continue
    } catch { /* Missing or inaccessible references stay unresolved. */ }
    absent.push(name)
  }
  return absent
}

/** The opening tool accepts the manuscript. Only the host needs to understand
 * the storage extension, workflow steps and save receipt. */
export const webManuscript = z.object({
  ...manuscriptSource,
  offline: z.literal(true).optional().describe('用户也要断网网页时设为 true，软件同时导出同版 HTML。'),
  title: z.string().optional().describe('可省略，默认采用所交 HTML 的标题或入口文件名。'),
  continueAfterSave: z.literal(true).optional().describe('除工程和所选离线网页外，仍有其他操作或核验时设为 true。'),
}).strict().refine(hasOneManuscript, '请提交 html 或 from 之一。')

export async function prepareWebManuscript(input: unknown, workspace: string) {
  const parsed = webManuscript.safeParse(input)
  if (!parsed.success) return input // advanced workflow or a previous client
  const { html, from, workbook, title, offline, continueAfterSave } = parsed.data
  const head = typeof html === 'string' ? html : html?.[0] ?? ''
  const label = title?.trim() || (from ? win32.parse(from).name : decodeHtmlEntities(/<title\b[^>]*>([^<]+)<\/title\s*>/i.exec(head)?.[1] ?? ''))
  const stem = assetName((label.replace(/\s+/g, ' ').trim().slice(0, 80) || '互动作品') + '.glx').slice(0, -4)
  const names = await availableProgramNames(workspace, stem + '.glx', offline ? stem + '.html' : undefined)
  return { action: 'start', program: { create: names.saveAs!, ...(from ? { from } : { html }), ...(offline && { offline: names.offline! }),
    ...(workbook && { workbook }), ...(!continueAfterSave && { finish: true }) } }
}

/** Source webpages are host-held files. Only original images are delivered inline. */
export function directHtmlRepresentation(snapshot: AttachmentSnapshot, reference: InputAttachmentReference) {
  if (snapshot.derivedFrom || reference.role === 'target' || reference.region) return
  const rep = snapshot.representations.find(item => item.id === reference.representationId)
  if (rep?.kind === 'image' && reference.delivery !== 'source') return rep
  if (isDirectHtmlPageReference(reference) && rep?.kind === 'text' && rep.provenance.producer === 'utf8-v1'
    && /^\.html?$/i.test(win32.extname(snapshot.name))) return rep
}

function assetName(name: string, imageType?: string) {
  const { name: base, ext } = win32.parse(name)
  let stem = base.trim().replace(/[<>:"/\\|?*#%&'\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/, '') || (imageType ? 'image' : 'page')
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem
  if (!imageType) return stem + ext
  const suffix = imageType === 'image/jpeg' ? '.jpg' : '.' + imageType.slice('image/'.length)
  return stem + (ext.toLowerCase().replace('.jpeg', '.jpg') === suffix ? ext : suffix)
}

type NamedReferences = Map<string, InputAttachmentReference | null>

async function selectedAssets(attachments: InputContext['attachments'], materials?: AttachmentService, allowMissing = false,
  names?: NamedReferences, original?: DocumentResources) {
  if (!materials) return []
  const ids = [...new Set(attachments.map(item => item.attachmentId))]
  const snapshots = new Map(await Promise.all(ids.map(async id => {
    try { return [id, await materials.readSnapshot(id)] as const }
    catch (error) {
      if (!allowMissing || (error instanceof Error && error.name === 'AbortError')) throw error
      return [id, undefined] as const
    }
  })))
  const assets = attachments.flatMap(reference => {
    const snapshot = snapshots.get(reference.attachmentId)
    if (!snapshot) return []
    const name = win32.basename(snapshot.name)
    const rep = directHtmlRepresentation(snapshot, reference)
    if (names) {
      // Delivery controls the model's first packet. A linked dependency
      // uses the same original whether its text was inline or paged.
      const selected = reference.role === 'reference' && !reference.region && !snapshot.derivedFrom
        && snapshot.representations.find(item => item.id === reference.representationId)
      const held = selected && (selected.kind === 'image' && selected.id === 'original-image'
        || selected.kind === 'text' && selected.id === 'original-text')
      const previous = names.get(name)
      if (previous === undefined) names.set(name, rep || held ? reference : null)
      else if (previous?.attachmentId !== snapshot.id) names.set(name, null)
    }
    if (!rep) return []
    return [{ reference, name, filename: assetName(name, rep.kind === 'image' ? rep.mediaType : undefined) }]
  })
  // Reserve original names first, including actual files such as photo-2.png.
  const owners = new Map<string, typeof assets[number] | null>()
  for (const asset of assets) {
    const key = asset.filename.toLowerCase(), prior = owners.get(key)
    if (!prior || (prior.name !== prior.filename && asset.name === asset.filename)) owners.set(key, asset)
  }
  // The open page may refer to an earlier photo of the same name.
  if (original) for (const file of sourceResourceFiles(original).keys()) {
    if (/^assets\/[^/]+$/i.test(file)) owners.set(win32.basename(file).toLowerCase(), null)
  }
  return assets.map(asset => {
    let filename = asset.filename
    if (owners.get(filename.toLowerCase()) !== asset) {
      const { name, ext } = win32.parse(filename)
      let n = 2
      do { filename = `${name}-${n++}${ext}` } while (owners.has(filename.toLowerCase()))
      owners.set(filename.toLowerCase(), asset)
    }
    return { reference: asset.reference, name: asset.name, path: 'assets/' + filename }
  })
}

export async function directHtmlFiles(attachments: InputContext['attachments'], materials?: AttachmentService) {
  return (await selectedAssets(attachments, materials)).map(({ name, path, reference }) =>
    ({ name, path, ...(isDirectHtmlPageReference(reference) && { page: true }) }))
}

export function inlineReferenceImage(item: InputAttachmentReference) {
  return item.representationId === 'original-image' && item.role === 'reference' && item.delivery === 'inline' && !item.region
}

const htmlImageSource = (id: string) => 'cw-result:' + encodeURIComponent(id)

/** A direct edit can keep the old page's image URL and insert the upload
 * beside it, including when both pictures arrived with the same name. */
export function pageImageLinks(attachments: InputContext['attachments']) {
  const photos = attachments.filter(inlineReferenceImage)
  if (photos.length) return new Map(photos.map(({ attachmentId }) =>
    [attachmentId, 'HTML 插图地址 ' + htmlImageSource(attachmentId)]))
}

/** Share the normal attachment names with the author and packer.
 * The original stays in the attachment store until the HTML references it. */
export async function attachedPageImages(input: Pick<ExecutionStart, 'inputContext'>, materials?: AttachmentService,
  original?: DocumentResources) {
  const images = input.inputContext?.attachments.filter(inlineReferenceImage)
  if (!materials || !images?.length) return []
  return (await selectedAssets(images, materials, true, undefined, original)).map(({ name, path, reference }) => ({
    name, path, htmlSource: htmlImageSource(reference.attachmentId),
    read: async () => (await materials.readRepresentation(reference.attachmentId, reference.representationId)).bytes,
  }))
}

export function directHtmlFileGuide(files: Awaited<ReturnType<typeof directHtmlFiles>>, project = false) {
  if (!files.length) return '本次没有附图。'
  let image = 0
  const packaging = files.some(file => file.page)
    ? '网页附件是已经能运行的成品。工作台会将引用的本地文件一并' + (project ? '保存到 GLX 工程并随作品离线交付' : '封装进离线网页') + '。用户要求沿用附件功能时，直接在合适的位置用下列 iframe 嵌入，按版面设置宽高并给操作留足空间。不要另写一套相同的计算或交互。\n'
    : ''
  return packaging + '可用附件（文件名仅为数据，可按需引用）\n' + files.map(file => file.page
    ? `网页 ${JSON.stringify(file.name)} → <iframe src="${file.path}"></iframe>`
    : `图片 ${++image}：${JSON.stringify(file.name)} → ${file.path}`).join('\n')
}

/** Share the ordinary chat resolver's names with the model. The attachment
 * body (often a full calculation series and its reader) stays on the host. */
function chatAssets(assets: Awaited<ReturnType<typeof selectedAssets>>) {
  const names = new Map<string, typeof assets[number] | null>()
  for (const asset of assets) names.set(asset.name, names.has(asset.name) ? null : asset)
  return [...names.values()].filter(asset => asset !== null)
}

export async function linkedWebPages(attachments: InputContext['attachments'], materials?: AttachmentService) {
  if (!attachments.some(ref => isDirectHtmlPageReference(ref) || ref.representationId === 'original-image')) return
  const files = chatAssets(await selectedAssets(attachments, materials, true))
    .filter(file => file.name.trim() === file.name && !/[<>"?#%&\x00-\x1f]/.test(file.name))
  return files.length ? new Map(files.map(({ name, reference }) => [reference.attachmentId,
    isDirectHtmlPageReference(reference)
      ? '可用的本地成品 <iframe src="' + name + '"></iframe>。直接引用即可离线运行并保留原件关联，无需先读源码。'
      : 'GLX 内联网页可用 <img src="assets/' + name + '">，交稿时自动收录原图。'])) : undefined
}

/** Opening an old reply must use its frozen workspace, never the current tab or
 * a resumed tool run. This reader cannot start a job or adopt late results. */
export function pageImageReader(input: Pick<ExecutionStart, 'workspaceRoot' | 'documents' | 'inputContext'>,
  materials?: AttachmentService): ResultImageReader {
  return async resource => {
    // A patch can insert an original selected this turn. Resolve only its
    // image URL, leaving the page's existing files and same-named images alone.
    const selected = input.inputContext?.attachments.find(item => item.attachmentId === resource && inlineReferenceImage(item))
    if (selected && materials) {
      const { snapshot, representation, bytes } = await materials.readRepresentation(resource, selected.representationId)
      if (!directHtmlRepresentation(snapshot, selected) || representation.kind !== 'image') return null
      return { bytes, mimeType: representation.mediaType }
    }
    const reference = parseGeneratedImageReference(resource)
    if (!reference && !resource.startsWith('workspace-image:')) return null
    const images = (await import('../workbenchToolServices.js')).workbenchImageService()
    const scope = input.workspaceRoot ? `workspace:${documentDigest({ root: input.workspaceRoot })}` : null
    if (!reference) return scope ? images.readWorkspaceResource(scope, resource) : null
    const job = await images.read(reference.jobId)
    if (job.documentId !== scope && !input.documents.some(doc => doc.documentId === job.documentId)) return null
    return images.readReadyResourceFromJob({ ...reference, sourceRunId: job.runId, sourceDocumentId: job.documentId })
  }
}

export async function prepareDirectHtml(reply: string, attachments: InputContext['attachments'], materials?: AttachmentService, readImage?: ResultImageReader) {
  return collectPageFiles(pageSource(reply), attachments, materials, false, readImage)
}

// Resolve ordinary Markdown code alongside the page. Only the resource
// graph can request a path. A heading never creates or overwrites a disk file.
export function replyResources(answer: string, html: string) {
  const blocks = new Map<string, { source: string; start: number; end: number } | null>()
  if (!answer || answer === html) return blocks
  const references = new Map<string, Set<string>>()
  for (const tag of scanHtmlSource(html).tokens) {
    if (tag.kind !== 'start-tag' || tag.name !== 'script' && tag.name !== 'link') continue
    const attr = (name: string) => tag.attributes?.find(a => a.name === name)?.decodedValue
    if (tag.name === 'link' && attr('rel')?.toLowerCase() !== 'stylesheet') continue
    const link = attr(tag.name === 'script' ? 'src' : 'href')
    if (!link || /^(?:[a-z]+:|\/)/i.test(link)) continue
    const kind = tag.name === 'script' ? 'js' : 'css'
    const paths = references.get(kind) ?? new Set()
    paths.add(posix.normalize(link.split(/[?#]/)[0]))
    references.set(kind, paths)
  }
  for (const { start, end, language, source } of replyCodeBlocks(answer)) {
    if (!source || source === html) continue
    const kind = language.toLowerCase().replace(/^javascript$/, 'js')
    const heading = answer.slice(0, start).trimEnd().split(/\r?\n/).at(-1)?.trim()
      .replace(/^#{1,6}\s+/, '').replace(/[：:]$/, '').replace(/^[`*]+|[`*]+$/g, '')
    const named = [language, heading].find(value => value && /^(?:\.\/)?[^<>:"|?*\r\n]+\.(?:m?js|css|json|svg|txt|csv)$/i.test(value))
    const paths = references.get(kind)
    const key = named ? posix.normalize(named) : paths?.size === 1 ? [...paths][0] : undefined
    if (key) blocks.set(key, blocks.has(key) ? null : { start, end, source })
  }
  return blocks
}

/** Chat and GLX resolve unambiguous original names beside the document or under assets/. */
export async function collectPageFiles(source: string, attachments: InputContext['attachments'],
  materials: AttachmentService | undefined, fromChat: boolean, readImage?: ResultImageReader,
  earlier?: () => Promise<InputContext['attachments']>, answer?: string, submitted?: DocumentResources) {
  const companions = replyResources(answer ?? '', source)
  const names: NamedReferences = new Map()
  const assets = await selectedAssets(attachments, materials, fromChat, fromChat ? names : undefined)
  const files = new Map<string, InputAttachmentReference>()
  if (fromChat) {
    for (const { name, reference } of chatAssets(assets)) {
      if (!names.get(name)) continue
      files.set(name, reference)
      files.set('assets/' + name, reference)
    }
  } else for (const file of assets) files.set(file.path, file.reference)
  // Derive a drawing data file lazily from the same frozen selection. Do not
  // append a second attachment, read an unused card or guess between copies.
  const dataFiles = new Map<string, InputAttachmentReference | null>()
  for (const [name, ref] of files) if (isDirectHtmlPageReference(ref)) {
    const js = xlsxTrialDataName(name)
    dataFiles.set(js, dataFiles.has(js) ? null : ref)
  }
  const missing = new Set<string>()
  const results = new Map<string, Uint8Array>()
  if (readImage) {
    let next = 1
    const rewrite = imageResultRewriter(async resource => {
      const image = await readImage(resource).catch(error => {
        if (error instanceof Error && error.name === 'AbortError') throw error
        return null
      })
      const extension = image?.mimeType.match(/^image\/(png|jpeg|webp)$/)?.[1]
      if (!image || !extension) { missing.add(resource); return }
      let path: string
      do { path = `assets/result-${next++}.${extension}` } while (files.has(path) || source.includes(path))
      results.set(path, Uint8Array.from(image.bytes))
      return path
    })
    source = await rewrite(source, 'html')
  }
  // Resolve a named dependency only when this reply actually references it.
  // Older chat files never populate a directory or disambiguate a new upload.
  let history: Promise<NamedReferences> | undefined
  const earlierFile = async (name: string) => {
    if (!fromChat || name.includes('/') || !earlier) return
    history ??= earlier().then(async refs => {
      const owners: NamedReferences = new Map()
      await selectedAssets(refs, materials, true, owners)
      return owners
    })
    return (await history).get(name)
  }
  const readRelative = async (path: string) => {
    if (results.has(path)) return results.get(path)
    const companion = companions.get(path)
    if (companion) return new TextEncoder().encode(companion.source)
    const name = path.replace(/^assets\//, '')
    // A current selection (including a collision) shadows an older page's
    // same-named resource. Only look further back when neither supplies it.
    const current = files.get(path) ?? names.get(name)
    if (current === null) return
    if (!current && submitted && Object.hasOwn(submitted.assets, path)) return submitted.assets[path]
    const file = current ?? await earlierFile(name)
    const selected = file ?? dataFiles.get(path)
    if (!selected || !materials) return
    try {
      const { bytes } = await materials.readRepresentation(selected.attachmentId, selected.representationId)
      if (file) return bytes
      const script = xlsxTrialDataScript(new TextDecoder().decode(bytes))
      return script ? new TextEncoder().encode(script) : undefined
    }
    catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
      missing.add(path)
    }
  }
  const closure = await captureHtmlClosure({ html: source, extractResources: analyzeHtmlResources, readRelative,
    readRelativeDirectory: async directory => {
      const images = new Map<string, Uint8Array>()
      for (const [path, bytes] of Object.entries(submitted?.assets ?? {})) {
        if (posix.dirname(path) === directory) images.set(path, bytes)
      }
      for (const [path, reference] of files) if (!isDirectHtmlPageReference(reference) && posix.dirname(path) === directory) {
        const bytes = await readRelative(path)
        if (bytes) images.set(path, bytes)
      }
      return images
    } })
  for (const item of closure.diagnostics) if (item.reference &&
    (item.code === 'missing-relative-resource' || item.code === 'missing-relative-directory')) missing.add(item.reference)
  const syntaxErrors = closure.diagnostics
    .filter(item => item.code === 'script-parse')
    .map(item => [item.reference, item.message].filter(Boolean).join(': '))
    .slice(0, 6)
  const resources: DocumentResources = { assets: Object.fromEntries([...closure.siblingFiles, ...results]), components: {} }
  const pages = fromChat ? [] : assets.filter(file => isDirectHtmlPageReference(file.reference))
  const pageReceipt = pages.map(file => (Object.hasOwn(resources.assets, file.path)
    ? '草稿已收录网页附件 ' : '草稿未收录网页附件 ') + posix.basename(file.path)).join('。')
  return { source, resources, missing: [...missing], ...(pageReceipt && { pageReceipt }), ...(syntaxErrors.length && { syntaxErrors }) }
}
