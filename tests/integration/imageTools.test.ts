// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { MediaFilesService, prepareMediaFileContent } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { mediaFileOperationSchema, type MediaFileOperation } from '../../src/shared/workbench/mediaFiles'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'

const roots: string[] = []
afterEach(async () => { for (const folder of roots.splice(0)) await rm(folder, { recursive: true, force: true }) })
const solid = (color: string, width = 30, height = 20) =>
  sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer()
async function pixel(bytes: Uint8Array, left: number, top: number) {
  return [...await sharp(bytes).extract({ left, top, width: 1, height: 1 }).ensureAlpha().raw().toBuffer()]
}

describe('image tools use the existing media draft and byte owner', () => {
  it('replaces only RGB matches within tolerance, preserving opacity and fully transparent pixels', async () => {
    const original = [2, 0, 254, 255, 5, 4, 250, 120, 6, 0, 253, 255, 2, 0, 254, 0]
    const bytes = await sharp(Buffer.from(original), { raw: { width: 4, height: 1, channels: 4 } }).png().toBuffer()
    const color = { type: 'image.recolor', from: '#0000ff', to: '#ff0000', tolerance: 5 } as const
    const result = await prepareMediaFileContent(bytes, [color])
    const pixels = await sharp(result.bytes).ensureAlpha().raw().toBuffer()
    expect([...pixels]).toEqual([255, 0, 0, 255, 255, 0, 0, 120, ...original.slice(8)])
    await expect(prepareMediaFileContent(bytes, [{ ...color, tolerance: 0 }])).rejects.toThrow('没有可替换的像素')
    const restore = { type: 'image.restore' } as const
    const resize = { type: 'image.resample', width: 12, height: 8 } as const
    const edited = await prepareMediaFileContent(bytes, [color, restore, resize])
    expect(edited).toMatchObject({ width: 12, height: 8 })
    expect((await pixel(edited.bytes, 0, 0))[2]).toBeGreaterThan(245)
    const restored = await prepareMediaFileContent(bytes, [color, resize, restore])
    expect(restored).toMatchObject({ width: 4, height: 1 })
    expect([...await sharp(restored.bytes).raw().toBuffer()]).toEqual(original)
    expect(mediaFileOperationSchema.safeParse({ ...resize, width: 30_000, height: 30_000 }).success).toBe(false)
  })

  it('leaves an unmatched replacement editable and keeps previous pixels and redo intact', async () => {
    const bytes = await solid('#1655ee')
    const binding = { path: 'test.png', fileVersion: '1', bindingVersion: 1 }
    const base = { binding, content: await prepareMediaFileContent(bytes, []) }
    const draft = new MediaFileDraft(base, {
      preview: async (_, operations) => ({ binding, content: await prepareMediaFileContent(bytes, operations) }),
      save: async () => base, reload: async () => base,
    })
    await draft.apply({ type: 'image.resample', width: 15, height: 10 })
    await draft.apply({ type: 'image.rotate', degrees: 90 })
    await draft.undo()
    const before = draft.read()
    await draft.apply({ type: 'image.recolor', from: '#000000', to: '#ff0000', tolerance: 0 })
    expect(draft.read()).toMatchObject({ previewReady: true, error: expect.stringContaining('没有可替换的像素'),
      operations: before.operations, redo: before.redo })
    await draft.apply({ type: 'image.recolor', from: '#1655ee', to: '#ff0000', tolerance: 1 })
    expect(await pixel(draft.read().preview.content.bytes, 0, 0)).toEqual([255, 0, 0, 255])
    draft.dispose()
  })

  it('previews, undoes, redoes, saves and cold opens composed pixels with original alpha and dimensions', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'image-tools-')); roots.push(folder)
    const file = path.join(folder, 'file.png'), original = await solid('#0055cc')
    await writeFile(file, original)
    let binding = { path: file, fileVersion: 'one', bindingVersion: 1 }
    const service = new MediaFilesService({
      read: async key => { expect(key).toEqual(binding); return readFile(key.path) },
      replace: async (key, bytes) => {
        expect(key).toEqual(binding); await writeFile(key.path, bytes)
        binding = { path: file, fileVersion: 'two', bindingVersion: 2 }
        return binding
      },
    })
    const draft = new MediaFileDraft(await service.open(binding), {
      preview: (key, operations) => service.preview(key, operations),
      save: (key, operations) => service.save(key, operations), reload: key => service.open(key), release: key => service.release(key),
    })
    await draft.apply({ type: 'image.expand', top: 5, bottom: 5, left: 5, right: 5, fill: 'background', color: '#ffffff' })
    await draft.apply({ type: 'image.place', rectangle: { x: 0, y: 0, width: 0.5, height: 1 }, fit: 'fill', opacity: .5,
      bytes: Uint8Array.from(await solid('#ff0000', 4, 6)) })
    expect(draft.read().error).toBeNull()
    const placed = draft.read().preview.content.bytes
    // Native alpha arithmetic may truncate each of two composites by one channel unit.
    const blended = await pixel(placed, 2, 3)
    expect(blended[0]).toBe(255); expect(blended[3]).toBe(255)
    expect(Math.abs(blended[1] - 127)).toBeLessThanOrEqual(1); expect(blended[1]).toBe(blended[2])
    expect(await pixel(placed, 28, 6)).toEqual([0, 85, 204, 255])
    await draft.undo()
    expect(await pixel(draft.read().preview.content.bytes, 2, 3)).toEqual([255, 255, 255, 255])
    await draft.redo()
    expect(draft.read().preview.content.bytes).toEqual(placed)
    expect(await readFile(file)).toEqual(original)
    await draft.apply({ type: 'image.flip', direction: 'horizontal' })
    const saved = await draft.save()
    expect(saved?.content).toMatchObject({ width: 40, height: 30, mimeType: 'image/png' })
    expect(draft.read().operations).toHaveLength(0)
    const reopened = await service.open(binding)
    expect(await pixel(reopened.content.bytes, 37, 3)).toEqual(blended)
    expect(await pixel(reopened.content.bytes, 2, 3)).toEqual([255, 255, 255, 255])
    draft.dispose()
  })

  it('changes hue, brightness, saturation and contrast without modifying opacity', async () => {
    const bytes = await solid('#d0702288')
    const adjust = { type: 'image.adjust', brightness: 1.3, contrast: 1.2, hue: 120, saturation: .85 } as const
    const tuned = await prepareMediaFileContent(bytes, [adjust])
    const [r, g, , a] = await pixel(tuned.bytes, 4, 4)
    expect(g).toBeGreaterThan(r); expect(a).toBe(136)
    const grey = await prepareMediaFileContent(bytes, [{ ...adjust, saturation: 0 }])
    const [gr, gg, gb] = await pixel(grey.bytes, 4, 4)
    expect(Math.max(gr, gg, gb) - Math.min(gr, gg, gb)).toBeLessThan(3)
  })

  it('clips a non-rectangular mosaic to the actual brush, including taps and image edges', async () => {
    const source = Buffer.alloc(100 * 100 * 3)
    for (let i = 0; i < 10000; ++i) source.fill((i % 2) * 255, i * 3, i * 3 + 3)
    const bytes = await sharp(source, { raw: { width: 100, height: 100, channels: 3 } }).png().toBuffer()
    const op: MediaFileOperation = { type: 'image.mosaic', strokeWidth: .16, block: 8, points: [{ x: 0, y: 0 }, { x: .9, y: .9 }] }
    const result = await prepareMediaFileContent(bytes, [op])
    expect((await pixel(result.bytes, 50, 50))[0]).toBeGreaterThan(90)
    expect(await pixel(result.bytes, 20, 60)).toEqual(await pixel(bytes, 20, 60))
    const tap = await prepareMediaFileContent(bytes, [{ ...op, points: [{ x: 1, y: 1 }] }])
    expect((await pixel(tap.bytes, 98, 98))[0]).toBeGreaterThan(90)
  })

  it('rejects external paths, markup, unsupported multi-frame overlays and unbounded margins', async () => {
    const bytes = await solid('white')
    const place: MediaFileOperation = { type: 'image.place', rectangle: { x: 0, y: 0, width: 1, height: 1 },
      opacity: 1, fit: 'contain', bytes: new TextEncoder().encode('<svg/>') }
    expect(mediaFileOperationSchema.safeParse({ ...place, path: 'file.png' }).success).toBe(false)
    await expect(prepareMediaFileContent(bytes, [place])).rejects.toThrow('静态图片')
    const animated = await sharp(Buffer.alloc(4 * 10 * 20).fill(255, 0, 400), { raw: { width: 10, height: 20, channels: 4, pageHeight: 10 } })
      .webp({ delay: [100, 100] }).toBuffer()
    await expect(prepareMediaFileContent(bytes, [{ ...place, bytes: animated }])).rejects.toThrow('单帧')
    expect(mediaFileOperationSchema.safeParse({ type: 'image.expand', top: 90000, left: 1, right: 2, bottom: 3,
      color: '#ff0000', fill: 'mirror' }).success).toBe(false)
  })
})
