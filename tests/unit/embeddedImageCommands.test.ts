import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IMAGE_DEFINITION, createImageData, imageDataSchema } from '../../src/components/image'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { changeImageLink, imageSourceAssetId, insertEmbeddedImage } from '../../src/renderer/composition/embeddedImage'
import { insertCoursePreparedMedia } from '../../src/renderer/media/commitCourseMediaAuthoring'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const path = '素材/海报.png'
const original = Uint8Array.of(1), updated = Uint8Array.of(2)
const link = { path, mode: 'live' as const, version: resourceContentSha256(original) }
const refresh = { action: 'refresh' as const, bytes: updated, version: resourceContentSha256(updated) }
const current = () => true

// The jsdom host has no image decoder. Exercise the normal decode and admission
// path with two source dimensions and a corrupt pixel stream.
beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:picture' } })
  vi.stubGlobal('createImageBitmap', async (blob: NodeBlob) => {
    const size = new Uint8Array(await blob.arrayBuffer())[0]
    if (!size) throw new Error('invalid pixels')
    return { width: 160 * size, height: 90 * size, close() {} }
  })
})
afterEach(() => vi.unstubAllGlobals())

it('links only the chosen picture, then refreshes the linked original once for shared crops and respects locks', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions[IMAGE_DEFINITION.id] = IMAGE_DEFINITION
  project.assets.base = { id: 'base', kind: 'image', path: 'assets/base.png', mimeType: 'image/png' }
  const data = { ...createImageData('base'), crop: { left: .2, top: 0, right: 0, bottom: .1 }, flipX: true }
  const frame = { width: 120, height: 70, transform: [1, 0, 0, 1, 72, 61] as [number, number, number, number, number, number] }
  for (const id of ['poster', 'other']) project.instances[id] = {
    id, definitionId: IMAGE_DEFINITION.id, locked: id === 'other', data, frame,
  }
  project.instances[project.rootIds[0]].childIds = ['poster', 'other']
  const h = await createV10StoreHost(project, { assets: { base: original }, components: {} })
  const { kernel, bridge, first } = h
  const target = () => kernel.captureTarget()
  try {
    await changeImageLink(kernel, target(), 'poster', { action: 'link', ...link, bytes: original }, current)
    const id = imageSourceAssetId(h.model().project, h.model().project.instances.poster)!
    expect(id).not.toBe('base')
    expect(h.model().project.instances.other.data).toEqual(data)
    expect(h.model().project.assets.base.workspaceLink).toBeUndefined()
    const poster = h.model().project.instances.poster
    expect(poster).toMatchObject({ frame, data: { ...data, assetId: id, originalAssetId: id } })
    const { instanceIds: [second] } = await insertCoursePreparedMedia(kernel, target(), {
      asset: h.model().project.assets[id], bytes: original,
    })
    const depth = first.read().undoDepth
    await changeImageLink(kernel, target(), second, refresh, current)
    expect(first.read().undoDepth).toBe(depth + 1)
    expect(h.model().project.instances.poster).toEqual(poster)
    expect(h.model().project.assets[id]).toMatchObject({ width: 320, height: 180, workspaceLink: { version: refresh.version } })
    await bridge.undo()
    expect([...h.model().resources.assets[id]]).toEqual([...original])
    await bridge.redo()
    expect([...h.model().resources.assets[id]]).toEqual([...updated])
    await kernel.editCaptured(kernel.capture([{ type: 'instance.patch', instanceId: second, patch: { locked: true } }]))
    await expect(changeImageLink(kernel, target(), 'poster', { action: 'refresh', bytes: original }, current)).rejects.toThrow(/锁定/)
    expect([...h.model().resources.assets[id]]).toEqual([...updated])
  } finally { bridge.dispose() }
})

it('protects hand-edited bytes and derived pixels, and preserves the adopted picture when the link is removed', async () => {
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel, bridge } = h
  try {
    const instance = await insertEmbeddedImage(kernel, kernel.captureTarget(), { name: '海报.png', bytes: original, workspaceLink: link })
    const change = (input: Parameters<typeof changeImageLink>[3]) => changeImageLink(kernel, kernel.captureTarget(), instance, input, current)
    const id = imageDataSchema.parse(h.model().project.instances[instance].data).assetId
    const asset = h.model().project.assets[id]
    await expect(change({ action: 'refresh', bytes: Uint8Array.of(0) })).rejects.toThrow(/解码/)
    await expect(changeImageLink(kernel, kernel.captureTarget(), instance, refresh, () => false)).rejects.toThrow(/切换/)
    const local = Uint8Array.of(3)
    await kernel.editCaptured(kernel.capture([{ type: 'asset.replace', asset, bytes: local, expectedBytes: original }]))
    await expect(change(refresh)).rejects.toThrow(/已单独修改/)
    await change({ action: 'unlink' })
    expect([...h.model().resources.assets[id]]).toEqual([...local])
    expect(h.model().project.assets[id].workspaceLink).toBeUndefined()
    await bridge.undo()
    await kernel.editCaptured(kernel.capture([
      { type: 'asset.add', bytes: updated, asset: { id: 'pixels', path: 'assets/pixels.png', kind: 'image', mimeType: 'image/png' } },
      { type: 'data.set', instanceId: instance, path: ['assetId'], value: 'pixels' },
    ]))
    expect(imageSourceAssetId(h.model().project, h.model().project.instances[instance])).toBeUndefined()
    await expect(change(refresh)).rejects.toThrow(/像素编辑/)
    expect(h.model().project.instances[instance].data).toMatchObject({ assetId: 'pixels', originalAssetId: id })
  } finally { bridge.dispose() }
})

it('keeps the pinned original in GLX and omits the workspace origin from raw and encoded image deliveries', async () => {
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel, bridge } = h
  try {
    const instance = await insertEmbeddedImage(kernel, kernel.captureTarget(), { name: '海报.png', bytes: original, workspaceLink: link })
    const id = imageDataSchema.parse(h.model().project.instances[instance].data).assetId
    const asset = { ...h.model().project.assets[id], remote: { url: 'https://example.org/old.png' } }
    await kernel.editCaptured(kernel.capture([{ type: 'asset.replace', asset, bytes: original, expectedBytes: original }]))
    const commit = 'a'.repeat(40)
    await changeImageLink(kernel, kernel.captureTarget(), instance, { action: 'link', mode: 'pinned', path, commit, bytes: updated }, current)
    const saved = h.driver.load(h.driver.serialize(h.model()))
    if (saved.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(saved.project.assets[id].workspaceLink).toEqual({ path, mode: 'pinned', commit, version: refresh.version })
    expect(saved.project.assets[id].remote).toBeUndefined()
    const sources = { project: saved.project, assetBytes: saved.resources.assets }
    const raw = await buildPublishedCourseV4(sources, { singleHtmlMode: 'online-lightweight' })
    const encoded = await buildPublishedCourseV4(sources, { deliveryAsset: async (_asset, bytes) => ({ bytes, mimeType: 'image/webp' }) })
    expect(raw.payload.assets[id].url).toMatch(/^data:image\/png/)
    expect(encoded.payload.assets[id].url).toMatch(/^data:image\/webp/)
    for (const result of [raw, encoded]) expect(JSON.stringify(result.payload)).not.toContain(path)
  } finally { bridge.dispose() }
})
