// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { prepareImageResource } from '../../src/main/workbench/admittedImageResource'
import type { DocumentModel, DocumentOperation } from '../../src/shared/workbench/document'
import { currentCompositionGatewayFixture } from '../helpers/currentCompositionGatewayFixture'

const image = 'cw-resource:photo'
const source = '<button>月亮</button><img id="cover" src="' + image + '"><img src="' + image + '"><script>document.querySelector("button").onclick = () => 1</script>'
const replacement = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"><rect width="3" height="4" fill="navy"/></svg>')

function course(model: DocumentModel) {
  if (model.kind !== 'course-v10') throw Error('Expected GLX')
  return model
}

async function harness(record = false) {
  const { model, imageRecord } = currentCompositionGatewayFixture()
  const instance = model.project.instances.picture
  if (!record) {
    instance.definitionId = HTML_PROGRAM_DEFINITION.id
    instance.data = { html: source, resourceBindings: { [image]: 'source-photo' } }
    delete instance.authoring
  } else imageRecord.overrides.geometry = { translateX: 34 }
  const start = source.indexOf(image)
  const selected = courseAuthorFieldTarget('slide', { instanceId: instance.id, kind: 'image', initialValue: image,
    ...(record ? { authorKey: 'picture', binding: imageRecord.binding, bindingStatus: 'bound' as const, fieldScope: 'authoring' as const,
      dataPath: ['records', 'picture', 'overrides', 'src'] }
      : { sourceRegion: { kind: 'data' as const, path: ['html'], start, end: start + image.length, encoding: 'html-attribute' as const } }) })
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ persistence: { async append() {}, async save() { throw Error('unused') } },
    drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path })
  const session = await registry.create(model, 'program.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { prepareImage: prepareImageResource })
  const { documentId } = session
  await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [{ documentId, writable: [selected] }] })
  const handle = await gateway.issueTarget('r', documentId, selected)
  const resource = await gateway.provideImage('r', documentId, { bytes: replacement, mimeType: 'image/svg+xml', filename: 'cover.svg' })
  const current = () => course(session.read().model)
  const human = async (mutation: DocumentOperation['mutation']) => {
    const { epoch, revision } = session.read()
    expect(await session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(), mutation }))
      .toMatchObject({ status: 'applied' })
  }
  const edit = (html: string) => human({ type: 'command', command: captureComponentOperation(current().project,
    [{ type: 'data.set', instanceId: instance.id, path: ['html'], value: html }]) })
  const apply = (target = handle) => gateway.execute('r', randomUUID(), { name: 'media.apply', input: { target, resource } })
  return { session, gateway, driver, selected, current, human, edit, handle, resource, apply }
}

it('replaces just the selected program image after unsaved edits, keeps script and sibling, and round-trips the same GLX history', async () => {
  const h = await harness()
  const humanDraft = source.replace('月亮', '今夜的月亮')
  await h.edit(humanDraft)
  const before = h.current()
  const original = await h.gateway.readImageResource('r', h.session.documentId, h.handle)
  expect(original.bytes).toEqual(before.resources.assets['source-photo'])
  const result = await h.apply()
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  if (result.kind !== 'document-operation') throw Error('Expected replacement')
  const after = h.current(), picture = after.project.instances.picture
  const [[token, assetId]] = Object.entries(picture.authoring!.resourceBindings!)
  expect(token).toMatch(/^cw-resource:spot-/)
  expect(picture.data).toEqual({ html: humanDraft.replace(image, token), resourceBindings: { [image]: 'source-photo' } })
  expect((await h.gateway.readImageResource('r', h.session.documentId, result.affected[0])).bytes).toEqual(replacement)
  expect(after.resources.assets[assetId]).toEqual(replacement)
  expect(after.resources.assets['source-photo']).toEqual(before.resources.assets['source-photo'])
  expect(after.project.instances['shared-picture']).toEqual(before.project.instances['shared-picture'])
  expect(h.session.read().undoDepth).toBe(2)
  const reopened = course(new CourseV10Driver().load(h.driver.serialize(after)))
  expect(reopened.project.instances.picture).toEqual(picture)
  expect(reopened.resources.assets[assetId]).toEqual(replacement)
  const next = await h.apply(result.affected[0])
  expect(next, JSON.stringify(next)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  await h.human({ type: 'undo' })
  expect(h.current().project.instances.picture).toEqual(picture)
  await h.human({ type: 'undo' })
  expect(h.current().project.instances.picture).toEqual(before.project.instances.picture)
  expect(h.current().resources.assets).toEqual(before.resources.assets)
  await h.human({ type: 'redo' })
  expect(h.current().project.instances.picture).toEqual(picture)
})

it('updates a bound image record through the same writer and leaves the existing geometry and source in place', async () => {
  const h = await harness(true), before = h.current().project.instances.picture
  const result = await h.apply()
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const after = h.current().project.instances.picture
  expect(after.data).toEqual(before.data)
  const record = after.authoring!.records!.picture
  expect(record.overrides.geometry).toEqual({ translateX: 34 })
  expect(h.current().resources.assets[after.authoring!.resourceBindings![record.overrides.src!]]).toEqual(replacement)
})

it('rejects wider edits and a concurrent replacement without importing orphan bytes', async () => {
  const h = await harness()
  const target = h.handle
  const otherStart = source.lastIndexOf(image)
  const sibling = courseAuthorFieldTarget('slide', { instanceId: 'picture', kind: 'image', initialValue: image,
    sourceRegion: { kind: 'data', path: ['html'], start: otherStart, end: otherStart + image.length, encoding: 'html-attribute' } })
  expect(await h.gateway.issueWritableTargetWithinGrant('r', h.session.documentId, sibling)).toBeNull()
  expect(await h.gateway.issueWritableTargetWithinGrant('r', h.session.documentId,
    { kind: 'course-instance', surfaceId: 'slide', instanceId: 'picture' })).toBeNull()
  const readOnly = await h.gateway.issueTarget('r', h.session.documentId, h.selected, { readOnly: true })
  expect(await h.apply(readOnly)).toMatchObject({ kind: 'error' })
  for (const request of [
    { name: 'media.apply', input: { target, resource: h.resource, fit: 'cover' } },
    { name: 'object.update', input: { target, properties: { name: 'whole' } } },
    { name: 'text.replace', input: { target, content: 'url' } },
  ]) expect(await h.gateway.execute('r', randomUUID(), request)).toMatchObject({ kind: 'error' })
  expect(h.session.read().undoDepth).toBe(0)
  await h.edit(source.replace(image, 'manual.png'))
  const current = h.current()
  expect(await h.apply()).toMatchObject({ kind: 'error' })
  expect(h.current()).toEqual(current)
})

it('tracks both handles when a preceding label shifts the image in a mixed single-undo batch', async () => {
  const h = await harness(), { documentId } = h.session
  const start = source.indexOf('月亮')
  const title = courseAuthorFieldTarget('slide', { instanceId: 'picture', kind: 'text', initialValue: '月亮',
    sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' } })
  await h.gateway.beginRun({ runId: 'batch', actor: 'agent', documents: [{ documentId, writable: [title, h.selected] }] })
  const target = await h.gateway.issueTarget('batch', documentId, h.selected)
  const label = await h.gateway.issueTarget('batch', documentId, title)
  const resource = await h.gateway.provideImage('batch', documentId, { bytes: replacement, mimeType: 'image/svg+xml', filename: 'cover.svg' })
  const result = await h.gateway.execute('batch', 'mixed', { name: 'batch', input: { operations: [
    { name: 'media.apply', input: { target, resource } },
    { name: 'text.replace', input: { target: label, content: '新的月亮' } },
  ] } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  if (result.kind !== 'document-operation') throw Error('Expected batch')
  expect((await h.gateway.readImageResource('batch', documentId, result.affected[0])).bytes).toEqual(replacement)
  expect(await h.gateway.execute('batch', 'read', { name: 'read', input: { target: result.affected[1] } }))
    .toMatchObject({ kind: 'read', data: { text: '新的月亮' } })
  expect(h.session.read().undoDepth).toBe(1)
  await h.human({ type: 'undo' })
  expect(h.current().project.instances.picture.data).toMatchObject({ html: source })
  expect(Object.keys(h.current().resources.assets)).toEqual(['source-photo'])
})

async function rebindPicture(h: Awaited<ReturnType<typeof harness>>, owner: 'data' | 'authoring') {
  const asset = { id: 'manual-cover', path: 'assets/manual-cover.svg', mimeType: 'image/svg+xml', byteLength: replacement.byteLength }
  await h.human({ type: 'command', command: captureComponentOperation(h.current().project, [
    { type: 'asset.add', asset, bytes: replacement },
    owner === 'data'
      ? { type: 'data.set', instanceId: 'picture', path: ['resourceBindings', image], value: asset.id }
      : { type: 'authoring.set', instanceId: 'picture', path: ['resourceBindings'], value: { [image]: asset.id } },
  ]) })
}

it.each(['data', 'authoring'] as const)('rejects a stale handle when only the %s binding of the same token changed', async owner => {
  const h = await harness()
  await rebindPicture(h, owner)
  const before = h.session.read()
  expect(h.current().project.instances.picture.data).toMatchObject({ html: source })
  expect(await h.apply()).toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(h.session.read()).toEqual(before)
})

it.each(['data', 'authoring'] as const)('checks the exact %s binding again at the final commit, including a missing override', async owner => {
  const h = await harness()
  const execute = h.session.execute.bind(h.session)
  const spy = vi.spyOn(h.session, 'execute').mockImplementationOnce(async (request, options) => {
    if (request.mutation.type !== 'command' || request.mutation.command.type !== 'component-platform.apply') throw Error('Expected image operation')
    expect(request.mutation.command.expected).toEqual(expect.arrayContaining([
      { path: ['instances', 'picture', 'data', 'resourceBindings', image], exists: true, value: 'source-photo' },
      { path: ['instances', 'picture', 'authoring', 'resourceBindings', image], exists: false },
    ]))
    await rebindPicture(h, owner)
    return execute(request, options)
  })
  try {
    expect(await h.apply()).toMatchObject({ kind: 'document-operation', result: { status: 'conflict' } })
    expect(h.current().project.instances.picture.data).toMatchObject({ html: source })
    expect(h.session.read().undoDepth).toBe(1)
    expect(h.session.read().undoHead?.actor).toBe('human')
    expect(Object.keys(h.current().resources.assets).sort()).toEqual(['manual-cover', 'source-photo'])
  } finally { spy.mockRestore() }
})
