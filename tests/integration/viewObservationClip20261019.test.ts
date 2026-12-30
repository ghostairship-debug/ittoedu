// @vitest-environment node
import { expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { executeViewObserveTool } from '../../src/core/tools/ViewObserveTools'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'

it('does not start a published preview when cancellation arrived during the document read', async () => {
  const { snapshot, projectId } = glxObservationFixture('取消读取中的试用')
  const cancel = new AbortController()
  const observeInteractive = vi.fn(async (): Promise<never> => { throw new Error('started a preview after cancellation') })
  const service = new ViewObservationService({
    snapshot: async () => { cancel.abort(); return snapshot },
    images: new ObservationImageStore(), observeInteractive, captureIsolated: vi.fn(),
  })
  await expect(service.observe({ runId: 'run', requestId: 'read', projectId, locationId: 'start',
    documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, signal: cancel.signal }))
    .rejects.toThrow('观察已取消')
  expect(observeInteractive).not.toHaveBeenCalled()
})

it('retires both images when a frozen clip is cancelled during the last write', async () => {
  const { snapshot } = glxObservationFixture('冻结候选局部截图')
  const images = new ObservationImageStore(), put = images.put.bind(images)
  const cancel = new AbortController(), resources: string[] = []
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } }).png().toBuffer()
  vi.spyOn(images, 'put').mockImplementation(async (...args) => {
    const image = await put(...args)
    resources.push(image.resourceId)
    if (image.width === 4) cancel.abort()
    return image
  })
  const service = new ViewObservationService({ images, snapshot: vi.fn(),
    captureIsolated: async ({ identity }) => ({ identity, width: 8, height: 8, png, structure: [], diagnostics: [] }) })
  try {
    await expect(service.observeFrozen({ runId: 'run', requestId: 'crop', snapshot, locationId: 'start',
      clip: { x: 1, y: 1, width: 4, height: 4 }, signal: cancel.signal })).rejects.toThrow('观察已取消')
    expect(resources).toHaveLength(2)
    for (const id of resources) await expect(images.read('run', id)).rejects.toThrow('不存在')
  } finally { await service.stopRun('run') }
})

it('discards only undelivered interactive captures on invalid clips, stale revisions and cancellation', async () => {
  const { snapshot, projectId } = glxObservationFixture('交互观察回收')
  const input = { runId: 'run', requestId: 'full', documentId: snapshot.documentId, epoch: snapshot.epoch,
    revision: snapshot.revision, locationId: 'start', projectId }
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } }).png().toBuffer()
  const images = new ObservationImageStore()
  const put = vi.spyOn(images, 'put')
  const cancel = new AbortController()
  let afterCrop: 'stale' | 'cancel' = 'stale'
  let heads = 0
  const service = new ViewObservationService({
    images, snapshot: async () => snapshot,
    captureIsolated: async () => { throw new Error('Unexpected isolated capture') },
    observeInteractive: async ({ identity, runId }) => ({ identity, source: 'isolated-published', structure: [], diagnostics: [],
      coverage: { width: 8, height: 8 }, image: await images.put(runId, png, 8, 8) }),
    currentIdentity: async () => {
      heads++
      const cropped = put.mock.calls.at(-1)?.[2] === 4
      const revision = cropped && afterCrop === 'stale' ? snapshot.revision + 1 : snapshot.revision
      if (cropped && afterCrop === 'cancel') cancel.abort()
      return { documentId: snapshot.documentId, epoch: snapshot.epoch, kind: 'text', revision }
    },
  })
  try {
    const first = await service.observe(input)
    expect(heads).toBe(1) // A full frame needs only the final version check.
    const clip = { x: 1, y: 1, width: 4, height: 4 }
    await expect(service.observe({ ...input, requestId: 'invalid', clip: { ...clip, x: 10 } })).rejects.toThrow('当前viewport')
    await expect(service.observe({ ...input, requestId: 'stale', clip })).rejects.toThrow('观察目标已改变')
    afterCrop = 'cancel'
    await expect(service.observe({ ...input, requestId: 'cancel', clip, signal: cancel.signal })).rejects.toThrow('观察已取消')
    expect(put).toHaveBeenCalledTimes(6)
    for (const { value } of put.mock.results.slice(1)) {
      await expect(images.read(input.runId, (await value).resourceId)).rejects.toThrow('不存在')
    }
    await expect(images.read(input.runId, first.image.resourceId)).resolves.toMatchObject({ mimeType: 'image/png' })
  } finally { await service.stopRun(input.runId) }
})

it('crops actual PNG pixels in viewport CSS coordinates, preserves the original and leaves action coordinates unchanged', async () => {
  const { snapshot, projectId } = glxObservationFixture('局部观察')
  const identity = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, locationId: 'start' }
  const source = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#234567' } }).png().toBuffer()
  const images = new ObservationImageStore()
  const image = await images.put('run', source, 200, 100)
  const originalRect = { x: 25, y: 10, width: 10, height: 12 }
  const full: ObservationResult = { source: 'isolated-published', identity: { ...identity, viewGeneration: 'host' }, generation: 2,
    coverage: { width: 200, height: 100, viewport: { width: 100, height: 50 } }, structure: ['反馈42'], diagnostics: [], image,
    elements: [{ handle: 'inside', tag: 'button', role: '', label: '继续', text: '继续', editable: false, rect: originalRect },
      { handle: 'outside', tag: 'button', role: '', label: '其他', text: '其他', editable: false, rect: { x: 80, y: 30, width: 10, height: 10 } }] }
  const service = new ViewObservationService({ images, snapshot: async () => snapshot, observeInteractive: async () => full,
    captureIsolated: async () => { throw new Error('Must reuse the interactive capture') } })
  const clip = { x: 20, y: 5, width: 30, height: 20 }
  try {
    const result = await executeViewObserveTool(service, { runId: 'run', operationId: 'observe',
      resolveTarget: async () => ({ ...identity, projectId }) }, { target: 'page', clip })
    expect(result.kind).toBe('read')
    if (result.kind !== 'read') throw new Error('Expected clipped observation')
    const observation = result.data as ObservationResult
    const retained = (result.data as ObservationResult & { fullObservation: ObservationResult & { imageDataUrl: string } }).fullObservation
    expect(retained.elements).toHaveLength(2)
    expect(retained.imageDataUrl).toBe(`data:image/png;base64,${Buffer.from(source).toString('base64')}`)
    expect(observation.coverage).toEqual({ width: 60, height: 40, viewport: { width: 100, height: 50 },
      clip, scale: { x: 2, y: 2 }, coordinateSpace: 'preview-viewport-css-pixels' })
    expect(observation.originalImage).toEqual(image)
    expect(observation.elements).toHaveLength(1)
    expect(observation.elements![0]).toMatchObject({ handle: 'inside', rect: originalRect })
    const cropped = await service.readResource({ runId: 'run', resourceId: observation.image.resourceId })
    expect(await sharp(cropped.bytes).metadata()).toMatchObject({ format: 'png', width: 60, height: 40 })
    expect(await sharp(cropped.bytes).raw().toBuffer().then(pixels => [...pixels.subarray(0, 3)])).toEqual([35, 69, 103])
    const original = await service.readResource({ runId: 'run', resourceId: observation.originalImage!.resourceId })
    expect(await sharp(original.bytes).metadata()).toMatchObject({ width: 200, height: 100 })
    expect(full.elements![0]!.rect).toBe(originalRect)
    await expect(service.observe({ runId: 'run', requestId: 'offscreen', ...identity, projectId,
      clip: { x: 200, y: 200, width: 10, height: 10 } })).rejects.toThrow('当前viewport')
  } finally { await service.stopRun('run') }
})
