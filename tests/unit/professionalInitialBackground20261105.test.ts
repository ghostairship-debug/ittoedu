// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { formulaComponentDataSchema, textComponentDataSchema } from '../../src/components/text/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { ToolResult, ToolTarget } from '../../src/shared/workbench/tools'

async function fixture() {
  const project = createBlankCourseProjectV10('初始背景与透明编辑回归'), surfaceId = project.rootIds[0]!, driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('This fixture does not write the user work') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'independent-background.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const model = () => { const model = session.read().model; if (model.kind !== 'course-v10') throw new Error('Expected course'); return model }
  const handle = (target: ToolTarget) => gateway.issueTarget(runId, session.documentId, target)
  const call = (name: string, input: Record<string, unknown>) => gateway.execute(runId, randomUUID(), { name, input })
  const insert = async (kind: 'text' | 'formula' | 'chart', appearance: Record<string, unknown>) => {
    const before = new Set(Object.keys(model().project.instances))
    const result = receipt(await call('object.insert', { target: await handle({ kind: 'course-surface', surfaceId }), kind,
      ...(kind !== 'chart' ? { text: kind === 'formula' ? 'x^2' : '已有内容' } : {}), x: 80, y: 100, width: 340, height: 95, appearance }))
    const instance = Object.values(model().project.instances).find(instance => !before.has(instance.id))!
    return { result, instance }
  }
  return { driver, session, model, handle, call, insert, surfaceId }
}

function receipt(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  if (result.kind !== 'document-operation') throw new Error('Expected acknowledged operation')
  return result
}

it.each(['text', 'formula', 'chart'] as const)('makes a supplied initial %s background visible while preserving explicit transparency and defaults', async kind => {
  const h = await fixture()
  for (const [appearance, expected] of [
    [{ backgroundColor: '#174F43' }, 1],
    [{ backgroundColor: '#174F43', backgroundOpacity: 0 }, 0],
    [{}, 0],
  ] as const) {
    const { instance, result } = await h.insert(kind, appearance)
    const actual = kind === 'chart' ? chartDataSchema.parse(instance.data).style
      : kind === 'formula' ? formulaComponentDataSchema.parse(instance.data).appearance : textComponentDataSchema.parse(instance.data).appearance
    expect(actual.backgroundOpacity).toBe(expected)
    if ('backgroundColor' in appearance) expect(actual.backgroundColor).toBe(appearance.backgroundColor)
    expect(result.advisories?.some(value => value.code === 'native-text-transparent-background') ?? false)
      .toBe(kind === 'text' && 'backgroundColor' in appearance && expected === 0)
  }
})

it.each(['appearance', 'data'] as const)('preserves existing opacity and reports the committed transparent text through properties.%s', async shape => {
  const h = await fixture()
  for (const opacity of [0, 0.4]) {
    const { instance } = await h.insert('text', { backgroundOpacity: opacity })
    const before = textComponentDataSchema.parse(instance.data)
    const properties = shape === 'appearance' ? { appearance: { backgroundColor: '#247A67' } } : { data: { appearance: { backgroundColor: '#247A67' } } }
    const result = receipt(await h.call('object.update', {
      target: await h.handle({ kind: 'course-instance', surfaceId: h.surfaceId, instanceId: instance.id }), properties,
    }))
    const changed = h.model().project.instances[instance.id]!, data = textComponentDataSchema.parse(changed.data)
    expect(data.appearance).toEqual({ ...before.appearance, backgroundColor: '#247A67' })
    expect(data.appearance.backgroundOpacity).toBe(opacity)
    expect(data.content).toEqual(before.content)
    expect(changed.frame).toEqual(instance.frame)
    expect(result.advisories?.some(value => value.code === 'native-text-transparent-background') ?? false).toBe(opacity === 0)
  }
})

it('keeps a batch successful and atomic while explaining an explicitly transparent background', async () => {
  const h = await fixture(), target = await h.handle({ kind: 'course-surface', surfaceId: h.surfaceId })
  const result = receipt(await h.call('batch', { operations: [
    { name: 'object.insert', input: { target, kind: 'text', text: '显式透明', appearance: { backgroundColor: '#174F43', backgroundOpacity: 0 } } },
    { name: 'object.insert', input: { target, kind: 'text', text: '可见背景', appearance: { backgroundColor: '#247A67' } } },
  ] }))
  expect(result.advisories?.filter(value => value.code === 'native-text-transparent-background')).toEqual([
    expect.objectContaining({ step: 0, code: 'native-text-transparent-background' }),
  ])
  expect(h.session.read().undoDepth).toBe(1)
  const before = h.session.read()
  expect(await h.session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(Object.keys(h.model().project.instances)).toEqual([h.surfaceId])
})

it('renders the three real Luna KPI inputs visibly after Gateway batch and an independent GLX cold open', async () => {
  const h = await fixture(), target = await h.handle({ kind: 'course-surface', surfaceId: h.surfaceId })
  // Exact stage-1 requests, replayed into a separate project rather than editing the Luna artifact.
  const inputs = [
    { text: '行动前总量  9,000 升', x: 80, backgroundColor: '#174F43', cssColor: 'rgb(23, 79, 67)' },
    { text: '行动后总量  7,740 升', x: 460, backgroundColor: '#247A67', cssColor: 'rgb(36, 122, 103)' },
    { text: '节水总量  1,260 升', x: 840, backgroundColor: '#D08B39', cssColor: 'rgb(208, 139, 57)' },
  ]
  const result = receipt(await h.call('batch', { operations: inputs.map(input => ({ name: 'object.insert', input: {
    target, kind: 'text', text: input.text, x: input.x, y: 250, width: 340, height: 95,
    appearance: { fontSize: 28, bold: true, color: '#FFFFFF', backgroundColor: input.backgroundColor },
  } })) }))
  expect(h.session.read().undoDepth).toBe(1)
  expect(result.advisories?.some(value => value.code === 'native-text-transparent-background') ?? false).toBe(false)
  const folder = 'output/ai-creation-20261105/initial-background'
  await mkdir(folder, { recursive: true })
  const bytes = h.driver.serialize(h.model()), cold = h.driver.load(bytes)
  if (cold.kind !== 'course-v10') throw new Error('Expected cold-open course')
  expect(cold.project.instances).toEqual(h.model().project.instances)
  await writeFile(`${folder}/kpi-visible.glx`, bytes)
  const published = await buildPublishedCourseV3({ project: cold.project, assetBytes: {} }, {
    compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()),
  })
  const bundle = await build({ stdin: { contents: `export {compileCoursePlayback} from './src/core/publish/componentPlatform/compileCoursePlayback';export {renderCompiledBuiltin} from './src/renderer/export/componentPlatform/renderCompiledBuiltin';export {mountCompiledCourse} from './src/player/componentPlatform/compiledPlayer';`,
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'BackgroundProof', target: 'es2022' })
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    await page.setContent('<!doctype html><style>html,body{margin:0;width:100%;height:100%}#root{width:1280px;height:720px}</style><div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.evaluate<void, unknown>(async value => {
      const api = (window as any).BackgroundProof
      const artifact = await api.compileCoursePlayback(value, { document, renderBuiltin: (instance: any, key: string, value: any) => api.renderCompiledBuiltin(instance, key, value, document) })
      ;(window as any).backgroundPlayer = await api.mountCompiledCourse(artifact, document.getElementById('root'))
    }, published.payload)
    const pixels = []
    for (const input of inputs) {
      const text = page.getByText(input.text, { exact: true })
      await expect.poll(() => text.isVisible()).toBe(true)
      const facts = await text.evaluate(element => {
        const box = element.closest('[data-text-component]')!, content = box.querySelector('[data-text-component-content]')!
        const bounds = box.getBoundingClientRect()
        return { text: box.textContent, background: getComputedStyle(box).backgroundColor,
          color: getComputedStyle(content).color, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      })
      expect(facts.background).toBe(input.cssColor)
      expect(facts.color).toBe('rgb(255, 255, 255)')
      expect(facts.x).toBeCloseTo(input.x)
      expect(facts.y).toBeCloseTo(250)
      expect(facts.width).toBeCloseTo(340)
      pixels.push(facts)
    }
    await page.screenshot({ path: `${folder}/published.png` })
    await writeFile(`${folder}/facts.json`, JSON.stringify({ pass: true, scope: 'Independent current-source Gateway replay; no Luna artifact or dist modified', result, pixels }, null, 2))
    await page.evaluate(() => (window as any).backgroundPlayer.dispose())
  } finally { await browser.close() }
}, 45000)
