// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { indexHtmlElements } from '../../src/shared/html/htmlSourceScanner'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Awaited<ReturnType<typeof launchTestChromium>>
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

it('keeps native borders, clipping and gradients editable without shifting the child', async () => {
  const html = '<style>body{margin:0}</style><main style="width:200px;height:100px;position:relative;' +
    'background:rgb(20,40,60);border:4px solid rgb(1,2,3);border-radius:16px;opacity:.7;overflow:hidden">' +
    '<div style="position:absolute;left:10px;top:15px;width:40px;height:30px;background:linear-gradient(red,blue)"></div></main>'
  const { start, end } = indexHtmlElements(html).elements.find(node => node.name === 'main')!.full
  const edit = applyHtmlSourceEdit(html, { type: 'style', target: { kind: 'element', from: start, to: end },
    patch: { background: 'rgba(40,80,120,0.5)' } })
  if (!edit.ok) throw new Error(edit.message)
  const page = await browser.newPage({ offline: true })
  try {
    await page.setContent(html)
    const position = await page.locator('main > div').boundingBox()
    expect(position).toEqual({ x: 14, y: 19, width: 40, height: 30 })
    await page.setContent((await compileDelivery(edit.source)).html)
    expect(await page.locator('main > div').boundingBox()).toEqual(position)
    expect(await page.locator('main').evaluate(node => {
      const style = getComputedStyle(node)
      return [style.backgroundColor, style.opacity, style.borderLeftWidth, style.overflow, style.borderRadius,
        getComputedStyle(node.firstElementChild!).backgroundImage]
    })).toEqual(['rgba(40, 80, 120, 0.5)', '0.7', '4px', 'hidden', '16px', expect.stringContaining('linear-gradient')])
  } finally { await page.close() }
})

it('keeps local SVG definitions, sharp stroke joins, nested coordinates and referenced artwork in the reader', async () => {
  const html = '<svg role="img" aria-label="图示" viewBox="0 0 100 100" width="200" height="200" style="border:3px solid black">' +
    '<defs><path id="triangle" d="M10 90L50 10L90 90"/></defs>' +
    '<use href="#triangle" stroke="black" stroke-width="12" fill="none" stroke-linejoin="miter"/>' +
    '<svg x="10" y="20" width="60" height="30"><defs><linearGradient id="nested-paint">' +
    '<stop stop-color="red"/><stop offset="100%" stop-color="blue"/></linearGradient></defs>' +
    '<rect width="20" height="10" fill="url(#nested-paint)"/></svg></svg>'
  const page = await browser.newPage({ offline: true })
  try {
    const geometry = async (source: string) => {
      await page.setContent(source)
      return page.evaluate(() => {
        const root = document.querySelector('svg')!, path = root.querySelector('use')!, box = root.querySelector('rect')!
        return { label: root.getAttribute('aria-label'), stroke: getComputedStyle(path).strokeLinejoin,
          width: path.getBBox().width, outer: root.getBoundingClientRect().width,
          nested: [box.getBoundingClientRect().x, box.getBoundingClientRect().y, box.getBoundingClientRect().width],
          paint: getComputedStyle(box).fill, stops: root.querySelectorAll('stop').length }
      })
    }
    const before = await geometry(html)
    expect(before).toMatchObject({ label: '图示', stroke: 'miter', width: 80, outer: 206, stops: 2,
      paint: expect.stringContaining('#nested-paint') })
    expect(await geometry((await compileDelivery(html)).html)).toEqual(before)
  } finally { await page.close() }
})

it('preserves the campus SVG as source geometry, including native text and round stroke caps', async () => {
  const html = await readFile('tests/fixtures/nativeCampusSvg20261017.html', 'utf8')
  const path = indexHtmlElements(html).elements.find(node => node.name === 'path')!.full
  const edit = applyHtmlSourceEdit(html, { type: 'attributes', target: { kind: 'element', from: path.start, to: path.end },
    patch: { fill: '#235641' } })
  if (!edit.ok) throw new Error(edit.message)
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 720 } })
  try {
    await page.setContent(html)
    const svg = page.locator('svg')
    const geometry = () => svg.locator('rect,ellipse,circle,path,text').evaluateAll(nodes => nodes.map(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { tag: node.localName, x, y, width, height }
    }))
    const original = await geometry()
    expect(original.length).toBeGreaterThan(16)
    await page.setContent((await compileDelivery(edit.source)).html)
    expect(await svg.boundingBox()).toEqual({ x: 646, y: 123, width: 568, height: 440 })
    expect(await geometry()).toEqual(original)
    expect(await svg.locator('path').first().getAttribute('fill')).toBe('#235641')
    expect(await svg.locator('text').allTextContents()).toEqual(['硬化地面', '未硬化土壤'])
    expect(await svg.locator('g[stroke-linecap] path').evaluate(node => getComputedStyle(node).strokeLinecap)).toBe('round')
  } finally { await page.close() }
})
