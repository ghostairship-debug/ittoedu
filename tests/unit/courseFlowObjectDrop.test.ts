import { expect, it } from 'vitest'
import { IMAGE_DEFINITION, createImageData } from '../../src/components/image'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { prepareFlowObjectDrop, prepareFlowObjectFreeDrop } from '../../src/core/course/courseFlowObjectDrop'
import type { ComponentFrame } from '../../src/shared/contracts/component-platform/frame'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

function fixture(project = createBlankCourseProjectV10()) {
  const slide = project.instances[project.rootIds[0]]
  slide.childIds = ['map', 'body']
  project.definitions.body = { id: 'body', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.container.flow' } }
  project.definitions[IMAGE_DEFINITION.id] = IMAGE_DEFINITION
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.body = { id: 'body', definitionId: 'body', data: {}, container: { kind: 'flow' },
    frame: { width: 760, height: 500, transform: [1, 0, 0, 1, 120, 90] }, childIds: ['intro', 'badge', 'next'] }
  for (const id of ['intro', 'badge', 'next'])
    project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData(id))) }
  project.instances.badge.flowPlacement = { space: 'paper', plane: 'overlay' }
  project.instances.badge.frame = { width: 90, height: 40, transform: [1, 0, 0, 1, 15, 20] }
  project.assets.plan = { id: 'plan', path: 'assets/plan.svg', filename: 'plan.svg', mimeType: 'image/svg+xml' }
  project.instances.map = { id: 'map', definitionId: IMAGE_DEFINITION.id, data: JSON.parse(JSON.stringify(createImageData('plan', '开放日地图'))),
    frame: { width: 240, height: 150, transform: [0, 1, -1, 0, 410, 200] } }
  const drop = { sourceId: 'map', targetId: 'next', side: 'before', wrap: 'both', widthPercent: 35 } as const
  return { project, slide, drop }
}

it.each(['slide', 'program'])('moves the same image into reading order and back to the %s, one undo step per drop', async kind => {
  if (kind === 'program') await loadBuiltinComponentSource('guoling.html-program')
  const { project, slide, drop } = fixture(kind === 'program' ? createBlankProgramProject() : undefined)
  const host = await createV10StoreHost(project, { assets: { plan: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') }, components: {} })
  try {
    const current = () => host.model().project
    const before = current().instances
    await host.bridge.edit(prepareFlowObjectDrop(current(), 'body', { ...drop, fromSlideId: slide.id }))
    expect(host.first.read().undoDepth).toBe(1)
    const reading = current().instances
    expect(reading[slide.id].childIds).toEqual(['body'])
    expect(reading.body.childIds).toEqual(['intro', 'badge', 'map', 'next'])
    expect(reading.map).toMatchObject({ data: before.map.data, flowLayout: { wrap: 'both', widthPercent: 35 },
      frame: { transform: [0, 1, -1, 0, 290, 110] } })
    const frame: ComponentFrame = { ...before.map.frame!, transform: [0, 1, -1, 0, 930, 170] }
    await host.bridge.edit(prepareFlowObjectFreeDrop(current(), 'map', { kind: 'instance', instanceId: slide.id }, frame))
    expect(host.first.read().undoDepth).toBe(2)
    expect(current().instances[slide.id].childIds).toEqual(['body', 'map'])
    expect(current().instances.body.childIds).toEqual(before.body.childIds)
    expect(current().instances.map).toEqual({ ...before.map, frame })
    await host.bridge.undo()
    expect(current().instances).toEqual(reading)
    await host.bridge.undo()
    expect(current().instances).toEqual(before)
  } finally { host.bridge.dispose() }
})

it('keeps a program image on its own page even when neither root has a surface', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const { project, slide: root, drop } = fixture(createBlankProgramProject())
  project.rootIds.push('other')
  project.instances.other = { ...root, id: 'other', childIds: ['map'] }
  root.childIds = ['body']
  for (const fromSlideId of project.rootIds)
    expect(() => prepareFlowObjectDrop(project, 'body', { ...drop, fromSlideId })).toThrow('同页')
  project.instances.other.childIds = []
  project.instances.body.childIds!.push('map')
  expect(() => prepareFlowObjectFreeDrop(project, 'map', { kind: 'instance', instanceId: 'other' })).toThrow('同页')
})

it('keeps cross-scope moves explicit and respects locks and local presentation state', () => {
  const { project, slide, drop } = fixture()
  expect(() => prepareFlowObjectDrop(project, 'body', drop)).toThrow()
  const move = () => prepareFlowObjectDrop(project, 'body', { ...drop, fromSlideId: slide.id })
  project.instances.body.locked = true
  expect(move).toThrow()
  delete project.instances.body.locked
  slide.container!.presentation = { states: [{ id: 'show', title: '显示地图', overrides: { map: { visible: false } } }] }
  expect(move).toThrow('演示状态')
})
