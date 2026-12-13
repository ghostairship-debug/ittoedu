// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { courseGeometryEdits } from '../../src/core/course/courseGeometryEdits'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyValidatedComponentOperation, captureComponentOperation, changedPresentationFrameFollowers, ComponentOperationConflict,
  presentationComponentEdits, resizeComponentSurfacesEdits } from '../../src/core/drivers/courseV10Operations'
import { assertComponentCommandWritable } from '../../src/core/tools/componentCommandAuthority'
import type { ComponentFrame } from '../../src/shared/contracts/component-platform/frame'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resolveComponentPresentation, type CourseProjectV11 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentOperation } from '../../src/shared/workbench/document'

const frame = (x: number, y: number, width = 80, height = 40): ComponentFrame => ({ width, height, transform: [1, 0, 0, 1, x, y] })
const move = (instanceId: string, frame: ComponentFrame): ComponentEdit => ({ type: 'frame.set', instanceId, frame })
const apply = (project: CourseProjectV11, edits: ComponentEdit[]) => applyValidatedComponentOperation(project, captureComponentOperation(project, edits))
const link = { anchorId: 'card', relation: 'below', align: 'stretch', gap: 8 } as const
function fixture() {
  const project = createBlankCourseProjectV10()
  project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
  for (const id of ['card', 'label', 'other']) {
    project.instances[id] = { id, definitionId: 'web', data: { html: id }, frame: frame(10, 20) }
    project.instances[project.rootIds[0]].childIds!.push(id)
  }
  return project
}
const linked = () => apply(fixture(), [{ type: 'instance.patch', instanceId: 'label', patch: { frameLink: link } }])

it('records the entire chain in one author edit, including the local change set, undo, redo and reopened archive', async () => {
  const project = apply(linked(), [{ type: 'instance.patch', instanceId: 'other',
    patch: { frameLink: { anchorId: 'label', relation: 'behind', padding: 2 } } }])
  expect(project.instances.label.frame).toEqual(frame(10, 68))
  const driver = new CourseV10Driver()
  const model = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const session = await DocumentSession.create({ documentId: 'links', epoch: 'active', model,
    binding: { kind: 'untitled', suggestedName: 'links.glx' } }, driver, { async append() {}, async save() { throw new Error('unused') } })
  const execute = (mutation: DocumentOperation['mutation']) => session.execute({ documentId: 'links', epoch: 'active',
    operationId: mutation.type, baseRevision: session.read().revision, actor: 'human', mutation })
  const read = () => (session.read().model as typeof model).project
  const command = captureComponentOperation(project, [move('card', frame(50, 80, 100, 60))])
  expect(await execute({ type: 'command', command })).toMatchObject({ status: 'applied', appliedChanges: { affectedTargets: ['card', 'label', 'other'] } })
  expect(session.read().undoDepth).toBe(1)
  const edited = read()
  expect(edited.instances.label.frame).toEqual(frame(50, 148, 100))
  expect(edited.instances.other.frame).toEqual(frame(48, 146, 104, 44))
  await execute({ type: 'undo' })
  expect(read().instances).toEqual(project.instances)
  await execute({ type: 'redo' })
  expect(read().instances).toEqual(edited.instances)
  const reopened = driver.load(driver.serialize(session.read().model)) as typeof model
  expect(reopened.project.instances).toEqual(edited.instances)
  expect(apply(reopened.project, [move('card', frame(0, 0))]).instances.other.frame).toEqual(frame(-2, 46, 84, 44))
})

it('keeps independent manual placement, clears a broken link, and leaves unrelated instances untouched', () => {
  const project = linked(), manual = apply(project, [move('label', frame(33, 99))])
  expect(manual.instances.label).not.toHaveProperty('frameLink')
  expect(manual.instances.other).toBe(project.instances.other)
  expect(apply(manual, [move('card', frame(2, 3))]).instances.label.frame).toEqual(frame(33, 99))
  const removed = apply(project, [{ type: 'instance.remove', instanceId: 'card' }])
  expect(removed.instances.label).not.toHaveProperty('frameLink')
  expect(removed.instances.label.frame).toEqual(project.instances.label.frame)
  const transfer = (instanceId: string, index: number): ComponentEdit => ({ type: 'instance.move', instanceId,
    container: { kind: 'global', plane: 'overlay' }, index, frame: project.instances[instanceId].frame })
  expect(apply(project, [transfer('card', 0)]).instances.label).not.toHaveProperty('frameLink')
  expect(apply(project, [transfer('card', 0), transfer('label', 1)]).instances.label.frameLink).toEqual(link)
  expect(project.instances.label.frameLink).toEqual(link)
})

it('checks derived writes against scope, locks and the captured graph, including a newly linked sibling', () => {
  const project = linked(), edits = [move('card', frame(1, 2))]
  const command = captureComponentOperation(project, edits)
  expect(() => assertComponentCommandWritable(project, command, target => target.kind === 'course-instance' && target.instanceId === 'card')).toThrow('授权')
  const locked = apply(project, [{ type: 'instance.patch', instanceId: 'label', patch: { locked: true } }])
  expect(() => apply(locked, edits)).toThrow('锁定')
  expect(() => apply(locked, [{ type: 'instance.remove', instanceId: 'card' }])).toThrow('锁定')
  expect(() => applyValidatedComponentOperation(project, { ...command, edits })).toThrow(ComponentOperationConflict)
  const added = apply(project, [{ type: 'instance.patch', instanceId: 'other', patch: { frameLink: link } }])
  expect(() => applyValidatedComponentOperation(added, command)).toThrow(ComponentOperationConflict)
  expect(() => apply(project, [{ type: 'instance.patch', instanceId: 'card', patch: { frameLink: { ...link, anchorId: 'label' } } }])).toThrow('循环')
})

it('respects a state-local placement while keeping joint moves and page resizes linked', () => {
  const project = linked(), page = project.rootIds[0]
  project.instances[page].container!.presentation = { states: [{ id: 'state', title: '变化', overrides: {} }] }
  const state = (project: CourseProjectV11) => resolveComponentPresentation(project, page, 'state')
  const joint = apply(project, presentationComponentEdits(project, page, 'state', [move('card', frame(20, 30)), move('label', frame(20, 78))]))
  expect(state(joint).instances.label.frame).toEqual(frame(20, 78))
  const ordered = apply(joint, presentationComponentEdits(joint, page, 'state', [{ type: 'instance.move', instanceId: 'label',
    container: { kind: 'surface', surfaceId: page }, index: 0, frame: state(joint).instances.label.frame }]))
  expect(state(ordered).instances.label.frameLink).toEqual(link)
  const resized = apply(joint, resizeComponentSurfacesEdits(joint, { surfaceIds: [page], designSize: { width: 640, height: 360 }, mode: 'contain' }))
  expect(state(resized).instances.label.frameLink).toEqual(link)
  expect(state(resized).instances.label.frame?.transform).toEqual([0.5, 0, 0, 0.5, 10, 39])
  const placed = apply(joint, presentationComponentEdits(joint, page, 'state', [move('label', frame(9, 8))]))
  expect(state(placed).instances.label.frame).toEqual(frame(9, 8))
  expect(placed.instances.label).toEqual(project.instances.label)
  const taller = apply(joint, presentationComponentEdits(joint, page, 'state', [move('label', frame(20, 78, 80, 70))]))
  expect(state(taller).instances.label.frame).toEqual(frame(20, 78, 80, 70))
})

it('keeps the visible state position after deleting the anchor or explicitly unlinking, without freezing ordinary states', () => {
  const project = linked(), page = project.rootIds[0]
  project.instances[page].container!.presentation = { states: [
    { id: 'moved', title: '移动', overrides: { card: { frame: frame(100, 200) }, label: { visible: true } } },
    { id: 'manual', title: '手动', overrides: { label: { frame: frame(55, 66) } } },
    { id: 'base', title: '初始', overrides: {} },
  ] }
  for (const edit of [{ type: 'instance.remove', instanceId: 'card' },
    { type: 'instance.patch', instanceId: 'label', patch: { frameLink: null } }] satisfies ComponentEdit[]) {
    const result = apply(project, [edit])
    expect(result.instances.label.frameLink).toBeUndefined()
    expect(result.instances.label.frame).toEqual(frame(10, 68))
    const states = result.instances[page].container!.presentation!.states
    expect(states[0].overrides.label).toEqual({ frame: frame(100, 248), visible: true })
    expect(states[1].overrides.label.frame).toEqual(frame(55, 66))
    expect(states[2].overrides).toEqual({})
  }
  expect(project.instances[page].container!.presentation!.states[0].overrides.label).toEqual({ visible: true })
})

it('checks only actual state-frame movements against follower locks and write scope', () => {
  const project = linked(), page = project.rootIds[0]
  project.instances.label.locked = true
  project.instances[page].container!.presentation = { states: [
    { id: 'linked', title: '关联', overrides: {} },
    { id: 'manual', title: '手动', overrides: { label: { frame: frame(55, 66) } } },
  ] }
  const change = (state: string, frame: ComponentFrame) => presentationComponentEdits(project, page, state, [move('card', frame)])
  const linkedMove = change('linked', frame(100, 200))
  expect(changedPresentationFrameFollowers(project, linkedMove[0])).toEqual(['label'])
  expect(() => apply(project, linkedMove)).toThrow('锁定')
  expect(apply(project, change('linked', frame(10, 20))).instances.label.frame).toEqual(frame(10, 68))
  const manualMove = change('manual', frame(100, 200))
  expect(changedPresentationFrameFollowers(project, manualMove[0])).toEqual([])
  expect(resolveComponentPresentation(apply(project, manualMove), page, 'manual').instances.label.frame).toEqual(frame(55, 66))
})

it('keeps non-adjacent selections linked on joint translation and honors explicit alignment, including a stationary endpoint', () => {
  const project = apply(linked(), [{ type: 'instance.patch', instanceId: 'other', patch: { frameLink: { ...link, anchorId: 'label' } } }])
  const page = project.rootIds[0]
  project.instances[page].container!.presentation = { states: [{ id: 's', title: '移动', overrides: {} }] }
  const translated = [move('card', frame(20, 30)), move('other', frame(20, 126))]
  const result = apply(project, translated)
  expect(result.instances.other.frameLink?.anchorId).toBe('label')
  expect(result.instances.label.frame).toEqual(frame(20, 78))
  const inState = apply(project, presentationComponentEdits(project, page, 's', translated))
  expect(inState.instances[page].container!.presentation!.states[0].overrides.other).toBeUndefined()
  for (const [alignment, y] of [['middle', 44], ['bottom', 68]] as const) {
    const align = courseGeometryEdits(project, ['card', 'label'], { kind: 'align', alignment })
    const aligned = apply(project, align)
    expect(aligned.instances.card.frame).toEqual(frame(10, y))
    expect(aligned.instances.label.frame).toEqual(frame(10, y))
    expect(aligned.instances.label.frameLink).toBeUndefined()
    const state = apply(project, presentationComponentEdits(project, page, 's', align))
    expect(resolveComponentPresentation(state, page, 's').instances.label.frame).toEqual(frame(10, y))
    expect(state.instances.label.frameLink).toEqual(link)
  }
})
