// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Browser, Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { domAuthoringFactorySource, type createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { IDENTITY_MATRIX, frameToSpaceMatrix, transformPoint } from '../../src/shared/affineGeometry'
import { LocalAuthorTransformGesture } from '../../src/shared/html/authorTransform'
import { componentAuthorGeometryObservationSchema, type ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'

type Harness = Window & typeof globalThis & { adapter: ReturnType<typeof createDomAuthoring>; records: Record<string, ComponentAuthorRecord> }
let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

async function mount(page: Page) {
  await page.setContent(`<svg width="720" height="360" viewBox="0 0 360 180">
    <g transform="translate(21 7) rotate(9)" fill="navy">
      <text x="120" y="40" text-anchor="end" transform="rotate(-12 120 40)"><tspan id="title">标注</tspan></text>
      <text x="100" y="90" id="value">45%</text>
      <text x="100" y="130">共享<tspan>布局</tspan></text>
    </g></svg>`)
  await page.addScriptTag({ content: `window.records={};window.adapter=${domAuthoringFactorySource()}(document.documentElement,{records:()=>window.records})` })
  return page.evaluate(() => {
    const { adapter } = window as Harness
    return adapter.scan().map(({ authorKey, initialValue, record, geometry, node }) => {
      const r = node.parentElement!.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
      return { authorKey, initialValue, record, geometry, x, y, hit: adapter.hit(x, y)?.authorKey }
    })
  })
}

it('moves and scales an SVG label in the group coordinate system while keeping the tspan style local', async () => {
  const page = await browser.newPage()
  try {
    const [title, value, prefix, suffix] = await mount(page)
    expect(title!.hit).toBe(title!.authorKey)
    expect(prefix!.geometry).toBeUndefined()
    expect(suffix!.geometry).toBeUndefined()
    const geometry = componentAuthorGeometryObservationSchema.parse(title!.geometry)
    const map = frameToSpaceMatrix(geometry.frame, geometry.parentToInstance)
    const anchor = transformPoint(map, { x: 0, y: 0 })
    const tip = (k: number) => transformPoint(map, { x: geometry.frame.width * k, y: geometry.frame.height * k })
    const start = { geometry, kind: 'text' as const, rootToSurface: IDENTITY_MATRIX, surfaceToPointer: IDENTITY_MATRIX }
    const move = new LocalAuthorTransformGesture({ ...start, mode: 'drag', pointer: tip(1) })
    const delta = move.update({ x: tip(1).x + 23, y: tip(1).y - 8 }).geometry
    const measure = (frozen?: { x: number; y: number; width: number; height: number }) => page.evaluate(frozen => {
      const read = (id: string) => {
        const element = document.querySelector<SVGGraphicsElement>(id)!, r = element.getBoundingClientRect()
        // Chromium can remeasure glyphs at the new raster scale. Transform
        // the original handle positions through the actual on-screen matrix.
        const { x, y, width, height } = id === '#title' && frozen ? frozen : element.closest('text')!.getBBox()
        const matrix = element.getScreenCTM()!
        const a = new DOMPoint(x, y).matrixTransform(matrix), b = new DOMPoint(x + width, y + height).matrixTransform(matrix)
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height, box: { x, y, width, height },
          ax: a.x, ay: a.y, bx: b.x, by: b.y, fill: getComputedStyle(element).fill, labelFill: getComputedStyle(element.closest('text')!).fill }
      }
      return { title: read('#title'), value: read('#value') }
    }, frozen)
    const before = await measure()
    expect(before.title.ax).toBeCloseTo(anchor.x, 3)
    expect(before.title.ay).toBeCloseTo(anchor.y, 3)
    await page.evaluate(({ key, delta }) => (window as Harness).adapter.previewGeometry(key, delta), { key: title!.authorKey, delta })
    const moved = await measure()
    expect(moved.title.x).toBeCloseTo(title!.x + 23)
    expect(moved.title.y).toBeCloseTo(title!.y - 8)
    expect(moved.value.x).toBeCloseTo(value!.x)
    const resize = new LocalAuthorTransformGesture({ ...start, mode: 'resize', pointer: tip(1), handle: 'se' })
    const patch = resize.update(tip(1.5)).geometry
    expect(patch.scaleX).toBeCloseTo(1.5)
    expect(patch.scaleY).toBeCloseTo(1.5)
    expect(patch.width).toBeUndefined()
    await page.evaluate(({ key, record, patch }) => {
      const host = window as Harness
      host.records[key] = { ...record, overrides: { geometry: patch, style: { fill: 'red' } } }
      host.adapter.previewGeometry(key, null)
    }, { key: title!.authorKey, record: title!.record, patch })
    const resized = await measure(before.title.box)
    expect(resized.title.ax).toBeCloseTo(anchor.x, 3)
    expect(resized.title.ay).toBeCloseTo(anchor.y, 3)
    expect(resized.title.bx).toBeCloseTo(tip(1.5).x, 3)
    expect(resized.title.by).toBeCloseTo(tip(1.5).y, 3)
    expect(resized.title.width).toBeGreaterThan(before.title.width)
    expect(resized.title.height).toBeGreaterThan(before.title.height)
    expect(resized.title.fill).toBe('rgb(255, 0, 0)')
    expect(resized.title.labelFill).toBe('rgb(0, 0, 128)')
    expect(resized.value).toEqual(before.value)
    await page.evaluate(() => { const host = window as Harness; host.records = {}; host.adapter.refresh() })
    expect(await measure()).toEqual(before)
  } finally { await page.close() }
})

it('keeps presentation on a keyed live SVG readout without forcing the old number back', async () => {
  const page = await browser.newPage()
  try {
    const [, value] = await mount(page)
    const result = await page.evaluate(({ authorKey, record }) => {
      const host = window as Harness, label = document.querySelector('#value')!
      host.records[authorKey] = { ...record, overrides: { geometry: { translateX: 12 }, style: { fill: 'red' } } }
      host.adapter.refresh()
      label.textContent = '70%'
      host.adapter.refresh()
      const current = host.adapter.describe(label.firstChild!)!
      const styled = getComputedStyle(label).translate
      host.records[authorKey]!.overrides.text = '固定值'
      host.adapter.refresh()
      const inspect = () => {
        host.adapter.refresh()
        const field = host.adapter.describe(label.firstChild!)!
        const style = getComputedStyle(label)
        return { shown: label.textContent, observed: field.initialValue, status: field.bindingStatus,
          translate: style.translate, fill: style.fill }
      }
      const different = inspect()
      label.textContent = '45%'
      const restored = inspect()
      label.textContent = '71%'
      const redrawn = inspect()
      label.insertAdjacentHTML('afterend', '<text id="value" x="110" y="120">45%</text>')
      host.adapter.refresh()
      const ambiguous = [...document.querySelectorAll('#value')].map(el => [el.textContent, getComputedStyle(el).translate])
      return { key: current.authorKey, value: current.initialValue, styled, different, restored, redrawn, ambiguous }
    }, value!)
    const presentation = { translate: '12px', fill: 'rgb(255, 0, 0)' }
    expect(result).toEqual({ key: value!.authorKey, value: '70%', styled: '12px',
      different: { ...presentation, shown: '70%', observed: '70%', status: 'unresolved' },
      restored: { ...presentation, shown: '固定值', observed: '固定值', status: 'bound' },
      redrawn: { ...presentation, shown: '71%', observed: '71%', status: 'unresolved' },
      ambiguous: [['71%', 'none'], ['45%', 'none']] })
  } finally { await page.close() }
})
