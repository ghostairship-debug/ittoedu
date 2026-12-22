// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { glxProjectGateway, block, page } from '../helpers/glxProjectGateway'
import { projectModel } from '../helpers/glxOfficeSession'

const source = 'project', path = '组件/正文.html', other = '另页.html'
const original = '<p>第一行</p><p>第二行</p>'
const patch = { source, path, oldText: '第一行', newText: '改后首行' }

async function setup() {
  const h = await glxProjectGateway({ [path]: original, [other]: '另页手稿' })
  await h.human([
    { op: 'page.add', page: page('other', '第一页', other) },
    { op: 'block.place', block: block('copy', path) },
    { op: 'state.add', state: { id: 'shown', name: '显示正文', pageId: 'start', visibleBlockIds: ['copy'] } },
  ])
  const document = (readOnly = false) =>
    h.host.tools.issueTarget(h.runId, h.documentId, { kind: 'document' }, { readOnly })
  return { ...h, document, gateway: h.host.tools }
}

it.each(['file.list', 'file.read'])('%s links real file paths to one atomic change, preserving page and named-state IDs', async name => {
  const h = await setup()
  const project = await h.document()
  const before = await h.section('canvas')
  const listing = await h.data<{ files?: { path: string }[]; content?: typeof before }>(name,
    name === 'file.list' ? { source, project, path: '组件' } : { source, project, section: 'canvas' })
  const selected = name === 'file.list' ? listing.files![0].path : listing.content!.blocks[0].path
  expect(selected).toBe(path)
  const read = await h.readSource(selected)
  await h.human([{ op: 'page.move', pageId: 'other', index: 0 }])
  const edits = [{ oldText: '第一行', newText: '甲' }, { oldText: '第二行', newText: '乙' }]
  expect(await h.tool('file.patch', { source, project, path: selected, expectedVersion: read.version, edits })).toMatchObject({
    kind: 'read', data: { path, status: 'applied', documentId: h.documentId, epoch: h.epoch, beforeRevision: 2, revision: 3 },
  })
  expect(await h.section('canvas')).toEqual(before)
  expect((await h.section('deck')).pages.map(item => item.id)).toEqual(['other', 'start'])
  expect(h.snapshot().files).toMatchObject({ [path]: '<p>甲</p><p>乙</p>', [other]: '另页手稿' })
  expect((await h.history('undo')).files[path]).toBe(original)
  expect((await h.history('redo')).files[path]).toBe('<p>甲</p><p>乙</p>')
})

it.each(['file.list', 'file.read'])('%s preserves an explicit read-only selector under a whole-document grant', async name => {
  const h = await setup()
  const project = await h.document(true), before = h.owner.read()
  expect(await h.tool(name, { source, project, path })).toMatchObject({ kind: 'read', data: { documentId: h.documentId } })
  expect(await h.tool('file.patch', { ...patch, project })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(await h.tool('file.write', { source, project, mode: 'create', path: 'new.html', content: '不能写' }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(await h.tool('project.edit', { ...h.request([{ op: 'page.remove', pageId: 'other' }]), project }))
    .toMatchObject({ kind: 'error' })
  expect(h.owner.read()).toEqual(before)
  expect(await h.tool('file.patch', { ...patch, project: await h.document() })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
})

it.each([false, true])('does not turn a read-only selector into a writable page with frozen context=%s', async frozen => {
  const h = await setup()
  const project = await h.document(true)
  const contexts = frozen ? [await h.gateway.taskTargetContext(h.runId, { project, path: other })] : undefined
  await expect(h.gateway.prepareNativeDocument(h.runId, { project, path: other }, contexts)).rejects.toMatchObject({ code: 'not-authorized' })
  const writable = await h.document()
  expect(await h.gateway.prepareNativeDocument(h.runId, { project: writable, path: other }, contexts))
    .toMatchObject({ documentId: h.documentId, target: { kind: 'course-surface', surfaceId: 'other' } })
})

it('refuses to promote a block or page address to a whole-document source writer', async () => {
  const h = await setup()
  const before = h.owner.read()
  for (const target of [{ kind: 'course-surface', surfaceId: 'start' }, { kind: 'course-instance', surfaceId: 'start', instanceId: 'copy' }] as const) {
    const project = await h.gateway.issueTarget(h.runId, h.documentId, target)
    expect(await h.tool('file.patch', { ...patch, project })).toMatchObject({ kind: 'error', code: 'invalid-target' })
    expect(await h.tool('file.read', { source, project, path })).toMatchObject({ kind: 'error', code: 'invalid-target' })
  }
  expect(h.owner.read()).toEqual(before)
})

it('does not select an open sibling by filename, most recent read or an ungranted ID', async () => {
  const h = await setup()
  const sibling = await h.host.createGlx(projectModel({ 'index.html': '同名新文档', [path]: original }))
  const project = await h.document()
  expect(await h.tool('file.read', { source, project: sibling.documentId, path })).toMatchObject({ kind: 'error' })
  expect(await h.tool('file.patch', { ...patch, project: sibling.documentId })).toMatchObject({ kind: 'error' })
  expect(await h.gateway.attachRunDocument(h.runId, sibling.documentId, true, 'select')).toBe(true)
  const context = await h.gateway.taskTargetContext(h.runId, { project, path: other })
  await expect(h.gateway.prepareNativeDocument(h.runId, { project: sibling.documentId, path: other }, [context]))
    .rejects.toMatchObject({ code: 'invalid-target' })
  expect(await h.tool('file.read', { source, project, path })).toMatchObject({ kind: 'read', data: { documentId: h.documentId } })
  expect(await h.tool('file.read', { source, path: 'index.html' })).toMatchObject({ kind: 'read', data: { documentId: sibling.documentId } })
  expect(await h.tool('file.patch', patch)).toMatchObject({ kind: 'error', code: 'target-required' })
  expect(await h.tool('file.patch', { ...patch, project })).toMatchObject({ kind: 'read', data: { documentId: h.documentId } })
  expect(h.host.registry.get(sibling.documentId).read().revision).toBe(sibling.revision)
  expect(h.snapshot().files[path]).toContain('改后首行')
})

it('rejects cross-run and revoked handles, then uses fresh authority only after explicit reattachment', async () => {
  const h = await setup()
  const project = await h.document(), next = await h.gateway.issueTarget(h.runId, h.documentId, { kind: 'document' }, { readOnly: true })
  await h.host.tools.beginRun({ runId: 'other', actor: 'agent', documents: [{ documentId: h.documentId, writable: [] }] })
  try {
    expect(await h.gateway.execute('other', randomUUID(), { name: 'file.read', input: { source, project, path } }))
      .toMatchObject({ kind: 'error', code: 'invalid-target' })
  } finally { await h.gateway.stop('other') }
  const before = h.owner.read()
  await h.gateway.stopRunDocument(h.runId, h.documentId)
  expect(await h.tool('file.read', { source, path })).toMatchObject({ kind: 'error' })
  await h.gateway.attachRunDocument(h.runId, h.documentId, true)
  for (const stale of [project, next]) expect(await h.tool('file.patch', { ...patch, project: stale })).toMatchObject({ kind: 'error' })
  // Revocation emits one access-state notification without editing the document.
  expect(h.owner.read()).toEqual({ ...before, sequence: before.sequence! + 1 })
  const current = await h.document()
  expect(current).not.toBe(project)
  expect(await h.tool('file.patch', { ...patch, project: current })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
})

it.each(['file.read', 'file.patch'])('rechecks revocation during input preparation for %s', async name => {
  const h = await setup()
  const before = h.owner.read(), project = await h.document()
  let calls = 0
  h.host.setDocumentInputPreparer(async id => {
    calls++
    await h.gateway.stopRunDocument(h.runId, id)
  })
  try {
    expect(await h.tool(name, name === 'file.read' ? { source, path, project } : { ...patch, project })).toMatchObject({ kind: 'error', code: 'not-authorized' })
    expect(calls).toBe(1)
    expect(h.owner.read()).toEqual({ ...before, sequence: before.sequence! + 1 })
  } finally { h.host.setDocumentInputPreparer() }
})

it('restoring the same journal under a new epoch does not renew old project handles', async () => {
  const h = await setup()
  const project = await h.document(), before = h.owner.read()
  // Preserve the active checkpoint. An explicit discard removes it from recovery.
  const directory = join(h.root, 'journal')
  const files = (await readdir(directory)).filter(name => name.endsWith('.journal'))
  expect(files).toHaveLength(1)
  const journal = join(directory, files[0]!)
  const active = await readFile(journal)
  await h.host.registry.close(h.documentId, { discardDirty: true })
  await writeFile(journal, active)
  const restored = await h.host.restoreGlx(h.documentId)
  expect(restored.epoch).not.toBe(h.epoch)
  expect(restored).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth })
  expect(await h.tool('file.read', { source, path, project })).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(await h.tool('file.patch', { ...patch, project })).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(h.host.registry.get(h.documentId).read().revision).toBe(before.revision)
})
