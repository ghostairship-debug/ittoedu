// @vitest-environment node
import { assert, expect, it } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { courseAuthorData, insertCourseMedia } from '../../src/renderer/media/commitCourseMediaAuthoring'
import { flowImageDropLayout } from '../../src/renderer/media/flowImageDrop'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('uses the paragraph lane for the drag guide and image, respecting an existing allocation', () => {
  const drop = { laneWidth: 316, xRatio: .5 }
  expect(flowImageDropLayout(drop).wrap).toBe('left')
  expect(flowImageDropLayout(drop, 72)).toMatchObject({ wrap: 'left', widthPercent: 72 * 100 / 316 })
  expect(flowImageDropLayout({ ...drop, xRatio: .9 }, 72).wrap).toBe('right')
  expect(flowImageDropLayout({ ...drop, laneWidth: 800 }, 72).wrap).toBe('both')
  expect(flowImageDropLayout(drop, 72, 60)).toMatchObject({ wrap: 'none', widthPercent: 60 })
  expect(flowImageDropLayout({ ...drop, laneWidth: 200 }, 480).wrap).toBe('none')
})

it.each(['program', 'slide'])('inserts the original image before the hit paragraph on a %s in one history step', async kind => {
  if (kind === 'program') await loadBuiltinComponentSource('guoling.html-program')
  const project = kind === 'program' ? createBlankProgramProject() : createBlankCourseProjectV10()
  const root = project.instances[project.rootIds[0]]
  root.childIds = ['body']
  project.definitions.body = { id: 'body', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.container.flow' } }
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.body = { id: 'body', definitionId: 'body', data: {}, container: { kind: 'flow' },
    frame: { width: 388, height: 500, transform: [1, 0, 0, 1, 120, 90] }, childIds: ['intro', 'details'] }
  for (const id of ['intro', 'details']) project.instances[id] = {
    id, definitionId: TEXT_DEFINITION.id, data: courseAuthorData(createTextComponentData(id)),
  }
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="96"><circle cx="36" cy="36" r="32"/></svg>')
  const host = await createV10StoreHost(project)
  try {
    const target = host.kernel.captureTarget()
    const result = await insertCourseMedia(host.kernel, target, [{ bytes, meta: {
      id: 'pin', filename: 'pin.svg', path: 'assets/pin.svg', kind: 'image', mimeType: 'image/svg+xml',
      width: 72, height: 96, byteLength: bytes.length,
    } }], { x: 240, y: 190, flowImageDrop: { bodyId: 'body', targetId: 'details', xRatio: .55, laneWidth: 316 } })
    const [id] = result.instanceIds
    expect(host.first.read().undoDepth).toBe(1)
    expect(host.bridge.read().selectedInstanceIds).toEqual(['body'])
    await host.bridge.save()
    const saved = await host.driver.load(host.disk.get('saved.glx')!)
    assert(saved.kind === 'course-v10')
    expect(saved.project.instances[root.id].childIds).toEqual(['body'])
    expect(saved.project.instances.body.childIds).toEqual(['intro', id, 'details'])
    expect(saved.project.instances.details).toEqual(project.instances.details)
    expect(saved.project.instances[id]).toMatchObject({
      data: { assetId: 'pin', originalAssetId: 'pin' },
      frame: { width: 72, height: 96, transform: [1, 0, 0, 1, 120, 100] },
      flowLayout: { width: 'content-width', wrap: 'right', widthPercent: 72 * 100 / 316 },
    })
    expect(saved.project.instances[id].flowPlacement).toBeUndefined()
    expect(saved.resources.assets.pin).toEqual(bytes)
    await host.bridge.undo()
    expect(host.model().project.instances).toEqual(project.instances)
    expect(host.model().resources.assets.pin).toBeUndefined()
  } finally { host.bridge.dispose() }
})
