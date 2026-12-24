// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { Locator } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { decodeImageTransformPng } from '../../src/shared/imageTransform'
import type { GlxImageChange } from '../../src/shared/workbench/glxImageDisplay'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const picture = (fill: 'blue' | 'lime') => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">
  <rect width="320" height="180" fill="${fill}"/><rect width="80" height="180" fill="#ffcc00"/>
  <rect x="240" width="80" height="180" fill="red"/></svg>`
const white = [255, 255, 255], blue = [0, 0, 255], red = [255, 0, 0], green = [0, 255, 0]

async function readPixels(frame: Locator) {
  const pixels = decodeImageTransformPng(await frame.screenshot())
  const rgb = (x: number, y: number) => {
    const start = (y * pixels.width + x) * 4
    return [...pixels.data.slice(start, start + 3)]
  }
  return { top: rgb(120, 15), left: rgb(8, 120), right: rgb(232, 120), bottom: rgb(120, 225),
    center: rgb(120, 120), corner: rgb(25, 25) }
}

it('keeps the cropped pixels, contain margins and edits in GLX preview and delivery across a manual replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'glx-runtime-crop-'))
  const host = new DocumentHostService(join(directory, 'recovery'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error('Unexpected fixture directory')
    await rm(directory, { recursive: true, force: true })
  })
  const display = { fit: 'contain', cornerRadius: 12, filters: { brightness: 1.2, contrast: 1, saturation: 1 } }
  const photo = { id: 'picture', pageId: 'start', path: 'files/original.svg', shared: true, image: display,
    frame: { x: 400, y: 240, w: 320, h: 240, z: 1 } }
  const model = createGlxModel({ title: '裁剪原图', files: {
    [photo.path]: Buffer.from(picture('blue')),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [photo], cameras: [], states: [] })),
  } })
  const { documentId, epoch } = await host.createGlx(model)
  const session = host.registry.get(documentId)
  const apply = async (change: GlxImageChange) => {
    const before = session.read()
    await operateGlx(host, {} as Electron.BrowserWindow, { type: 'image', documentId, epoch, baseRevision: before.revision,
      pageId: photo.pageId, blockId: photo.id, change })
    const after = session.read()
    expect(after.undoDepth).toBe(before.undoDepth + 1)
    return modelToProjectData(after.model).canvas.blocks[0]
  }

  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const preview = await browser.newPage({ viewport: { width: 240, height: 240 }, deviceScaleFactor: 1 })
  const reader = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
  const frames = async () => {
    const snapshot = session.read()
    const project = modelToProjectData(snapshot.model)
    const block = project.canvas.blocks[0]
    const html = await renderGlxSource(project, block.path, {
      pageId: photo.pageId, blockId: photo.id, renderOffice: async () => '', mediaUrl: () => '',
    })
    await preview.setContent(html)
    const delivery = await prepareGlxReader(session, snapshot, { profile: 'safe' })
    await reader.setContent(new TextDecoder().decode(delivery.bytes))
    const delivered = reader.locator('[data-block="picture"]')
    expect(await delivered.boundingBox()).toEqual({ x: 480, y: 240, width: 240, height: 240 })
    expect(session.read().revision).toBe(snapshot.revision)
    return [preview.locator('body'), delivered]
  }
  const check = async (left: number[], right: number[]) => {
    for (const frame of await frames()) {
      const appearance = await frame.locator('img').evaluate(async (image: HTMLImageElement) => {
        await image.decode()
        return { fit: image.style.objectFit, filter: image.style.filter, radius: image.parentElement!.style.borderRadius }
      })
      expect(appearance).toMatchObject({ fit: 'contain', radius: '12px' })
      expect(appearance.filter).toContain('brightness(1.2)')
      // The yellow quarter must stay outside the frame, including after mirroring.
      expect(await readPixels(frame)).toMatchObject({ top: white, left, right, bottom: white })
    }
  }

  const crop = { left: .25, top: 0, right: 0, bottom: 0 }
  const cropped = await apply({ kind: 'crop', crop })
  expect(cropped.frame).toEqual({ ...photo.frame, x: 480, w: 240 })
  expect(cropped.image).toEqual({ ...display, crop })
  await check(blue, red)

  const flipped = await apply({ kind: 'display', patch: { flipX: true } })
  expect(flipped.frame).toEqual(cropped.frame)
  expect(flipped.image).toMatchObject({ ...display, flipX: true, crop: { left: 0, top: 0, right: .25, bottom: 0 } })
  await check(red, blue)

  const replaced = await apply({ kind: 'replace', filename: 'replacement.svg', mimeType: 'image/svg+xml',
    bytes: new TextEncoder().encode(picture('lime')) })
  expect(replaced.path).not.toBe(photo.path)
  expect(replaced).toEqual({ ...flipped, path: replaced.path })
  const { files } = modelToProjectData(session.read().model)
  expect(files[photo.path]).toBe(picture('blue'))
  expect(files[replaced.path]).toBe(picture('lime'))
  await check(red, green)

  await apply({ kind: 'display', patch: { fit: 'cover', focusX: .37, focusY: .625,
    safeAreas: [{ label: '仅限编辑器的辅助线', x: .1, y: .1, width: .8, height: .8 }],
    filters: { grayscale: 1, blur: 2, feather: .6 } } })
  for (const shape of ['rectangle', 'ellipse']) {
    if (shape === 'ellipse') await apply({ kind: 'display', patch: { filters: { featherShape: 'ellipse' } } })
    for (const frame of await frames()) {
      expect(await frame.innerHTML()).not.toContain('仅限编辑器的辅助线')
      const image = frame.locator('img')
      const css = await image.evaluate(async (node: HTMLImageElement) => {
        await node.decode()
        return { focus: node.style.objectPosition, filter: node.style.filter }
      })
      expect(css.focus).toBe('37% 62.5%')
      expect(css.filter).toContain('brightness(1.2) contrast(1) saturate(1) grayscale(1) blur(2px)')
      const { center, corner, right } = await readPixels(frame)
      expect(Math.max(...center) - Math.min(...center)).toBeLessThan(3)
      expect(center[0]).toBeLessThan(220)
      expect(right[0]).toBeGreaterThan(center[0])
      if (shape === 'ellipse') expect(corner).toEqual(white)
      else expect(corner[0]).toBeLessThan(250)
    }
  }
  const reset = await apply({ kind: 'display', patch: { fit: 'contain', safeAreas: [],
    filters: { grayscale: 0, blur: 0, feather: 0 } } })
  expect(reset.image?.filters).toEqual(display.filters)
  expect(reset.image?.safeAreas).toBeUndefined()
  expect(reset.path).toBe(replaced.path)
  await check(red, green)
}, 30_000)
