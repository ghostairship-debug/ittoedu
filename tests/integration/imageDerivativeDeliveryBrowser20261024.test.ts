// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('delivers photographs, transparent art, charts, vectors and animations offline without modifying GLX originals', async () => {
  const jpg = await readFile(join('docs/creative-production/works/coffee-journey/design/v05/assets', 'sorting.jpg'))
  const chart = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><path d="M100 720L440 160 800 560 1100 90" fill="none" stroke="navy" stroke-width="10"/><text x="130" y="480" font-family="sans-serif" font-size="60">H₂O + CO₂ → chart 123</text></svg>'
  const svg = Buffer.from(chart)
  const png = await sharp(svg).png().toBuffer()
  const webp = await sharp(png).webp({ lossless: true }).toBuffer()
  const gif = await sharp(Buffer.concat([Buffer.alloc(16 * 16 * 3, 60), Buffer.alloc(16 * 16 * 3, 225)]),
    { raw: { width: 16, height: 32, channels: 3, pageHeight: 16 } }).gif({ delay: [500, 500], loop: 0 }).toBuffer()
  const images: Record<string, Buffer> = { 'photo.jpg': jpg, 'drawing.webp': webp, 'chart.png': png, 'graph.svg': svg, 'motion.gif': gif }
  const html = '<!doctype html><meta charset="UTF-8">' + Object.keys(images)
    .map(name => '<img alt="' + name + '" width="360" height="240" style="object-fit:contain" src="' + name + '">').join('')
  const source = await createGlxBytes(createGlxModel({ title: '演示图片', files: { 'index.html': Buffer.from(html), ...images } }))
  const project = modelToProjectData(await readGlxModel(source))
  const reader = await compileDelivery(project)
  expect(reader.diagnostics).toEqual([])
  expect(project.files['index.html']).toBe(html)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))
  page.on('requestfailed', request => failures.push(request.url().slice(0, 50)))
  await page.setContent(reader.html)
  const displayed = await page.locator('img').evaluateAll(async elements => Promise.all(elements.map(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    return { name: image.alt, width: image.naturalWidth, height: image.naturalHeight, src: image.currentSrc }
  })))
  expect(displayed.map(image => image.name)).toEqual(Object.keys(images))
  for (const image of displayed) {
    const original = images[image.name]
    const author = project.files[image.name]
    if (typeof author === 'string') expect(author).toBe(chart)
    else expect(Buffer.from(author).equals(original)).toBe(true)
    const metadata = await sharp(original, { animated: true }).metadata()
    expect(image.width).toBe(metadata.width)
    expect(image.height).toBe(metadata.pageHeight ?? metadata.height)
    expect(image.src).toMatch(/^data:image\//)
    const output = Buffer.from(image.src.slice(image.src.indexOf(',') + 1), 'base64')
    const delivered = await sharp(output, { animated: true }).metadata()
    expect(delivered.format).toBe(metadata.format)
    if (image.name === 'motion.gif') expect(delivered.pages).toBe(2)
    if (image.name === 'drawing.webp') expect(delivered.hasAlpha).toBe(true)
    const pixels = (bytes: Buffer) => sharp(bytes).resize(360, 240, { fit: 'contain' }).ensureAlpha().raw().toBuffer()
    const [before, after] = await Promise.all([pixels(original), pixels(output)])
    let totalError = 0
    for (let i = 0; i < before.length; i++) totalError += Math.abs(after[i] - before[i])
    expect(totalError / before.length).toBeLessThan(9)
  }
  expect(failures).toEqual([])
}, 30_000)
