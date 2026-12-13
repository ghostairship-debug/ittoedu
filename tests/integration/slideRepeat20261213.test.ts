// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { assembleMeasuredHtml, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import type { ContentObjectDraft } from '../../src/core/contentApply/planning/types'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { prepareMeasurementDocument, retainedMeasurementScopeHtml } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

it('expands a partial final cycle before assigning source paths and resolving local assets', () => {
  const html = `<div data-guoling-repeat="3">
    <img src="cw-resource:photo"><span>text</span>
  </div><guoling-native></guoling-native>`
  const prepared = prepareMeasurementDocument({ html, resourceUrls: { photo: 'https://measure.invalid/photo' } })
  expect(prepared.diagnostics).toEqual([])
  expect(prepared.html.match(/https:\/\/measure.invalid\/photo/g)).toHaveLength(2)
  expect(prepared.originalElements.get('0/2')?.attributes.src).toBe('cw-resource:photo')
  expect(retainedMeasurementScopeHtml({ html: prepared.sourceHtml }, [0, 2])).toContain('cw-resource:photo')
  expect(prepared.nativeElements.map(item => item.sourcePath)).toEqual([[1]])
  expect(prepareMeasurementDocument({ html: prepared.sourceHtml }).sourceHtml).toBe(prepared.sourceHtml)
})

it('leaves invalid cycles intact with local diagnostics and expands a valid sibling', () => {
  const invalid = ['<div data-guoling-repeat="1.5"><i>A</i></div>', '<div data-guoling-repeat="7"></div>',
    '<div data-guoling-repeat="3"><b><i id="ref">B</i></b></div>',
    '<div data-guoling-repeat="3"><span data-formula-id="f">x</span></div>',
    '<div data-guoling-repeat="3"><b data-guoling-nav="step.next">Next</b></div>',
    '<div data-guoling-repeat="3"><guoling-native></guoling-native></div>',
    '<div data-guoling-repeat="3"><button>Run</button></div>'].join('')
  const prepared = prepareMeasurementDocument({ html: invalid + '<div data-guoling-repeat="2"><i>OK</i></div>' })
  expect(prepared.sourceHtml.startsWith(invalid)).toBe(true)
  expect(prepared.sourceHtml).toContain('<i>OK</i><i>OK</i>')
  expect(prepared.diagnostics.map(item => [item.code, item.sourcePath]))
    .toEqual(Array.from({ length: 7 }, (_, i) => ['html-repeat-retained', [i]]))
})

it('lays out from the requested edge and gives each measured cell its own native editable text', async () => {
  const html = `<style>section{width:260px;font:20px/1 Arial}</style>
    <section data-guoling-repeat="5" style="gap:5px"><span>A</span><span>B</span></section>
    <section data-guoling-repeat="4" dir="rtl"><div dir="ltr"><span data-guoling-index></span>X</div><div dir="ltr">Y</div></section>`
  const prepared = prepareMeasurementDocument({ html })
  const bundle = await build({ entryPoints: ['src/main/workbench/contentApply/measurement/browserCapture.ts'],
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'Measure', target: 'es2022' })
  const browser = await chromium.launch({ executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    const viewport = { width: 1280, height: 720 }
    const page = await browser.newPage({ viewport, offline: true })
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.setContent(prepared.html)
    const rows = await page.locator('section').evaluateAll(nodes => nodes.map(row => Array.from(row.children, cell => {
      const { x, width } = cell.getBoundingClientRect()
      return { x, width, text: cell.textContent }
    }).sort((a, b) => a.x - b.x)))
    expect(rows[0]!.map(item => item.text)).toEqual(['A', 'B', 'A', 'B', 'A'])
    expect(rows[0]!.map(item => item.width)).toEqual([48, 48, 48, 48, 48])
    expect(rows[1]!.map(item => item.text)).toEqual(['Y', '3X', 'Y', '1X'])
    const capture = await page.evaluate(() => (window as unknown as {
      Measure: { captureHtmlDesignViewport(ms: number): Promise<HtmlDesignCapture> }
    }).Measure.captureHtmlDesignViewport(200))
    const assembly = assembleMeasuredHtml(capture, { html: prepared.sourceHtml }, 'content')
    const result = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: randomUUID, page: { ...viewport, adoptBackground: true } })
    const flatten = (item: ContentObjectDraft): ContentObjectDraft[] => [item, ...(item.children ?? []).flatMap(flatten)]
    const cells = (result.drafts ?? [result.draft]).flatMap(flatten).filter(item => item.definitionId === 'guoling.text')
    expect(cells).toHaveLength(9)
    expect(cells.slice(0, 5).map(item => item.frame?.transform[4])).toEqual([0, 53, 106, 159, 212])
  } finally { await browser.close() }
})
