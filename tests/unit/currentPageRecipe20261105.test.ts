// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { TEXT_DEFINITION, createTextComponentData, textComponentDataSchema } from '../../src/components/text'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { recipeDefaults, type RecipeId } from '../../src/core/course/courseRecipeEdits'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import type { ToolResult, ToolTarget } from '../../src/shared/workbench/tools'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

async function fixture(options: { grant?: 'page' | 'document'; kind?: 'slide' | 'spatial' | 'flow'; locked?: boolean; shared?: boolean } = {}) {
  const project = createBlankCourseProjectV10('原有三页'), surfaceId = project.rootIds[0]!, driver = new CourseV10Driver()
  appendRootContainers(project, { id: surfaceId, kind: options.kind ?? 'slide', title: '原有首页', childIds: ['manual'],
    designSize: { width: 1280, height: 720 }, background: { mode: 'own', color: '#f6faf7' },
    ...((options.kind ?? 'slide') === 'slide' ? { presentation: { states: [{ id: 'alternate', title: '已有状态', overrides: {} }] } } : {}) },
  { id: 'second', kind: 'slide', title: '保留第二页', childIds: [] }, { id: 'third', kind: 'slide', title: '保留第三页', childIds: [] })
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  project.instances.manual = { id: 'manual', definitionId: TEXT_DEFINITION.id, name: '人工位置',
    data: JSON.parse(JSON.stringify(createTextComponentData('已有标题与人工位置保持'))),
    frame: { width: 620, height: 74, transform: [1, .03, .01, 1, 40, 30] }, style: { color: '#174F43' } }
  if (options.locked) project.instances[surfaceId].locked = true
  if (options.shared) project.logic = { courseState: [{ key: 'shared-value', valueType: 'number', defaultValue: 5 }], navigationGuards: [] }
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('Use an independent archive for the proof') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'current-page.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId,
    writable: options.grant === 'document' ? [{ kind: 'document' }] : [{ kind: 'course-surface', surfaceId }] }] })
  const model = () => { const model = session.read().model; if (model.kind !== 'course-v10') throw new Error('Expected course'); return model }
  const handle = (target: ToolTarget, readOnly = false) => gateway.issueTarget(runId, session.documentId, target, { readOnly })
  const call = (name: string, input: Record<string, unknown>) => gateway.execute(runId, randomUUID(), { name, input })
  const add = async (recipeId: RecipeId = 'choice-feedback-v1', overrides: Record<string, unknown> = {}) => call('surface.recipe', {
    target: await handle({ kind: 'course-surface', surfaceId }), recipeId, placement: 'current-page', slots: recipeDefaults(recipeId), ...overrides,
  })
  return { project, surfaceId, driver, session, gateway, model, handle, call, add }
}
function applied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
}
function rejected(result: ToolResult) {
  expect(result.kind === 'error' || result.kind === 'document-operation' && ['failed', 'conflict', 'rejected'].includes(result.result.status), JSON.stringify(result)).toBe(true)
}

it.each(['step-reveal-v1', 'choice-feedback-v1', 'classify-sort-v1', 'continuous-variable-v1'] as const)('inserts %s with a page grant, independent title and closed Source while preserving the original work', async recipeId => {
  const h = await fixture(), before = h.model().project
  applied(await h.add(recipeId, { x: 80, y: 220, width: 1120, height: 420 }))
  const project = h.model().project, root = testContainerInstance(project, h.surfaceId), original = testContainerInstance(before, h.surfaceId)
  expect(project.rootIds).toEqual(before.rootIds)
  expect(componentSurfaces(project)).toHaveLength(3)
  expect(root.childIds.slice(0, original.childIds.length)).toEqual(original.childIds)
  expect(root.childIds).toHaveLength(original.childIds.length + 2)
  expect({ ...root, childIds: original.childIds }).toEqual(original)
  for (const [id, instance] of Object.entries(before.instances)) if (id !== h.surfaceId) expect(project.instances[id]).toEqual(instance)
  const [title, interactive] = root.childIds.slice(-2).map(id => project.instances[id])
  expect(textComponentDataSchema.parse(title.data).content.inlines).toContainEqual(expect.objectContaining({ text: recipeDefaults(recipeId).title }))
  const implementation = project.definitions[interactive.definitionId].implementation
  expect(implementation).toMatchObject({ kind: 'source', source: expect.stringContaining('export default') })
  if (implementation.kind !== 'source') throw new Error('Expected complete Source')
  expect(Object.values(implementation.moduleBindings ?? {}).every(id => project.definitions[id]?.implementation.kind === 'source')).toBe(true)
  for (const item of [title, interactive]) {
    expect(item.frame!.transform[4]).toBeGreaterThanOrEqual(80)
    expect(item.frame!.transform[5]).toBeGreaterThanOrEqual(220)
    expect(item.frame!.transform[4] + item.frame!.width).toBeLessThanOrEqual(1200)
    expect(item.frame!.transform[5] + item.frame!.height).toBeLessThanOrEqual(640)
  }
  expect(h.session.read().undoDepth).toBe(1)
})

it('uses the same current-page owner for a spatial page and retains the old omitted-placement behavior', async () => {
  const spatial = await fixture({ kind: 'spatial' })
  applied(await spatial.add())
  expect(componentSurfaces(spatial.model().project)).toHaveLength(3)
  expect(testContainerInstance(spatial.model().project, spatial.surfaceId).container.kind).toBe('spatial')
  const legacy = await fixture({ grant: 'document' })
  applied(await legacy.add('choice-feedback-v1', { placement: undefined }))
  expect(componentSurfaces(legacy.model().project)).toHaveLength(4)
  expect(testContainerInstance(legacy.model().project, legacy.surfaceId).childIds).toEqual(['manual'])
  const restricted = await fixture(), before = restricted.session.read()
  expect(await restricted.add('choice-feedback-v1', { placement: undefined })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(restricted.session.read()).toEqual(before)
})

it.each(['flow', 'named-state', 'locked', 'read-only', 'background', 'background-new-page', 'page-template'] as const)('rejects unsupported %s local insertion without modifying the work or History', async scenario => {
  const h = await fixture({ kind: scenario === 'flow' ? 'flow' : 'slide', locked: scenario === 'locked', grant: 'document' })
  const before = h.session.read()
  const target = await h.handle({ kind: 'course-surface', surfaceId: h.surfaceId, ...(scenario === 'named-state' ? { stateId: 'alternate' } : {}) }, scenario === 'read-only')
  rejected(await h.add(scenario.startsWith('background') ? 'static-background-v1' : scenario === 'page-template' ? 'cover-v1' : 'choice-feedback-v1',
    { target, ...(scenario === 'background-new-page' ? { placement: 'new-page' } : {}) }))
  expect(h.session.read()).toEqual(before)
})

it('requires whole-work authority only when local insertion actually declares new shared state', async () => {
  const existing = await fixture({ shared: true }), slots = { ...recipeDefaults('continuous-variable-v1'), stateKey: 'shared-value' }
  applied(await existing.add('continuous-variable-v1', { slots }))
  expect(existing.model().project.logic).toEqual(existing.project.logic)
  const interactive = Object.values(existing.model().project.instances).find(instance => instance.stateBindings?.value === 'shared-value')
  expect(interactive).toBeTruthy()
  const missing = await fixture(), before = missing.session.read()
  expect(await missing.add('continuous-variable-v1', { slots })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(missing.session.read()).toEqual(before)
  const whole = await fixture({ grant: 'document' })
  applied(await whole.add('continuous-variable-v1', { slots }))
  const binding = Object.values(whole.model().project.instances).find(instance => instance.stateBindings?.value)!.stateBindings!.value
  expect(whole.model().project.logic!.courseState.find(state => state.key === binding)).toMatchObject({ valueType: 'number' })
})

it('edits the independent question and full Source, undoes the insertion atomically, then cold-opens and answers the actual local quiz', async () => {
  const h = await fixture(), initial = h.model()
  const slots = { ...recipeDefaults('choice-feedback-v1'), title: '总体节水率是多少？', options: '8%\n12%\n14%\n18%', correct: '3',
    success: '正确：节水1260升，除以9000升得到14%。', failure: '请用节水量除以行动前总量。' }
  applied(await h.add('choice-feedback-v1', { slots, x: 80, y: 180, width: 1120, height: 480 }))
  const [titleId, interactiveId] = testContainerInstance(h.model().project, h.surfaceId).childIds.slice(-2)
  const instanceTarget = (instanceId: string) => h.handle({ kind: 'course-instance', surfaceId: h.surfaceId, instanceId })
  applied(await h.call('text.replace', { target: await instanceTarget(titleId), content: '独立题干：总体节水率是多少？' }))
  const interactive = h.model().project.instances[interactiveId], originalSource = h.model().project.definitions[interactive.definitionId].implementation
  if (originalSource.kind !== 'source' || typeof originalSource.source !== 'string') throw new Error('Expected editable recipe Source')
  const source = originalSource.source.replace('next.correct ? data.success : data.failure', 'next.correct ? data.success + "（源码深改）" : data.failure')
  expect(source).not.toBe(originalSource.source)
  applied(await h.call('object.update', { target: await instanceTarget(interactiveId), properties: { implementation: { kind: 'source', language: 'javascript', source } } }))
  const authored = h.model()
  expect(authored.project.instances[interactiveId].implementationOverride).toMatchObject({ source, moduleBindings: originalSource.moduleBindings })
  expect(h.session.read().undoDepth).toBe(3)
  const history = async (type: 'undo' | 'redo') => { const current = h.session.read(); return h.session.execute({ documentId: current.documentId,
    epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type } }) }
  for (let i = 0; i < 3; i++) expect((await history('undo')).status).toBe('applied')
  expect(h.model().project.instances).toEqual(initial.project.instances)
  expect(h.model().project.definitions).toEqual(initial.project.definitions)
  for (let i = 0; i < 3; i++) expect((await history('redo')).status).toBe('applied')
  const bytes = h.driver.serialize(h.model()), cold = h.driver.load(bytes)
  if (cold.kind !== 'course-v10') throw new Error('Expected cold-open course')
  expect(cold.project.instances).toEqual(authored.project.instances)
  expect(cold.project.rootIds).toEqual(initial.project.rootIds)
  const folder = 'output/ai-creation-20261105/current-page-recipe'
  await mkdir(folder, { recursive: true }); await writeFile(`${folder}/local-quiz.glx`, bytes)
  const published = await buildPublishedCourseV3({ project: cold.project, assetBytes: {} }, { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  const bundle = await build({ stdin: { contents: `export {compileCoursePlayback} from './src/core/publish/componentPlatform/compileCoursePlayback';export {renderCompiledBuiltin} from './src/renderer/export/componentPlatform/renderCompiledBuiltin';export {mountCompiledCourse} from './src/player/componentPlatform/compiledPlayer';`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'LocalRecipeProof', target: 'es2022' })
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    await page.setContent('<!doctype html><style>html,body{margin:0;width:100%;height:100%}#root{width:1280px;height:720px}</style><div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.evaluate<void, unknown>(async value => {
      const api = (window as any).LocalRecipeProof
      const artifact = await api.compileCoursePlayback(value, { document, renderBuiltin: (instance: any, key: string, value: any) => api.renderCompiledBuiltin(instance, key, value, document) })
      ;(window as any).localRecipePlayer = await api.mountCompiledCourse(artifact, document.getElementById('root'))
    }, published.payload)
    const buttonName = 'C. 14%'
    await expect.poll(async () => { for (const frame of page.frames()) if (await frame.getByRole('button', { name: buttonName, exact: true }).isVisible()) return true; return false }).toBe(true)
    const frame = await (async () => { for (const frame of page.frames()) if (await frame.getByRole('button', { name: buttonName, exact: true }).isVisible()) return frame; throw new Error('No mounted quiz') })()
    await frame.getByRole('button', { name: buttonName, exact: true }).click()
    const feedback = slots.success + '（源码深改）'
    await expect.poll(() => frame.getByRole('status').textContent()).toBe(feedback)
    expect(await page.getByText('独立题干：总体节水率是多少？', { exact: true }).isVisible()).toBe(true)
    expect(await page.getByText('已有标题与人工位置保持', { exact: true }).isVisible()).toBe(true)
    await page.screenshot({ path: `${folder}/published-answer.png` })
    await writeFile(`${folder}/facts.json`, JSON.stringify({ pass: true, pages: cold.project.rootIds.length, titleId, interactiveId, feedback,
      sourceEditable: true, originalInstancesPreserved: true, history: 'insert/question/source separately undoable; insert is one atomic history item', scope: 'Independent source-based Gateway proof; original Luna works and dist unchanged' }, null, 2))
    await page.evaluate(() => (window as any).localRecipePlayer.dispose())
  } finally { await browser.close() }
}, 45000)
