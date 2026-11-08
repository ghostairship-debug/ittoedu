// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import type { ExistingLayoutSlot } from '../../src/core/course/existingObjectLayout'
import type { HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'

let browser: Browser, page: Page
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: 'export {installExistingLayoutSlots} from "./src/main/workbench/contentApply/measurement/measureExistingLayoutSlots";export {captureHtmlDesignViewport} from "./src/main/workbench/contentApply/measurement/browserCapture";',
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'SlotSizingBrowser', target: 'es2022' })
  browser = await chromium.launch({ headless: true, ...(process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
afterAll(async () => { await browser?.close() })

const bounded: ExistingLayoutSlot = { key: '0', html: '', style: {}, width: 640, height: 360, kind: 'bounded', autoHeight: false }
async function installed(css: string) {
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0}main{margin:20px}${css}</style></head><body><main><div data-layout-ref="0"></div></main></body></html>`)
  return page.evaluate(async slot => {
    const api = (window as unknown as { SlotSizingBrowser: {
      installExistingLayoutSlots(slots: ExistingLayoutSlot[], urls: Record<string, string>): Promise<void>
      captureHtmlDesignViewport(wait: number): Promise<HtmlDesignCapture>
    } }).SlotSizingBrowser
    const host = document.querySelector<HTMLElement>('[data-layout-ref="0"]')!
    const read = () => {
      const rect = host.getBoundingClientRect(), style = getComputedStyle(host)
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        computedHeight: style.height, inlineHeight: host.style.height, aspectRatio: style.aspectRatio }
    }
    const before = read()
    await api.installExistingLayoutSlots([slot], {})
    const after = read(), capture = await api.captureHtmlDesignViewport(200)
    return { before, after, measured: capture.elements.find(element => element.attributes['data-layout-ref'] === slot.key)?.frame }
  }, bounded)
}

it('keeps a bounded slot inside its fixed CSS grid cell when height is not inline', async () => {
  const facts = await installed('main{display:grid;grid-template-columns:440px;grid-template-rows:120px;width:440px}')
  console.info('slot-sizing-grid', JSON.stringify(facts))
  expect(facts.before).toMatchObject({ x: 20, y: 20, width: 440, height: 120, inlineHeight: '' })
  expect(facts.after).toMatchObject({ x: 20, y: 20, width: 440, height: 120 })
  expect(facts.measured).toEqual({ width: 440, height: 120, transform: [1, 0, 0, 1, 20, 20] })
})

it('uses the original aspect ratio for a block whose CSS does not establish a height', async () => {
  const facts = await installed('main{width:440px}')
  console.info('slot-sizing-auto-block', JSON.stringify(facts))
  expect(facts.before).toMatchObject({ width: 440, height: 0, inlineHeight: '' })
  expect(facts.after.width).toBe(440)
  expect(facts.after.height).toBeCloseTo(440 * bounded.height / bounded.width, 6)
  expect(facts.measured).toEqual({ width: 440, height: 247.5, transform: [1, 0, 0, 1, 20, 20] })
})
