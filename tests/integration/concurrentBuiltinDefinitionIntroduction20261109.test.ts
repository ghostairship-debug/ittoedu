// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import type { ComponentDefinition, ComponentEdit, ComponentOperationBatch } from '../../src/shared/contracts/component-platform'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

const parentSource = '<main>Budget program</main><script>window.budget = 3000</script>'
const childSource = '<main>Leak program</main><script>window.hours = 8</script>'
async function fixture() {
  const project = createBlankCourseProjectV10('Concurrent native programs'), first = testContainerInstance(project, 0)
  first.name = 'Parent page'
  appendRootContainers(project, { id: 'child-page', kind: 'slide', title: 'Child page', childIds: [] })
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No file Save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'programs.glx')
  const snapshot = () => {
    const current = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected native project')
    return { ...current, model: current.model }
  }
  const baseline = snapshot()
  const edits = (id: string, page: string, source: string, definition: ComponentDefinition = HTML_PROGRAM_DEFINITION): ComponentEdit[] => [
    { type: 'definition.set', definition: structuredClone(definition) },
    { type: 'instance.insert', container: { kind: 'surface', surfaceId: page }, index: 0, rootIds: [id], instances: [
      { id, definitionId: definition.id, name: id, data: { html: source },
        frame: { width: 600, height: 400, transform: [1, 0, 0, 1, 30, 90] } },
    ] },
  ]
  const dispatch = (command: ComponentOperationBatch, runId: string, baseRevision = baseline.revision) => session.execute({
    documentId: baseline.documentId, epoch: baseline.epoch, baseRevision, operationId: randomUUID(), actor: 'agent', runId,
    mutation: { type: 'command', command },
  }, { rebaseComponentExpectations: true })
  return { snapshot, baseline, edits, dispatch, firstId: first.id }
}

it('commits two same-baseline page inserts introducing one identical static builtin while preserving distinct program source and two History entries', async () => {
  const h = await fixture()
  const parent = captureComponentOperation(h.baseline.model.project, h.edits('parent-program', h.firstId, parentSource))
  const child = captureComponentOperation(h.baseline.model.project, h.edits('child-program', 'child-page', childSource))
  expect(child.expected.find(value => value.path.join('.') === 'definitions.guoling.html-program')).toMatchObject({ exists: false })
  expect(await h.dispatch(parent, 'parent')).toMatchObject({ status: 'applied', revision: 1 })
  const second = await h.dispatch(child, 'child')
  expect(second, JSON.stringify(second)).toMatchObject({ status: 'applied', revision: 2 })
  const after = h.snapshot()
  expect(after.model.project.definitions[HTML_PROGRAM_DEFINITION.id]).toEqual(HTML_PROGRAM_DEFINITION)
  expect(after.model.project.instances['parent-program']!.data).toEqual({ html: parentSource })
  expect(after.model.project.instances['child-program']!.data).toEqual({ html: childSource })
  expect(after.model.project.instances[h.firstId]!.childIds).toEqual(['parent-program'])
  expect(after.model.project.instances['child-page']!.childIds).toEqual(['child-program'])
  expect(after.undoDepth).toBe(h.baseline.undoDepth + 2)
})

it('keeps different complete builtin definitions conflicting, including a batch with one matching and one different definition.set', async () => {
  const h = await fixture()
  const parent = captureComponentOperation(h.baseline.model.project, h.edits('parent-program', h.firstId, parentSource))
  const altered = { ...structuredClone(HTML_PROGRAM_DEFINITION), title: 'Different authored definition title' }
  const changed = captureComponentOperation(h.baseline.model.project, h.edits('different-program', 'child-page', childSource, altered))
  const mixed = captureComponentOperation(h.baseline.model.project, [
    { type: 'definition.set', definition: structuredClone(HTML_PROGRAM_DEFINITION) },
    ...h.edits('mixed-program', 'child-page', childSource, altered),
  ])
  expect(await h.dispatch(parent, 'parent')).toMatchObject({ status: 'applied' })
  const before = h.snapshot()
  for (const command of [changed, mixed]) {
    expect(await h.dispatch(command, 'child')).toMatchObject({ status: 'conflict', code: 'component-field-conflict',
      message: expect.stringContaining('definitions.guoling.html-program') })
    expect(h.snapshot()).toEqual(before)
  }
})

it('does not exempt existing-definition changes or unrelated captured reads when identical builtin introduction becomes satisfied', async () => {
  const h = await fixture()
  const parent = captureComponentOperation(h.baseline.model.project, h.edits('parent-program', h.firstId, parentSource))
  const readDependent = captureComponentOperation(h.baseline.model.project,
    h.edits('read-dependent-program', 'child-page', childSource), [['title']])
  expect(await h.dispatch(parent, 'parent')).toMatchObject({ status: 'applied' })
  const original = h.snapshot(), altered = { ...structuredClone(HTML_PROGRAM_DEFINITION), title: 'Human definition edit' }
  const existingChange = captureComponentOperation(original.model.project,
    h.edits('existing-change-program', 'child-page', childSource, altered))
  expect(existingChange.expected.find(value => value.path.join('.') === 'definitions.guoling.html-program')).toMatchObject({ exists: true })
  expect(await h.dispatch(captureComponentOperation(original.model.project, [{ type: 'definition.set', definition: altered }]),
    'other-author', original.revision)).toMatchObject({ status: 'applied' })
  const changed = h.snapshot()
  expect(await h.dispatch(existingChange, 'child', original.revision)).toMatchObject({ status: 'conflict', code: 'component-field-conflict' })
  expect(h.snapshot()).toEqual(changed)
  expect(await h.dispatch(captureComponentOperation(changed.model.project, [
    { type: 'definition.set', definition: structuredClone(HTML_PROGRAM_DEFINITION) },
    { type: 'project.title.set', title: 'Another author changed a captured input' },
  ]), 'other-author', changed.revision)).toMatchObject({ status: 'applied' })
  const beforeReadConflict = h.snapshot()
  const rejected = await h.dispatch(readDependent, 'child')
  expect(rejected, JSON.stringify(rejected)).toMatchObject({ status: 'conflict', code: 'component-field-conflict',
    message: expect.stringContaining('title') })
  expect(h.snapshot()).toEqual(beforeReadConflict)
})
