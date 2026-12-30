// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'
import type { MediaFileSnapshot } from '../../src/shared/workbench/mediaFiles'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await fs.rm(root, { recursive: true, force: true })
  }
})
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'media-binding-'))
  roots.push(root)
  const directory = path.join(root, 'workspace')
  await fs.mkdir(directory)
  const host = new DocumentHostService(path.join(root, 'state'))
  const service = new MediaFilesService(host.artifacts)
  const workspace = await host.files.registerRoot(directory)
  const entries = async (directoryEntryId = workspace.rootEntryId) => (await host.files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId })).entries
  const entry = async (name: string, directoryEntryId?: string) => {
    const item = (await entries(directoryEntryId)).find(item => item.name === name && item.status === 'accessible')
    if (!item || item.status !== 'accessible') throw new Error(`missing fixture entry ${name}`)
    return item.entryId
  }
  const open = async (filename: string) => {
    const draft = new MediaFileDraft(await service.open(await host.artifacts.bind(filename)), {
      preview: (binding, operations) => service.preview(binding, operations),
      save: (binding, operations) => service.save(binding, operations),
      reload: binding => service.open(host.artifacts.resolveBinding(binding)),
    })
    host.artifacts.subscribeBindings(({ binding }) => draft.rebind(binding))
    return draft
  }
  return { root, directory, host, service, workspace, entry, open }
}

it.each(process.platform === 'win32' ? ['picture.png', 'Picture.png'] : ['picture.png'])('rebinds a renamed open PNG from %s, preserves unsaved undo/redo and saves only the new location', async name => {
  const h = await fixture()
  const original = path.join(h.directory, 'picture.png'), target = path.join(h.directory, 'renamed.png')
  const bytes = await sharp({ create: { width: 30, height: 10, channels: 3, background: '#ffffff' } }).png().toBuffer()
  await fs.writeFile(original, bytes)
  const draft = await h.open(original)
  await draft.apply({ type: 'image.rotate', degrees: 90 }); await draft.undo()
  if (name !== 'picture.png') await fs.rename(original, path.join(h.directory, name))
  const result = await h.host.files.rename({ operationId: 'rename-open-image', workspaceId: h.workspace.workspaceId,
    sourceEntryId: await h.entry(name), name: 'renamed.png' })
  expect(result.status).toBe('success')
  expect(draft.read()).toMatchObject({ base: { binding: { path: target, bindingVersion: 2 } }, operations: [], redo: [{ type: 'image.rotate' }] })
  await fs.writeFile(original, 'unrelated new file at old path')
  await draft.redo()
  expect(draft.read().preview.content).toMatchObject({ width: 10, height: 30 })
  const saved = await draft.save()
  expect(saved?.binding.path).toBe(target)
  expect(draft.read().operations).toHaveLength(0)
  expect(await fs.readFile(original, 'utf8')).toBe('unrelated new file at old path')
  expect(await sharp(await fs.readFile(target)).metadata()).toMatchObject({ width: 10, height: 30, format: 'png' })
  expect(h.host.registry.list()).toHaveLength(0)
})

it.runIf(process.platform === 'win32')('saves a rotation only to the selected entry when K.png and K.png start identical', async () => {
  const h = await fixture()
  const first = path.join(h.directory, 'K.png'), second = path.join(h.directory, 'K.png')
  const bytes = await sharp({ create: { width: 30, height: 10, channels: 3, background: '#ffffff' } }).png().toBuffer()
  await fs.writeFile(first, bytes)
  await fs.writeFile(second, bytes, { flag: 'wx' })
  const original = await h.open(first), draft = await h.open(second)
  await draft.apply({ type: 'image.rotate', degrees: 90 })
  const saved = await draft.save()
  expect(saved?.binding.path).toBe(second)
  expect(original.read().base.binding.path).toBe(first)
  expect(await sharp(first).metadata()).toMatchObject({ width: 30, height: 10 })
  expect(await sharp(second).metadata()).toMatchObject({ width: 10, height: 30 })
})

it('rebinds an open PDF inside a moved directory and retains its unsaved edit for save and reload', async () => {
  const h = await fixture()
  await fs.mkdir(path.join(h.directory, 'lesson')); await fs.mkdir(path.join(h.directory, 'destination'))
  const original = path.join(h.directory, 'lesson', 'notes.pdf'), target = path.join(h.directory, 'destination', 'lesson', 'notes.pdf')
  const pdf = await PDFDocument.create(); pdf.addPage([120, 80]); await fs.writeFile(original, await pdf.save())
  const draft = await h.open(original)
  await draft.apply({ type: 'pdf.rotate-page', page: 0, degrees: 90 })
  const result = await h.host.files.move({ operationId: 'move-open-pdf', workspaceId: h.workspace.workspaceId,
    sourceEntryIds: [await h.entry('lesson')], targetDirectoryId: await h.entry('destination') })
  expect(result.status).toBe('success')
  expect(draft.captureCopyDraft()).toMatchObject({ binding: { path: target, bindingVersion: 2 }, operations: [{ type: 'pdf.rotate-page' }] })
  expect((await PDFDocument.load(await fs.readFile(target))).getPage(0).getRotation().angle).toBe(0)
  expect((await draft.save())?.binding.path).toBe(target)
  expect((await PDFDocument.load(await fs.readFile(target))).getPage(0).getRotation().angle).toBe(90)
  expect((await draft.reload())?.binding.path).toBe(target)
  await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reads only an authorized PDF draft and versions its unsaved gestures independently of the disk', async () => {
  const h = await fixture()
  const source = path.join(h.root, 'outside.pdf')
  const pdf = await PDFDocument.create()
  pdf.addPage([120, 80]); pdf.addPage([80, 80])
  await fs.writeFile(source, await pdf.save())
  const draft = await h.open(source), binding = draft.read().base.binding
  const context = { runId: 'read-pdf', workspaceRoot: h.directory, permission: 'read-only' as const }
  let captures = 0
  h.host.setMediaCopyPreparer(async (filename, kind) => {
    captures++
    expect([filename, kind]).toEqual([source, 'file'])
    return [draft.captureCopyDraft()]
  })
  await expect(h.host.agentFiles.readCurrentMaterial(context, source, binding)).rejects.toMatchObject({ code: 'file-not-authorized' })
  expect(captures).toBe(0)
  const bound = { ...context, boundPaths: [source] }
  const read = () => h.host.agentFiles.readCurrentMaterial(bound, source, binding)
  expect((await read()).version).toBe(binding.fileVersion)
  await draft.apply({ type: 'pdf.rotate-page', page: 0, degrees: 90 })
  const rotated = await read()
  expect(rotated.version).not.toBe(binding.fileVersion)
  expect((await read()).version).toBe(rotated.version)
  expect((await PDFDocument.load(rotated.bytes)).getPage(0).getRotation().angle).toBe(90)
  await draft.apply({ type: 'pdf.delete-page', page: 1 })
  const trimmed = await read()
  expect(trimmed.version).not.toBe(rotated.version)
  expect((await PDFDocument.load(trimmed.bytes)).getPageCount()).toBe(1)
  await draft.undo()
  expect((await read()).version).toBe(rotated.version)
  const disk = await h.host.agentFiles.readAuthorizedFile(bound, source)
  expect(disk.version).toBe(binding.fileVersion)
  expect((await PDFDocument.load(disk.bytes)).getPage(0).getRotation().angle).toBe(0)
  expect(draft.read().operations).toHaveLength(1)
})

it('rejects stale PDF references, mismatched editor paths and changed draft bases', async () => {
  const h = await fixture()
  const filename = path.join(h.directory, 'original.pdf'), other = path.join(h.directory, 'other.pdf')
  const pdf = await PDFDocument.create(); pdf.addPage([120, 80]); await fs.writeFile(filename, await pdf.save())
  await fs.copyFile(filename, other)
  const draft = await h.open(filename), binding = draft.read().base.binding
  const context = { runId: 'stale-pdf', workspaceRoot: h.directory, permission: 'workspace' as const }
  const files = h.host.agentFiles
  await expect(files.readCurrentMaterial(context, filename, { fileVersion: 'stale' })).rejects.toThrow('版本已改变')
  await expect(files.readCurrentMaterial(context, filename, { bindingVersion: binding.bindingVersion + 1 })).rejects.toThrow('版本已改变')
  h.host.setMediaCopyPreparer(async () => [draft.captureCopyDraft()])
  await draft.apply({ type: 'pdf.rotate-page', page: 0, degrees: 90 })
  await expect(files.readCurrentMaterial(context, other)).rejects.toThrow('位置或版本已改变')
  pdf.addPage([90, 90]); await fs.writeFile(filename, await pdf.save())
  await expect(files.readCurrentMaterial(context, filename, binding)).rejects.toThrow('磁盘文件已改变')
})

it('copies a pending media gesture as current bytes inside the file lock without saving or waiting for its preview', async () => {
  const h = await fixture()
  const source = path.join(h.directory, 'picture.png'), destination = path.join(h.directory, 'copy')
  await fs.mkdir(destination)
  await fs.writeFile(source, await sharp({ create: { width: 30, height: 10, channels: 3, background: '#ffffff' } }).png().toBuffer())
  const snapshot = await h.service.open(await h.host.artifacts.bind(source))
  let complete!: (snapshot: MediaFileSnapshot) => void
  const draft = new MediaFileDraft(snapshot, {
    preview: () => new Promise(resolve => { complete = resolve }),
    save: (binding, operations) => h.service.save(binding, operations), reload: binding => h.service.open(binding),
  })
  const preview = draft.apply({ type: 'image.rotate', degrees: 90 })
  expect(draft.read().busy).toBe('preview')
  h.host.setMediaCopyPreparer(async (filename, kind) => {
    expect(filename).toBe(source); expect(kind).toBe('file')
    return [draft.captureCopyDraft()]
  })
  const copied = await h.host.files.copy({ operationId: 'copy-pending-media', workspaceId: h.workspace.workspaceId,
    sourceEntryIds: [await h.entry('picture.png')], targetDirectoryId: await h.entry('copy'), sourceVersion: 'current' })
  expect(copied.status).toBe('success')
  expect(copied.items[0].copied).toBe('current-draft')
  expect(await sharp(await fs.readFile(path.join(destination, 'picture.png'))).metadata()).toMatchObject({ width: 10, height: 30 })
  expect(await sharp(await fs.readFile(source)).metadata()).toMatchObject({ width: 30, height: 10 })
  expect(draft.read()).toMatchObject({ busy: 'preview', operations: [{ type: 'image.rotate' }] })
  await draft.undo()
  complete(await h.service.preview(snapshot.binding, [{ type: 'image.rotate', degrees: 90 }]))
  await preview
  expect(draft.read().preview.content).toMatchObject({ width: 30, height: 10 })
  expect(draft.read().redo).toHaveLength(1)
  await fs.writeFile(source, await sharp({ create: { width: 15, height: 15, channels: 3, background: '#000000' } }).png().toBuffer())
  await h.host.artifacts.bind(source)
  await expect(h.host.files.copy({ operationId: 'copy-stale-media', workspaceId: h.workspace.workspaceId,
    sourceEntryIds: [await h.entry('picture.png')], targetDirectoryId: await h.entry('copy'), sourceVersion: 'current' })).resolves.toMatchObject({
      status: 'failed', items: [{ error: { code: 'file-operation-failed', message: expect.stringContaining('文件绑定已失效') } }] })
  expect(await sharp(await fs.readFile(path.join(destination, 'picture.png'))).metadata()).toMatchObject({ width: 10, height: 30 })
})

it('copies a current folder with both Word and Markdown edits, leaving the originals and their drafts alone', async () => {
  const h = await fixture()
  const office = new OfficeFileService(h.host)
  const group = path.join(h.directory, 'group'), out = path.join(h.directory, 'out')
  await fs.mkdir(group); await fs.mkdir(out)
  const doc = path.join(group, 'day.docx'), notes = path.join(group, 'a.md')
  await fs.writeFile(doc, (await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: 'Original' }] })).bytes)
  await fs.writeFile(notes, 'Before')
  const draft = await office.edit(await office.bindWorking(doc, true), { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: 'Unsaved' }] }, { actor: 'human' })
  const md = await h.host.open(notes)
  try {
    await h.host.internalAPI.dispatch({ documentId: md.documentId, epoch: md.epoch, operationId: 'edit', actor: 'human',
      baseRevision: md.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: 'After' } } })
    const groupId = await h.entry('group')
    const request = { workspaceId: h.workspace.workspaceId, sourceEntryIds: [groupId], targetDirectoryId: await h.entry('out') }
    const word = async (filename: string) => inspectOfficeContent(await fs.readFile(filename), 'docx')
    const original = { paragraphs: [{ text: 'Original' }] }, edited = { paragraphs: [{ text: 'Unsaved' }] }
    expect(await h.host.files.copy({ ...request, operationId: 'disk', name: 'disk' }))
      .toMatchObject({ status: 'success', items: [{ copied: 'disk-version' }] })
    expect(await word(path.join(out, 'disk', 'day.docx'))).toMatchObject(original)
    expect(await fs.readFile(path.join(out, 'disk', 'a.md'), 'utf8')).toBe('Before')
    expect(await h.host.files.copy({ ...request, operationId: 'current', sourceVersion: 'current' }))
      .toMatchObject({ status: 'success', items: [{ copied: 'current-draft' }] })
    expect(await word(path.join(out, 'group', 'day.docx'))).toMatchObject(edited)
    expect(await fs.readFile(path.join(out, 'group', 'a.md'), 'utf8')).toBe('After')
    expect(await h.host.files.copy({ ...request, sourceEntryIds: [await h.entry('day.docx', groupId)],
      operationId: 'single', sourceVersion: 'current' })).toMatchObject({ status: 'success', items: [{ copied: 'current-draft' }] })
    expect(await word(path.join(out, 'day.docx'))).toMatchObject(edited)
    expect(await word(doc)).toMatchObject(original)
    expect(await fs.readFile(notes, 'utf8')).toBe('Before')
    expect(await h.host.internalAPI.read(md.documentId)).toMatchObject({ dirty: true, model: { source: 'After' } })
    expect(office.isDraftDirty(doc)).toBe(true)
    expect((await office.moveHistory(draft.binding, 'undo')).inspection).toMatchObject(original)
  } finally { await closeTestDocuments(h.host) }
}, 20_000)

it('rejects a cached Office binding after relocation even when its old path is reopened with identical bytes', async () => {
  const h = await fixture()
  const office = new OfficeFileService(h.host)
  const created = await office.create({ operationId: 'create-office', workspaceId: h.workspace.workspaceId,
    targetDirectoryId: h.workspace.rootEntryId, name: 'A.docx' }, {
    format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Original office content' }],
  })
  const cached = (await office.inspect(created.binding, 'docx')).binding
  const original = created.binding.path, bytes = await fs.readFile(original)
  const outside = path.join(h.root, 'other-task'); await fs.mkdir(outside)
  const target = await h.host.files.registerRoot(outside)
  const moved = await h.host.files.move({ operationId: 'move-office-to-other-task', workspaceId: h.workspace.workspaceId,
    sourceEntryIds: [await h.entry('A.docx')], targetWorkspaceId: target.workspaceId, targetDirectoryId: target.rootEntryId })
  expect(moved.status).toBe('success')
  await fs.writeFile(original, bytes)
  const recreated = await h.host.artifacts.bind(original)
  expect(recreated.bindingVersion).not.toBe(cached.bindingVersion)
  await expect(office.edit(cached, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'Wrong target' }] })).rejects.toThrow('文件绑定已失效')
  await expect(h.host.artifacts.replace(cached, new Uint8Array([1]))).rejects.toThrow('文件绑定已失效')
  expect((await office.inspect(recreated, 'docx')).inspection).toMatchObject({ format: 'docx', paragraphs: [{ text: 'Original office content' }] })
  const movedBinding = h.host.artifacts.resolveBinding(created.binding)
  expect(movedBinding.path).toBe(path.join(outside, 'A.docx'))
  expect((await office.inspect(movedBinding, 'docx')).inspection).toMatchObject({ format: 'docx', paragraphs: [{ text: 'Original office content' }] })
})
