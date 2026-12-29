// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { pictureSource, pictureTagEdits, preservedPictureFrame, writeLivePicture } from '../../src/main/workbench/htmlPreview/htmlPictureSource'
import { writeLiveStyle } from '../../src/shared/html/liveEdit'
import type { HtmlPreviewTargetReport } from '../../src/shared/html/preview/contracts'
import type { HtmlPreviewSourceLocator } from '../../src/shared/workbench/htmlPreview'

const picture = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>').toString('base64')
function report(tag: string, rawText = ''): HtmlPreviewTargetReport {
  return { kind: 'image', handle: tag, rawText, scriptCreated: false, attributeName: tag === 'img' ? 'src' : null,
    sectionOrder: null, domPath: [], rect: { x: 0, y: 0, width: 100, height: 100 },
    live: { selector: '#photo', tag, display: 'block', movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' } }
}
const locator = (): HtmlPreviewSourceLocator => ({ documentId: 'doc', epoch: 'one', revision: 0, bindingVersion: 0, targetKind: 'image',
  elementSpan: { start: 0, end: 0 }, valueSpan: null, expectedRaw: '', attributeName: 'src' })

it('replaces one picture or all explicit copies, restoring responsive candidates without losing later styles', () => {
  const html = '<picture><source type="image/webp" srcset="old.webp 2x"><img src="old.png" srcset="old.png 2x"></picture><img src="old.png">'
  const address = locator()
  address.elementSpan = { start: html.indexOf('<img'), end: html.indexOf('</picture>') }
  const hit = pictureSource(html, report('img','old.png'), address)!
  if (hit.kind !== 'tag') throw Error('Missing image')
  expect(address.imageCopies).toBe(2)
  const apply = (source: string, starts: number[], url?: string) => pictureTagEdits(source, starts, url, 'image/svg+xml', true)!
    .sort((a,b) => b.from - a.from).reduce((s,e) => s.slice(0,e.from) + e.text + s.slice(e.to), source)
  const one = apply(html, hit.starts.slice(0,1), picture)
  expect(one.endsWith('<img src="old.png">')).toBe(true)
  expect(apply(html, hit.starts, picture).endsWith('<img src="old.png">')).toBe(false)
  const second = apply(one,[one.indexOf('<img')], 'next.jpg').replace('<img ', '<img style="opacity:.5" ')
  const restored = apply(second,[second.indexOf('<img')])
  expect(restored).toContain('srcset="old.webp 2x"')
  expect(restored).toContain('type="image/webp"')
  expect(restored).toContain('<img style="opacity:.5" src="old.png" srcset="old.png 2x">')
  expect(restored).not.toContain('data-gl-original-image')
})

it('keeps nested SVG controls visible and clickable while replacing and restoring a scoped drawing', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const svg = report('svg')
    svg.live!.guard = { view: { selector: '#page', text: '1 / 2' } }
    const html = '<!doctype html><body><div id="page">1 / 2</div><svg id="photo" width="100" height="100"><rect width="100" height="100"/>' +
      '<g transform="translate(15,10)"><g role="button" onclick="this.setAttribute(\'data-hit\',\'yes\')"><circle r="10" cx="20" cy="20"/></g></g></svg>'
    const next = writeLivePicture(html, { kind: 'svg' }, svg, picture)!
    const moved = writeLiveStyle(next, svg.live!, { translate: '15px 10px' })
    await page.setContent(moved)
    const css = (selector:string) => page.locator(selector).evaluate(el => ({
      bg:getComputedStyle(el).backgroundImage, opacity:getComputedStyle(el).opacity, translate:getComputedStyle(el).translate }))
    expect((await css('svg')).bg).toContain(picture)
    expect((await css('rect')).opacity).toBe('0')
    expect((await css('circle')).opacity).toBe('1')
    await page.locator('circle').click({ timeout: 1200 })
    expect(await page.locator('[role=button]').getAttribute('data-hit')).toBe('yes')
    const restored = writeLivePicture(moved, { kind: 'svg' }, svg)!
    await page.setContent(restored)
    expect((await css('rect')).opacity).toBe('1')
    expect(await css('svg')).toMatchObject({ bg: 'none', translate: '15px 10px' })
  } finally { await browser.close() }
})

it('preserves responsive dimensions, background decorations and the unedited instance of a shared image', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const img = report('img')
    img.imageStyle = { width: '120px', height: '40px', 'auto-height': '1' }
    const html = '<!doctype html><body><div style="width:240px"><img id="photo" style="width:50%" src="' + picture + '"></div>'
    await page.setContent(writeLiveStyle(html, img.live!, preservedPictureFrame(img)!))
    expect(await page.locator('img').boundingBox()).toMatchObject({ width:120, height:40 })
    await page.locator('div').evaluate(el => { el.style.width = '360px' })
    expect(await page.locator('img').boundingBox()).toMatchObject({ width:180, height:60 })
    const bg = report('div')
    bg.imageStyle = { 'background-image': 'linear-gradient(red, transparent), url("old.png")' }
    const source = '<!doctype html><body><div id="photo" style="background-image:linear-gradient(red, transparent), url(old.png)"></div>'
    const changed = writeLivePicture(source, {kind:'background'}, bg, picture)!
    await page.setContent(changed)
    const css = await page.locator('div').evaluate(el => getComputedStyle(el).backgroundImage)
    expect(css).toContain('linear-gradient')
    expect(css).toContain(picture)
    await page.setContent(writeLivePicture(changed, {kind:'background'}, bg)!)
    expect(await page.locator('div').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('old.png')
    const generated = '<!doctype html><body><img id="photo" src="one.png"><img src="one.png">'
    await page.setContent(writeLivePicture(generated, {kind:'instance'}, img, picture)!)
    const values = await page.locator('img').evaluateAll(images => images.map(el => getComputedStyle(el).content))
    expect(values[0]).toContain(picture)
    expect(values[1]).toBe('normal')
  } finally { await browser.close() }
})
