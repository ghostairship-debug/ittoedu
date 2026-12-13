// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureCourseInsertionTarget, importCourseMediaLibrary, insertCourseLibraryAsset,
  prepareCourseLibraryAsset, updateCourseAudioSettings } from '../../src/renderer/media/commitCourseMediaAuthoring'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

function fixture(bytes: Uint8Array) {
  const project = createBlankCourseProjectV10('媒体库')
  project.assets.video = { id: 'video', kind: 'video', filename: 'clip.mp4', mimeType: 'video/mp4',
    path: 'assets/clip.mp4', byteLength: bytes.byteLength, width: 800, height: 600 }
  return { project, resources: { assets: { video: bytes }, components: {} } }
}

it('reuses the captured library video without duplicating the document resources or scanning the same bytes', async () => {
  const f = fixture(new Uint8Array(8 * 1024 * 1024))
  const h = await createV10StoreHost(f.project, f.resources)
  const scan = vi.spyOn(Uint8Array.prototype, 'every')
  try {
    const start = performance.now()
    const target = captureCourseInsertionTarget(h.kernel)
    const captured = performance.now()
    const video = await prepareCourseLibraryAsset(h.kernel, target, 'video')
    await importCourseMediaLibrary(h.kernel, target, [video])
    console.info('8 MiB capture + reuse (ms)', captured - start, performance.now() - captured)
    expect(target.resources === h.kernel.readResources()).toBe(true)
    expect(scan.mock.contexts.includes(target.resources.assets.video)).toBe(false)
    expect(h.operations).toHaveLength(0)
  } finally { scan.mockRestore(); h.bridge.dispose() }
})

it('keeps the original document and its video when switching tabs, then saves and undoes the insertion', async () => {
  const first = fixture(Uint8Array.of(1, 2)), other = fixture(Uint8Array.of(3, 4))
  const h = await createV10StoreHost(first.project, first.resources)
  const publicCapture = vi.spyOn(h.kernel, 'captureTarget')
  try {
    await updateCourseAudioSettings(h.kernel, { masterVolume: .6 })
    const target = captureCourseInsertionTarget(h.kernel)
    const second = await h.api.create({ kind: 'course-v10', ...other }, 'second.glx')
    await h.bridge.activate(second.documentId)
    const { instanceIds } = await insertCourseLibraryAsset(h.kernel, 'video', {}, target)
    expect(h.bridge.read().activeDocumentId).toBe(second.documentId)
    expect(h.registry.get(second.documentId).read().undoDepth).toBe(0)
    expect(h.model().project.instances[instanceIds[0]!].data).toMatchObject({ assetId: 'video' })
    await h.bridge.save(false, undefined, target.documentId)
    const saved = h.driver.load(h.disk.get('saved.glx')!)
    if (saved.kind !== 'course-v10') throw new Error('保存后应能以 GLX 课件重开')
    expect(saved.resources.assets.video).toEqual(first.resources.assets.video)
    expect(saved.project.media?.audio.masterVolume).toBe(.6)
    await h.bridge.undo(target.documentId)
    expect(h.model().project.instances[instanceIds[0]!]).toBeUndefined()
    expect(h.model().resources.assets.video).toEqual(first.resources.assets.video)
    expect(publicCapture).not.toHaveBeenCalled()
  } finally { publicCapture.mockRestore(); h.bridge.dispose() }
})
