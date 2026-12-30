// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { deserialize } from 'node:v8'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe test root')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-bindings-'))
  roots.push(root)
  const workspace = path.join(root, 'workspace'), recovery = path.join(root, 'recovery')
  await fs.mkdir(workspace)
  return { root, workspace, recovery }
}
async function edit(host: DocumentHostService, snapshot: DocumentSnapshot, source: string) {
  return host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId: 'manual-content', actor: 'human', baseRevision: snapshot.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
}

it('hides only an in-flight document save file before paging and never leaves a temporary tree row after rename', async () => {
  const { workspace, recovery } = await fixture()
  const target = path.join(workspace, 'lesson.glx')
  const temporary = path.join(workspace, '.lesson.glx.f4adfb2a-c45d-4fa9-a3ec-f6f477f976ca.tmp')
  await fs.writeFile(target, 'old')
  await fs.writeFile(temporary, 'new')
  await fs.writeFile(path.join(workspace, 'notes.tmp'), 'user file')
  await fs.writeFile(path.join(workspace, '.lesson.glx.not-a-uuid.tmp'), 'user file')
  const files = new DocumentHostService(recovery).files
  const root = await files.registerRoot(workspace)
  const names = async () => {
    const result: string[] = []
    let cursor: string | undefined
    do {
      const page = await files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId, limit: 1, cursor })
      result.push(...page.entries.map(entry => entry.name))
      cursor = page.nextCursor
    } while (cursor)
    return result
  }
  const duringSave = await names()
  expect(duringSave).toEqual(expect.arrayContaining(['lesson.glx', 'notes.tmp', '.lesson.glx.not-a-uuid.tmp']))
  expect(duringSave).toHaveLength(3)
  await fs.rename(temporary, target)
  const afterSave = await names()
  expect(afterSave).toEqual(duringSave)
  expect(await fs.readFile(target, 'utf8')).toBe('new')
})

it('S09 moving one Markdown asks for resources, preserves shared originals, and keeps the live writer at its new path', async () => {
  const { workspace, recovery } = await fixture()
  const sourcePath = path.join(workspace, 'a.md'), targetDirectory = path.join(workspace, 'target')
  await fs.mkdir(path.join(workspace, 'assets')); await fs.mkdir(targetDirectory)
  await fs.writeFile(path.join(workspace, 'assets/image.png'), new Uint8Array([1, 2, 3]))
  await fs.writeFile(sourcePath, '# A\n![image](assets/image.png)\n')
  const host = new DocumentHostService(recovery), opened = await host.open(sourcePath)
  await edit(host, opened, '# A dirty\n![image](assets/image.png)\n')
  const root = await host.files.registerRoot(workspace)
  const entries = (await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })).entries
  const source = entries.find(entry => entry.status === 'accessible' && entry.name === 'a.md')!
  const target = entries.find(entry => entry.status === 'accessible' && entry.name === 'target')!
  if (source.status !== 'accessible' || target.status !== 'accessible') throw new Error('fixture')
  const input = { workspaceId: root.workspaceId, sourceEntryIds: [source.entryId], targetDirectoryId: target.entryId }
  expect(await host.files.move({ ...input, operationId: 'needs-choice' })).toMatchObject({ status: 'failed', items: [{ error: { code: 'resource-choice-required' } }] })
  expect(await host.files.move({ ...input, operationId: 'cancelled', resourcePolicy: 'cancel' })).toMatchObject({ status: 'cancelled' })
  expect(await fs.readdir(targetDirectory)).toEqual([])
  expect(await host.files.move({ ...input, operationId: 'confirmed', resourcePolicy: 'copy' })).toMatchObject({ status: 'success' })
  expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ dirty: true, undoDepth: 1, binding: { path: path.join(targetDirectory, 'a.md') } })
  await host.saveToPath(opened.documentId)
  expect(await fs.readFile(path.join(targetDirectory, 'a.md'), 'utf8')).toContain('A dirty')
  expect(await fs.readFile(path.join(workspace, 'assets/image.png'))).toEqual(Buffer.from([1, 2, 3]))
  expect((await new DocumentHostService(path.join(recovery, 'reopen')).open(path.join(targetDirectory, 'a.md'))).model.resources.assets['assets/image.png']).toEqual(new Uint8Array([1, 2, 3]))
  expect(await host.files.copy({ workspaceId: root.workspaceId, sourceEntryIds: [source.entryId], targetDirectoryId: root.rootEntryId, operationId: 'copy-back', resourcePolicy: 'copy' })).toMatchObject({ status: 'success' })
  expect((await host.open(sourcePath)).documentId).not.toBe(opened.documentId)
})

it('S09 directory movement follows all open bindings and relative images, preserves draft/History and saves only at the new paths', async () => {
  const { workspace, recovery } = await fixture()
  const folder = path.join(workspace, 'original')
  await fs.mkdir(path.join(folder, 'assets'), { recursive: true })
  await fs.writeFile(path.join(folder, 'assets/image.png'), new Uint8Array([1, 2, 3]))
  await fs.writeFile(path.join(folder, 'a.md'), '# A\n![image](assets/image.png)\n')
  await fs.writeFile(path.join(folder, 'b.md'), '# B\n')
  const host = new DocumentHostService(recovery)
  const a = await host.open(path.join(folder, 'a.md')), b = await host.open(path.join(folder, 'b.md'))
  await edit(host, a, '# A dirty\n![image](assets/image.png)\n')
  const registered = await host.files.registerRoot(workspace)
  const children = await host.files.listChildren({ workspaceId: registered.workspaceId, directoryEntryId: registered.rootEntryId })
  const source = children.entries.find(entry => entry.status === 'accessible' && entry.name === 'original')!
  if (source.status !== 'accessible') throw new Error('fixture')
  expect(await host.files.rename({ operationId: 'move-folder', workspaceId: registered.workspaceId, sourceEntryId: source.entryId, name: 'renamed' })).toMatchObject({ status: 'success' })
  const renamed = path.join(workspace, 'renamed')
  expect(await host.internalAPI.read(a.documentId)).toMatchObject({ documentId: a.documentId, revision: 1, dirty: true, undoDepth: 1, binding: { path: path.join(renamed, 'a.md'), bindingVersion: 2 } })
  expect(await host.internalAPI.read(b.documentId)).toMatchObject({ dirty: false, binding: { path: path.join(renamed, 'b.md') } })
  expect((await host.open(path.join(renamed, 'a.md'))).documentId).toBe(a.documentId)
  await host.saveToPath(a.documentId)
  expect(await fs.readFile(path.join(renamed, 'a.md'), 'utf8')).toContain('A dirty')
  await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
  const restart = new DocumentHostService(path.join(recovery, 'reopen-check'))
  const reopened = await restart.open(path.join(renamed, 'a.md'))
  expect(reopened.model.resources.assets['assets/image.png']).toEqual(new Uint8Array([1, 2, 3]))
  const current = await host.internalAPI.read(a.documentId)
  await host.internalAPI.dispatch({ documentId: a.documentId, epoch: current.epoch, operationId: 'undo-after-move', actor: 'human', baseRevision: current.revision, mutation: { type: 'undo' } })
  expect(await host.internalAPI.read(a.documentId)).toMatchObject({ model: { source: '# A\n![image](assets/image.png)\n' }, binding: { path: path.join(renamed, 'a.md') } })
})

it.each(['after.md', 'Before.md'])('S09 an interrupted physical rename to %s repairs a cold recovery binding without replaying content or touching the old path', async name => {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'before.md'), moved = path.join(workspace, name)
  await fs.writeFile(original, 'disk')
  const host = new DocumentHostService(recovery, { fileOperations: { async rename(_from, _to, perform) {
    await perform()
    throw new Error('Injected process-loss boundary after rename, before binding ACK')
  } } })
  const snapshot = await host.open(original)
  await edit(host, snapshot, 'recoverable draft')
  const root = await host.files.registerRoot(workspace)
  const listed = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = listed.entries[0]
  if (source.status !== 'accessible') throw new Error('fixture')
  expect(await host.files.rename({ operationId: 'rename-interrupted', workspaceId: root.workspaceId, sourceEntryId: source.entryId, name })).toMatchObject({ status: 'failed' })
  const restarted = new DocumentHostService(recovery)
  const recoverable = await restarted.operate({ type: 'recoverable' }) as DocumentSnapshot[]
  expect(recoverable).toMatchObject([{ documentId: snapshot.documentId, revision: 1, undoDepth: 1, binding: { path: moved } }])
  await restarted.operate({ type: 'restore', documentId: snapshot.documentId })
  await restarted.saveToPath(snapshot.documentId)
  expect(await fs.readFile(moved, 'utf8')).toBe('recoverable draft')
  expect(await fs.readdir(workspace)).toEqual([name])
})

it.runIf(process.platform === 'win32')('keeps K.md and K.md drafts independent across restart while k.md opens K.md', async () => {
  const { workspace, recovery } = await fixture()
  const latin = path.join(workspace, 'K.md'), kelvin = path.join(workspace, 'K.md')
  await fs.writeFile(latin, 'first')
  await fs.writeFile(kelvin, 'second', { flag: 'wx' })
  const host = new DocumentHostService(recovery)
  const a = await host.open(latin)
  await edit(host, a, 'first draft')
  expect((await host.open(path.join(workspace, 'k.md'))).documentId).toBe(a.documentId)
  const b = await host.open(kelvin)
  expect(b.documentId).not.toBe(a.documentId)
  expect(b.model.source).toBe('second')
  await edit(host, b, 'second draft')

  const cold = new DocumentHostService(recovery)
  expect(await cold.internalAPI.recoverable()).toHaveLength(2)
  await cold.internalAPI.restore(a.documentId)
  await cold.internalAPI.restore(b.documentId)
  await cold.saveToPath(a.documentId)
  await cold.saveToPath(b.documentId)
  expect(await fs.readFile(latin, 'utf8')).toBe('first draft')
  expect(await fs.readFile(kelvin, 'utf8')).toBe('second draft')
})

async function openLessonDraft() {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'Lesson.md'), alias = path.join(workspace, 'lesson.md')
  await fs.writeFile(original, 'disk')
  const host = new DocumentHostService(recovery), draft = await host.open(original)
  await edit(host, draft, 'original draft')
  return { host, draft, original, alias, workspace, recovery }
}

it.runIf(process.platform === 'win32')('renames the open draft from its actual spelling after an external case change', async () => {
  const { host, draft, original, alias, workspace } = await openLessonDraft()
  await fs.rename(original, alias)
  const renamed = await host.renameDocument({ type: 'rename', documentId: draft.documentId, epoch: draft.epoch, name: 'final.md' })
  expect(renamed).toMatchObject({ dirty: true, binding: { path: path.join(workspace, 'final.md') }, model: { source: 'original draft' } })
  expect(await fs.readdir(workspace)).toEqual(['final.md'])
})

it.runIf(process.platform === 'win32')('restores the old spelling only after closing the externally recased file', async () => {
  const { draft, original, alias, recovery } = await openLessonDraft()
  await fs.rename(original, alias)
  const cold = new DocumentHostService(recovery), fresh = await cold.open(alias)
  await expect(cold.internalAPI.restore(draft.documentId)).rejects.toThrow(/打开|占用/)
  expect(cold.registry.size).toBe(1)
  await cold.operate({ type: 'close', documentId: fresh.documentId })
  expect(await cold.internalAPI.restore(draft.documentId)).toMatchObject({ dirty: true, model: { source: 'original draft' } })
  expect(await fs.readFile(alias, 'utf8')).toBe('disk')
})

it.runIf(process.platform === 'win32').each(['Save As', 'rename'])('reserves an externally deleted draft name against another document’s %s to its case alias', async operation => {
  const { host, draft, original, alias, workspace } = await openLessonDraft()
  const source = path.join(workspace, 'source.md')
  await fs.writeFile(source, 'disk')
  const other = await host.open(source)
  await edit(host, other, 'other draft')
  await fs.unlink(original)
  const publish = operation === 'Save As' ? host.saveToPath(other.documentId, alias, true)
    : host.renameDocument({ type: 'rename', documentId: other.documentId, epoch: other.epoch, name: path.basename(alias) })
  await expect(publish).rejects.toThrow(/打开|占用/)
  await expect(fs.stat(alias)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(source, 'utf8')).toBe('disk')
  expect(await host.internalAPI.read(draft.documentId)).toMatchObject({ binding: { path: original }, dirty: true, model: { source: 'original draft' } })
  expect(await host.internalAPI.read(other.documentId)).toMatchObject({ binding: { path: source }, dirty: true, model: { source: 'other draft' } })
})

it.runIf(process.platform === 'win32')('saves a separate copy at the vacated K.md name after renaming to K.md', async () => {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'K.md'), moved = path.join(workspace, 'K.md')
  await fs.writeFile(original, 'keep original')
  const host = new DocumentHostService(recovery)
  const { documentId, epoch } = await host.open(original)
  const renamed = await host.renameDocument({ type: 'rename', documentId, epoch, name: 'K.md' })
  await edit(host, renamed, 'copy only')
  const saved = await host.saveToPath(documentId, original, true)
  expect(saved).toMatchObject({ dirty: false, binding: { path: original } })
  expect(await fs.readFile(moved, 'utf8')).toBe('keep original')
  expect(await fs.readFile(original, 'utf8')).toBe('copy only')
})

it.runIf(process.platform === 'win32')('copies only the selected K.md current content when K.md has an open draft', async () => {
  const { workspace, recovery } = await fixture()
  const latin = path.join(workspace, 'K.md'), kelvin = path.join(workspace, 'K.md'), out = path.join(workspace, 'out')
  await fs.writeFile(latin, 'first')
  await fs.writeFile(kelvin, 'second', { flag: 'wx' })
  await fs.mkdir(out)
  const host = new DocumentHostService(recovery)
  await edit(host, await host.open(kelvin), 'second draft')
  const { workspaceId, rootEntryId } = await host.files.registerRoot(workspace)
  const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
  const source = entries.find(entry => entry.name === 'K.md'), target = entries.find(entry => entry.name === 'out')
  if (source?.status !== 'accessible' || target?.status !== 'accessible') throw new Error('fixture')
  const copy = (name: string) => host.files.copy({ workspaceId, operationId: name, name,
    sourceEntryIds: [source.entryId], targetDirectoryId: target.entryId, sourceVersion: 'current' })
  expect((await copy('K.md')).status).toBe('success')
  expect(await fs.readFile(path.join(out, 'K.md'), 'utf8')).toBe('first')
  await edit(host, await host.open(latin), 'first draft')
  expect((await copy('edited.md')).status).toBe('success')
  expect(await fs.readFile(path.join(out, 'edited.md'), 'utf8')).toBe('first draft')
  expect(await fs.readFile(latin, 'utf8')).toBe('first')
  expect(await fs.readFile(kelvin, 'utf8')).toBe('second')
})

it('S09 successful trash detaches an open draft into an untitled session while failed trash leaves the source and binding', async () => {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'draft.md'), trash = path.join(workspace, 'fixture-trash.md')
  await fs.writeFile(original, 'disk')
  let unavailable = true
  const host = new DocumentHostService(recovery, { async trashItem(filename) { if (unavailable) throw new Error('recycle bin unavailable'); await fs.rename(filename, trash) } })
  const snapshot = await host.open(original)
  await edit(host, snapshot, 'current draft')
  const root = await host.files.registerRoot(workspace)
  const listed = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = listed.entries[0]
  if (source.status !== 'accessible') throw new Error('fixture')
  expect(await host.files.trash({ operationId: 'trash-fails', workspaceId: root.workspaceId, entryIds: [source.entryId] })).toMatchObject({ status: 'failed' })
  expect(await fs.readFile(original, 'utf8')).toBe('disk')
  expect(await host.internalAPI.read(snapshot.documentId)).toMatchObject({ binding: { path: original } })
  unavailable = false
  expect(await host.files.trash({ operationId: 'trash-succeeds', workspaceId: root.workspaceId, entryIds: [source.entryId] })).toMatchObject({ status: 'success' })
  expect(await host.internalAPI.read(snapshot.documentId)).toMatchObject({ documentId: snapshot.documentId, dirty: true, undoDepth: 1, model: { source: 'current draft' }, binding: { kind: 'untitled', suggestedName: 'draft.md' } })
  await expect(host.saveToPath(snapshot.documentId)).rejects.toThrow('选择保存路径')
  expect(await fs.readFile(trash, 'utf8')).toBe('disk')
})

it('binding journal failure rolls the directory and every live binding back before a later Save As can start', async () => {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'source'), target = path.join(workspace, 'target')
  await fs.mkdir(original)
  await fs.writeFile(path.join(original, 'a.md'), 'A')
  await fs.writeFile(path.join(original, 'b.md'), 'B')
  const host = new DocumentHostService(recovery)
  const a = await host.open(path.join(original, 'a.md')), b = await host.open(path.join(original, 'b.md'))
  await edit(host, a, 'A changed')
  const root = await host.files.registerRoot(workspace)
  const listed = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = listed.entries[0]
  if (source.status !== 'accessible') throw new Error('fixture')
  const originalOpen = fs.open.bind(fs)
  let movedWrites = 0
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await originalOpen(...args)
    if (String(args[0]).endsWith('.journal') && args[1] === 'a+') {
      const originalWrite = handle.writeFile.bind(handle)
      handle.writeFile = async (data, options) => {
        const bytes = Buffer.from(data as Uint8Array)
        const payload = deserialize(bytes.subarray(48, -8)) as { journalVersion?: number; value?: Uint8Array; binding?: { kind: string; path?: string } }
        const state = payload.journalVersion === 3 ? deserialize(payload.value!) as { binding: { kind: string; path?: string } }
          : payload as { binding: { kind: string; path?: string } }
        if (state.binding.kind === 'file' && state.binding.path?.startsWith(target + path.sep) && ++movedWrites === 2) throw new Error('injected second binding write failure')
        return originalWrite(data, options)
      }
    }
    return handle
  })
  expect(await host.files.rename({ operationId: 'rollback-bindings', workspaceId: root.workspaceId, sourceEntryId: source.entryId, name: 'target' })).toMatchObject({ status: 'failed' })
  expect(movedWrites).toBe(2)
  expect(await host.internalAPI.read(a.documentId)).toMatchObject({ binding: { path: path.join(original, 'a.md') }, dirty: true, model: { source: 'A changed' } })
  expect(await host.internalAPI.read(b.documentId)).toMatchObject({ binding: { path: path.join(original, 'b.md') } })
  const third = path.join(workspace, 'third.md')
  await host.saveToPath(a.documentId, third)
  await host.fileCoordinator.repairBindings()
  expect(await host.internalAPI.read(a.documentId)).toMatchObject({ binding: { path: third }, dirty: false })
  expect(await fs.readFile(path.join(original, 'a.md'), 'utf8')).toBe('A')
  expect(await fs.readFile(third, 'utf8')).toBe('A changed')
})

it('a first save requested during directory movement cannot bind a file at a path that just moved', async () => {
  const { workspace, recovery } = await fixture()
  const original = path.join(workspace, 'source'), target = path.join(workspace, 'target')
  await fs.mkdir(original)
  let entered!: () => void, release!: () => void
  const atMove = new Promise<void>(resolve => { entered = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const host = new DocumentHostService(recovery, { fileOperations: { async rename(_from, _to, perform) { entered(); await gate; await perform() } } })
  const root = await host.files.registerRoot(workspace)
  const listed = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = listed.entries[0]
  if (source.status !== 'accessible') throw new Error('fixture')
  const draft = await host.internalAPI.create({ kind: 'markdown', source: 'unsaved', resources: { assets: {}, components: {} } }, 'new.md')
  const moving = host.files.rename({ operationId: 'move-empty-directory', workspaceId: root.workspaceId, sourceEntryId: source.entryId, name: 'target' })
  await atMove
  const saving = host.saveToPath(draft.documentId, path.join(original, 'new.md'))
  const rejected = expect(saving).rejects.toMatchObject({ code: 'ENOENT' })
  release()
  expect(await moving).toMatchObject({ status: 'success' })
  await rejected
  expect(await host.internalAPI.read(draft.documentId)).toMatchObject({ dirty: true, binding: { kind: 'untitled' }, model: { source: 'unsaved' } })
  await expect(fs.stat(path.join(target, 'new.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('renames and trashes one file without reopening an unrelated indexed document journal', async () => {
  const { workspace, recovery } = await fixture()
  const otherPath = path.join(workspace, 'large.md'), targetPath = path.join(workspace, 'result.md')
  await fs.writeFile(otherPath, 'other document '.repeat(100000)); await fs.writeFile(targetPath, 'result')
  const host = new DocumentHostService(recovery, { async trashItem(filename) { await fs.rename(filename, path.join(workspace, 'trashed-result.md')) } })
  const other = await host.open(otherPath), target = await host.open(targetPath)
  await host.saveToPath(other.documentId)
  const registered = await host.files.registerRoot(workspace)
  const rows = (await host.files.listChildren({ workspaceId: registered.workspaceId, directoryEntryId: registered.rootEntryId })).entries
  const entry = rows.find(row => row.name === 'result.md')!
  if (entry.status !== 'accessible') throw new Error('fixture')
  const { createHash } = await import('node:crypto')
  const unrelated = path.join(recovery, createHash('sha256').update(other.documentId).digest('hex') + '.journal')
  const unrelatedSnapshot = vi.spyOn(host.registry.get(other.documentId), 'read')
  const originalOpen = fs.open.bind(fs)
  const open = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    if (String(args[0]) === unrelated) throw new Error('unrelated journal payload must not participate')
    return originalOpen(...args)
  })
  expect(await host.files.rename({ operationId: 'rename-result', workspaceId: registered.workspaceId, sourceEntryId: entry.entryId, name: 'renamed.md' })).toMatchObject({ status: 'success' })
  expect(await host.internalAPI.read(target.documentId)).toMatchObject({ binding: { path: path.join(workspace, 'renamed.md') } })
  expect(await host.files.trash({ operationId: 'trash-result', workspaceId: registered.workspaceId, entryIds: [entry.entryId] })).toMatchObject({ status: 'success' })
  expect(await host.internalAPI.read(target.documentId)).toMatchObject({ binding: { kind: 'untitled' } })
  expect(open.mock.calls.some(call => String(call[0]) === unrelated)).toBe(false)
  expect(unrelatedSnapshot).not.toHaveBeenCalled()
  expect(await fs.readFile(otherPath, 'utf8')).toBe('other document '.repeat(100000))
})
