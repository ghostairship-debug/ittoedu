// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { assembleMeasuredHtml, type HtmlAssemblyObject, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentAppearanceEdits } from '../../src/core/course/componentAppearanceEdits'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { projectHtmlProjection } from '../../src/core/projectFiles/componentPlatform/projection'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import type { ComponentInstance, CourseProjectV10, JsonObject } from '../../src/shared/contracts/component-platform'

// Frozen tools[6] insert body from independent-native-text-final-86sCMT; no missing title is added.
const originalModelHtml = "<style>\n*{box-sizing:border-box} .board{width:1280px;height:720px;padding:26px 34px;background:linear-gradient(135deg,#f1f8fc 0%,#eaf7f3 100%);color:#18364a;font-family:\"Microsoft YaHei\",sans-serif;display:flex;flex-direction:column;gap:16px;position:relative;overflow:hidden}.header{height:82px;display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #c8e1e5;padding-bottom:12px}.eyebrow{font-size:14px;color:#168a88;font-weight:700;letter-spacing:2px;margin-bottom:5px}.sub{font-size:15px;color:#567386}.badge{background:#fff3d9;border:1px solid #f0d18c;color:#8a5a05;border-radius:18px;padding:8px 14px;font-size:14px;font-weight:700}.layout{display:grid;grid-template-columns:1.16fr .84fr;gap:20px;flex:1;min-height:0}.left,.right{display:flex;flex-direction:column;gap:14px;min-height:0}.panel{background:#fff;border:1px solid #d9e8eb;border-radius:16px;padding:16px 18px;box-shadow:0 5px 16px rgba(26,77,93,.06)}.panel h2{font-size:17px;color:#24546a;margin:0 0 11px}.chartpanel{flex:1;min-height:0}.chartpanel guoling-native{display:block;width:100%;height:260px}.tablepanel{height:148px}.tablepanel guoling-native{display:block;width:100%;height:90px}.summary{background:linear-gradient(135deg,#126f8a,#118a7a);color:white;border-radius:16px;padding:16px 18px;box-shadow:0 7px 18px rgba(14,104,111,.18)}.summary h2{font-size:16px;margin:0 0 7px;color:#d9fff4}.big{font-size:34px;font-weight:800;line-height:1.1}.summary .detail{font-size:14px;margin-top:7px;color:#e4fffa}.quiz{flex:1;min-height:0}.quiz h2{font-size:17px;color:#24546a;margin:0 0 9px}.quiz p{font-size:14px;color:#567386;margin:0 0 7px}.quiz guoling-native{display:block;width:100%;height:260px}.foot{font-size:12px;color:#66818f;text-align:right;height:16px}\n</style>\n<div class=\"board\">\n  <header class=\"header\"><div><div class=\"eyebrow\">回收行动 · 数据观察</div><div class=\"sub\">按材料类别对比行动前后回收量（千克）</div></div><div class=\"badge\">虚构样例数据</div></header>\n  <div class=\"layout\">\n    <section class=\"left\">\n      <div class=\"panel chartpanel\"><h2>三类回收量变化</h2><guoling-native style=\"width:100%;height:260px\">{\"nativeType\":\"chart\",\"inputs\":{\"chart\":{\"type\":\"bar\",\"categories\":[{\"label\":\"纸张\"},{\"label\":\"塑料\"},{\"label\":\"金属\"}],\"series\":[{\"name\":\"行动前\",\"values\":[4,3,1],\"color\":\"#4387c7\"},{\"name\":\"行动后\",\"values\":[6,4,2],\"color\":\"#28a987\"}]}}}</guoling-native></div>\n      <div class=\"panel tablepanel\"><h2>数据明细（千克）</h2><guoling-native style=\"width:100%;height:90px\">{\"nativeType\":\"table\",\"inputs\":{\"table\":{\"headerRowCount\":1,\"rows\":[[\"类别\",\"行动前\",\"行动后\",\"增加\"],[\"纸张\",\"4\",\"6\",\"+2\"],[\"塑料\",\"3\",\"4\",\"+1\"],[\"金属\",\"1\",\"2\",\"+1\"]]}}}</guoling-native></div>\n    </section>\n    <section class=\"right\">\n      <div class=\"summary\"><h2>总量结论 · 全部类别合计</h2><div class=\"big\">8 → 12 千克</div><div class=\"detail\">净增加 <b>4 千克</b>　｜　总体增长率 <b>50%</b></div></div>\n      <div class=\"panel quiz\"><h2>互动小测</h2><p>请选择一个答案，提交后查看反馈。</p><guoling-native style=\"width:100%;height:260px\">{\"nativeType\":\"choice\",\"inputs\":{\"choice\":{\"prompt\":\"总回收量增长了百分之多少？\",\"graded\":true,\"selectionMode\":\"single\",\"options\":[{\"text\":\"50%\",\"correct\":true},{\"text\":\"25%\"},{\"text\":\"40%\"},{\"text\":\"75%\"}],\"feedback\":{\"success\":\"答对了！原来是 8 千克，现在是 12 千克，增加了 4 千克。总体增长率以原来的 8 千克为基数：4 ÷ 8 × 100% = 50%。\",\"failure\":\"再想一想：增长率要用“增加量 ÷ 原来总量”计算，而不是用现在的总量作基数。\"}}}}</guoling-native></div>\n    </section>\n  </div><div class=\"foot\">单位：千克　｜　增长率 = 增加量 ÷ 行动前总量 × 100%</div>\n</div>";
let browser: Browser, page: Page
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: "export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'",
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'StyleTransferProbe', target: 'es2022' })
  browser = await chromium.launch({ headless: true, ...(process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
afterAll(async () => { await browser?.close() })

async function capture(html: string) {
  const prepared = prepareMeasurementDocument({ html })
  expect(prepared.documentProgramReason).toBeUndefined()
  await page.setContent(prepared.html)
  return page.evaluate<HtmlDesignCapture>(async () => (window as unknown as {
    StyleTransferProbe: { captureHtmlDesignViewport(wait: number): Promise<HtmlDesignCapture> }
  }).StyleTransferProbe.captureHtmlDesignViewport(200))
}
async function materialize(html: string, measured: HtmlDesignCapture, oldContract = false) {
  const supplied = structuredClone(measured)
  if (oldContract) supplied.elements.forEach(element => { delete element.paintStyle })
  const assembly = assembleMeasuredHtml(supplied, { html })
  const project = createBlankCourseProjectV10('Style transfer')
  let sequence = 0
  const service = new ContentApplyService({ measure: vi.fn(async () => assembly), compilation: { compile: vi.fn() }, createId: () => `measured-style-${++sequence}`,
    session: { project: () => project, async dispatch() { throw new Error('The formal plan is applied below') } } })
  const plan = await service.plan({ intent: 'insert', target: { kind: 'container', container: { kind: 'instance', instanceId: project.rootIds[0] } }, source: { kind: 'html', html } })
  const current = applyComponentOperation(project, plan.command)
  return { current, plan, assembly, inserted: plan.insertedIds.map(id => current.instances[id]) }
}
function objects(root: HtmlAssemblyObject): HtmlAssemblyObject[] { return [root, ...root.children.flatMap(objects)] }
function business(instance: ComponentInstance, project: CourseProjectV10): unknown {
  const implementation = project.definitions[instance.definitionId].implementation
  if (implementation.kind === 'builtin' && implementation.key === 'guoling.table') {
    const data = parseTableData(instance.data)
    return { rows: data.rows.map(row => row.cells.map(cell => cell.text)), headerRowCount: data.headerRowCount, style: data.style }
  }
  if (implementation.kind === 'builtin' && implementation.key === 'guoling.chart') {
    const data = chartDataSchema.parse(instance.data)
    return { chartType: data.chartType, categories: data.categories.map(category => category.label),
      series: data.series.map(series => ({ name: series.name, color: series.color, values: series.points.map(point => point.value) })), style: data.style }
  }
  if (implementation.kind === 'builtin' && implementation.key === 'guoling.text') return textComponentDataSchema.parse(instance.data)
  if (implementation.kind === 'builtin' && implementation.key === 'guoling.shape') return instance.data
  const data = instance.data as JsonObject
  if (data.mode === 'choice') {
    const options = data.options as { id: string; text: string }[]
    return { ...data, options: options.map(option => option.text), correctOptionIds: (data.correctOptionIds as string[]).map(id => options.find(option => option.id === id)!.text) }
  }
  return undefined
}
async function rendered(project: CourseProjectV10, ids: string[]) {
  const projection = projectHtmlProjection(project, ids, { width: 1280, height: 720 })
  expect(projection).toBeDefined()
  await page.setContent(projection!.html)
  return page.evaluate(entries => entries.map(entry => {
    let node: Node = document.body
    for (const index of entry.sourcePath) node = node.childNodes[index]
    const element = node as HTMLElement, style = getComputedStyle(element), rect = element.getBoundingClientRect()
    const properties = ['color', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-transform', 'text-decoration-line',
      'background-color', 'background-image', 'border-radius', 'box-shadow', 'opacity',
      ...['top', 'right', 'bottom', 'left'].flatMap(side => ['width', 'style', 'color'].map(part => `border-${side}-${part}`))]
    const paint = Object.fromEntries(properties.map(name => [name, style.getPropertyValue(name)]))
    // Transparent RGB values and a zero-width border's color/style do not paint pixels.
    if (/^rgba\([^)]*,\s*0\)$/.test(paint['background-color'])) paint['background-color'] = 'transparent'
    for (const side of ['top', 'right', 'bottom', 'left']) if (parseFloat(paint[`border-${side}-width`]) === 0) {
      paint[`border-${side}-style`] = 'none'; paint[`border-${side}-color`] = 'none'
    }
    return { id: entry.instanceId, box: [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 1e6) / 1e6),
      paint }
  }), projection!.entries)
}

it('reduces the real model header projection while retaining native business values, geometry and rendered paint', async () => {
  const measured = await capture(originalModelHtml)
  expect(measured.elements.find(element => element.tagName === 'header')!.paintStyle).toBeDefined()
  const compact = await materialize(originalModelHtml, measured), legacy = await materialize(originalModelHtml, measured, true)
  expect(compact.inserted.map(instance => ({ id: instance.id, name: instance.name, frame: instance.frame })))
    .toEqual(legacy.inserted.map(instance => ({ id: instance.id, name: instance.name, frame: instance.frame })))
  expect(compact.inserted.map(instance => business(instance, compact.current))).toEqual(legacy.inserted.map(instance => business(instance, legacy.current)))
  for (const key of ['guoling.text', 'guoling.table', 'guoling.chart']) expect(compact.inserted.some(instance => {
    const implementation = compact.current.definitions[instance.definitionId].implementation
    return implementation.kind === 'builtin' && implementation.key === key
  })).toBe(true)
  expect(compact.inserted.some(instance => (instance.data as JsonObject).mode === 'choice')).toBe(true)
  const header = objects(compact.assembly.root).find(object => object.content?.kind === 'element' && object.content.tagName === 'header')!
  const headerId = compact.inserted.find(instance => instance.name === header.label && instance.childIds?.length)!.id
  const compactProjection = projectHtmlProjection(compact.current, [headerId])!, legacyProjection = projectHtmlProjection(legacy.current, [headerId])!
  expect(compactProjection.html.length).toBeLessThan(legacyProjection.html.length)
  expect(await rendered(compact.current, [headerId])).toEqual(await rendered(legacy.current, [headerId]))
  const metrics = { source: 'independent-native-text-final-86sCMT tools[6]', originalHtmlCharacters: originalModelHtml.length,
    legacyHeaderProjectionCharacters: legacyProjection.html.length, compactHeaderProjectionCharacters: compactProjection.html.length,
    legacyStyleProperties: legacy.inserted.reduce((sum, instance) => sum + Object.keys(instance.style ?? {}).length, 0),
    compactStyleProperties: compact.inserted.reduce((sum, instance) => sum + Object.keys(instance.style ?? {}).length, 0) }
  console.info('measured-style-transfer', JSON.stringify(metrics))
  await mkdir('output/layout-adoption-20261108', { recursive: true })
  await writeFile('output/layout-adoption-20261108/measured-style-transfer-metrics.json', JSON.stringify(metrics, null, 2))
})

it('retains ancestor selectors, variables, border shorthand and explicit defaults while native appearance remains editable', async () => {
  const html = `<style>body{margin:0;--accent:#315a8b;color:#123456;font:bold 24px/30px Arial}.zone{width:600px;height:230px;margin:20px;background:#fff;pointer-events:none}
.zone>.paint{height:100px;width:360px;border:2px solid var(--accent);border-radius:6px;background:transparent;box-shadow:none;opacity:1}
.zone>.copy{margin:0;width:400px;height:60px;font:normal 22px/30px Arial;color:var(--accent);letter-spacing:normal;text-transform:none;text-decoration:none}
.reset{all:initial;display:block;width:120px;height:30px}</style><article class="zone"><section class="paint" aria-label="paint box"></section><p class="copy">Editable copy</p><div class="reset">Reset</div></article>`
  const measured = await capture(html), copy = measured.elements.find(element => element.attributes.class === 'copy')!, paint = measured.elements.find(element => element.attributes.class === 'paint')!
  expect(copy.paintStyle).toMatchObject({ color: 'rgb(49, 90, 139)', 'font-weight': '400', 'font-style': 'normal', 'text-transform': 'none', 'pointer-events': 'none' })
  expect(paint.paintStyle).toBeDefined()
  expect(measured.elements.find(element => element.attributes.class === 'reset')!.paintStyle).toBeUndefined()
  const compact = await materialize(html, measured), legacy = await materialize(html, measured, true)
  const native = compact.inserted.find(instance => instance.definitionId === 'guoling.text' && JSON.stringify(instance.data).includes('Editable copy'))!
  const oldNative = legacy.current.instances[native.id]
  expect(native.frame).toEqual(oldNative.frame)
  expect(native.data).toEqual(oldNative.data)
  expect(native.style?.['pointer-events']).toBe('none')
  expect(oldNative.style?.['pointer-events']).toBe('none')
  expect(Object.keys(native.style ?? {}).length).toBeLessThan(Object.keys(oldNative.style ?? {}).length)
  expect(compact.inserted.map(instance => ({ frame: instance.frame, business: business(instance, compact.current) })))
    .toEqual(legacy.inserted.map(instance => ({ frame: instance.frame, business: business(instance, legacy.current) })))
  expect(await rendered(compact.current, [native.id])).toEqual(await rendered(legacy.current, [native.id]))
  const edits = componentAppearanceEdits(compact.current, { instanceId: native.id, surfaceId: compact.current.rootIds[0] }, { fontSize: 36, color: '#c05725' })
  const changed = applyComponentOperation(compact.current, captureComponentOperation(compact.current, edits))
  expect(changed.instances[native.id].style).toEqual(native.style)
  const projection = projectHtmlProjection(changed, [native.id])!
  await page.setContent(projection.html)
  const appearance = await page.locator('[data-text-component-content]').evaluate(element => {
    const css = getComputedStyle(element)
    return { fontSize: css.fontSize, color: css.color, text: element.textContent }
  })
  expect(appearance).toEqual({ fontSize: '36px', color: 'rgb(192, 87, 37)', text: 'Editable copy' })
  const rootPaint = await capture('<style>html{opacity:.5}</style><p>Root paint remains owned by html</p>')
  expect(assembleMeasuredHtml(rootPaint, { html: '<style>html{opacity:.5}</style><p>Root paint remains owned by html</p>' }).root.style.opacity).toBe('0.5')
})
