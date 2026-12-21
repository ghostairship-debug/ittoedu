import { expect, type ElectronApplication, type Locator } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'

export const canvas = { width: 1280, height: 720 }
const block = { id: 'edge', pageId: 'start', path: 'edge.html', frame: { x: 1180, y: 300, w: 300, h: 120, z: 1 } }

/** The red original crosses the right edge of an otherwise white landscape page. */
export async function landscapeProject(filename: string) {
  const model = createGlxModel({ title: '画面边界', canvas, entry: 'page.html', files: {
    'page.html': Buffer.from('<!doctype html><meta charset="utf-8"><h1>画面边界</h1>'),
    'edge.html': Buffer.from('<!doctype html><meta charset="utf-8"><body style="margin:0;background:#e11d48">页外</body>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } })
  await writeFile(filename, await createGlxBytes(model))
}

export async function rectOf(locator: Locator) {
  const rect = await locator.boundingBox()
  if (!rect) throw new Error('画面未显示 ' + locator)
  return rect
}

/** Match the entire page to the available viewport. Zooming stays centred on the page. */
export async function expectFit(viewport: Locator, page: Locator, { zoom = 1, inset = 0 } = {}) {
  await expect(async () => {
    const frame = await rectOf(viewport), rect = await rectOf(page)
    const scale = Math.min((frame.width - 2 * inset) / canvas.width, (frame.height - 2 * inset) / canvas.height) * zoom
    const width = canvas.width * scale, height = canvas.height * scale
    expect(Math.abs(rect.width - width)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(rect.height - height)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(rect.x - (frame.x + (frame.width - width) / 2))).toBeLessThanOrEqual(1.5)
    expect(Math.abs(rect.y - (frame.y + (frame.height - height) / 2))).toBeLessThanOrEqual(1.5)
  }).toPass({ timeout: 5000 })
}

/** Read physical pixels from the same compositor frame, accounting for Windows display scaling. */
export async function edgePixels(app: ElectronApplication, page: Locator, file: string) {
  const rect = await rectOf(page)
  const row = rect.y + (block.frame.y + block.frame.h / 2) * rect.height / canvas.height
  const capture = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!
    const [width, height] = window.getContentSize()
    const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
    return { width, height, data: image.toPNG().toString('base64') }
  })
  const png = Buffer.from(capture.data, 'base64')
  await writeFile(file, png)
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x: number, y: number) => {
    const px = Math.floor(x * info.width / capture.width), py = Math.floor(y * info.height / capture.height)
    if (px < 0 || px >= info.width || py < 0 || py >= info.height) throw new Error('取样点在窗口外')
    const start = (py * info.width + px) * info.channels
    return [...data.subarray(start, start + 3)]
  }
  return { inside: pixel(rect.x + rect.width - 6, row), outside: pixel(rect.x + rect.width + 8, row) }
}

export const red = (rgb: number[]) => rgb.every((value, i) => Math.abs(value - [225, 29, 72][i]!) < 24)

