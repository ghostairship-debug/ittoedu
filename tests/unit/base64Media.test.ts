// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { base64ToBytes, bytesToBase64 } from '../../src/shared/base64'
import { ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { bytesToDataUrl } from '../../src/renderer/export/base64'

afterEach(() => vi.unstubAllGlobals())

it('preserves subarray offsets, padding and chunk boundaries on both export paths', () => {
  const source = Uint8Array.from({ length: 49_200 }, (_, i) => i % 256)
  for (const length of [0, 1, 2, 24_576, 24_577, 49_154]) {
    const bytes = source.subarray(3, 3 + length)
    const encoded = Buffer.from(bytes).toString('base64')
    const url = 'data:image/webp;base64,' + encoded
    const project = modelToProjectData(createGlxModel({ title: '图片', files: { 'p.webp': bytes } }))
    const reader = new ReaderSources(project)
    if (length) expect(reader.asset('p.webp')).toBe(url)
    else expect(() => reader.asset('p.webp')).toThrow('缺少交付媒体句柄')
    expect(bytesToDataUrl(bytes, 'image/webp')).toBe(url)
    expect(Buffer.from(base64ToBytes(encoded)).equals(bytes)).toBe(true)
  }
})

it('keeps headless encoding without btoa and rejects damaged media', () => {
  vi.stubGlobal('btoa', undefined)
  expect(bytesToBase64(new Uint8Array([255, 0, 128, 1]))).toBe('/wCAAQ==')
  expect(() => base64ToBytes('AA!B')).toThrow()
})
