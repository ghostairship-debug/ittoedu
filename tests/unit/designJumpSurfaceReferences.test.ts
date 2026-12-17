import { it, expect } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'
import { projectDesignLayerJumps } from '../../src/core/course/designLayerJumps'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'

it('remaps copied design jump destinations and removes only the controls for deleted scenes', () => {
  const project = createBlankCourseProjectV10()
  const root = project.rootIds[0]
  const other = duplicateSurfaceEdits(project, root)
  const before = applyComponentOperation(project, captureComponentOperation(project, other.edits))
  const targets = { self: root, garden: other.surfaceId }
  const layer = { type: 'text' as const, y: 0, width: 100, height: 50, rotation: 0, radius: 0, opacity: 1, hidden: false }
  const html = projectDesignLayerJumps('<body><img alt="活动地图"></body>', { width: 200, height: 100, layers: [
    { ...layer, name: '起点', id: 'self', x: 0 }, { ...layer, name: '花园', id: 'garden', x: 100 },
  ] }, targets)
  before.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  before.assets.map = { id: 'map', path: 'map.design.json', designVersion: 'v1' }
  before.instances.map = { id: 'map', definitionId: WEB_DEFINITION.id, data: { html },
    authoring: { designView: { assetId: 'map', layerJumps: targets } } }
  before.instances[root].childIds = ['map']
  const plan = duplicateSurfaceEdits(before, root)
  const copied = applyComponentOperation(before, captureComponentOperation(before, plan.edits))
  const id = plan.ids.get('map')!
  expect(copied.instances[id].authoring!.designView!.layerJumps).toEqual({ self: plan.surfaceId, garden: other.surfaceId })
  expect(copied.instances[id].data).toMatchObject({ html: expect.stringContaining('data-guoling-page-id="' + plan.surfaceId + '"') })
  const after = applyComponentOperation(copied, captureComponentOperation(copied, [{ type: 'instance.remove', instanceId: other.surfaceId }]))
  for (const [instance, destination] of [['map',root], [id,plan.surfaceId]]) {
    const card = after.instances[instance]
    expect(card.authoring!.designView).toEqual({ assetId: 'map', layerJumps: { self: destination } })
    expect(card.data).toMatchObject({ html: expect.stringContaining('data-guoling-page-id="' + destination + '"') })
    expect(card.data).toMatchObject({ html: expect.not.stringContaining(other.surfaceId) })
  }
  expect(copied.instances.map.data).toEqual({ html })
})
