// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { BlobUrlRegistry } from '@/renderer/project/blobUrlRegistry'
import {
  buildAssetContentHashIndex,
  createImageAssetImport,
  createRuntimeAssetMap,
  fitImageSize,
} from '@/renderer/project/assetManager'

function classroomImage(id = 'asset_image') {
  return createImageAssetImport(
    { name: '课堂图片.png', mimeType: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71, 0, 255, 128) },
    { id, dimensions: { width: 800, height: 450 } },
  )
}

describe('asset helpers and BlobUrlRegistry', () => {
  it('sanitises the source name, copies bytes, and derives a portable asset path', () => {
    const sourceBytes = new Uint8Array([1, 2, 3])
    const imported = createImageAssetImport(
      {
        name: 'C:\\Users\\Teacher\\photo.JPEG',
        mimeType: 'image/jpeg',
        bytes: sourceBytes,
      },
      {
        id: 'asset_photo',
        dimensions: { width: 1920, height: 1080 },
      },
    )
    sourceBytes[0] = 99

    expect(imported.meta).toEqual({
      id: 'asset_photo',
      filename: 'photo.JPEG',
      mimeType: 'image/jpeg',
      kind: 'image',
      path: 'assets/asset_photo.jpg',
      byteLength: 3,
      width: 1920,
      height: 1080,
    })
    expect([...imported.bytes]).toEqual([1, 2, 3])
    expect(fitImageSize({ width: 1920, height: 1080 })).toEqual({
      width: 640,
      height: 360,
    })
  })

  it('revokes replaced and disposed Blob URLs exactly once', () => {
    let sequence = 0
    const revokeObjectURL = vi.fn()
    const registry = new BlobUrlRegistry({
      createObjectURL: () => `blob:test-${++sequence}`,
      revokeObjectURL,
    })

    expect(registry.create('asset:a', new Uint8Array([1]), 'image/png')).toBe(
      'blob:test-1',
    )
    expect(registry.create('asset:a', new Uint8Array([2]), 'image/png')).toBe(
      'blob:test-2',
    )
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-1')
    expect(registry.size).toBe(1)
    registry.dispose()
    registry.dispose()
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:test-2')
  })

  it('hydrates runtime assets without sharing mutable binary buffers', () => {
    let sequence = 0
    const registry = new BlobUrlRegistry({
      createObjectURL: () => `blob:asset-${++sequence}`,
      revokeObjectURL: vi.fn(),
    })
    const source = classroomImage()
    const runtimeAssets = createRuntimeAssetMap(
      { assets: { asset_image: source.meta } },
      { asset_image: source.bytes },
      registry,
    )
    source.bytes[0] = 0

    expect(runtimeAssets.asset_image?.url).toBe('blob:asset-1')
    expect(runtimeAssets.asset_image?.bytes[0]).toBe(137)
    expect(runtimeAssets.asset_image?.meta).toEqual(source.meta)
    expect(runtimeAssets.asset_image?.meta).not.toBe(source.meta)
    registry.dispose()
  })

  it('rejects a missing or truncated file without substituting a different image or creating a URL', () => {
    const { bytes, meta } = classroomImage()
    const registry = new BlobUrlRegistry({ createObjectURL: vi.fn(), revokeObjectURL: vi.fn() })
    const project = { assets: { asset_image: meta } }
    const invalid: Record<string, Uint8Array>[] = [{ other: bytes }, { other: bytes, asset_image: bytes.slice(1) }]
    for (const files of invalid) {
      expect(() => createRuntimeAssetMap(project, files, registry))
        .toThrowError(expect.objectContaining({ title: '素材加载失败' }))
    }
    expect(registry.size).toBe(0)
  })

  it('indexes identical image contents under the first available asset', async () => {
    const first = classroomImage('first')
    const second = classroomImage('second')
    const index = await buildAssetContentHashIndex('image',
      { missing: classroomImage('missing').meta, first: first.meta, second: second.meta },
      { first: first.bytes, second: second.bytes })
    expect([...index.values()]).toEqual([first])
  })

  it('gives a Chinese error for unsupported image types', () => {
    expect(() =>
      createImageAssetImport({
        name: 'lesson.bmp',
        mimeType: 'image/bmp',
        bytes: new Uint8Array([1]),
      }),
    ).toThrowError(expect.objectContaining({ title: '图片类型不支持' }))
  })
})
