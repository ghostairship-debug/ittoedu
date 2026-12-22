// @vitest-environment node
import { loadAuditHtml, openAuditPreview } from '../helpers/nativePreviewAudit'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'

const sameTitle = 'Same title'
const svg = (color: string, width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="12"><rect width="100%" height="100%" fill="${color}"/></svg>`
const media = { original: svg('red', 20), replacement: svg('blue', 40) }
const resourceUrls = Object.fromEntries(Object.entries(media).map(([id, source]) => [id, `data:image/svg+xml,${encodeURIComponent(source)}`]))
const quote = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

function documentHtml(extra = '') {
  return `<!doctype html><html><head><style>
    body{margin:0;font:16px/32px sans-serif;perspective:1000px}p{position:absolute;left:10px;top:8px;width:230px;height:32px;margin:0}
    img{position:absolute;left:10px;top:48px;width:40px;height:24px}button{position:absolute;left:100px;top:48px}
    iframe{position:absolute;box-sizing:content-box}
    </style></head><body><p id="title">${sameTitle}</p><img id="photo" src="${resourceUrls.original}">
    <button id="counter">Count 0</button>${extra}<script>
      window.__boots=(window.__boots||0)+1;let count=0;
      document.getElementById('counter').addEventListener('click',event=>event.currentTarget.textContent='Count '+ ++count);
    </script></body></html>`
}

function modelFixture() {
  const grandchild = documentHtml(`<script>
    addEventListener('message', event => {
      if (event.data !== 'probe-grandchild') return
      const title = document.getElementById('title'), img = document.getElementById('photo')
      const text = document.createRange()
      text.selectNodeContents(title.firstChild)
      let opaque = false
      try { void parent.document.body } catch { opaque = true }
      top.postMessage({ type:'grandchild', opaque, boots:window.__boots, text:title.textContent,
        glyphs:text.getBoundingClientRect().toJSON(), photo:img.getBoundingClientRect().toJSON(),
        color:getComputedStyle(title).color, counter:document.getElementById('counter').textContent,
        image:img.naturalWidth, ready: !!document.querySelector('[data-html-preview-edit-markers]') }, '*')
    })
  </script>`)
  const child = documentHtml(`<iframe id="grandchild" sandbox="allow-scripts" style="left:18px;top:90px;width:285px;height:125px;border:3px solid black" srcdoc="${quote(grandchild)}"></iframe>`)
  const html = documentHtml(`<iframe id="child" sandbox="allow-scripts" style="left:20px;top:90px;width:360px;height:280px;border:5px solid black;transform:scale(.9);transform-origin:top left" srcdoc="${quote(child)}"></iframe>
    <iframe id="sibling" sandbox="allow-scripts" style="left:440px;top:90px;width:320px;height:230px;border:2px solid black" srcdoc="${quote(documentHtml())}"></iframe>`)
  return html
}

// Current Chromium can hide a second cross-process sandbox from frameLocator.
// Ask it for observations only. All input still goes through real mouse events.
type Box = { x: number; y: number; width: number; height: number }
function probe(page: Page) {
  return page.evaluate(() => new Promise<{ text: string; image: number; ready: boolean; counter: string; glyphs: Box; photo: Box }>((resolve, reject) => {
    const frame = window.frames[0]!.frames[0]!
    const timer = setTimeout(() => reject(new Error('孙页面未响应')), 3000)
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame || event.data?.type !== 'grandchild') return
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      resolve(event.data)
    }
    window.addEventListener('message', onMessage)
    frame.postMessage('probe-grandchild', '*')
  }))
}

const screenX = (x: number) => 20 + .9 * (5 + 18 + 3 + x)
const screenY = (y: number) => 90 + .9 * (5 + 90 + 3 + y)

function expectMapped(actual: Box, local: Box) {
  expect(actual.x).toBeCloseTo(screenX(local.x), 3)
  expect(actual.y).toBeCloseTo(screenY(local.y), 3)
  expect(actual.width).toBeCloseTo(.9 * local.width, 3)
  expect(actual.height).toBeCloseTo(.9 * local.height, 3)
}

it('edits only the clicked opaque grandchild and runs its live controls and media after a cold reader open', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 580 } })
    page.setDefaultTimeout(5000)
    const source = modelFixture()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const { events, setEditing } = await openAuditPreview(page, source)
    await setEditing(true)
    await expect.poll(async () => (await probe(page)).ready, { timeout: 5000 }).toBe(true)
    const local = await probe(page)
    expect(local).toMatchObject({ text: sameTitle, image: 20, opaque: true, boots: 1 })
    // The text hit is the glyph range, not the paragraph's CSS line box.
    const { glyphs } = local
    await page.mouse.dblclick(screenX(glyphs.x + glyphs.width / 2), screenY(glyphs.y + glyphs.height / 2))
    const edit = () => events.find(e => e.intent === 'edit')?.targets?.[0]
    await expect.poll(edit, { timeout: 4000 }).toBeDefined()
    const report = htmlPreviewTargetReportSchema.parse(edit())
    expect(report).toMatchObject({ kind: 'text', rawText: sameTitle, bindingStatus: 'bound' })
    const { authorKey, record } = report.authoring!
    expect(record.scope?.['html:frame']).toBe('/id:child/id:grandchild')
    expectMapped(report.rect, glyphs)
    events.length = 0
    await page.mouse.dblclick(screenX(24), screenY(58))
    await expect.poll(edit, { timeout: 4000 }).toBeDefined()
    const photo = htmlPreviewTargetReportSchema.parse(edit())
    expect(photo).toMatchObject({ kind: 'image', bindingStatus: 'bound' })
    expectMapped(photo.rect, local.photo)
    expect(photo.authoring?.record.scope).toEqual(record.scope)
    const edited = patchHtmlAuthoringRecords(source, {
      [photo.authoring!.authorKey]: { ...photo.authoring!.record, overrides: { src: resourceUrls.replacement! } },
      [authorKey]: { ...record, overrides: { text: '只改孙页面 & <原文>', style: { color: 'teal' } } },
    })
    expect(replayScriptBytes(edited)).toBe(0)
    expect(edited).not.toContain('cw-html-frame-bootstrap')
    expect(edited).not.toContain('data-cw-frame-key')
    expect(errors).toEqual([])
    await page.close()
    const reader = await browser.newPage({ offline: true })
    reader.setDefaultTimeout(4000)
    reader.on('pageerror', error => errors.push(error.message))
    await loadAuditHtml(reader, (await compileDelivery(edited)).html, 'reader')
    expect(await probe(reader)).toMatchObject({
      text: '只改孙页面 & <原文>', image: 40, color: 'rgb(0, 128, 128)', boots: 1, opaque: true, ready: false,
    })
    for (const realm of [reader, reader.frameLocator('#child'), reader.frameLocator('#sibling')]) {
      expect(await realm.locator('#title').textContent()).toBe(sameTitle)
      expect(await realm.locator('#photo').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(20)
    }
    await reader.mouse.click(screenX(115), screenY(58))
    await expect.poll(async () => (await probe(reader)).counter).toBe('Count 1')
    expect(await reader.frameLocator('#child').locator('#counter').textContent()).toBe('Count 0')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
