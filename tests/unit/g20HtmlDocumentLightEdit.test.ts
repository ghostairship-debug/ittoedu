// @vitest-environment node
import { build } from 'esbuild'
import type { Browser, Page } from 'playwright'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlPreviewPageMessageSchema, htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { loadAuditHtml, openAuditPreview } from '../helpers/nativePreviewAudit'

let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() }, 30_000)
afterAll(async () => { await browser?.close() })

const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40" fill="red"/></svg>')
const inlineFrame = (source: string) => `<iframe sandbox="allow-scripts" style="display:block;width:400px;height:200px;border:0"
  srcdoc="${source.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`
const frameSource = (body: string) => `<!doctype html><style>body{margin:0}
  main{position:absolute;left:100px;top:50px;transform:scale(.75);transform-origin:0 0}</style>
  <main>${inlineFrame('<!doctype html><body style="margin:0">' + body + '</body>')}</main>`

async function openFrame(page: Page, source: string) {
  page.setDefaultTimeout(5000)
  const preview = await openAuditPreview(page, source)
  await preview.setEditing(true)
  const child = page.frameLocator('iframe')
  const markers = child.locator('[data-html-preview-edit-markers]')
  await markers.waitFor({ state: 'attached' })
  const edit = async (x: number, y: number) => {
    preview.events.length = 0
    await page.mouse.dblclick(x, y)
    const report = () => preview.events.find(e => e.intent === 'edit')?.targets?.[0]
    await expect.poll(report).toBeDefined()
    return htmlPreviewTargetReportSchema.parse(report())
  }
  return { ...preview, child, markers, edit }
}

it('maps a scrolled child heading and image into the parent and writes only the selected child original', async () => {
  const page = await browser.newPage({ offline: true })
  try {
    const source = frameSource(`<div style="height:600px;padding:40px 0 0 20px">
      <h2 style="margin:0;font:24px/32px sans-serif">听力练习</h2>
      <img style="display:block" src="${image}"></div>`) + '<p>听力练习</p>'
    const { child, edit, send } = await openFrame(page, source)
    const heading = await edit(121, 92)
    expect(heading.rawText).toBe('听力练习')
    expect(heading.rect.x).toBeCloseTo(115, 1)
    const graphic = await edit(140, 116)
    expect(graphic).toMatchObject({ kind: 'image', rawText: image, rect: { x: 115, y: 104, width: 75, height: 30 } })
    await child.locator('body').evaluate(() => window.scrollTo(0, 20))
    const scrolled = await edit(121, 77)
    expect(scrolled.rawText).toBe('听力练习')
    expect(scrolled.rect.y).toBeCloseTo(heading.rect.y - 15, 1)
    const { authorKey, record } = scrolled.authoring!
    const records = { [authorKey]: { ...record, overrides: { text: '听力训练' } } }
    const saved = patchHtmlAuthoringRecords(source, records)
    await send({ type: 'html-preview.authoring-records', records })
    await expect.poll(() => child.locator('h2').textContent()).toBe('听力训练')
    expect(await page.locator('p').innerText()).toBe('听力练习')
    await send({ type: 'html-preview.authoring-records', records: {} })
    await expect.poll(() => child.locator('h2').textContent()).toBe('听力练习')
    await loadAuditHtml(page, saved, 'saved')
    expect(await child.locator('h2').textContent()).toBe('听力训练')
    expect(await page.locator('p').innerText()).toBe('听力练习')
  } finally { await page.close() }
}, 30_000)

it('owns the whole child gesture in edit mode, releases cancellation and restores the next real click on playback', async () => {
  const page = await browser.newPage({ offline: true })
  try {
    const source = frameSource(`<button style="width:200px;height:80px;font:24px sans-serif">Run</button>
      <script>for(const type of ['pointerdown','pointerup','click','dblclick','contextmenu'])
        document.querySelector('button').addEventListener(type, e => {if(e.isTrusted) document.body.dataset.events=(document.body.dataset.events||'')+type+','})</script>`)
    const { child, events, setEditing, markers } = await openFrame(page, source)
    const button = child.getByRole('button', { name: 'Run' })
    const gestures = () => events.flatMap(event => {
      if (event.event !== 'gesture') return []
      const value = htmlPreviewPageMessageSchema.parse(event)
      return value.event === 'gesture' ? [value] : []
    })
    await page.mouse.move(175, 80)
    await page.mouse.down()
    await page.mouse.move(205, 95, { steps: 3 })
    await expect.poll(() => gestures().at(-1)?.phase).toBe('update')
    const start = gestures()[0]!
    expect(start).toMatchObject({ phase: 'start', x: 175, y: 80 })
    expect(gestures().at(-1)).toMatchObject({ x: 205, y: 95, handle: start.handle, pointerId: start.pointerId })
    await button.evaluate((el, pointerId) => el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId })), start.pointerId)
    await expect.poll(() => gestures().at(-1)?.phase).toBe('cancel')
    await page.mouse.up()
    await page.mouse.click(175, 80)
    await expect.poll(() => gestures().at(-1)?.phase).toBe('end')
    expect(gestures().filter(e => e.phase !== 'update').map(e => e.phase)).toEqual(['start', 'cancel', 'start', 'end'])
    await page.mouse.dblclick(175, 80)
    await page.mouse.click(175, 80, { button: 'right' })
    await expect.poll(() => events.some(e => e.intent === 'edit')).toBe(true)
    expect(await child.locator('body').getAttribute('data-events')).toBeNull()
    await setEditing(false)
    await markers.waitFor({ state: 'detached' })
    await button.click()
    expect(await child.locator('body').getAttribute('data-events')).toBe('pointerdown,pointerup,click,')
  } finally { await page.close() }
}, 30_000)

it('selects the exposed part of an iframe image and leaves clicks beyond a scaled ancestor clip to the visible page', async () => {
  const page = await browser.newPage({ offline: true })
  try {
    const source = frameSource(`<img style="display:block;margin:20px 0 0 100px" src="${image}">`) +
      `<style>main{box-sizing:border-box;width:160px;height:200px;border:10px solid black;overflow:hidden}
      iframe{margin:-10px}p{position:absolute;top:65px;left:222px;margin:0;font:20px/30px Arial}</style><p>Outside</p>`
    const { edit } = await openFrame(page, source)
    // The full image is 175..250 on screen. The ancestor's right interior edge is 212.5.
    const target = await edit(205, 80)
    expect(target).toMatchObject({ kind: 'image', rawText: image, rect: { x: 175, y: 65, width: 75, height: 30 } })
    expect((await edit(230, 80)).rawText).toBe('Outside')
    await page.locator('main').evaluate(el => { el.style.width = '20px' })
    expect(await page.evaluate(() => document.elementFromPoint(205, 80)?.localName)).not.toBe('iframe')
    expect((await edit(230, 80)).rawText).toBe('Outside')
  } finally { await page.close() }
}, 30_000)

it('limits paint hits to the scaled client box and the clipped line, including zero-width content', async () => {
  const page = await browser.newPage({ offline: true })
  try {
    const bundle = await build({ entryPoints: ['src/shared/html/preview/authoringDom.ts'], format: 'iife', bundle: true,
      target: 'es2022', write: false, globalName: 'DomAuthor' })
    await loadAuditHtml(page, `<!doctype html><style>
      body{margin:0}section{position:absolute;left:20px;top:10px;transform:scale(.75);transform-origin:0 0;
        width:170px;height:90px;border:solid;border-width:4px 20px 6px 10px;overflow:hidden}
      img{display:block;width:200px;height:100px;margin:-4px 0 0 -10px}
      aside{position:absolute;left:215px;top:60px;width:140px;height:20px;overflow-y:clip}
      p{font:36px/40px Arial;margin:-10px 0 0}
    </style><section><img src="${image}"></section><aside><p>Visible</p></aside>
    <svg style="position:absolute;top:10px;left:400px" width="100" height="100">
      <line x1="20" x2="80" y1="40" y2="40" stroke-width="8" stroke="blue"/>
    </svg>`, 'clipped')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const isRed = (x: number, y: number) => {
      const index = (y * info.width + x) * 3
      return data[index]! > 220 && data[index + 1]! < 25 && data[index + 2]! < 25
    }
    const horizontal = [24, 28, 153, 156], vertical = [11, 14, 78, 82]
    const paintedX = horizontal.map(x => isRed(x, 40)), paintedY = vertical.map(y => isRed(40, y))
    expect(paintedX).toEqual([false, true, true, false])
    expect(paintedY).toEqual([false, true, true, false])
    const observed = await page.evaluate(({ horizontal, vertical }) => {
      const adapter = Reflect.get(window, 'DomAuthor').createDomAuthoring(document.body, { records: () => ({}) })
      const region = (node: Node, x: number, y: number) => adapter.painted(node, { x, y, width: 1, height: 1 })
      const image = document.querySelector('img')!, text = document.querySelector('p')!.firstChild!
      const hitsX = horizontal.map(x => region(image, x, 40))
      const hitsY = vertical.map(y => region(image, 40, y))
      const line = [55, 61, 78, 85].map(y => region(text, 225, y))
      const hit = (x: number, y: number) => adapter.hit(x, y)?.node === image
      const selected = horizontal.map(x => hit(x, 40))
      const parent = document.querySelector('section')!
      parent.style.width = '0'
      const hidden = adapter.painted(image), zeroHit = hit(28, 40)
      parent.style.width = '170px'
      parent.style.transform = 'translate(150px) rotate(90deg) scale(.75)'
      const rotated = horizontal.map(x => [region(image, 140, x - 10), hit(140, x - 10)])
      // An SVG line has no layout height but its stroke still paints.
      const stroke = adapter.paintedElementAt(450, 50)?.localName
      return { hitsX, hitsY, line, selected, hidden, zeroHit, rotated, stroke, text: adapter.painted(text) }
    }, { horizontal, vertical })
    expect(observed).toEqual({ hitsX: paintedX, hitsY: paintedY, line: [false, true, true, false], selected: paintedX,
      hidden: false, zeroHit: false, rotated: paintedX.map(hit => [hit, hit]), stroke: 'line', text: true })
  } finally { await page.close() }
}, 30_000)
