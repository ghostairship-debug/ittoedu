import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { compileDelivery, type DeliveryOptions } from '../../../core/delivery'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { documentDigest } from '../../../core/documents/documentDigest'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { projectDelivery, type DeliveryScope } from '../../../core/v2/glxDeliveryScope'
import { htmlSourceLocation } from '../../../core/v2/htmlLocation'
import { assertSourcePath, pathKey, SourcePathError } from '../../../core/v2/projectPaths'
import { UserFacingError } from '../../../shared/errors'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { localReference } from '../../../shared/html/v2/glxLocalReference'
import type { DocumentSnapshot, MediaBlobRef } from '../../../shared/workbench/document'
import { validateExportDestination } from '../../../shared/workbench/documentDelivery'
import { DocumentSaveFailure } from '../../../shared/workbench/documentSave'
import type { GlxDeliveryReceipt, GlxDeliveryRequest, GlxPrintRequest } from '../../../shared/workbench/glxDelivery'
import { checkGlxReader } from '../delivery/GlxReaderCheck'
import { availableProgramNames } from '../delivery/programNames'
import { createGlxMediaExport, streamGlxMedia } from '../media/glxMedia'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'
import { workbenchExportWriter } from '../workbenchDeliveryAdapters'
import { modelToProjectData } from './GlxV2ProjectAdapter'

type ReaderOptions = Pick<DeliveryOptions, 'profile' | 'protection' | 'renderOffice' | 'preloadPages' | 'readerProgress' | 'presentation'> & { signal?: AbortSignal; scope?: DeliveryScope }

// Only on a missing-source diagnostic, find concrete local references in placed
// HTML. Script-generated URLs have no proven owner and stay unassigned.
function missingSourceOwners(project: ProjectData, missing: string) {
  const paths = new Set([...project.deck.pages, ...project.canvas.blocks].map(item => item.path))
  const key = pathKey(missing)
  return [...paths].filter(owner => {
    const html = project.files[owner]
    if (!/\.html?$/i.test(owner) || typeof html !== 'string') return false
    const { tokens } = scanHtmlSource(html)
    let base: string
    try { base = htmlSourceLocation(owner, tokens).owner }
    catch { return false }
    const matches = (value: string) => {
      const ref = localReference(base, value)
      return !!ref && pathKey(ref) === key
    }
    return tokens.some(tag => tag.attributes?.some(attr => {
      if (!attr.decodedValue) return false
      if (attr.name === 'srcset' && (tag.name === 'img' || tag.name === 'source')) {
        let found = false
        mapSrcsetUrls(attr.decodedValue, url => { found ||= matches(url); return undefined })
        return found
      }
      return (attr.name === 'src' || attr.name === 'poster' ||
        (tag.name === 'link' || tag.name === 'image') && attr.name === 'href') && matches(attr.decodedValue)
    }))
  })
}

// The desktop error envelope exposes only user-facing messages. Keep paths
// project-relative and complete so same-name files in different folders stay distinct.
function readerFailure(message: string, sources: string[], cause: unknown): never {
  const locations = sources.map(name => '相关原件 · ' + name)
  throw new UserFacingError('网页导出未完成', [message, ...locations].join('\n'), '请修正后重新交付。', { cause })
}

function publicationFailure(cause: unknown, destination: string): never {
  if (cause instanceof DocumentSaveFailure) {
    if (cause.publication === 'unknown') throw new UserFacingError('写入结果待核对',
      '未能确认是否已写入 ' + destination, '请先检查该位置的文件，再决定是否重新交付。', { cause })
    if (cause.code === 'EEXIST') throw new UserFacingError('目标文件已存在',
      '已保留原文件 ' + destination, '请换用新文件名或其他位置。', { cause })
  }
  throw cause
}

// Stream authenticated media into the archive without assembling a second copy of the project.
async function* webPackage(session: DocumentSession, bytes: Uint8Array, media: Map<string, MediaBlobRef>, signal?: AbortSignal) {
  const pending: Uint8Array[] = []
  let size = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    size += chunk.byteLength
    if (size >= 0xffffffff) throw new Error('网页包超过 ZIP 容量，请导出离线网页和配套媒体文件夹')
    pending.push(chunk)
  })
  const entry = new ZipDeflate('index.html', { level: 4 })
  zip.add(entry)
  entry.push(bytes, true)
  yield* pending.splice(0)
  for (const [url, ref] of media) {
    const item = new ZipPassThrough(url)
    zip.add(item)
    for await (const chunk of streamGlxMedia(session, ref)) {
      signal?.throwIfAborted()
      item.push(chunk, false)
      yield* pending.splice(0)
    }
    item.push(new Uint8Array(), true)
    yield* pending.splice(0)
  }
  zip.end()
  yield* pending
}

async function compileReader(session: DocumentSession, snapshot: DocumentSnapshot, options: ReaderOptions & Pick<DeliveryOptions, 'video'>, print?: GlxPrintRequest) {
  if (!isGlxV2Model(snapshot.model)) throw new Error('当前文档不是 GLX v2 工程')
  const { signal, scope, ...delivery } = options
  signal?.throwIfAborted()
  const handles = snapshot.model.resources.glx.media
  const sidecars = createGlxMediaExport(session, snapshot)
  const selected = new Map<string, string>()
  const original = modelToProjectData(snapshot.model)
  const camera = print?.cameraId && original.canvas.cameras.find(c => c.id === print.cameraId)
  if (print?.cameraId && (!camera || scope?.programPath || scope?.pageIds && !scope.pageIds.includes(camera.pageId)))
    throw new UserFacingError('取景无法打印', '镜头已移除或不在所选页面内。', '请重新选择镜头或页面。')
  let project: ProjectData
  try {
    project = projectDelivery(original, camera ? { pageIds: [camera.pageId] } : scope, { print: !!print })
  } catch (cause) {
    throw new UserFacingError('无法准备所选范围', cause instanceof Error ? cause.message : '所选内容已变化。',
      '请核对页面、程序及引用。', { cause })
  }
  const result = await compileDelivery(project, {
    ...delivery,
    forceShell: !!print,
    renderOffice: delivery.renderOffice && (async (name, bytes, view) => {
      try { return await delivery.renderOffice!(name, bytes, view) }
      catch (cause) {
        signal?.throwIfAborted()
        readerFailure('无法生成 Office 读者视图，请检查原件能否打开。', [name], cause)
      }
    }),
    workbook: { project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless },
    media(id) {
      const media = sidecars.media(id)
      selected.set(media.url, id)
      return media
    },
    selfCheck: html => checkGlxReader(html, { source: { document: session, media: selected }, signal }),
  }).catch((cause: unknown) => {
    signal?.throwIfAborted()
    if (cause instanceof UserFacingError || !(cause instanceof Error) || cause.name === 'AbortError') throw cause
    if (cause instanceof SourcePathError && cause.reason === 'missing-source')
      readerFailure('找不到工程内的文件「' + cause.path + '」，请检查引用路径。', missingSourceOwners(project, cause.path), cause)
    // A short filename can itself be the last word of another filename.
    // Match the whole operand in the compiler's path-bearing diagnostics.
    const sources = [...new Set([...project.deck.pages, ...project.canvas.blocks].map(item => item.path))]
    const original = sources.find(name => cause.message.startsWith('请先为 ' + name + ' 的显示范围选择全作读者可见的单元格'))
      ?? sources.sort((a, b) => b.length - a.length).find(name => cause.message.endsWith(' ' + name))
    if (original) readerFailure(cause.message, [original], cause)
    throw cause
  })
  signal?.throwIfAborted()
  if (!result.html.trim()) throw new Error('读者网页为空，未导出')
  return { result, project, handles, selected, sidecars }
}

/** Start from the selected page without dropping the rest of the deck.
 * Author scripts and the normal reader can still navigate during recording. */
export async function prepareGlxVideo(session: DocumentSession, snapshot: DocumentSnapshot,
  renderOffice: ReaderOptions['renderOffice'], signal: AbortSignal, pageId?: string) {
  const { result, selected } = await compileReader(session, snapshot, {
    profile: 'safe', video: true, renderOffice, signal, scope: pageId ? { entryPageId: pageId } : undefined,
  })
  assertCurrent(session.read(), snapshot)
  return { html: result.html, warnings: result.diagnostics, source: { document: session, media: selected } }
}

/** The tool service and desktop picker supply authorized destinations and hold the
 * document's file lease during publication. Only reader-reachable media is selected. */
export async function prepareGlxReader(session: DocumentSession, snapshot: DocumentSnapshot, options: ReaderOptions) {
  const { result, handles, selected, sidecars } = await compileReader(session, snapshot, options)
  const { signal } = options
  const bytes = encodePortableHtml(result.html)
  const media = new Map([...selected].map(([url, id]) => [url, handles[id]!] as const))
  return {
    bytes,
    profile: result.profile,
    warnings(archive: boolean) {
      const warnings = [...result.diagnostics]
      if (!archive && media.size) warnings.push('请将网页与同目录下的 ' + [...media.keys()][0]!.split('/')[0] + ' 媒体文件夹一起交付。')
      return warnings
    },
    archive: () => webPackage(session, bytes, media, signal),
    async withMedia<T>(filename: string, publish: () => Promise<T>) {
      const mediaPaths = await sidecars.write(path.dirname(filename), signal)
      try {
        return { mediaPaths, result: await publish() }
      } catch (error) {
        // A lost acknowledgement may mean the HTML is already visible.
        if (error instanceof DocumentSaveFailure && error.publication === 'not-published') await sidecars.rollback(error)
        throw error
      }
    },
  }
}

function assertCurrent(current: DocumentSnapshot, expected: DocumentSnapshot) {
  if (!isGlxV2Model(current.model) || current.documentId !== expected.documentId || current.epoch !== expected.epoch
    || current.revision !== expected.revision || documentDigest(current.binding) !== documentDigest(expected.binding))
    throw new UserFacingError('导出未完成', '当前工程已变化，请重新选择导出内容。', '请核对当前稿后重新导出。')
}

export async function exportGlxReader(session: DocumentSession, snapshot: DocumentSnapshot, destination: string, options: ReaderOptions) {
  const archive = destination.toLowerCase().endsWith('.zip')
  validateExportDestination(destination, archive ? 'web-package' : 'html-offline')
  const current = await session.drain()
  assertCurrent(current, snapshot)
  const reader = await prepareGlxReader(session, current, options)
  return session.withFileLease(async lease => {
    assertCurrent(lease.read(), current)
    options.signal?.throwIfAborted()
    let mediaPaths: string[] = []
    if (archive) await workbenchExportWriter.writeStream(destination, reader.archive(), undefined, options.signal)
    else {
      const published = await reader.withMedia(destination, () => workbenchExportWriter.writeNew(destination, reader.bytes, options.signal))
      mediaPaths = published.mediaPaths
    }
    return { path: destination, profile: reader.profile, warnings: reader.warnings(archive), mediaPaths }
  }).catch(cause => publicationFailure(cause, destination))
}

/** Extract the exact live source bytes, never a projection or an author sidecar. */
export async function exportGlxOriginal(session: DocumentSession, snapshot: DocumentSnapshot, sourcePath: string, destination: string) {
  assertSourcePath(sourcePath)
  if (!path.isAbsolute(destination)) throw new Error('导出目标必须为绝对路径')
  if (/\.(docx|xlsx|pptx)$/i.test(sourcePath) && path.extname(sourcePath).toLowerCase() !== path.extname(destination).toLowerCase())
    throw new UserFacingError('无法提取原件', '文件名的扩展名与 Office 原件不一致。', '请保留 ' + path.extname(sourcePath) + ' 扩展名。')
  return session.withFileLease(async lease => {
    const current = lease.read()
    assertCurrent(current, snapshot)
    const { assets, glx } = current.model.resources
    if (Object.hasOwn(assets, sourcePath)) await workbenchExportWriter.writeNew(destination, assets[sourcePath]!)
    else if (glx && Object.hasOwn(glx.media, sourcePath)) {
      await workbenchExportWriter.writeStream(destination, streamGlxMedia(session, glx.media[sourcePath]!), undefined)
    } else throw new Error('所选工程原件已不存在')
    return destination
  }).catch(cause => publicationFailure(cause, destination))
}

/** The picker chooses a file only for actual file publications. Previews and
 * printer jobs never acquire a destination or rebind the open author session. */
export async function deliverGlxFile(parent: BrowserWindow, session: DocumentSession, snapshot: DocumentSnapshot,
  request: Exclude<GlxDeliveryRequest, { type: 'project' }>, renderOffice: ReaderOptions['renderOffice']): Promise<GlxDeliveryReceipt | null> {
  const { binding } = snapshot
  const name = path.parse(binding.kind === 'file' ? binding.path : binding.suggestedName)
  const suggested = (extension: string) => path.join(binding.kind === 'file' ? name.dir : '', name.name + extension)
  const { dialog } = await import('electron')
  if (request.type === 'reader') {
    const reader = suggested(' - 读者版.html')
    // Publication only creates new files. Suggest a free name without blocking
    // the picker when the project directory is no longer readable.
    const defaultPath = binding.kind === 'file'
      ? await availableProgramNames(name.dir, undefined, reader).then(names => names.offline ?? reader, () => reader)
      : reader
    const choice = await dialog.showSaveDialog(parent, {
      title: '导出离线读者版', defaultPath,
      filters: [{ name: '离线网页', extensions: ['html'] }, { name: '网页与媒体压缩包', extensions: ['zip'] }],
    })
    if (choice.canceled || !choice.filePath) return null
    return exportGlxReader(session, snapshot, choice.filePath, {
      renderOffice, profile: request.profile, protection: request.protection, scope: request.scope, preloadPages: request.preloadPages,
      readerProgress: request.readerProgress, presentation: request.presentation,
    })
  }
  if (request.type === 'original') {
    const choice = await dialog.showSaveDialog(parent, {
      title: '提取当前原件', defaultPath: path.basename(request.sourcePath),
      filters: [{ name: '原始格式', extensions: [path.extname(request.sourcePath).slice(1) || '*'] }],
    })
    if (choice.canceled || !choice.filePath) return null
    return { path: await exportGlxOriginal(session, snapshot, request.sourcePath, choice.filePath) }
  }
  const file = request.output === 'pdf' || request.output === 'pptx' || request.output === 'docx' ? request.output : undefined
  const choice = file ? await dialog.showSaveDialog(parent, {
    title: '导出 ' + file.toUpperCase(), defaultPath: suggested('.' + file),
    filters: [{ name: file.toUpperCase() + ' 文档', extensions: [file] }],
  }) : undefined
  if (choice && (choice.canceled || !choice.filePath)) return null
  const destination = choice?.filePath
  if (destination && path.extname(destination).toLowerCase() !== '.' + file) throw new Error('请保留 .' + file + ' 扩展名。')
  assertCurrent(await session.drain(), snapshot)
  const { result, project, selected, handles } = await compileReader(session, snapshot, { scope: request.scope, renderOffice, profile: 'safe' }, request)
  const { printGlxReader } = await import('./GlxPrint.js')
  // The rendered page may only refer back to the resources already selected
  // for this export. No page-supplied URL is opened by the desktop.
  const officeMedia = request.output === 'pptx' && selected.size ? {
    types: Object.fromEntries([...selected].map(([url, id]) => [url, handles[id]!.mime])),
    async read(url: string) {
      const id = selected.get(url)
      if (!id) throw new Error('当前取景没有这项媒体。')
      const ref = handles[id]!
      const chunks: Uint8Array[] = []
      for await (const chunk of streamGlxMedia(session, ref)) chunks.push(chunk)
      return 'data:' + ref.mime + ';base64,' + Buffer.concat(chunks).toString('base64')
    },
  } : undefined
  const receipt = await printGlxReader(parent, result.html, project, request, { document: session, media: selected, officeMedia },
    () => assertCurrent(session.read(), snapshot))
  if (!receipt) return null
  const warnings = [...result.diagnostics, ...receipt.warnings]
  if (!destination) return { ...receipt, warnings }
  const bytes = receipt.office ?? receipt.pdf
  if (!bytes?.length) throw new Error('未能生成 ' + file?.toUpperCase() + '。')
  return session.withFileLease(async lease => {
    assertCurrent(lease.read(), snapshot)
    await workbenchExportWriter.writeNew(destination, bytes)
    return { path: destination, pageCount: receipt.pageCount, warnings }
  }).catch(cause => publicationFailure(cause, destination))
}
