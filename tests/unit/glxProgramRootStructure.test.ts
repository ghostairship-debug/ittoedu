import { beforeAll, expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { createCrossSurfaceCommands } from '../../src/renderer/composition/crossSurfaceCommands'
import { createCourseLifecycleSlice } from '../../src/renderer/store/slices/courseLifecycleSlice'
import { createCourseStructureSlice } from '../../src/renderer/store/slices/courseStructureSlice'
import { INTERACTIONS_DEFINITION, interactionRules } from '../../src/shared/componentInteractionData'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })

function mixedProject() {
  const project = createBlankCourseProjectV10(), first = project.rootIds[0], last = 'summary'
  const program = createBlankProgramProject('探索'), id = program.rootIds[0]
  Object.assign(project.definitions, program.definitions)
  Object.assign(project.instances, program.instances)
  project.instances[last] = { ...structuredClone(project.instances[first]), id: last, name: '总结' }
  project.rootIds = [first, id, last]
  project.entry = { rootInstanceId: id }
  return { project, first, id, last }
}

it('copies the program and its actual children, local edits and interaction references in one undoable GLX operation', async () => {
  const { project, first, id, last } = mixedProject(), source = project.instances[id]
  source.data = { html: '<p>开场</p>', css: 'p{color:blue}', modules: { 'main.js': 'export const value = 1' } }
  source.authoring = { records: { heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], baseline: '开场' },
    overrides: { text: '自定义开场', geometry: { translateX: 12 } } } } }
  project.definitions[INTERACTIONS_DEFINITION.id] = INTERACTIONS_DEFINITION
  source.childIds = ['local', 'behavior']
  project.instances.local = { id: 'local', definitionId: source.definitionId, data: { html: '<button>查看</button>' } }
  project.instances.behavior = { id: 'behavior', definitionId: INTERACTIONS_DEFINITION.id,
    attachments: [{ instanceId: 'behavior', target: { kind: 'instance', instanceId: id } }],
    data: { rules: [{ id: 'local-rule', enabled: true, trigger: { type: 'node.click', nodeId: 'local' }, conditions: [],
      actions: [{ id: 'restart', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: id } }] }] } }
  project.instances.global = { id: 'global', definitionId: INTERACTIONS_DEFINITION.id,
    attachments: [{ instanceId: 'global', target: { kind: 'project' } }],
    data: { rules: [{ id: 'global-rule', enabled: true, trigger: { type: 'node.click', nodeId: id }, conditions: [],
      actions: [{ id: 'home', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: first } }] }] } }
  project.global.underlay.push('global')
  const host = await createV10StoreHost(project)
  const { kernel, bridge, first: session } = host
  try {
    const structure = createCourseStructureSlice(kernel, { readActiveLocationId: () => bridge.read().rootInstanceId ?? null })
    const commands = createCrossSurfaceCommands({ kernel, slide: {}, flow: {}, spatial: {}, structure,
      shell: { read: () => ({ canvasMode: 'edit', editingTextNodeId: null }), patch() {} },
      lifecycle: createCourseLifecycleSlice(kernel, { bridge, read: () => ({ projectPath: null, dirty: false }), patch() {} }) })
    expect(await commands.duplicateCourseLocation('local')).toMatchObject({ ok: false })
    const result = await commands.duplicateCourseLocation(id)
    expect(result.ok, result.reason).toBe(true)
    const copyId = result.activatedLocationId!, after = host.model().project, copied = after.instances[copyId]
    expect(bridge.read().rootInstanceId).toBe(copyId)
    expect(after.rootIds).toEqual([first, id, copyId, last])
    expect(after.entry).toEqual(project.entry)
    expect(copied).toMatchObject({ definitionId: source.definitionId, name: '探索 副本', data: source.data, authoring: source.authoring })
    expect(copied.container).toBeUndefined()
    const [local, behavior] = copied.childIds!
    expect(after.instances[local].data).toEqual(project.instances.local.data)
    expect(after.instances[behavior].attachments).toEqual([{ instanceId: behavior, target: { kind: 'instance', instanceId: copyId } }])
    expect(interactionRules(after.instances[behavior])[0]).toMatchObject({ trigger: { nodeId: local },
      actions: [{ action: { sceneId: copyId } }] })
    expect(interactionRules(after.instances.global).map(rule => rule.trigger)).toEqual([
      { type: 'node.click', nodeId: id }, { type: 'node.click', nodeId: copyId },
    ])
    expect(interactionRules(after.instances.global)[1].actions[0].action).toEqual({ type: 'scene.go', sceneId: first })
    expect(session.read().undoDepth).toBe(1)
    await bridge.undo(session.documentId)
    expect(host.model().project.instances).toEqual(project.instances)
    await bridge.redo(session.documentId)
    expect(await structure.renameCourseLocation(copyId, '第二次探索')).toMatchObject({ ok: true })
    await kernel.edit([{ type: 'authoring.set', instanceId: copyId, path: ['records', 'heading', 'overrides', 'text'], value: '副本开场' }])
    expect(await bridge.save(false, undefined, session.documentId)).toBe(true)
    expect(await bridge.close(session.documentId)).toBe(true)
    const reopened = await host.api.open('saved.glx')
    if (reopened.model.kind !== 'course-v10') throw new Error('Expected GLX')
    const restored = reopened.model.project
    expect(restored.rootIds).toEqual([first, id, copyId, last])
    expect(restored.instances[copyId].name).toBe('第二次探索')
    expect(restored.instances[copyId].authoring?.records?.heading.overrides.text).toBe('副本开场')
    expect(restored.instances[id]).toEqual(source)
    expect(restored.instances[behavior]).toEqual(after.instances[behavior])
  } finally { bridge.dispose() }
})

it('inserts beside a program and reorders and removes whole roots without leaving stale references or losing the entry', async () => {
  const { project, first, id, last } = mixedProject()
  project.instances.overlay = { ...structuredClone(project.instances[id]), id: 'overlay', visibility: { mode: 'include', surfaceIds: [id, last] } }
  project.instances.nested = { ...structuredClone(project.instances[first]), id: 'nested' }
  project.instances[id].childIds = ['nested']
  project.definitions[INTERACTIONS_DEFINITION.id] = INTERACTIONS_DEFINITION
  project.instances.attached = { id: 'attached', definitionId: INTERACTIONS_DEFINITION.id, data: { rules: [] },
    attachments: [{ instanceId: 'attached', target: { kind: 'surface', surfaceId: 'nested' } }] }
  project.global.overlay.push('overlay', 'attached')
  project.logic = { courseState: [], navigationGuards: [{ id: 'guard', effect: 'block', fromSurfaceIds: [id], toSurfaceIds: [last],
    match: 'all', conditions: [], message: '先完成探索' }] }
  const host = await createV10StoreHost(project)
  const structure = createCourseStructureSlice(host.kernel, { readActiveLocationId: () => first })
  try {
    const inserted = await structure.addCourseContent('scene', { surfaceId: first })
    expect(inserted).toMatchObject({ ok: true })
    expect(host.model().project.rootIds).toEqual([first, inserted.activatedLocationId, id, last])
    await host.bridge.undo(host.first.documentId)
    const afterProgram = await structure.addCourseContent('scene', { surfaceId: id })
    expect(host.model().project.rootIds).toEqual([first, id, afterProgram.activatedLocationId, last])
    expect(host.model().project.instances[id]).toEqual(project.instances[id])
    await host.bridge.undo(host.first.documentId)
    expect(host.model().project.rootIds).toEqual(project.rootIds)
    expect(await structure.reorderCourseSurfaces([id, first, last])).toMatchObject({ ok: true })
    expect(host.model().project.rootIds).toEqual([id, first, last])
    const captured = structure.captureCourseSurfaceDelete(id)
    expect(await structure.deleteCourseSurface(id, captured)).toMatchObject({ ok: true })
    const removed = host.model().project
    expect(removed.entry).toEqual({ rootInstanceId: first })
    expect(removed.rootIds).toEqual([first, last])
    expect(removed.instances.overlay.visibility?.surfaceIds).toEqual([last])
    expect(removed.instances.attached.attachments).toEqual([])
    expect(removed.logic?.navigationGuards).toEqual([])
    await host.bridge.undo(host.first.documentId)
    expect(host.model().project.entry).toEqual(project.entry)
    expect(host.model().project.instances.overlay.visibility?.surfaceIds).toEqual([id, last])
    expect(host.model().project.instances.attached).toEqual(project.instances.attached)
    expect(host.model().project.logic).toEqual(project.logic)
    expect(await structure.deleteCourseSurface(first)).toMatchObject({ ok: true })
    expect(await structure.deleteCourseSurface(last)).toMatchObject({ ok: true })
    expect(await structure.deleteCourseSurface(id)).toMatchObject({ ok: false })
    expect(host.model().project.rootIds).toEqual([id])
  } finally { host.bridge.dispose() }
})
