import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { unlink } from 'node:fs/promises'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { streamGlxMedia } from '../media/glxMedia'
import { installExternalSession } from './glxExternalSession'
import { freezeReadings } from './GlxFrozenReadings'
import { documentDigest } from '../../../core/documents/documentDigest'
import { decodeGlxModel, isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { GlxContainer, GlxError, openGlx, stageGlxMedia } from '../../../core/glx/container'
import { prepareGlxTransfer, type GlxTransferRequest } from '../../../core/v2/glxTransfer'
import type { GlxDocumentScope, GlxTransferSnapshot } from '../../../shared/workbench/glxDesktop'
import type { DocumentHostService } from '../DocumentHostService'
import type { MediaBlobRef } from '../../../shared/workbench/document'
import { modelToProjectData, projectDataToGlxModel } from './GlxV2ProjectAdapter'

type TransferSource = DocumentSession | GlxContainer

/** Read a selected library file without attaching another tab or journal.
 * An already open document always wins, including pending editor inputs. */
export async function withTransferSource<T>(host: DocumentHostService, filename: string, read: (source: TransferSource) => Promise<T>) {
  const { assertAuthorizedWorkspacePath } = await import('../workspaceFilesDesktopService.js')
  const file = await assertAuthorizedWorkspacePath(filename)
  if (!/\.glx$/i.test(file)) throw new Error('请选择 GLX 工程文件。')
  const active = host.registry.findOpenFile(file)
  if (active) {
    await host.prepareDocumentInput(active.documentId)
    if (host.registry.findOpenFile(file) !== active) throw new Error('来源工程的位置已更改，请重新选择。')
    return read(active)
  }
  const container = await openGlx(file).catch(error => {
    if (error instanceof GlxError && error.code === 'passphrase-required') throw new Error('请先打开并解锁来源工程，再刷新来源。')
    throw error
  })
  try { return await read(container) } finally { await container.close() }
}

async function transferSnapshot(source: TransferSource): Promise<GlxTransferSnapshot> {
  if (!(source instanceof GlxContainer)) return source.drain()
  return { documentId: 'file-' + source.version, epoch: source.version, revision: source.meta?.revision ?? 0,
    binding: { kind: 'file', path: source.path, version: source.version, bindingVersion: 1 },
    dirty: false, sourceFile: source.path, model: await decodeGlxModel(source) }
}

export function readTransferSource(host: DocumentHostService, filename: string): Promise<GlxTransferSnapshot> {
  return withTransferSource(host, filename, async source => {
    const snapshot = await transferSnapshot(source)
    return { ...snapshot, sourceFile: snapshot.binding.kind === 'file' ? snapshot.binding.path : undefined }
  })
}

export async function transferGlx(source: TransferSource, destination: DocumentSession, scope: GlxDocumentScope, request: GlxTransferRequest) {
  const snapshot = await transferSnapshot(source)
  const target = await destination.drain()
  const driver = destination.glx
  if (!driver || source === destination || scope.documentId !== target.documentId || scope.epoch !== target.epoch ||
    scope.baseRevision !== target.revision) throw new Error('目标工程已变化，请重新选择放置位置。')
  if (!isGlxV2Model(snapshot.model) || snapshot.epoch !== request.source.epoch ||
    snapshot.revision !== request.source.baseRevision || snapshot.documentId !== request.source.documentId)
    throw new Error('来源工程已变化，请重新核对需要的原件。')
  const operationId = randomUUID(), key = driver.key
  const original = modelToProjectData(snapshot.model)
  const { next, media, originals } = await prepareGlxTransfer(original, modelToProjectData(target.model), request, operationId, freezeReadings)
  const staged = new Map<string, { ref: MediaBlobRef; previous: GlxContainer }>()
  let submitted = false
  try {
    for (const [oldName, name] of media) {
      const ref = snapshot.model.resources.glx.media[oldName]
      const uid = randomUUID(), storageRef = 'media/' + uid
      const filename = path.join(driver.mediaDirectory, uid + '.glx')
      await stageGlxMedia(filename, key, { id: storageRef, size: ref.size, digest: ref.digest,
        stream: () => source instanceof GlxContainer ? source.stream(ref.storageRef) : streamGlxMedia(source, ref) })
      try {
        staged.set(name, { ref: { ...ref, storageRef }, previous: await openGlx(filename, key) })
      } catch (error) { await unlink(filename).catch(() => undefined); throw error }
    }
    const result = await destination.executeGlx({ documentId: scope.documentId, epoch: scope.epoch, operationId,
      actor: 'human', requestDigest: documentDigest({ scope, request, operationId }) }, ({ model, revision }) => {
      if (!isGlxV2Model(model) || key !== driver.key || scope.baseRevision !== revision)
        throw new Error('取材期间目标工程已更改，未覆盖新的修改。')
      for (const [name, { ref, previous }] of staged) {
        model.resources.glx.media[name] = ref
        driver.registerMedia(ref, () => previous.stream(ref.storageRef), previous)
      }
      const result = projectDataToGlxModel(next, model)
      submitted = true
      return result
    })
    if ('code' in result) { submitted = false; throw new Error(result.message) }
    if (Object.keys(originals).length && destination.readIdentity().epoch === target.epoch) {
      const page = original.deck.pages.find(p => p.id === (request.pages?.[0] ?? request.source.pageId))
      const record = installExternalSession(destination, { version: 'current', linked: false, material: true,
        revision: snapshot.revision, origin: original.manifest.title + ' / ' + (page?.title ?? '') +
          (request.pages ? ' · ' + request.pages.length + ' 页' : ' · ' + request.source.blockIds.length + ' 项') }, originals)
      record.material = { request, key: operationId, projectId: original.manifest.projectId }
    }
    return destination.read()
  } finally {
    if (!submitted) for (const { ref, previous } of staged.values()) await driver.discardMediaImport(ref, previous).catch(() => undefined)
  }
}
