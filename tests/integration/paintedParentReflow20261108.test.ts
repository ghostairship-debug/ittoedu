// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createTextComponentData } from '../../src/components/text/data'
import { createTableData } from '../../src/components/table/data'
import { createChartData } from '../../src/components/chart/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareExistingObjectLayout, type ExistingLayoutMeasurement, type ExistingLayoutRequest } from '../../src/core/course/existingObjectLayout'
import { prepareCourseGroup } from '../../src/core/course/courseGroupEdits'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import type { HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import type { ComponentFrame, JsonObject, JsonValue } from '../../src/shared/contracts/component-platform'
import type { DocumentPersistence } from '../../src/shared/workbench/document'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const output = 'output/layout-names-20261108', phase = process.env.GUOLING_PAINTED_REFLOW_PHASE ?? 'current'
let browser: Browser, page: Page
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: 'export {installExistingLayoutSlots} from "./src/main/workbench/contentApply/measurement/measureExistingLayoutSlots";export {captureHtmlDesignViewport} from "./src/main/workbench/contentApply/measurement/browserCapture";',
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'PaintedReflowBrowser', target: 'es2022' })
  browser = await chromium.launch({ headless: true, ...(process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await mkdir(output, { recursive: true })
})
afterAll(async () => { await browser?.close() })
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue
const frame = (x: number, y: number, width: number, height: number): ComponentFrame => ({ width, height, transform: [1, 0, 0, 1, x, y] })
const ids = ['title', 'chart', 'table']
const template = '<style>html,body{margin:0}main{position:absolute;left:60px;top:80px;display:grid;grid-template-columns:400px 400px;grid-template-rows:60px 220px;gap:16px}[data-layout-ref="0"]{grid-column:1/-1}</style><main><div data-layout-ref="0"></div><div data-layout-ref="1"></div><div data-layout-ref="2"></div></main>'
function fixture() {
  const project = createBlankCourseProjectV10('Painted parent reflow'), surfaceId = project.rootIds[0]
  for (const key of ['text', 'table', 'chart', 'web', 'group']) project.definitions[key] = { id: key, role: 'content', implementation: { kind: 'builtin', key: `guoling.${key}` } }
  project.instances.card = { id: 'card', definitionId: 'web', name: '保留绘制的Web卡片', data: { html: '<section class="retained-card">原卡片壳</section>', css: '.retained-card{width:100%;height:100%;background:#fff}' },
    frame: frame(40, 50, 1000, 600), childIds: [...ids], style: {
      'background-color': '#ffffff', 'border-top-style': 'solid', 'border-right-style': 'solid', 'border-bottom-style': 'solid', 'border-left-style': 'solid',
      'border-top-width': '1px', 'border-right-width': '1px', 'border-bottom-width': '1px', 'border-left-width': '1px',
      'border-top-color': '#d9e8eb', 'border-right-color': '#d9e8eb', 'border-bottom-color': '#d9e8eb', 'border-left-color': '#d9e8eb',
      'outline-style': 'solid', 'outline-width': '2px', 'outline-color': '#315a8b',
    } }
  project.instances.title = { id: 'title', definitionId: 'text', data: json(createTextComponentData('当前人工标题')), frame: frame(10, 10, 400, 50) }
  project.instances.chart = { id: 'chart', definitionId: 'chart', data: json(createChartData()), frame: frame(10, 100, 300, 180) }
  project.instances.table = { id: 'table', definitionId: 'table', data: json(createTableData()), frame: frame(340, 100, 300, 180) }
  project.instances.outside = { id: 'outside', definitionId: 'text', data: json(createTextComponentData('范围外内容')), frame: frame(1080, 20, 150, 50) }
  testContainerInstance(project, 0).childIds = ['card', 'outside']
  return { project, surfaceId }
}

it('reflows native children inside the preserved painted Web card through the real browser and Session', async () => {
  const { project, surfaceId } = fixture(), driver = new CourseV10Driver(), savedPath = resolve(output, `painted-parent-reflow-${phase}.glx`)
  const persistence: DocumentPersistence = { async append() {}, async save(input) {
    if (input.binding.kind !== 'file') throw new Error('A real test output binding is required')
    await writeFile(input.binding.path, input.bytes)
    return { ...input.binding, version: 'painted-parent-saved' }
  } }
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path, persistence })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'painted-parent.glx')
  const snapshot = () => { const current = session.read(); if (current.model.kind !== 'course-v10') throw new Error('Expected course'); return { ...current, model: current.model } }
  let measureCalls = 0, measurements: ExistingLayoutMeasurement[] = []
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { measureExistingLayout: async (request: ExistingLayoutRequest) => {
    measureCalls++
    const prepared = prepareMeasurementDocument({ html: request.html, resourceUrls: request.resourceUrls })
    await page.setContent(prepared.html)
    measurements = await page.evaluate(async request => {
      const api = (window as unknown as { PaintedReflowBrowser: {
        installExistingLayoutSlots: (slots: ExistingLayoutRequest['slots'], urls: Record<string, string>) => Promise<void>
        captureHtmlDesignViewport: (wait: number) => Promise<HtmlDesignCapture>
      } }).PaintedReflowBrowser
      await api.installExistingLayoutSlots(request.slots, request.resourceUrls)
      const capture = await api.captureHtmlDesignViewport(200)
      return request.slots.map(slot => {
        const element = capture.elements.find(element => element.attributes['data-layout-ref'] === slot.key)
        if (!element?.frame || element.geometryIssue) throw new Error(`Unusable measured box ${slot.key}`)
        return { key: slot.key, frame: element.frame, order: capture.elements.indexOf(element) }
      })
    }, request)
    return measurements
  } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'course-surface', surfaceId }] }] })
  const targets = await Promise.all(ids.map(instanceId => gateway.issueTarget(runId, session.documentId, { kind: 'course-instance', surfaceId, instanceId })))
  const before = snapshot(), result = await gateway.execute(runId, randomUUID(), { name: 'object.layout', input: { targets, intent: { kind: 'reflow', html: template } } })
  await writeFile(`${output}/painted-parent-reflow-${phase}.json`, JSON.stringify({ phase, result, measureCalls, measurements,
    beforeParent: before.model.project.instances.card, afterParent: snapshot().model.project.instances.card,
    beforeUndoDepth: before.undoDepth, afterUndoDepth: snapshot().undoDepth }, null, 2))
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' }, affected: [expect.any(String), expect.any(String), expect.any(String)] })
  const after = snapshot()
  expect(measureCalls).toBe(1)
  expect(after.undoDepth).toBe(before.undoDepth + 1)
  expect(after.model.project.instances.card).toEqual(before.model.project.instances.card)
  expect(after.model.project.instances.outside).toEqual(before.model.project.instances.outside)
  expect(after.model.project.definitions).toEqual(before.model.project.definitions)
  for (const id of ids) {
    const { frame: _before, ...oldFields } = before.model.project.instances[id], { frame: _after, ...newFields } = after.model.project.instances[id]
    expect(newFields).toEqual(oldFields)
  }
  expect(after.model.project.instances.title.frame).toEqual(frame(20, 30, 816, 60))
  expect(after.model.project.instances.chart.frame).toEqual(frame(20, 106, 400, 220))
  expect(after.model.project.instances.table.frame).toEqual(frame(436, 106, 400, 220))
  for (const type of ['undo', 'redo'] as const) {
    const current = snapshot()
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
    expect(snapshot().model.project.instances).toEqual(type === 'undo' ? before.model.project.instances : after.model.project.instances)
  }
  const saved = await registry.save(session.documentId, { kind: 'file', path: savedPath, version: null, bindingVersion: 1 })
  expect(saved.dirty).toBe(false)
  const fresh = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path, persistence })
  const reopened = await fresh.open({ kind: 'file', path: savedPath, version: 'painted-parent-saved', bindingVersion: 1 }, async () => driver.load(await readFile(savedPath)))
  expect(reopened.read().model).toEqual(saved.model)
  await writeFile(`${output}/painted-parent-reflow-${phase}-acceptance.json`, JSON.stringify({ phase, status: 'passed', measureCalls,
    parentUnchanged: true, identitiesDataSourceRelationsPreserved: true, oneHistory: true, undoRedo: true, sessionSaveFreshReopen: true,
    boundary: 'One compatible native-child selection level in a preserved painted Web card, not automatic whole nested-layout reconstruction.' }, null, 2))
})

it('keeps painted ordinary-group ungroup and transform/overflow ancestor restrictions', () => {
  const { project } = fixture(), resources = { assets: {}, components: {} }
  const ordinary = structuredClone(project)
  ordinary.instances.card.definitionId = 'group'; ordinary.instances.card.data = {}
  expect(() => prepareCourseGroup(ordinary, ['card'], 'ungroup')).toThrow(/共同绘制/)
  const complexStyles: JsonObject[] = [{ transform: 'translateX(10px)' }, { overflow: 'hidden' }]
  for (const style of complexStyles) {
    const complex = structuredClone(project); complex.instances.card.style = style
    expect(() => prepareExistingObjectLayout(complex, resources, ids, template)).toThrow(/共同合成/)
  }
})
