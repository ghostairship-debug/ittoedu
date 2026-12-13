// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { testContainerInstance } from '../helpers/glxWorkFixture'

it('reports ignored free geometry and committed group bounds without scaling children or losing valid updates', async () => {
  let serial = 0
  const driver = new CourseV10Driver(), id = () => `geometry-${++serial}`
  const registry = new DocumentRegistry({ drivers: [driver], createId: id, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('Unexpected save') } } })
  const gateway = new DocumentToolGateway(registry, [driver], id)
  const project = createBlankCourseProjectV10('局部布局'), page = testContainerInstance(project, 0)
  project.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
  page.childIds = ['outer']
  project.instances.outer = { id: 'outer', definitionId: 'group', data: {}, childIds: ['inner'], style: { color: 'navy' },
    frame: { width: 1162, height: 1382, transform: [1, 0, 0, 1, 51, 21] } }
  project.instances.inner = { id: 'inner', definitionId: 'group', data: {},
    frame: { width: 1000, height: 300, transform: [1, 0, 0, 1, 0, 936] } }
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '布局.glx')
  const scope = { kind: 'course-instance' as const, surfaceId: page.id, instanceId: 'outer' }
  await gateway.beginRun({ runId: 'layout', actor: 'agent', documents: [{ documentId: session.documentId, writable: [scope] }] })
  const target = await gateway.issueTarget('layout', session.documentId, scope)
  const update = async (properties: unknown) => modelToolResult('object.update',
    await gateway.execute('layout', id(), { name: 'object.update', input: { target, properties } }))
  const before = session.read()
  expect(await update({ style: { transform: 'scale(0.25)', 'transform-origin': 'top left' } })).toMatchObject({
    kind: 'document-operation', result: { status: 'unchanged', revision: before.revision },
    advisories: [{ code: 'frame-geometry', message: expect.stringMatching(/style.transform.*style.transform-origin.*未应用.*1382/) }] })
  expect(session.read().undoDepth).toBe(before.undoDepth)
  expect(await update({ frame: { height: 720 } })).toMatchObject({
    result: { status: 'applied' }, advisories: [{ inputField: 'properties.frame', message: expect.stringMatching(/720.*1236.*子对象.*reflow/) }] })
  expect(await update({ style: { transform: 'scale(0.52)', color: 'green' } })).toMatchObject({
    result: { status: 'applied' }, advisories: [{ inputField: 'properties.style', message: expect.stringMatching(/transform.*未应用.*720/) }] })
  const { model } = session.read()
  if (model.kind !== 'course-v10') throw new Error('Expected GLX')
  expect(model.project.instances.outer.style).toEqual({ color: 'green' })
  expect(model.project.instances.outer.frame).toEqual({ ...project.instances.outer.frame, height: 720 })
  expect(model.project.instances.inner).toEqual(project.instances.inner)
})
