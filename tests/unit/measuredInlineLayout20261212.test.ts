// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { assembleMeasuredHtml, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { planContentApply } from '../../src/main/workbench/contentApply/application/plan'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

it('keeps CSS rows and cells separately editable through GLX while retaining inline text and shared links', async () => {
  const html = `<style>
    body{font:16px/24px Arial} .stack span{display:block}
    .row{display:flex;width:400px;justify-content:space-between}.row span{width:100px}
    .cells{display:grid;grid-template-columns:130px 170px;background:#def;width:300px}
    .legend span{display:inline-block;width:80px}
  </style>
  <div class="stack"><span>第一行</span><span>第二行</span></div>
  <div class="row"><span>左列</span><span>右列</span></div>
  <div class="cells" aria-label="双栏"><span>起点</span><span>终点</span></div>
  <div><span class="legend"><span>蓝色</span><span>红色</span></span></div>
  <p>段内<strong>强调</strong></p>
  <div class="stack">正文<span>附注</span></div>
  <a href="#page" class="row"><span>同一</span><span>链接</span></a>`
  const viewport = { width: 1280, height: 720 }
  const bundle = await build({ entryPoints: ['src/main/workbench/contentApply/measurement/browserCapture.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'Measure', target: 'es2022' })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  let capture: HtmlDesignCapture
  try {
    const page = await browser.newPage({ viewport })
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.setContent(prepareMeasurementDocument({ html }).html)
    capture = await page.evaluate('Measure.captureHtmlDesignViewport(500)')
  } finally { await browser.close() }

  const result = assemblyContentDraft(assembleMeasuredHtml(capture, { html }), {}, {
    definitions: {}, createFormulaId: randomUUID, page: { ...viewport, adoptBackground: true } })
  const blank = createBlankCourseProjectV10()
  const plan = planContentApply({ project: blank, createId: randomUUID, preserveLayout: true, request: {
    intent: 'insert', target: { kind: 'container', container: { kind: 'instance', instanceId: blank.rootIds[0]! } },
    source: { kind: 'objects', objects: result.drafts!, definitions: result.definitions } } })
  const project = applyComponentOperation(blank, plan.command)
  const named = (name: string) => Object.values(project.instances).find(instance => instance.name === name)!
  const first = named('第一行'), second = named('第二行')
  expect(first.frame?.transform).toEqual([1, 0, 0, 1, 0, 0])
  expect(second.frame?.transform).toEqual([1, 0, 0, 1, 0, 24])
  expect(named('左列').frame?.transform[4]).toBe(0)
  expect(named('右列').frame?.transform[4]).toBe(300)
  const cells = named('双栏').childIds!.map(id => project.instances[id]!)
  expect(cells.map(item => item.definitionId)).toEqual(['guoling.shape', 'guoling.text', 'guoling.text'])
  expect(cells[2]!.frame?.transform).toEqual([1, 0, 0, 1, 130, 0])
  expect(named('红色').frame?.transform[4]).toBe(80)
  expect(named('段内强调').data).toMatchObject({ content: { inlines: [{ text: '段内' }, { text: '强调', style: { bold: true } }] } })
  expect(named('正文附注').data).toMatchObject({ html: expect.stringContaining('正文<span>附注</span>') })
  expect(named('同一链接').data).toMatchObject({ html: expect.stringContaining('href="#page"') })

  const changed = applyComponentOperation(project, captureComponentOperation(project, [
    { type: 'frame.set', instanceId: first.id, frame: { ...first.frame!, transform: [1, 0, 0, 1, 16, 0] } },
    { type: 'data.set', instanceId: second.id, path: ['content'], value: { inlines: [{ type: 'text', text: '改后的第二行' }] } },
  ]))
  const bytes = createCourseProjectV10Archive({ project: changed, resources: { assets: {}, components: {} } })
  const { instances } = openCourseProjectV10Archive(bytes).project
  expect(instances[first.id]).toMatchObject({ data: first.data, frame: { transform: [1, 0, 0, 1, 16, 0] } })
  expect(instances[second.id]).toMatchObject({ frame: second.frame, data: { content: { inlines: [{ text: '改后的第二行' }] } } })
})
