import { afterEach, describe, expect, it, vi } from 'vitest'
import { unzipSync } from 'fflate'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createVideoData } from '../../src/components/media/data'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { setRootContainers } from '../helpers/glxWorkFixture'
import { buildComponentHtml, buildComponentWebPackage } from '../../src/renderer/export/componentPlatform/buildHtml'
import * as videoEncoding from '../../src/renderer/export/componentPlatform/encodeDeliveryVideo'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({ loadCompiledPlayerBundle: () => 'var CoursewareCompiledPlayer={};' }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const compile = async () => { throw new Error('No custom compilation expected') }

function sample() {
  const project = createBlankCourseProjectV10('Video delivery'), bytes = new Uint8Array(2_200_000).fill(17)
  project.global = { underlay: [], overlay: [] }; project.instances = {}
  project.definitions = { video: { id: 'video', role: 'content', implementation: { kind: 'builtin', key: 'guoling.video' } } }
  project.assets = { clip: { id: 'clip', path: 'assets/clip.mp4', filename: 'clip.mp4', mimeType: 'video/mp4', byteLength: bytes.length } }
  project.instances.video = { id: 'video', definitionId: 'video', data: JSON.parse(JSON.stringify(createVideoData('clip'))),
    frame: { width: 640, height: 360, transform: [1, 0, 0, 1, 0, 0] } }
  setRootContainers(project, [{ id: 'page', title: 'Video', kind: 'slide', childIds: ['video'], designSize: { width: 800, height: 600 } }])
  const snapshot: DocumentSnapshot = { documentId: 'delivery', epoch: 'epoch', revision: project.revision,
    model: { kind: 'course-v10', project, resources: { assets: { clip: bytes }, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'Video' }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  return { snapshot, project, bytes }
}

describe('export-only video compression', () => {
  it('keeps small and unsupported sources, reports unavailable codecs, and honors cancellation', async () => {
    vi.stubGlobal('VideoEncoder', undefined)
    const small = new Uint8Array([1, 2, 3]), before = small.slice()
    expect(await videoEncoding.optimizeVideoForDelivery(small, 'video/mp4')).toBeUndefined()
    expect(await videoEncoding.optimizeVideoForDelivery(new Uint8Array(2_200_000), 'video/webm')).toBeUndefined()
    expect(await videoEncoding.optimizeVideoForDelivery(new Uint8Array(2_200_000), 'video/mp4')).toEqual({ preservedReason: '当前环境没有离线视频编码能力' })
    expect(small).toEqual(before)
    const controller = new AbortController(); controller.abort(new Error('user stopped export'))
    await expect(videoEncoding.optimizeVideoForDelivery(small, 'video/mp4', controller.signal)).rejects.toThrow('user stopped export')
  })

  it('replaces delivery bytes before HTML embedding and Web package writing, without changing the captured author resources', async () => {
    const source = sample(), derivative = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])
    const encode = vi.fn(async (_asset: unknown, _bytes: Uint8Array) => ({ bytes: derivative, mimeType: 'video/mp4' as const }))
    vi.spyOn(videoEncoding, 'beginDeliveryVideoEncoding').mockReturnValue({ encode })
    const before = JSON.stringify(source.project), originalHash = resourceContentSha256(source.bytes)
    const html = await buildComponentHtml(source.snapshot, compile)
    expect(html.payload.assets.clip!.url).toBe(`data:video/mp4;base64,${btoa(String.fromCharCode(...derivative))}`)
    expect(html.payload.assets.clip!.byteLength).toBe(derivative.length)
    const files = unzipSync((await buildComponentWebPackage(source.snapshot, compile)).bytes)
    const videos = Object.entries(files).filter(([name]) => name.endsWith('.mp4'))
    expect(videos).toHaveLength(1)
    expect(videos[0]![1]).toEqual(derivative)
    expect(encode).toHaveBeenCalledTimes(2)
    expect(resourceContentSha256(encode.mock.calls[0]![1])).toBe(originalHash)
    expect(JSON.stringify(source.project)).toBe(before)
    expect(resourceContentSha256(source.bytes)).toBe(originalHash)
  })

  it('keeps usable original bytes with an accurate delivery warning when compression fails', async () => {
    const source = sample()
    vi.spyOn(videoEncoding, 'beginDeliveryVideoEncoding').mockReturnValue({ encode: vi.fn(async () => { throw new Error('视频 clip.mp4 保留原件：编码器不可用。') }) })
    const html = await buildComponentHtml(source.snapshot, compile)
    expect(html.payload.assets.clip!.byteLength).toBe(source.bytes.length)
    expect(html.diagnostics).toContainEqual(expect.objectContaining({ code: 'asset-encoding-warning', severity: 'warning', message: expect.stringContaining('编码器不可用') }))
    const files = unzipSync((await buildComponentWebPackage(source.snapshot, compile)).bytes)
    expect(resourceContentSha256(Object.entries(files).find(([name]) => name.endsWith('.mp4'))![1])).toBe(resourceContentSha256(source.bytes))
  })

  it('does not turn a cancelled encoder into a successful original-byte export', async () => {
    const source = sample(), controller = new AbortController()
    vi.spyOn(videoEncoding, 'beginDeliveryVideoEncoding').mockReturnValue({ encode: vi.fn(async () => {
      controller.abort(new Error('cancelled while encoding')); throw controller.signal.reason
    }) })
    await expect(buildComponentWebPackage(source.snapshot, compile, controller.signal)).rejects.toThrow('cancelled while encoding')
  })
})
