import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { unlink } from 'node:fs/promises'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { streamGlxMedia } from '../media/glxMedia'
import { installExternalSession } from './glxExternalSession'
import { freezeReadings } from './GlxFrozenReadings'
import { documentDigest } from '../../../core/documents/documentDigest'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { openGlx, stageGlxMedia, type GlxContainer } from '../../../core/glx/container'
import { prepareGlxTransfer, type GlxTransferRequest } from '../../../core/v2/glxTransfer'
import type { GlxDocumentScope } from '../../../shared/workbench/glxDesktop'
import type { MediaBlobRef } from '../../../shared/workbench/document'
import { modelToProjectData, projectDataToGlxModel } from './GlxV2ProjectAdapter'

export async function transferGlx(source: DocumentSession, destination: DocumentSession, scope: GlxDocumentScope, request: GlxTransferRequest) {
  const snapshot = await source.drain()
  const target = await destination.drain()
  const driver = destination.glx
  if (!driver || source === destination || scope.documentId !== target.documentId || scope.epoch !== target.epoch ||
    scope.baseRevision !== target.revision) throw new Error('目标工程已变化，请重新选择放置位置。')
  if (!source.glx || !isGlxV2Model(snapshot.model) || snapshot.epoch !== request.source.epoch ||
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
      await stageGlxMedia(filename, key, { id: storageRef, size: ref.size, digest: ref.digest, stream: () => streamGlxMedia(source, ref) })
      try {
        staged.set(name, { ref: { ...ref, storageRef }, previous: await openGlx(filename, key) })
      } catch (error) { await unlink(filename); throw error }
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
    if (!submitted) for (const { ref, previous } of staged.values()) await driver.discardMediaImport(ref, previous)
  }
}
