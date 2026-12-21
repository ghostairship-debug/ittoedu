// @vitest-environment node
import { fileURLToPath } from 'node:url'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { Blob as NodeBlob } from 'node:buffer'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { readImageDimensions } from '../../src/renderer/project/assetManager'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

describe('The browser completes decoding before importing', () => {
  const close = vi.fn()
  const decode = vi.fn(async (source: Blob | HTMLImageElement) => {
    if (source instanceof NodeBlob && new Uint8Array(await source.arrayBuffer())[0] === 0) throw new Error('invalid pixel stream')
    return { width: 220, height: 220, close }
  })
  const revoke = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('Blob', NodeBlob)
    vi.stubGlobal('createImageBitmap', decode)
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:unit-decoder' }
      static revokeObjectURL = revoke
    })
    vi.stubGlobal('Image', class {
      naturalWidth = 220; naturalHeight = 220
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) { queueMicrotask(() => this.onload?.()) }
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  it('rejects raster pixels even when Image.onload reports valid dimensions, without routing raster bytes through an image URL', async () => {
    await expect(readImageDimensions(Uint8Array.of(0), 'image/png')).rejects.toThrow('无法完整解码')
    expect(decode).toHaveBeenCalledOnce(); expect(revoke).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
  })
  it('uses decoded raster dimensions and releases the bitmap', async () => {
    await expect(readImageDimensions(Uint8Array.of(1), 'image/jpeg')).resolves.toEqual({ width: 220, height: 220 })
    expect(decode.mock.calls[0]![0]).toBeInstanceOf(NodeBlob)
    expect(close).toHaveBeenCalledOnce(); expect(revoke).not.toHaveBeenCalled()
  })
  it('retains SVG including viewBox-only dimensions without letting mislabeled PNG use the SVG route', async () => {
    const dom = new JSDOM()
    vi.stubGlobal('DOMParser', dom.window.DOMParser)
    onTestFinished(() => dom.window.close())
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"/>')
    await expect(readImageDimensions(svg, 'image/svg+xml')).resolves.toEqual({ width: 220, height: 220 })
    expect(decode.mock.calls[0]![0]).not.toBeInstanceOf(NodeBlob)
    expect(decode).toHaveBeenCalledWith(expect.anything(), { resizeWidth: 220, resizeHeight: 220 })
    await expect(readImageDimensions(Uint8Array.of(0), 'image/svg+xml')).rejects.toThrow('无法完整解码')
    expect(decode).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledTimes(2)
    expect(close).toHaveBeenCalledOnce()
  })
})

it('rejects damaged PNG pixels before committing a GLX replacement or retaining an orphan asset', async () => {
  const damaged = await readFile(new URL('../fixtures/image-validation/architecture-baseline-corrupt-idat.png', import.meta.url))
  const path = 'files/source.svg', frame = { x: 0, y: 0, z: 1, w: 120, h: 80 }
  const { host, owner, documentId, epoch } = await glxOfficeSession({
    [path]: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"/>',
    '.guoling/canvas.json': JSON.stringify({ blocks: [{ path, frame, id: 'picture', pageId: 'start', shared: true }], cameras: [], states: [] }),
  })
  const before = owner.read()
  await expect(operateGlx(host, {} as Electron.BrowserWindow, { type: 'image', documentId, epoch, baseRevision: before.revision,
    pageId: 'start', blockId: 'picture', change: { kind: 'replace', filename: 'damaged.png', mimeType: 'image/png', bytes: damaged } })).rejects.toThrow()
  expect(owner.read().model).toEqual(before.model)
  expect(owner.read()).toMatchObject({ revision: before.revision, undoDepth: 0 })
})

it('refuses the same corrupted PNG as Chromium before inserting an image block or resource', async () => {
  const damaged = fileURLToPath(new URL('../fixtures/image-validation/malformed-pixel-data.png', import.meta.url))
  const { owner, epoch } = await glxOfficeSession({})
  const before = owner.read()
  await expect(insertGlxFile(owner, damaged, { epoch, baseRevision: before.revision, pageId: 'start' })).rejects.toThrow(/无法完整解码/)
  expect(owner.read().model).toEqual(before.model)
  expect(owner.read()).toMatchObject({ revision: before.revision, undoDepth: 0 })
})

it('preserves a valid transparent raster as an editable GLX image after inserting it', async () => {
  const { owner, epoch, root, snapshot, bytes } = await glxOfficeSession({})
  const filename = join(root, '透明.WebP')
  const image = await sharp({ create: { width: 36, height: 32, channels: 4, background: '#4596ab80' } }).webp().toBuffer()
  await writeFile(filename, image)
  const inserted = await insertGlxFile(owner, filename, { epoch, baseRevision: owner.readIdentity().revision, pageId: 'start' })
  expect(inserted.undoDepth).toBe(1)
  const [block] = snapshot().canvas.blocks
  expect(block.path).toBe('files/透明.WebP')
  expect(await sharp(bytes(block.path)).metadata()).toMatchObject({ format: 'webp', width: 36, height: 32, hasAlpha: true })
})
