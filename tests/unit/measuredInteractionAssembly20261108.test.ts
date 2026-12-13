// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { compileFunction, constants } from 'node:vm'
import { JSDOM } from 'jsdom'
import { parse, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import { expect, it, vi } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData } from '../../src/components/table/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { assembleMeasuredHtml, measuredHtmlKind, type HtmlDesignCapture, type MeasuredHtmlChild, type MeasuredHtmlElement } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { RECIPE_SUPPORT_ID, RECIPE_SUPPORT_IMPORT } from '../../src/core/course/courseRecipeRuntimeSource'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { ComponentInstance, ComponentOperationBatch, ComponentRuntimeImplementation, ComponentRuntimeScope, JsonObject, JsonValue } from '../../src/shared/contracts/component-platform'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const table = { rows: [['方案', '用量'], ['原先', '30'], ['改进', '18']], headerRowCount: 1 }
const chart = { categories: [{ label: '原先' }, { label: '改进' }], series: [{ name: '用量', values: [30, 18] }] }
const choice = { options: [{ text: '减少40%', correct: true }, { text: '减少60%' }], feedback: { success: '用减少量除以原用量。', failure: '先求出减少量，再与原用量比较。' } }
const declared = (nativeType: string, inputs: unknown) => `<guoling-native aria-label="${nativeType}"><script type="application/json">${JSON.stringify({ nativeType, inputs })}</script></guoling-native>`
const html = `<!doctype html><html><head><style>
html,body{margin:0;width:1280px;height:720px}.panel{position:absolute;left:40px;top:30px;width:1120px;height:440px;display:grid;grid-template-columns:repeat(2,1fr);grid-template-rows:60px 200px 140px;gap:20px}
h1{grid-column:1/-1;margin:0;font:32px/40px Arial;color:#123456}guoling-native{display:block;min-width:0;height:100%}guoling-native[aria-label=choice]{grid-column:1/-1;color:#f2e7cb;background-color:#164747;font:20px/26px Georgia}
</style></head><body><section class="panel" aria-label="节水探究"><h1>节水探究</h1>${declared('table', { table })}${declared('chart', { chart })}${declared('choice', { choice })}</section></body></html>`
const localFrames = {
  h1: { width: 1120, height: 60, transform: [1, 0, 0, 1, 0, 0] },
  table: { width: 550, height: 200, transform: [1, 0, 0, 1, 0, 80] },
  chart: { width: 550, height: 200, transform: [1, 0, 0, 1, 570, 80] },
  choice: { width: 1120, height: 140, transform: [1, 0, 0, 1, 0, 300] },
} satisfies Record<string, NonNullable<ComponentInstance['frame']>>

/** Fixed results for the declared CSS above; this test does not claim to run a browser layout engine. */
function capture(): HtmlDesignCapture {
  type Element = DefaultTreeAdapterTypes.Element
  const document = parse(html), root = document.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'html')!
  const body = root.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'body')!
  const elements: MeasuredHtmlElement[] = []
  const visit = (node: Element, sourcePath: number[]): number => {
    const at = elements.length, attributes = Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value]))
    const key = node.tagName === 'h1' ? 'h1' : attributes['aria-label']
    const local = localFrames[key as keyof typeof localFrames]
    const frame = local ? { ...local, transform: [1, 0, 0, 1, local.transform[4] + 40, local.transform[5] + 30] as const }
      : node.tagName === 'body' ? { width: 1280, height: 720, transform: [1, 0, 0, 1, 0, 0] as const }
        : node.tagName === 'section' ? { width: 1120, height: 440, transform: [1, 0, 0, 1, 40, 30] as const } : undefined
    const style: Record<string, string> = node.tagName === 'h1' ? { display: 'block', 'font-size': '32px', 'font-family': 'Arial', color: '#123456', 'line-height': '40px' }
      : key === 'choice' ? { display: 'block', 'font-size': '20px', 'font-family': 'Georgia', color: '#f2e7cb', 'line-height': '26px', 'background-color': '#164747' }
      : { display: node.tagName === 'section' ? 'grid' : node.tagName === 'script' ? 'none' : 'block' }
    elements.push({ tagName: node.tagName, namespace: node.namespaceURI, sourcePath, attributes, sourceHtml: serializeOuter(node),
      style, pseudoElements: {}, frame, children: [] })
    elements[at].children = node.childNodes.flatMap<MeasuredHtmlChild>((child, index) => 'tagName' in child
      ? [{ kind: 'element' as const, index: visit(child, [...sourcePath, index]) }]
      : child.nodeName === '#text' ? [{ kind: 'text' as const, text: (child as DefaultTreeAdapterTypes.TextNode).value }] : [])
    return at
  }
  visit(body, [])
  return { viewport: { width: 1280, height: 720 }, body: 0, pageStyle: {}, elements, diagnostics: [] }
}

async function assembled(collision = false) {
  const project = createBlankCourseProjectV10('测量互动组合'), surface = testContainerInstance(project, 0)
  surface.childIds = []
  if (collision) {
    project.definitions[RECIPE_SUPPORT_ID] = { id: RECIPE_SUPPORT_ID, role: 'behavior', title: '人工支持模块',
      implementation: { kind: 'source', language: 'javascript', source: 'export const marker = "manual-support";' } }
    project.definitions.legacy = { id: 'legacy', role: 'content', implementation: { kind: 'source', language: 'javascript',
      source: 'import { marker } from "@old/support";export default { mount() { return { update() {}, dispose() {} }; }, marker };',
      moduleBindings: { '@old/support': RECIPE_SUPPORT_ID } } }
    project.instances.manual = { id: 'manual', definitionId: 'legacy', data: { note: '保留人工内容' },
      frame: { width: 80, height: 40, transform: [1, 0, 0, 1, 1180, 650] } }
    surface.childIds = ['manual']
  }
  const before = structuredClone(project)
  const session = await DocumentSession.create({ documentId: randomUUID(), epoch: randomUUID(), binding: { kind: 'untitled', suggestedName: 'measured-choice.glx' },
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } }, new CourseV10Driver(),
  { async append() {}, async save() { throw new Error('No save requested') } })
  const measure = vi.fn(async () => assembleMeasuredHtml(capture(), { html }))
  const dispatch = vi.fn(async (command: ComponentOperationBatch) => {
    const current = session.read()
    return session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'agent', mutation: { type: 'command', command } })
  })
  const service = new ContentApplyService({ measure, compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()),
    session: { project: () => project, resources: () => ({ assets: {}, components: {} }), dispatch } })
  const result = await service.apply({ intent: 'insert', target: { kind: 'container', container: { kind: 'instance', instanceId: surface.id } },
    source: { kind: 'html', html } })
  expect(result, JSON.stringify(result.diagnostics)).toMatchObject({ commit: 'committed', receipt: { status: 'applied' } })
  const snapshot = session.read()
  if (snapshot.model.kind !== 'course-v10') throw new Error('Expected formal course project')
  const current = snapshot.model.project, inserted = result.insertedIds.map(id => current.instances[id])
  const activity = inserted.find(instance => (instance.data as JsonObject)?.mode === 'choice')!
  expect(activity).toBeDefined()
  return { before, current, activity, inserted, result, measure, dispatch, snapshot }
}

const load = compileFunction('return import(url)', ['url'], { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
async function compiledRuntime(current: Awaited<ReturnType<typeof assembled>>['current'], activity: ComponentInstance) {
  const implementation = current.definitions[activity.definitionId].implementation
  if (implementation.kind !== 'source') throw new Error('Expected editable interaction Source')
  const supportId = implementation.moduleBindings?.[RECIPE_SUPPORT_IMPORT]
  expect(supportId).toBeTruthy()
  expect(current.definitions[supportId!].implementation).toMatchObject({ kind: 'source', source: expect.stringContaining('parseRecipeData') })
  const compiled = await createEsbuildComponentCompiler().compile(componentCompilationInput(current, implementation, { assets: {}, components: {} }))
  expect(compiled, JSON.stringify(compiled)).toMatchObject({ status: 'ready' })
  if (compiled.status !== 'ready') throw new Error('Expected complete module closure')
  return { source: (await load('data:text/javascript;base64,' + Buffer.from(compiled.artifact.code).toString('base64'))).default as ComponentRuntimeImplementation, supportId }
}

it('assembles one CSS title/table/chart/choice composition and executes the formal choice Source after one Session dispatch', async () => {
  const measured = capture(), declaration = measured.elements.findIndex(element => element.attributes['aria-label'] === 'choice')
  expect(measuredHtmlKind(measured.elements, declaration)).toEqual({ kind: 'web', dataReason: 'typed-content' })
  const h = await assembled()
  expect(h.measure).toHaveBeenCalledTimes(1)
  expect(h.dispatch).toHaveBeenCalledTimes(1)
  expect(h.snapshot.undoDepth).toBe(1)
  const tableInstance = h.inserted.find(instance => instance.definitionId === 'guoling.table')!
  const chartInstance = h.inserted.find(instance => instance.definitionId === 'guoling.chart')!
  const title = h.inserted.find(instance => instance.definitionId === 'guoling.text')!
  expect(parseTableData(tableInstance.data).rows.map(row => row.cells.map(cell => cell.text))).toEqual(table.rows)
  expect(chartDataSchema.parse(chartInstance.data).series[0].points.map(point => point.value)).toEqual([30, 18])
  expect(title.frame).toEqual(localFrames.h1)
  expect(tableInstance.frame).toEqual(localFrames.table)
  expect(chartInstance.frame).toEqual(localFrames.chart)
  expect(h.activity.frame).toEqual(localFrames.choice)
  const parent = h.inserted.find(instance => instance.childIds?.includes(h.activity.id))!
  expect(parent.name).toBe('节水探究')
  expect(title.name).toBe('节水探究')
  expect(parent.frame).toEqual({ width: 1120, height: 440, transform: [1, 0, 0, 1, 40, 30] })
  expect(h.activity.data).toMatchObject({ contractVersion: 3, correctOptionIds: [expect.any(String)], options: [
    { id: expect.any(String), text: '减少40%' }, { id: expect.any(String), text: '减少60%' },
  ] })
  const { source } = await compiledRuntime(h.current, h.activity)
  const dom = new JSDOM('<div id="root"></div>'), root = dom.window.document.getElementById('root')!
  const events: { name: string; value: JsonValue }[] = [], state = new Map<string, JsonValue>()
  const scope: ComponentRuntimeScope = { runScopeId: 'measured-choice', instanceId: h.activity.id, generation: 1,
    signal: new AbortController().signal, isActive: () => true, cleanup() {}, target: () => null,
    events: { emit: (name, value) => { events.push({ name, value }) }, subscribe: () => () => {} },
    state: { get: key => state.get(key), set: (key, value) => { state.set(key, value) }, subscribe: () => () => {} } }
  const mounted = await source.mount({ root, instance: h.activity, scope })
  try {
    const answer = (h.activity.data as JsonObject).correctOptionIds as string[]
    const shell = root.querySelector<HTMLElement>('.page-choice')!
    expect(shell.style.fontFamily).toBe('Georgia')
    expect(shell.style.fontSize).toBe('20px')
    expect(shell.style.color).toBe('rgb(242, 231, 203)')
    expect(h.activity.style?.['background-color']).toBe('#164747')
    root.querySelector<HTMLButtonElement>(`[data-option-id="${answer[0]}"]`)!.click()
    expect(events).toEqual([{ name: 'choice.change', value: { instanceId: h.activity.id, optionIds: answer, submitted: true, correct: true, progress: 1 } }])
    expect(root.textContent).toContain(choice.feedback.success)
    root.querySelector<HTMLButtonElement>(`[data-option-id]:not([data-option-id="${answer[0]}"])`)!.click()
    expect(events.at(-1)?.value).toMatchObject({ submitted: true, correct: false })
    const feedback = root.querySelector('[role="status"]')!
    expect(feedback.textContent).toBe(choice.feedback.failure)
    expect(feedback.nextElementSibling?.textContent).toBe('重置')
  } finally { await mounted.dispose(); dom.window.close() }
})

it('rebinds a colliding support dependency without changing the existing definition or consumer instance', async () => {
  const h = await assembled(true), { supportId } = await compiledRuntime(h.current, h.activity)
  expect(supportId).not.toBe(RECIPE_SUPPORT_ID)
  expect(h.current.definitions[RECIPE_SUPPORT_ID]).toEqual(h.before.definitions[RECIPE_SUPPORT_ID])
  expect(h.current.definitions.legacy).toEqual(h.before.definitions.legacy)
  expect(h.current.instances.manual).toEqual(h.before.instances.manual)
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})
