// @vitest-environment node
import type { Browser, Page } from 'playwright'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel, createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { loadAuditHtml, openAuditPreview } from '../helpers/nativePreviewAudit'

let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() }, 30_000)
afterAll(async () => { await browser?.close() })

const prompt = 'Predict the motion before running the simulation.'
const lesson = `<!doctype html><meta charset="utf-8"><style>
  html,body{margin:0;font:18px sans-serif;background:white}
  main{padding:20px;box-sizing:border-box}
  h1{color:rgb(220,0,0);font-size:32px;margin:0 0 20px}
  p{margin:0 0 12px}.vw{width:10vw;height:4px;background:#111}
  .columns{display:grid;grid-template-columns:1fr 1fr;gap:20px}
  section{min-width:0}canvas,svg{display:block;width:100%}
  canvas{height:60px}svg{height:240px}
  @media(max-width:500px){.columns{grid-template-columns:1fr}}
</style><main>
  <h1>Composition capture</h1><div class="vw"></div>
  <div class="columns"><section id="left">
    <p id="prompt">${prompt}</p>
    <canvas></canvas>
    <button id="count">count:0</button>
    <form><input aria-label="answer" required><button disabled>Submit</button></form>
  </section>
  <svg role="img" aria-label="Measured values" viewBox="0 0 360 240" fill="#1764c8">
    <rect x="40" y="50" width="70" height="160"/>
    <rect x="145" y="30" width="70" height="180"/>
    <rect x="250" y="95" width="70" height="115"/>
  </svg></div>
</main><script>
  const canvas = document.querySelector('canvas')
  const scene = window.lessonScene = {count:0}
  const paint = () => {
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0,0,canvas.width,canvas.height)
    ctx.fillStyle = '#009944'
    ctx.fillRect(2 + scene.count * 20, 2, 16, 16)
  }
  new ResizeObserver(() => {
    canvas.width = canvas.clientWidth
    canvas.height = canvas.clientHeight
    paint()
  }).observe(canvas)
  document.querySelector('#count').onclick = event => {
    event.target.textContent = 'count:' + ++scene.count
    paint()
  }
  document.querySelector('input').oninput = event => {
    document.querySelector('form button').disabled = !event.target.validity.valid
  }
</script>`

async function layout(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const { left, right, top, width } = document.querySelector(selector)!.getBoundingClientRect()
      return { left, right, top, width }
    }
    return { left: box('#left'), chart: box('svg'), unit: box('.vw').width }
  })
}

it('selects the displayed heading and reflows columns, SVG and viewport units at the real preview width', async () => {
  const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 800 } })
  try {
    const { events, setEditing } = await openAuditPreview(page, lesson)
    const wide = await layout(page)
    expect(wide.chart.left).toBeGreaterThan(wide.left.right)
    expect(wide.chart.top).toBe(wide.left.top)
    expect(wide.unit).toBe(80)
    await setEditing(true)
    await page.locator('h1').click({ position: { x: 10, y: 18 } })
    const selection = () => events.find(event => event.intent === 'select')?.targets?.[0]
    await expect.poll(selection).toBeDefined()
    const hit = htmlPreviewTargetReportSchema.parse(selection())
    expect(hit).toMatchObject({ kind: 'text', rawText: 'Composition capture' })
    expect(hit.domPath.at(-1)?.name).toBe('h1')
    await page.setViewportSize({ width: 400, height: 900 })
    const narrow = await layout(page)
    expect(narrow.chart.left).toBe(narrow.left.left)
    expect(narrow.chart.top).toBeGreaterThan(narrow.left.top)
    expect(narrow.chart.width).toBe(360)
    expect(narrow.unit).toBe(40)
  } finally { await page.close() }
}, 30_000)

it('keeps the live canvas, author script and typed answer through an edit and resize, then publishes the revised prompt', async () => {
  const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 800 } })
  page.setDefaultTimeout(5000)
  try {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const { events, send, setEditing } = await openAuditPreview(page, lesson)
    const submit = page.getByRole('button', { name: 'Submit' })
    expect(await submit.isDisabled()).toBe(true)
    const answer = page.getByRole('textbox', { name: 'answer' })
    await answer.fill('preserved answer')
    expect(await submit.isEnabled()).toBe(true)
    const button = page.locator('#count'), canvas = page.locator('canvas')
    await button.click()
    const original = await page.evaluateHandle(() => ({
      canvas: document.querySelector('canvas'), button: document.querySelector('#count'), scene: Reflect.get(window, 'lessonScene'),
    }))
    const before = await canvas.boundingBox()
    expect(before?.width).toBe(370)
    await setEditing(true)
    await page.locator('#prompt').dblclick({ position: { x: 9, y: 10 } })
    const target = () => events.find(event => event.intent === 'edit')?.targets?.[0]
    await expect.poll(target).toBeDefined()
    const hit = htmlPreviewTargetReportSchema.parse(target())
    expect(hit.rawText).toBe(prompt)
    const { authorKey, record } = hit.authoring!
    const longer = 'A longer observation prompt that must reflow without any manual coordinates. '.repeat(5).trim()
    const source = patchHtmlAuthoringRecords(lesson, { [authorKey]: { ...record, overrides: { text: longer } } })
    expect(source).toBe(lesson.replace(prompt, longer))
    await send({ type: 'html-preview.patch', handle: hit.handle, kind: 'text', expected: prompt, value: longer })
    await expect.poll(() => page.locator('#prompt').textContent()).toBe(longer)
    expect((await canvas.boundingBox())!.y).toBeGreaterThan(before!.y)
    await setEditing(false)
    await page.setViewportSize({ width: 400, height: 1000 })
    await expect.poll(() => canvas.evaluate(node => {
      const drawing = node as HTMLCanvasElement
      return { width: drawing.width, height: drawing.height,
        pixel: [...drawing.getContext('2d')!.getImageData(25, 8, 1, 1).data] }
    })).toEqual({ width: 360, height: 60, pixel: [0, 153, 68, 255] })
    expect(await original.evaluate(old => old.canvas === document.querySelector('canvas') &&
      old.button === document.querySelector('#count') && old.scene === Reflect.get(window, 'lessonScene'))).toBe(true)
    expect(await answer.inputValue()).toBe('preserved answer')
    expect(await submit.isEnabled()).toBe(true)
    expect(await button.innerText()).toBe('count:1')
    await button.click()
    expect(await button.innerText()).toBe('count:2')

    const model = createGlxModel({ title: 'Experiment', files: { 'index.html': Buffer.from(source) } })
    const reader = await compileDelivery(modelToProjectData(await readGlxModel(await createGlxBytes(model))))
    expect(replayScriptBytes(reader.html)).toBe(0)
    await loadAuditHtml(page, reader.html, 'reopened')
    expect(await page.locator('#prompt').textContent()).toBe(longer)
    expect(await answer.inputValue()).toBe('')
    expect(await button.innerText()).toBe('count:0')
    await button.click()
    expect(await button.innerText()).toBe('count:1')
    expect(errors).toEqual([])
  } finally { await page.close() }
}, 30_000)

it('paints heading and chart pixels at logical size in the scaled GLX reader and keeps its frame interactive', async () => {
  const model = createGlxModel({ title: '实验', canvas: { width: 800, height: 800 }, entry: 'index.html', files: {
    'index.html': Buffer.from('<!doctype html><title>实验</title>'), 'lesson.html': Buffer.from(lesson),
  } })
  const project = modelToProjectData(model)
  project.canvas.blocks.push({ id: 'lesson', path: 'lesson.html', pageId: 'start', shared: false,
    frame: { x: 0, y: 0, w: 800, h: 800, z: 1 } })
  const cold = await readGlxModel(await createGlxBytes(projectDataToGlxModel(project, model)))
  const reader = await compileDelivery(modelToProjectData(cold))
  const page = await browser.newPage({ offline: true, viewport: { width: 600, height: 600 }, deviceScaleFactor: 4 / 3 })
  page.setDefaultTimeout(5000)
  try {
    await loadAuditHtml(page, reader.html, 'scaled')
    const frame = page.locator('[data-block="lesson"] iframe')
    const contents = frame.contentFrame()
    await contents.locator('h1').waitFor()
    expect(await frame.boundingBox()).toMatchObject({ x: 0, y: 0, width: 600, height: 600 })
    expect(await contents.locator('.vw').evaluate(el => [innerWidth, el.clientWidth])).toEqual([800, 80])
    const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width: 800, height: 800, channels: 3 })
    let red = 0, blue = 0, blueX = 0
    for (let i = 0; i < data.length; i += 3) {
      if (data[i]! > 160 && data[i + 1]! < 80 && data[i + 2]! < 80) red++
      if (data[i]! < 80 && data[i + 1]! > 60 && data[i + 1]! < 170 && data[i + 2]! > 180) {
        blue++
        blueX += (i / 3) % info.width
      }
    }
    expect(red).toBeGreaterThan(150)
    expect(blue).toBeGreaterThan(1000)
    expect(blueX / blue).toBeGreaterThan(420)
    await contents.locator('#count').click()
    await page.setViewportSize({ width: 800, height: 800 })
    await expect.poll(async () => (await frame.boundingBox())?.width).toBe(800)
    expect(await contents.locator('#count').innerText()).toBe('count:1')
  } finally { await page.close() }
}, 30_000)
