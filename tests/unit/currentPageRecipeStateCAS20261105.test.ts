// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { recipeDefaults } from '../../src/core/course/courseRecipeEdits'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

async function fixture() {
  const project = createBlankCourseProjectV10('Current-page recipe CAS'), surface = testContainerInstance(project, 0)
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  project.instances.existing = { id: 'existing', definitionId: WEB_DEFINITION.id, data: { html: '<p>Keep the original page</p>' },
    frame: { width: 320, height: 80, transform: [1, 0, 0, 1, 17, 23] } }
  project.instances.neighbor = { id: 'neighbor', definitionId: WEB_DEFINITION.id, data: { html: '<p>Keep the neighboring page</p>' } }
  surface.childIds = ['existing']
  appendRootContainers(project, { id: 'neighbor-page', kind: 'slide', title: 'Neighbor', childIds: ['neighbor'] })
  project.logic = { courseState: [
    { key: 'shared', valueType: 'number', defaultValue: 4 },
    { key: 'independent', valueType: 'number', defaultValue: 2 },
  ], navigationGuards: [] }
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('This concurrency test must not save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'local-recipe.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runId = 'local-recipe'
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId,
    writable: [{ kind: 'course-surface', surfaceId: surface.id }] }] })
  const target = await gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId: surface.id })
  const snapshot = () => {
    const current = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected a V10 course')
    return { ...current, model: current.model }
  }
  const apply = () => gateway.execute(runId, randomUUID(), { name: 'surface.recipe', input: {
    target, recipeId: 'continuous-variable-v1', placement: 'current-page',
    slots: { ...recipeDefaults('continuous-variable-v1'), stateKey: 'shared' },
  } })
  return { session, gateway, runId, surfaceId: surface.id, snapshot, apply }
}

async function raceSharedDeclaration(change: (logic: NonNullable<CourseProjectV10['logic']>) => void) {
  const h = await fixture(), before = h.snapshot(), execute = h.session.execute.bind(h.session)
  let afterHuman: ReturnType<typeof h.snapshot> | undefined
  const commit = vi.spyOn(h.session, 'execute').mockImplementation(async (operation, options) => {
    // The Gateway has already planned and validated its candidate. The real
    // human Session commit occurs before the real agent Session commit.
    if (operation.actor === 'agent' && operation.runId === h.runId && !afterHuman) {
      const current = h.snapshot(), logic = structuredClone(current.model.project.logic!)
      change(logic)
      expect(await execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type: 'command',
          command: captureComponentOperation(current.model.project, [{ type: 'project.logic.set', logic }]) } }))
        .toMatchObject({ status: 'applied' })
      afterHuman = h.snapshot()
    }
    return execute(operation, options)
  })
  try {
    const result = await h.apply()
    expect(afterHuman).toBeDefined()
    return { ...h, before, afterHuman: afterHuman!, result }
  } finally { commit.mockRestore() }
}

it.each(['delete', 'type-change'] as const)('rejects a recipe when its existing shared declaration changes during planning: %s', async change => {
  const h = await raceSharedDeclaration(logic => {
    if (change === 'delete') logic.courseState = logic.courseState.filter(state => state.key !== 'shared')
    else logic.courseState[0] = { key: 'shared', valueType: 'string', defaultValue: 'Human replacement' }
  })
  expect(h.result, JSON.stringify(h.result)).toMatchObject({ kind: 'document-operation', result: { status: 'conflict' } })
  // The rejected candidate leaves only the human change, no definitions,
  // source modules, objects, shared declarations, page changes or History item.
  expect(h.snapshot()).toEqual(h.afterHuman)
  expect(h.snapshot()).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(h.snapshot().model.project.instances).toEqual(h.before.model.project.instances)
  expect(h.snapshot().model.project.definitions).toEqual(h.before.model.project.definitions)
  expect(h.snapshot().model.resources).toEqual(h.before.model.resources)
})

it('allows a page-authorized recipe to coexist with an unrelated shared declaration edit', async () => {
  const h = await raceSharedDeclaration(logic => { logic.courseState[1] = { key: 'independent', valueType: 'number', defaultValue: 99 } })
  expect(h.result, JSON.stringify(h.result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const after = h.snapshot()
  expect(after).toMatchObject({ revision: 2, undoDepth: 2 })
  expect(after.model.project.logic).toEqual(h.afterHuman.model.project.logic)
  expect(after.model.project.rootIds).toEqual(h.before.model.project.rootIds)
  for (const id of ['existing', 'neighbor', 'neighbor-page'])
    expect(after.model.project.instances[id]).toEqual(h.before.model.project.instances[id])
  const additions = Object.values(after.model.project.instances).filter(instance => !h.before.model.project.instances[instance.id])
  expect(additions).toHaveLength(2)
  expect(additions.filter(instance => instance.stateBindings?.value === 'shared')).toHaveLength(1)
})
