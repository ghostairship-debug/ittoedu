// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { dispatchMaterialTool, readMaterialResource } from '../../src/main/workbench/execution/MaterialReadTools'
import { insertGlxFile, insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { page, programSession } from '../helpers/glxProgramSession'
import { wavFixture } from '../helpers/glxMediaResources'

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="4" height="3" fill="blue"/></svg>'
const clip = (name = 'motion') => fs.readFile('tests/fixtures/r18CommonTasks/materials/' + name + '.webm')

async function withMedia() {
  const h = await programSession({ 'index.html': '<p>Start</p>', 'next.html': '<p>Next</p>' })
  for (const [name, data] of [['image.svg', svg], ['video.webm', await clip()], ['audio.wav', wavFixture()]] as const) {
    const filename = path.join(h.root, name)
    await fs.writeFile(filename, data)
    await insertGlxFile(h.owner, filename, { pageId: 'start', epoch: h.epoch, baseRevision: h.session.revision })
    await fs.unlink(filename)
  }
  return h
}

it('reuses image, video and audio originals across pages in one undoable project edit', async () => {
  const h = await withMedia()
  const before = h.snapshot(), depth = h.owner.read().undoDepth
  expect(before.canvas.blocks).toHaveLength(3)
  expect(await h.project([
    { op: 'page.add', page: page('second', 'next.html') },
    ...before.canvas.blocks.map((source, i) => ({
      op: 'block.place' as const, block: { ...source, id: 'copy-' + i, pageId: 'second' },
    })),
  ])).toMatchObject({ kind: 'read' })
  expect(h.owner.read().undoDepth).toBe(depth + 1)
  const saved = await h.save()
  expect(saved.files).toEqual(before.files)
  expect(saved.manifest.media).toEqual(before.manifest.media)
  const copies = saved.canvas.blocks.filter(item => item.pageId === 'second')
  expect(copies.map(item => item.path)).toEqual(before.canvas.blocks.map(item => item.path))
  expect((await h.history('undo')).canvas).toEqual(before.canvas)
})

it('embeds the current hand-edited SVG without saving the source', async () => {
  const h = await programSession({ 'index.html': '<p>Start</p>' })
  const filename = path.join(h.root, 'art.svg')
  await fs.writeFile(filename, svg)
  const { documentId, epoch, revision } = await h.host.open(filename)
  const source = svg.replace('blue', 'red')
  expect(await h.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
    operationId: 'edit-svg', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
    .toMatchObject({ status: 'applied' })
  await insertGlxOriginal(h.host, h.owner, { documentId, epoch }, { epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' },
    async () => { throw new Error('The import must use the current document') })
  const saved = await h.save()
  expect(saved.files[saved.canvas.blocks[0]!.path]).toBe(source)
  expect(await fs.readFile(filename, 'utf8')).toBe(svg)
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, undoDepth: 1 })
})

it('rebinds HTML media and a background while preserving authored attributes, originals, history and cold-open content', async () => {
  const h = await withMedia()
  const [image, video, audio] = h.snapshot().canvas.blocks
  const markup = (picture: string) => '<section style="background-image:url(' + picture + ')"><img alt="Opening" src="' + picture
    + '"><video loop controls src="' + video!.path + '"></video><audio controls src="' + audio!.path + '"></audio></section>'
  const original = markup(image!.path)
  await h.file('patch', { path: 'index.html', oldText: '<p>Start</p>', newText: original })
  const replacement = path.join(h.root, 'scene.svg')
  await fs.writeFile(replacement, svg.replace('blue', 'green'))
  await insertGlxFile(h.owner, replacement, { epoch: h.epoch, pageId: 'start', baseRevision: h.session.revision })
  const next = markup(h.snapshot().canvas.blocks.at(-1)!.path)
  const before = h.snapshot(), depth = h.owner.read().undoDepth
  await h.file('patch', { path: 'index.html', oldText: original, newText: next })
  expect(h.owner.read().undoDepth).toBe(depth + 1)
  const saved = await h.save()
  expect(saved.files).toEqual({ ...before.files, 'index.html': next })
  expect(saved.manifest.media).toEqual(before.manifest.media)
  expect((await h.history('undo')).files['index.html']).toBe(original)
})

it('denies forged, wrong-type and foreign image handles and prevents stale writes over human edits', async () => {
  const h = await withMedia()
  const [image, video] = h.snapshot().canvas.blocks
  const issue = (id: string) => h.host.tools.issueTarget(h.runId, h.documentId, { kind: 'course-instance', surfaceId: 'start', instanceId: id })
  const picture = await issue(image!.id)
  const resource = await h.host.tools.readImageResource(h.runId, h.documentId, picture)
  expect(Buffer.from(resource.bytes).toString()).toBe(svg)
  await expect(h.host.tools.readImageResource(h.runId, h.documentId, image!.path)).rejects.toThrow()
  await expect(h.host.tools.readImageResource(h.runId, h.documentId, await issue(video!.id))).rejects.toThrow()
  const foreign = await h.host.createGlx(createGlxModel({ title: 'Foreign' }))
  await h.host.tools.attachRunDocument(h.runId, foreign.documentId, true)
  await expect(h.host.tools.readImageResource(h.runId, foreign.documentId, picture)).rejects.toThrow()
  const baseRevision = h.session.revision
  const manual = h.snapshot()
  const moved = manual.canvas.blocks[0]!
  moved.frame.x += 25
  await h.session.commit(manual, baseRevision)
  expect(await h.tool('project.edit', { operationId: 'stale', expectedRevision: baseRevision,
    operations: [{ op: 'block.remove', blockId: image!.id }] })).toMatchObject({ kind: 'error' })
  expect(h.snapshot().canvas.blocks[0]).toEqual(moved)
})

it('uses an authorized video snapshot for an authored time range, retaining the complete clip after cold open', async () => {
  const h = await glxOfficeSession({ 'index.html': '<p>Start</p>' })
  const attachments = new AttachmentService({ directory: path.join(h.root, 'managed') })
  const bytes = await clip('motion-blue')
  const sourceFile = path.join(h.root, '实拍.webm')
  await fs.writeFile(sourceFile, bytes)
  const snapshot = await attachments.receiveBytes({ name: '实拍.webm', bytes, source: { kind: 'drop', pathHint: sourceFile } })
  const ids = new Set([snapshot.id])
  h.host.tools.configureHostServices({ materials: {
    admit: async () => {},
    read: async (_run, name, input) => ({ kind: 'read', data: (await dispatchMaterialTool(attachments, ids, name, input)).data }),
    readResource: ({ resourceId, purpose }) => readMaterialResource(attachments, ids, resourceId, undefined, purpose),
  } })
  await h.host.tools.beginRun({ runId: 'r', actor: 'agent', materialIds: [snapshot.id], documents: [{ documentId: h.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: h.root } })
  const cold = new DocumentHostService(path.join(h.root, 'cold'))
  try {
    await fs.writeFile(sourceFile, await clip())
    const read = await h.host.tools.execute('r', 'read-clip', { name: 'file.read', input: { source: 'material', sourceId: snapshot.id } })
    expect(read).toMatchObject({ kind: 'read', data: { observation: 'index-only', wholeSourceRead: false,
      media: { mimeType: 'video/webm', byteLength: bytes.length } } })
    if (read.kind !== 'read') throw new Error('Missing material')
    const { media } = read.data as { media: { source: string } }
    await expect(readMaterialResource(attachments, new Set(), media.source, undefined, 'media')).rejects.toThrow('材料不在')
    await expect(h.host.tools.readObservationResource('r', media.source)).rejects.toThrow('不是图片')
    const admitted = await readMaterialResource(attachments, ids, media.source, undefined, 'media')
    expect(admitted.filename).toBe('实拍.webm')
    const selected = path.join(h.root, 'snapshot.webm')
    await fs.writeFile(selected, admitted.bytes)
    await insertGlxFile(h.owner, selected, { epoch: h.epoch, pageId: 'start', baseRevision: h.session.revision })
    await fs.unlink(selected)
    const mediaPath = h.snapshot().canvas.blocks[0]!.path
    const source = '<video controls src="' + mediaPath + '#t=0.1,0.4"></video>'
    expect(await h.host.tools.execute('r', 'cue', { name: 'file.patch', input: {
      source: 'project', path: 'index.html', oldText: '<p>Start</p>', newText: source,
    } })).toMatchObject({ kind: 'read' })
    const archive = path.join(h.root, 'clip.glx')
    await h.host.saveGlx(h.documentId, archive)
    const loaded = await cold.open(archive)
    expect(modelToProjectData(loaded.model).files['index.html']).toBe(source)
    const original = path.join(h.root, 'original.webm')
    await exportGlxOriginal(cold.registry.get(loaded.documentId), loaded, mediaPath, original)
    expect(await fs.readFile(original)).toEqual(bytes)
    expect((await h.history('undo')).files['index.html']).toBe('<p>Start</p>')
  } finally {
    await h.host.tools.stop('r')
    await closeTestDocuments(cold)
  }
})
