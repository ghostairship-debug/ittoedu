import path from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { compileDelivery, type DeliveryOptions } from '../../../core/delivery'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { documentDigest } from '../../../core/documents/documentDigest'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { assertSourcePath } from '../../../core/v2/projectPaths'
import { UserFacingError } from '../../../shared/errors'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import type { DocumentSnapshot, MediaBlobRef } from '../../../shared/workbench/document'
import { validateExportDestination } from '../../../shared/workbench/documentDelivery'
import { DocumentSaveFailure } from '../../../shared/workbench/documentSave'
import { checkGlxReader } from '../delivery/GlxReaderCheck'
import { createGlxMediaExport, streamGlxMedia } from '../media/glxMedia'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'
import { workbenchExportWriter } from '../workbenchDeliveryAdapters'
import { modelToProjectData } from './GlxV2ProjectAdapter'

type ReaderOptions = Pick<DeliveryOptions, 'profile' | 'protection' | 'renderOffice'> & { signal?: AbortSignal }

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

/** The tool service and desktop picker supply authorized destinations and hold the
 * document's file lease during publication. Only reader-reachable media is selected. */
export async function prepareGlxReader(session: DocumentSession, snapshot: DocumentSnapshot, options: ReaderOptions) {
  if (!isGlxV2Model(snapshot.model)) throw new Error('当前文档不是 GLX v2 工程')
  const { signal, ...delivery } = options
  signal?.throwIfAborted()
  const handles = snapshot.model.resources.glx.media
  const sidecars = createGlxMediaExport(session, snapshot)
  const selected = new Map<string, string>()
  const result = await compileDelivery(modelToProjectData(snapshot.model), {
    ...delivery,
    workbook: { project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless },
    media(id) {
      const media = sidecars.media(id)
      selected.set(media.url, id)
      return media
    },
    selfCheck: html => checkGlxReader(html, { source: { document: session, media: selected }, signal }),
  })
  signal?.throwIfAborted()
  if (!result.html.trim()) throw new Error('读者网页为空，未导出')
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
  })
}

/** Extract the exact live source bytes, never a projection or an author sidecar. */
export async function exportGlxOriginal(session: DocumentSession, snapshot: DocumentSnapshot, sourcePath: string, destination: string) {
  assertSourcePath(sourcePath)
  if (!path.isAbsolute(destination)) throw new Error('导出目标必须为绝对路径')
  return session.withFileLease(async lease => {
    const current = lease.read()
    assertCurrent(current, snapshot)
    const { assets, glx } = current.model.resources
    if (Object.hasOwn(assets, sourcePath)) await workbenchExportWriter.writeNew(destination, assets[sourcePath]!)
    else if (glx && Object.hasOwn(glx.media, sourcePath)) {
      await workbenchExportWriter.writeStream(destination, streamGlxMedia(session, glx.media[sourcePath]!), undefined)
    } else throw new Error('所选工程原件已不存在')
    return destination
  })
}
