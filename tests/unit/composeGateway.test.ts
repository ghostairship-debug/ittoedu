// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { SHAPE_DEFINITION } from '../../src/components/shape/authoring'
import { defaultShapeData } from '../../src/components/shape/data'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { interactionBehavior, interactionRules } from '../../src/shared/componentInteractionData'
import { resolveComponentPresentation } from '../../src/shared/contracts/component-platform/project'
import { jsonValueSchema } from '../../src/shared/contracts/component-platform/schema'
import type { ToolResult, ToolTarget } from '../../src/shared/workbench/tools'
import { testContainerInstance } from '../helpers/glxWorkFixture'

async function fixture(scope: 'document' | 'anchor' | 'range' | 'state' | 'stateAnchor' = 'document') {
  const project = createBlankCourseProjectV10('围绕对象编辑'), page = testContainerInstance(project, 0)
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.definitions[SHAPE_DEFINITION.id] = SHAPE_DEFINITION
  project.instances.title = { id: 'title', definitionId: TEXT_DEFINITION.id, data: jsonValueSchema.parse(createTextComponentData('原题')),
    frame: { width: 240, height: 60, transform: [1, 0, 0, 1, 100, 120] } }
  project.instances.badge = { id: 'badge', definitionId: SHAPE_DEFINITION.id, data: jsonValueSchema.parse(defaultShapeData('ellipse')),
    frame: { width: 60, height: 60, transform: [1, 0, 0, 1, 350, 120] }, frameLink: { anchorId: 'title', relation: 'right', gap: 10 } }
  page.childIds = ['title', 'badge']
  const anchor = { kind: 'course-instance' as const, surfaceId: page.id, instanceId: 'title' }
  const range = { ...anchor, dataPath: ['content'], from: 0, to: 1 }
  const state = { kind: 'course-surface' as const, surfaceId: page.id, stateId: 'answer' }
  const stateAnchor = { ...anchor, stateId: state.stateId }
  if (scope === 'state' || scope === 'stateAnchor') page.container.presentation = { states: [{ id: state.stateId, title: '答案', overrides: {
    title: { frame: { width: 300, height: 60, transform: [1, 0, 0, 1, 180, 160] } },
  } }] }
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'compose.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const grants: Record<typeof scope, ToolTarget> = { document: { kind: 'document' }, anchor, range, state, stateAnchor }
  await gateway.beginRun({ runId: 'compose', actor: 'agent', documents: [{ documentId: session.documentId, writable: [grants[scope]] }] })
  onTestFinished(async () => { await gateway.stop('compose') })
  const issue = (target: ToolTarget) => gateway.issueTarget('compose', session.documentId, target)
  const call = (name: string, input: unknown) => gateway.execute('compose', randomUUID(), { name, input })
  const current = () => {
    const { model } = session.read()
    if (model.kind !== 'course-v10') throw new Error('Expected a course')
    return model.project
  }
  return { session, current, issue, call, anchor, range, state, stateAnchor }
}

function applied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  if (result.kind !== 'document-operation') throw new Error('Missing receipt')
  return result
}

it('replaces text and composes around the same handle in one undo, then accepts the original handle again', async () => {
  const h = await fixture(), target = await h.issue(h.anchor), before = h.current()
  const receipt = applied(await h.call('batch', { operations: [
    { name: 'text.replace', input: { target, content: '新题目' } },
    { name: 'object.compose', input: { target, appearance: { color: '#194880' }, style: { opacity: 0.9 },
      add: [{ kind: 'shape', relation: 'behind', padding: 8, style: { background: 'linear-gradient(red,blue)', width: 1 } }] } },
  ] }))
  expect(receipt.products).toMatchObject([{ operationIndex: 1, tool: 'object.compose', commit: 'committed' }])
  const { instanceId } = receipt.products![0], project = h.current()
  expect(project.instances.title).toMatchObject({ style: { opacity: 0.9 },
    data: { content: { inlines: [{ text: '新题目' }] }, appearance: { color: '#194880' } } })
  expect(receipt.advisories).toContainEqual(expect.objectContaining({ code: 'frame-geometry', inputField: 'add[0].style' }))
  expect(project.instances[instanceId].style).toEqual({ background: 'linear-gradient(red,blue)' })
  expect(project.instances[instanceId]).toMatchObject({ frameLink: { anchorId: 'title', relation: 'behind', padding: 8 },
    frame: { width: 256, height: 76, transform: [1, 0, 0, 1, 92, 112] } })
  expect(testContainerInstance(project, 0).childIds).toEqual([instanceId, 'title', 'badge'])
  expect(h.session.read().undoDepth).toBe(1)
  applied(await h.call('object.compose', { target, appearance: { color: '#662244' } }))
  expect(h.current().instances.title.data).toMatchObject({ appearance: { color: '#662244' } })
  for (const expected of [project, before]) {
    const { documentId, epoch, revision } = h.session.read()
    expect(await h.session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect(h.current().instances).toEqual(expected.instances)
  }
})

it('returns the edited text range for both steps when the same selection grows during the batch', async () => {
  const h = await fixture(), target = await h.issue(h.range)
  const receipt = applied(await h.call('batch', { operations: [
    { name: 'text.replace', input: { target, content: '选择' } },
    { name: 'object.compose', input: { target, appearance: { fontSize: 32 } } },
  ] }))
  expect(receipt.affected).toHaveLength(2)
  for (const handle of receipt.affected) {
    expect(await h.call('read', { target: handle })).toMatchObject({ kind: 'read', data: { text: '选择' } })
  }
})

it('uses one shape click to swap two editable siblings in place without an overlap warning', async () => {
  const h = await fixture(), target = await h.issue({ ...h.anchor, instanceId: 'badge' })
  const receipt = applied(await h.call('object.compose', { target, appearance: { fillColor: '#aacc33' }, add: [
    { kind: 'text', relation: 'below', text: '猜猜', reveal: 'until-click' },
    { kind: 'text', relation: 'below', text: '提示', reveal: true },
  ] }))
  const project = h.current(), [prompt, hint] = receipt.products!
  expect(receipt.advisories ?? []).not.toContainEqual(expect.objectContaining({ code: 'insertion-overlap' }))
  expect(project.instances.badge.data).toMatchObject({ shapeType: 'ellipse', style: { fillColor: '#aacc33' } })
  expect(project.instances[prompt.instanceId].frame).toEqual(project.instances[hint.instanceId].frame)
  expect(project.instances[prompt.instanceId].playbackInitialVisibility).not.toBe('hidden')
  expect(project.instances[hint.instanceId]).toMatchObject({ playbackInitialVisibility: 'hidden', frameLink: { anchorId: 'badge', relation: 'below' } })
  expect(interactionRules(interactionBehavior(project, { kind: 'surface', surfaceId: h.anchor.surfaceId }))).toMatchObject([
    { trigger: { type: 'node.click', nodeId: 'badge' }, actions: [
      { action: { type: 'node.exit', nodeId: prompt.instanceId } },
      { start: 'with-previous', action: { type: 'node.enter', nodeId: hint.instanceId } },
    ] },
  ])
  applied(await h.call('text.replace', { target: hint.target, content: '修订提示' }))
  expect(h.current().instances[hint.instanceId].data).toMatchObject({ content: { inlines: [{ text: '修订提示' }] } })
})

it('keeps a text-only grant from authorizing a whole-object appearance edit', async () => {
  const h = await fixture('range'), target = await h.issue(h.range), before = h.session.read()
  expect(await h.call('object.compose', { target, appearance: { color: '#cc4400' } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.session.read()).toEqual(before)
})

it('rejects sibling creation and movement of an existing follower under an anchor-only grant', async () => {
  const h = await fixture('anchor'), target = await h.issue(h.anchor)
  applied(await h.call('object.compose', { target, appearance: { fontSize: 32 } }))
  const before = h.session.read()
  expect(await h.call('batch', { operations: [
    { name: 'text.replace', input: { target, content: '不得保留' } },
    { name: 'object.compose', input: { target, add: [{ kind: 'shape', relation: 'behind' }] } },
  ] })).toMatchObject({ kind: 'error', code: 'not-authorized', data: { operationIndex: 1, commit: 'not_committed' } })
  expect(h.session.read()).toEqual(before)
  expect(await h.call('object.update', { target, properties: { frame: { x: 200 } } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.session.read()).toEqual(before)
})

it('protects the effective position of an existing follower under a state anchor grant', async () => {
  const h = await fixture('stateAnchor'), target = await h.issue(h.stateAnchor), before = h.session.read()
  expect(await h.call('object.update', { target, properties: { frame: { x: 200 } } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.session.read()).toEqual(before)
})

it('allows a state page grant to add and move state content while keeping click rules page-scoped', async () => {
  const h = await fixture('state'), target = await h.issue(h.stateAnchor)
  const receipt = applied(await h.call('object.compose', { target, add: [{ kind: 'text', relation: 'below', gap: 10, text: '答案' }] }))
  const [answer] = receipt.products!, base = h.current()
  expect(base.instances[answer.instanceId].visible).toBe(false)
  const effective = resolveComponentPresentation(base, h.state.surfaceId, h.state.stateId)
  expect(effective.instances[answer.instanceId]).toMatchObject({ visible: true,
    frame: { width: 300, transform: [1, 0, 0, 1, 180, 230] } })
  applied(await h.call('text.replace', { target: answer.target, content: '详解' }))
  expect(resolveComponentPresentation(h.current(), h.state.surfaceId, h.state.stateId).instances[answer.instanceId].data)
    .toMatchObject({ content: { inlines: [{ text: '详解' }] } })
  applied(await h.call('object.update', { target, properties: { frame: { x: 200 } } }))
  const moved = resolveComponentPresentation(h.current(), h.state.surfaceId, h.state.stateId)
  expect(moved.instances.badge.frame?.transform[4]).toBe(510)
  expect(h.current().instances.badge).toEqual(base.instances.badge)
  const beforeReveal = h.session.read()
  expect(await h.call('object.compose', { target, add: [{ kind: 'text', relation: 'above', reveal: true }] }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.session.read()).toEqual(beforeReveal)
})

it('distinguishes default chart and formula examples from provided content in input order', async () => {
  const h = await fixture(), target = await h.issue(h.anchor)
  const receipt = applied(await h.call('object.compose', { target, add: [
    { kind: 'chart', name: '图表示例', relation: 'below' },
    { kind: 'formula', name: '已给公式', relation: 'above', text: 'a+b' },
    { kind: 'formula', name: '公式示例', relation: 'right', gap: 90 },
  ] }))
  expect(receipt.products).toMatchObject([
    { name: '图表示例', contentOrigin: 'authoring-example' },
    { name: '已给公式', contentOrigin: 'provided' },
    { name: '公式示例', contentOrigin: 'authoring-example' },
  ])
})
