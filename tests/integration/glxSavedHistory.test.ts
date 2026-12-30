// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { JournalBindingIndex } from '../../src/main/workbench/JournalBindingIndex'
import { closeDocumentFlow } from '../../src/main/workbench/documentCloseFlow'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { importGlxMedia } from '../../src/main/workbench/media/glxMedia'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const title = '听见这座城'

async function fixture(untitled = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-history-'))
  const file = path.join(directory, '改编稿.glx'), recovery = path.join(directory, 'recovery')
  let host = new DocumentHostService(recovery)
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const model = createGlxModel({ title })
  if (!untitled) await fs.writeFile(file, await createGlxBytes(model))
  const { documentId, epoch } = untitled ? await host.createGlx(model) : await host.open(file)
  const session = host.registry.get(documentId)
  const port = createGlxProjectSession(session, { actor: 'human' })
  const apply = async (action: 'undo' | 'redo' | { title: string }) => {
    if (typeof action === 'string') {
      expect(await session.execute({ documentId, epoch, operationId: randomUUID(), actor: 'human',
        baseRevision: port.revision, mutation: { type: action } })).toMatchObject({ status: 'applied' })
    } else {
      const project = port.snapshot()
      project.manifest.title = action.title
      await port.commit(project, port.revision)
    }
    return session.read()
  }
  const restart = async () => {
    await host.glx(documentId).close(false)
    host = new DocumentHostService(recovery)
    return host
  }
  return { host, documentId, file, recovery, session, apply, restart }
}

async function legacyIndex(directory: string, documentId: string, revision: number, savedRevision: number) {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const filename = path.join(directory, hash(documentId) + '.journal.binding.json')
  const read = async () => JSON.parse(JSON.parse(await fs.readFile(filename, 'utf8')).body)
  // The pre-save and post-save index have the same current revision.
  await expect.poll(() => read().catch(() => undefined), { timeout: 5000 }).toMatchObject({ revision, savedRevision })
  const entry = await read()
  delete entry.dirty
  const body = JSON.stringify(entry)
  await fs.writeFile(filename, JSON.stringify({ version: 2, body, digest: hash(body) }))
}


it('closes an undone GLX without discard and omits it from cold recovery, but keeps a redo dirty', async () => {
  const { host, file, documentId, recovery, apply } = await fixture()
  const prompts: number[] = []
  const close = () => closeDocumentFlow({
    read: () => host.internalAPI.read(documentId), hasTaskReferences: () => false,
    async chooseDirty(snapshot) { prompts.push(snapshot.revision); return 'cancel' },
    async save() { throw new Error('Unexpected save') },
    closeIfIdle: (snapshot, discard) => host.closeIdleDocument(documentId, snapshot, discard, () => false),
  })
  expect(await apply({ title: '读一座城市' })).toMatchObject({ revision: 1, dirty: true })
  const undone = await apply('undo')
  expect(undone).toMatchObject({ revision: 2, dirty: false })
  expect(modelToProjectData(undone.model).manifest.title).toBe(title)
  expect(await host.operate({ type: 'read-head', documentId })).toMatchObject({ dirty: false, redoDepth: 1 })
  await legacyIndex(recovery, documentId, 2, 0)
  const cold = new DocumentHostService(recovery)
  const update = vi.spyOn(JournalBindingIndex.prototype, 'update')
  try {
    expect(await cold.operate({ type: 'recovery-summaries' })).toEqual([])
    expect(await cold.operate({ type: 'recoverable' })).toEqual([])
    expect(update).toHaveBeenCalledOnce()
  } finally { update.mockRestore() }
  expect(await apply('redo')).toMatchObject({ revision: 3, dirty: true })
  expect(await close()).toBe(false)
  expect(prompts).toEqual([3])
  await apply('undo')
  expect(await close()).toBe(true)
  expect(prompts).toEqual([3])
  const reopened = await host.open(file)
  expect(reopened).toMatchObject({ revision: 0, dirty: false })
  expect(modelToProjectData(reopened.model).manifest.title).toBe(title)
}, 30_000)

it('reports actual saved and current revisions after undo in live and retained receipts', async () => {
  const { host, documentId, recovery, file, apply } = await fixture(true)
  const identity = { runId: 'save', operationId: 'save-once', requestDigest: 'document-request' }
  await apply({ title: '初稿' })
  await host.saveWithFact(documentId, file, identity)
  await legacyIndex(recovery, documentId, 1, 1)
  const update = vi.spyOn(JournalBindingIndex.prototype, 'update')
  try {
    expect(await new DocumentHostService(recovery).operate({ type: 'recovery-summaries' })).toEqual([])
    expect(update).not.toHaveBeenCalled()
  } finally { update.mockRestore() }
  await apply({ title: '继续修改' })
  expect(await host.lookupSave(documentId, identity)).toMatchObject({ savedRevision: 1, currentRevision: 2, dirty: true })
  await apply('undo')
  const expected = { savedRevision: 1, currentRevision: 3, dirty: false, warnings: [] }
  expect(await new DocumentHostService(recovery).lookupSave(documentId, identity)).toMatchObject(expected)
  expect(await host.lookupSave(documentId, identity)).toMatchObject(expected)
  expect(modelToProjectData(await readGlxModel(file)).manifest.title).toBe('初稿')
}, 30_000)

it('recognizes a late save on return to its history point, never by stack depth alone', async () => {
  const { host, documentId, session, apply, file } = await fixture()
  let release!: () => void, started!: () => void
  const writing = new Promise<void>(resolve => { started = resolve })
  const pending = new Promise<void>(resolve => { release = resolve })
  const driver = host.glx(documentId)
  const persist = driver.saveContainer.bind(driver)
  const hold = vi.spyOn(driver, 'saveContainer').mockImplementationOnce(async (...args) => {
    started()
    await pending
    return persist(...args)
  })
  await apply({ title: '已存' })
  const save = session.save()
  try {
    await Promise.race([writing, save.then(() => { throw new Error('GLX save bypassed the driver') })])
    await apply({ title: '保存中继续输入' })
  } finally { release(); hold.mockRestore() }
  expect(await save).toMatchObject({ revision: 2, dirty: true })
  expect(modelToProjectData(await readGlxModel(file)).manifest.title).toBe('已存')
  expect(await apply('undo')).toMatchObject({ revision: 3, dirty: false })
  expect(session.readRevision(3)).toMatchObject({ dirty: false })
  expect(await apply('undo')).toMatchObject({ revision: 4, dirty: true })
  expect(await apply('redo')).toMatchObject({ revision: 5, dirty: false })
  await apply('undo')
  expect(await apply({ title: '另一个分支' })).toMatchObject({ revision: 7, dirty: true })
  await expect(session.close()).rejects.toThrow('未保存')
  await apply('undo')
  expect(await session.save()).toMatchObject({ revision: 8, dirty: false, redoDepth: 1 })
  expect(await apply('redo')).toMatchObject({ revision: 9, dirty: true })
  expect(await apply('undo')).toMatchObject({ revision: 10, dirty: false })
  await host.operate({ type: 'close', documentId })
  expect(host.registry.has(documentId)).toBe(false)
}, 30_000)

it('另存发布期间新增的媒体保留在当前稿，退出恢复后仍能另存含原件的副本', async () => {
  const { host, documentId, session, apply, file, restart } = await fixture()
  const original = path.resolve('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const target = path.join(path.dirname(file), '另存.glx')
  const driver = host.glx(documentId)
  let resume!: () => void, published!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  const writing = new Promise<void>(resolve => { published = resolve })
  const persist = driver.saveContainer.bind(driver)
  const hold = vi.spyOn(driver, 'saveContainer').mockImplementationOnce(async (...args) => {
    const saved = await persist(...args)
    published()
    await pending
    return saved
  })
  const latest = await apply({ title: '另存时的名称' })
  const saving = host.saveGlx(documentId, target)
  try {
    await Promise.race([writing, saving.then(() => { throw new Error('GLX save bypassed the driver') })])
    await importGlxMedia(session, original, { epoch: latest.epoch, baseRevision: latest.revision, pageId: 'start' })
  } finally { resume(); hold.mockRestore() }
  expect(await saving).toMatchObject({ revision: 2, dirty: true })
  expect(modelToProjectData(await readGlxModel(target)).canvas.blocks).toHaveLength(0)
  expect(modelToProjectData(await readGlxModel(file)).manifest.title).toBe(title)
  const cold = await restart()
  const restored = await cold.restoreGlx(documentId)
  expect(restored.dirty).toBe(true)
  const copy = path.join(path.dirname(file), '独立.glx')
  await cold.glx(documentId).writeIndependentCopy(copy, restored.model)
  const opened = await cold.open(copy)
  const id = modelToProjectData(opened.model).canvas.blocks[0].path
  const ref = opened.model.resources.glx!.media[id]
  expect(await cold.glx(opened.documentId).container!.readChunk(ref.storageRef, 0)).toEqual(await fs.readFile(original))
}, 30_000)
