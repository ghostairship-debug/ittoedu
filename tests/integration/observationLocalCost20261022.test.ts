// @vitest-environment node
import { expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'

it('freezes one source snapshot, checks lightweight canonical heads and crops the just-captured pixels without rereading them', async () => {
  const { snapshot, projectId } = glxObservationFixture('观察局部成本')
  snapshot.revision = 1
  const identity = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, locationId: 'start' }
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#345678' } }).png().toBuffer()
  const images = new ObservationImageStore()
  const read = vi.spyOn(images, 'read')
  const readSnapshot = vi.fn(async () => snapshot)
  const currentIdentity = vi.fn(async () => ({ documentId: identity.documentId, epoch: identity.epoch, revision: identity.revision, kind: 'text' as const }))
  const service = new ViewObservationService({ images, snapshot: readSnapshot, currentIdentity,
    captureIsolated: async () => ({ identity, png, width: 8, height: 8, structure: [], diagnostics: [] }) })
  try {
    const result = await service.observe({ runId: 'run', requestId: 'clip', ...identity, projectId,
      clip: { x: 2, y: 1, width: 3, height: 4 } })
    expect(readSnapshot).toHaveBeenCalledOnce()
    expect(currentIdentity).toHaveBeenCalledTimes(3)
    expect(read).not.toHaveBeenCalled()
    expect(result.coverage).toMatchObject({ width: 3, height: 4, clip: { x: 2, y: 1, width: 3, height: 4 } })
    const original = await images.read('run', result.originalImage!.resourceId)
    expect(original.bytes).toEqual(Uint8Array.from(png))
    const cropped = await images.read('run', result.image.resourceId)
    expect(await sharp(cropped.bytes).metadata()).toMatchObject({ width: 3, height: 4 })
  } finally { await service.stopRun('run') }
})

it('rejects a changed lightweight canonical head before admitting captured image bytes', async () => {
  const { snapshot, projectId } = glxObservationFixture('过时观察')
  snapshot.revision = 1
  const identity = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, locationId: 'start' }
  const images = new ObservationImageStore(), put = vi.spyOn(images, 'put')
  const service = new ViewObservationService({ images, snapshot: async () => snapshot,
    currentIdentity: async () => ({ documentId: identity.documentId, epoch: identity.epoch, revision: 2, kind: 'text' }),
    captureIsolated: async () => ({ identity, png: new Uint8Array(), width: 1, height: 1, structure: [], diagnostics: [] }) })
  await expect(service.observe({ runId: 'run', requestId: 'stale', ...identity, projectId })).rejects.toThrow('已改变')
  expect(put).not.toHaveBeenCalled()
})
