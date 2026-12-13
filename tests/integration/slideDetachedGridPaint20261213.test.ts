// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { assembleMeasuredHtml, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import type { ContentObjectDraft } from '../../src/core/contentApply/planning/types'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

it('keeps painted grid items filling their own slide frames after removing the grid parent', async () => {
  const html = `<style>
    .tray{display:grid;grid-template-columns:26px 32px;grid-template-rows:26px;gap:3px}
    .tray>i{box-sizing:border-box;width:100%;height:100%;background:#f5c95f;border:1px solid #fff7da}
    .nested{display:grid}
  </style><div class="tray"><i class="plain"></i><i class="nested"></i></div>`
  const viewport = { width: 1280, height: 720 }
  const bundle = await build({ entryPoints: ['src/main/workbench/contentApply/measurement/browserCapture.ts'],
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'Measure', target: 'es2022' })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const page = await browser.newPage({ viewport, offline: true })
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.setContent(prepareMeasurementDocument({ html }).html)
    const paint = (el: Element) => {
      const { width, height } = el.getBoundingClientRect(), style = getComputedStyle(el)
      return { width, height, display: style.display, border: style.borderWidth, background: style.backgroundColor }
    }
    const original = await page.locator('.tray>i').evaluateAll(items => items.map(item => getComputedStyle(item).display))
    expect(original).toEqual(['block', 'grid'])
    const capture = await page.evaluate(() => (window as unknown as {
      Measure: { captureHtmlDesignViewport(ms: number): Promise<HtmlDesignCapture> }
    }).Measure.captureHtmlDesignViewport(200))
    const assembly = assembleMeasuredHtml(capture, { html }, 'content')
    const result = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: randomUUID, page: { ...viewport, adoptBackground: true } })
    const flatten = (item: ContentObjectDraft): ContentObjectDraft[] => [item, ...(item.children ?? []).flatMap(flatten)]
    const items = (result.drafts ?? [result.draft]).flatMap(flatten).filter(item => item.definitionId === 'guoling.web')
    expect(items).toHaveLength(2)
    for (const [index, item] of items.entries()) {
      const frame = { width: index ? 32 : 26, height: 26 }
      expect(item.frame).toMatchObject(frame)
      const source = item.data as { html: string; css?: string }
      await page.setViewportSize(frame)
      await page.setContent(`<!doctype html><style>${source.css ?? ''}</style>${source.html}`)
      expect(await page.locator('i').evaluate(paint)).toEqual({
        ...frame, display: original[index], border: '1px', background: 'rgb(245, 201, 95)',
      })
    }
  } finally { await browser.close() }
})
