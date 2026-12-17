// @vitest-environment node
import { expect, it } from 'vitest'
import { interactionReferenceTargets, rebindInteractionReferences, rebindWebAssets } from '../../src/core/components/library/references'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'
import { designJumpPages, planDesignInsertion, planDesignLayerJump, planEmbeddedDesignEdit } from '../../src/core/course/embeddedDesign'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { newDesign, newLayer, type DesignBoard } from '../../src/renderer/workbench/studio/designBoard'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { ComponentInstance } from '../../src/shared/contracts/component-platform/project'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { DocumentModel } from '../../src/shared/workbench/document'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const raster = '<html><body><img alt="设计画板"></body></html>'
const html = (item: ComponentInstance) => (item.data as { html: string }).html
function revision(board: DesignBoard) {
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }))
  return { bytes, version: resourceContentSha256(bytes), width: board.width, height: board.height, layers: board.layers, html: raster }
}
function setup() {
  let model: Course = { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const apply = (edits: ComponentEdit[]) => { model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course }
  const root = model.project.rootIds[0], page = duplicateSurfaceEdits(model.project, root)
  apply(page.edits)
  const museum = newLayer('text', { id: 'exhibit', name: '博物馆 "<A>"', text: '博物馆', x: 10, y: 5, width: 30, height: 10 })
  const park = newLayer('ellipse', { id: 'park', name: '花园', width: 16, height: 16 })
  const board = { ...newDesign(), width: 100, height: 50, layers: [museum, park] }
  const art = revision(board)
  const first = planDesignInsertion(model, root, {}, art)
  apply(first.edits)
  const item = (id: string) => model.project.instances[id]
  const assetId = item(first.instanceId).authoring!.designView!.assetId
  const other = planDesignInsertion(model, root, { assetId }, art)
  apply(other.edits)
  const bind = (id: string, layer: string, target: string | null) =>
    apply(planDesignLayerJump(model, id, layer, target, model.project.assets[assetId].designVersion!))
  const edit = (layers: DesignBoard['layers']) => apply(planEmbeddedDesignEdit(model, first.instanceId,
    model.project.assets[assetId].designVersion!, revision({ ...board, layers })))
  return { item, bind, edit, root, destination: page.surfaceId, assetId, museum, park,
    first: first.instanceId, other: other.instanceId, read: () => model }
}

it('keeps jumps on the selected placement and reprojects every changed layer in one source revision', async () => {
  const { first, other, root, destination, assetId, bind, item, read, edit, museum, park } = setup()
  expect(designJumpPages(read().project).map(p => [p.number, p.id])).toEqual([[1,root], [2,destination]])
  const old = read().project.assets[assetId].designVersion!
  expect(() => bind(first, 'removed', destination)).toThrow('图层')
  expect(() => bind(first, museum.id, other)).toThrow('目标演示页')
  bind(first, museum.id, destination)
  expect(html(item(other))).toBe(raster)
  expect(read().project.assets[assetId].designVersion).toBe(old)
  expect(planDesignLayerJump(read(), first, museum.id, destination, old)).toEqual([])
  expect(html(item(first))).toContain('aria-label="博物馆 &quot;&lt;A&gt;&quot;"')
  expect(html(item(first))).toContain('left:10%;top:10%;width:30%;height:20%')
  bind(first, park.id, root)
  bind(other, museum.id, root)
  const moved = { ...museum, x: 60, y: 20, width: 25, height: 15, rotation: 30 }
  edit([{ ...park, x: 40, y: 18 }, moved])
  expect(() => planDesignLayerJump(read(), first, museum.id, root, old)).toThrow('已改变')
  const saved = driver.load(driver.serialize(read())) as Course
  const a = html(saved.project.instances[first]), b = html(saved.project.instances[other])
  for (const view of [a, b]) {
    expect(view).toContain('left:60%;top:40%;width:25%;height:30%;transform:rotate(30deg)')
    expect(view).not.toContain('left:10%')
  }
  expect(a.indexOf('border-radius:50%')).toBeGreaterThan(0)
  expect(a.indexOf('花园')).toBeLessThan(a.indexOf('博物馆'))
  expect(a).toContain('data-guoling-page-id="' + destination + '"')
  expect(b).not.toContain(destination)
  expect(b).toContain('data-guoling-page-id="' + root + '"')
  edit([{ ...park, opacity: 0, name: '全透明草稿' }, { ...moved, hidden: true, text: '内部注释', name: '私有批注' }])
  expect(html(item(first))).toBe(raster)
  expect(item(first).authoring!.designView!.layerJumps).toEqual({ exhibit: destination, park: root })
  const visible = newLayer('rectangle', { id: 'replacement', name: '同名目标', radius: 8, width: 40, height: 20 })
  edit([visible, moved])
  expect(item(first).authoring!.designView!.layerJumps).toEqual({ exhibit: destination })
  expect(html(item(first))).toContain('博物馆')
  bind(first, visible.id, root)
  expect(html(item(first))).toContain('border-radius:20% / 40%')
  edit([{ ...visible, opacity: 0, name: '全透明草稿' }, { ...moved, hidden: true, text: '内部注释', name: '私有批注' }])
  const { payload } = await buildPublishedCourseV4({ project: read().project, assetBytes: read().resources.assets })
  expect(JSON.stringify(payload)).not.toMatch(/私有批注|内部注释|全透明草稿|layerJumps|designView|data-guoling-nav/)
  edit([{ ...visible, id: 'new-id', name: museum.name }])
  for (const id of [first, other]) {
    expect(item(id).authoring!.designView).toEqual({ assetId })
    expect(html(item(id))).toBe(raster)
  }
})

it('declares destination references and remaps only generated buttons when a library or clipboard copy changes pages', () => {
  const { first, destination, assetId, bind, item, read, museum } = setup()
  bind(first, museum.id, destination)
  const instance = item(first), definition = read().project.definitions[instance.definitionId]
  expect(interactionReferenceTargets(instance, definition)).toEqual([{ kind: 'surface', surfaceId: destination }])
  const library = rebindInteractionReferences(instance, definition, id => id, () => 'new&"page')
  expect(library.authoring!.designView!.layerJumps).toEqual({ exhibit: 'new&"page' })
  expect(html(library)).toContain('data-guoling-page-id="new&amp;&quot;page"')
  const clip = rebindWebAssets(library, definition, { instances: new Map(), definitions: new Map(), assets: new Map([[assetId,'art']]),
    surfaces: new Map([['new&"page','copied']]), components: new Map() })
  expect(clip.authoring!.designView).toEqual({ assetId: 'art', layerJumps: { exhibit: 'copied' } })
  expect(html(clip)).toContain('data-guoling-page-id="copied"')
  expect(html(item(first))).toContain(destination)
  bind(first, museum.id, null)
  expect(html(item(first))).toBe(raster)
  expect(item(first).authoring!.designView).toEqual({ assetId })
})
