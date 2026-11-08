// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createInteractionComponentPackage, normalizeInteractionInput, prepareInteractionComponentInsertion } from '../../src/core/course/interactionComponentFactory'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation, checkComponentExpectations } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform'
import { appendRootContainers } from '../helpers/glxWorkFixture'

async function fixture() {
  const project = createBlankCourseProjectV10('Parallel choices'), firstPage = project.rootIds[0]
  appendRootContainers(project, { id: 'second-page', kind: 'slide', title: 'Second page', childIds: [] })
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('This test does not save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'choices.glx')
  const initial = session.read()
  if (initial.model.kind !== 'course-v10') throw new Error('Expected course')
  const baseline = { ...initial, model: initial.model }
  const prepare = (page: string, prompt: string) => prepareInteractionComponentInsertion(baseline.model.project,
    createInteractionComponentPackage(normalizeInteractionInput('choice', { prompt,
      options: [{ text: 'Correct', correct: true }, { text: 'Other' }] })),
    { container: { kind: 'surface', surfaceId: page }, index: 0 })
  const parent = prepare(firstPage, 'Parent question'), child = prepare('second-page', 'Child question')
  const dispatch = (command: typeof parent.command, runId: string) => session.execute({ documentId: baseline.documentId,
    epoch: baseline.epoch, baseRevision: baseline.revision, operationId: randomUUID(), actor: 'agent', runId,
    mutation: { type: 'command', command } }, { rebaseComponentExpectations: true })
  return { driver, registry, session, baseline, parent, child, dispatch, firstPage }
}

it('commits independent page choices prepared from the same draft and retains each question through History and serialization', async () => {
  const { driver, session, baseline, parent, child, dispatch } = await fixture()
  expect(await dispatch(parent.command, 'parent')).toMatchObject({ status: 'applied', revision: 1 })
  const parentOnly = session.read()
  const result = await dispatch(child.command, 'child')
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied', revision: 2 })
  const after = session.read()
  if (after.model.kind !== 'course-v10') throw new Error('Expected course')
  expect(after.model.project.instances[parent.rootIds[0]].data).toMatchObject({ prompt: 'Parent question' })
  expect(after.model.project.instances[child.rootIds[0]].data).toMatchObject({ prompt: 'Child question' })
  expect(after.undoDepth).toBe(baseline.undoDepth + 2)
  expect(after.model.project.instances[parent.rootIds[0]].definitionId).toBe(after.model.project.instances[child.rootIds[0]].definitionId)
  for (const type of ['undo', 'redo'] as const) {
    const current = session.read()
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
    const restored = session.read().model, expected = type === 'undo' ? parentOnly.model : after.model
    if (restored.kind !== 'course-v10' || expected.kind !== 'course-v10') throw new Error('Expected course')
    expect(restored.project.instances).toEqual(expected.project.instances)
    expect(restored.project.definitions).toEqual(expected.project.definitions)
    expect(restored.resources).toEqual(expected.resources)
  }
  const current = session.read().model
  expect(driver.load(driver.serialize(current))).toEqual(current)
})

it.each(['different-source', 'different-dependency', 'copy-on-write', 'captured-read'] as const)(
  'preserves the original conflict and the first writer for %s', async mode => {
    const { session, baseline, parent, child, dispatch } = await fixture()
    const edits = structuredClone(child.command.edits)
    const definition = edits.find((edit): edit is Extract<ComponentEdit, { type: 'definition.set' }> =>
      edit.type === 'definition.set' && edit.definition.id.includes('choice.v3'))!
    if (definition.definition.implementation.kind !== 'source') throw new Error('Expected source')
    if (mode === 'different-source') definition.definition.implementation.source += '\n// Different authored program'
    if (mode === 'different-dependency') definition.definition.implementation.moduleBindings = { renamed: 'another-module' }
    if (mode === 'copy-on-write') definition.sourceOriginId = 'source-origin'
    const command = captureComponentOperation(baseline.model.project, edits, mode === 'captured-read' ? [['title']] : [])
    expect(await dispatch(parent.command, 'parent')).toMatchObject({ status: 'applied' })
    if (mode === 'captured-read') {
      const current = session.read()
      if (current.model.kind !== 'course-v10') throw new Error('Expected course')
      expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(current.model.project,
          [{ type: 'project.title.set', title: 'Human title' }]) } })).toMatchObject({ status: 'applied' })
    }
    const before = session.read()
    expect(await dispatch(command, 'child')).toMatchObject({ status: 'conflict', code: 'component-field-conflict' })
    expect(session.read()).toEqual(before)
  })

it('keeps workspace-backed source outside the identical inline registration exemption', async () => {
  const { baseline, child } = await fixture(), edits = structuredClone(child.command.edits)
  for (const edit of edits) if (edit.type === 'definition.set') edit.definition.implementation = {
    kind: 'source', language: 'javascript', workspace: { ownerId: edit.definition.id, entry: 'index.js' },
  }
  const command = captureComponentOperation(baseline.model.project, edits), current = structuredClone(baseline.model.project)
  for (const edit of edits) if (edit.type === 'definition.set') current.definitions[edit.definition.id] = edit.definition
  expect(() => checkComponentExpectations(current, command)).toThrow(/definitions/)
})

it('allows concurrent public object.insert calls with separate page grants to produce both actual questions', async () => {
  const { driver, registry, session, firstPage } = await fixture()
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const runs = [{ runId: 'parent', surfaceId: firstPage }, { runId: 'child', surfaceId: 'second-page' }]
  const targets = await Promise.all(runs.map(async ({ runId, surfaceId }) => {
    await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId,
      writable: [{ kind: 'course-surface', surfaceId }] }] })
    return gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId })
  }))
  const results = await Promise.all(runs.map(({ runId }, index) => gateway.execute(runId, randomUUID(), {
    name: 'object.insert', input: { target: targets[index], kind: 'choice', choice: { prompt: runId,
      options: [{ text: 'Correct', correct: true }, { text: 'Other' }] } },
  })))
  for (const result of results) expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const after = session.read()
  if (after.model.kind !== 'course-v10') throw new Error('Expected course')
  for (const { runId, surfaceId } of runs) {
    const children = after.model.project.instances[surfaceId].childIds!
    expect(children).toHaveLength(1)
    expect(after.model.project.instances[children[0]].data).toMatchObject({ prompt: runId })
  }
  expect(after.undoDepth).toBe(2)
})
