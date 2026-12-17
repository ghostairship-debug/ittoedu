// @vitest-environment node
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { rebindWebAssets } from '../../src/core/components/library/references'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { boundAssets, planProgramLink } from '../../src/core/course/embeddedProgram'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const input = { path: '入口.html', mode: 'live' as const }
const html = '<img src="marker.svg">'
const svg = (color: string) => new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="' + color + '"/></svg>')

function initial(): Course {
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.card = { id: 'card', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  project.instances[project.rootIds[0]].childIds = ['card']
  return { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
}
function apply(model: Course, edits: ComponentEdit[]) {
  if (!edits.length) return model
  const command = captureComponentOperation(model.project, edits, [], { resources: model.resources })
  const reopened = driver.load(driver.serialize(driver.apply(model, command)))
  if (reopened.kind !== 'course-v10') throw new Error('GLX expected')
  return reopened
}
async function follow(model: Course, color: string, id = 'card', capture = false) {
  const instance = model.project.instances[id]
  const source = await prepareWorkspaceProgram({ html, siblingFiles: new Map([['marker.svg', svg(color)]]),
    instance, assetVersions: boundAssets(instance, model.resources.assets) })
  const original = capture ? { entry: input.path, files: [
    { path: input.path, bytes: new TextEncoder().encode(html) }, { path: 'marker.svg', bytes: svg(color) },
  ] } : undefined
  return apply(model, planProgramLink(model, id, { action: 'adopt', input,
    source: { ...source, original, version: color, paths: ['marker.svg'] } }))
}
const current = (model: Course) => Object.values((model.project.instances.card.data as WebData).resourceBindings!)[0]

it('retires only the preceding linked image in the same operation, including after save, pause and resume', async () => {
  let model = await follow(initial(), 'red')
  model = apply(model, planProgramLink(model, 'card', { action: 'pause' }))
  model = await follow(model, 'red')
  for (const color of ['blue', 'green', 'red']) {
    model = await follow(model, color)
    const id = current(model)
    expect(model.project.instances.card.authoring?.programLink?.managedAssetIds).toEqual([id])
    expect(Object.keys(model.project.assets)).toEqual([id])
    expect(Object.keys(model.resources.assets)).toEqual([id])
    expect(new TextDecoder().decode(model.resources.assets[id])).toContain('fill="' + color + '"')
  }
})

it('does not claim a pre-existing manual image merely reused on first adoption or assume ownership of older GLX bindings', async () => {
  const model = await follow(initial(), 'red')
  const old = current(model)
  const unlinked = apply(model, planProgramLink(model, 'card', { action: 'unlink' }))
  const reused = await follow(unlinked, 'red')
  expect(current(reused)).toBe(old)
  expect(reused.project.instances.card.authoring?.programLink?.managedAssetIds).toBeUndefined()
  expect((await follow(reused, 'blue')).project.assets[old]).toBeDefined()
  delete model.project.instances.card.authoring!.programLink!.managedAssetIds
  expect((await follow(model, 'green')).project.assets[old]).toBeDefined()
})

it('shares a linked asset until the last copied reader switches and remaps tracked IDs on cross-project copy', async () => {
  const model = await follow(initial(), 'red')
  const old = current(model), { project } = model
  project.instances.copy = { ...structuredClone(project.instances.card), id: 'copy' }
  project.instances[project.rootIds[0]].childIds!.push('copy')
  const copy = rebindWebAssets(project.instances.copy, HTML_PROGRAM_DEFINITION, {
    instances: new Map(), definitions: new Map(), assets: new Map([[old, 'pasted']]), components: new Map(), surfaces: new Map(),
  })
  expect(copy.authoring?.programLink?.managedAssetIds).toEqual(['pasted'])
  const shared = await follow(model, 'blue')
  expect(shared.project.assets[old]).toBeDefined()
  expect((await follow(shared, 'green', 'copy')).project.assets[old]).toBeUndefined()
})

it('keeps assets used by a local override or a dynamic Source component', async () => {
  const model = await follow(initial(), 'red', 'card', true)
  const old = current(model), { project } = model
  project.instances.card.authoring!.resourceBindings = { 'cw-resource:chosen': old }
  expect((await follow(model, 'blue', 'card', true)).project.assets[old]).toBeDefined()
  delete project.instances.card.authoring!.resourceBindings
  project.definitions.viewer = { id: 'viewer', role: 'content', implementation: { kind: 'source', language: 'javascript',
    source: 'export default { mount(ctx) { return ctx.resources.url(ctx.instance.data.choice) } }' } }
  project.instances.viewer = { id: 'viewer', definitionId: 'viewer', data: { choice: old } }
  project.instances[project.rootIds[0]].childIds!.push('viewer')
  const next = await follow(model, 'blue', 'card', true)
  expect(next.project.assets[old]).toBeDefined()
  const retired = project.instances.card.authoring!.programOriginal!.files[1].assetId
  expect(next.project.assets[retired]).toBeUndefined()
})

it('adds missing originals to an older linked GLX without replacing local edits, then keeps the originals on unlink', async () => {
  const old = await follow(initial(), 'red')
  const local = apply(old, [{ type: 'data.set', instanceId: 'card', path: ['html'], value: '<h1>保留手改</h1>' }])
  const upgraded = await follow(local, 'red', 'card', true)
  const instance = upgraded.project.instances.card, original = instance.authoring!.programOriginal!
  expect(instance.data).toEqual(local.project.instances.card.data)
  expect(original.version).toBe(instance.authoring?.programLink?.version)
  expect(original.files[1].assetId).not.toBe(current(upgraded))
  for (const file of original.files) {
    const bytes = upgraded.resources.assets[file.assetId]
    expect(upgraded.project.assets[file.assetId]).toMatchObject({
      path: 'program-sources/' + file.assetId + '.bin', programFileVersion: resourceContentSha256(bytes),
    })
  }
  expect(new TextDecoder().decode(upgraded.resources.assets[original.files[0].assetId])).toBe(html)
  expect(await follow(upgraded, 'red', 'card', true)).toBe(upgraded)
  const detached = apply(upgraded, planProgramLink(upgraded, 'card', { action: 'unlink' }))
  expect(detached.project.instances.card.authoring?.programOriginal).toEqual({ ...original, adopted: instance.authoring!.programLink!.adopted })
  expect(detached.project.instances.card.authoring?.programLink).toBeUndefined()
})

it('shares identical source files across copies, then retires only the last unused revision', async () => {
  const first = await follow(initial(), 'red', 'card', true)
  const { project } = first
  const files = (model: Course) => model.project.instances.card.authoring!.programOriginal!.files
  const [entry, old] = files(first)
  project.instances.copy = { ...structuredClone(project.instances.card), id: 'copy' }
  project.instances[project.rootIds[0]].childIds!.push('copy')
  const second = await follow(first, 'blue', 'card', true)
  expect(files(second)[0]).toEqual(entry)
  expect(new TextDecoder().decode(second.resources.assets[old.assetId])).toContain('fill="red"')
  const third = await follow(second, 'blue', 'copy', true)
  expect(third.project.instances.copy.authoring?.programOriginal?.files).toEqual(files(third))
  expect(third.resources.assets[old.assetId]).toBeUndefined()
  expect(Object.values(third.project.assets).filter(asset => asset.programFileVersion)).toHaveLength(2)
})
