// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { JournalBindingIndex } from '../../src/main/workbench/JournalBindingIndex'
import { closeDocumentFlow } from '../../src/main/workbench/documentCloseFlow'
import type { DocumentOperation, DocumentSnapshot } from '../../src/shared/workbench/document'

function fixture() {
  const project = createBlankCourseProjectV10('听见这座城')
  project.revision = 9
  return { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
}

function operation(snapshot: DocumentSnapshot, action: 'undo' | 'redo' | { title: string }): DocumentOperation {
  if (snapshot.model.kind !== 'course-v10') throw new Error('expected GLX')
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    actor: 'human', operationId: crypto.randomUUID(), mutation: typeof action === 'string'
      ? { type: action } : { type: 'command', command: captureComponentOperation(snapshot.model.project,
        [{ type: 'project.title.set', title: action.title }]) } }
}

async function legacyIndex(directory: string, documentId: string, revision: number) {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const filename = path.join(directory, hash(documentId) + '.journal.binding.json')
  const read = async () => JSON.parse(JSON.parse(await fs.readFile(filename, 'utf8')).body)
  await expect.poll(() => read().then(entry => entry.revision).catch(() => undefined), { timeout: 5000 }).toBe(revision)
  const entry = await read()
  delete entry.dirty
  const body = JSON.stringify(entry)
  await fs.writeFile(filename, JSON.stringify({ version: 2, body, digest: hash(body) }))
}

it('closes an undone GLX without discard and omits it from cold recovery, but keeps a redo dirty', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-history-'))
  try {
    const file = path.join(directory, '改编稿.glx'), recovery = path.join(directory, 'recovery')
    await fs.writeFile(file, await new CourseV10Driver().serialize(fixture()))
    const host = new DocumentHostService(recovery)
    const initial = await host.open(file)
    const documentId = initial.documentId
    const prompts: number[] = []
    const close = () => closeDocumentFlow({
      read: () => host.internalAPI.read(documentId), hasTaskReferences: () => false,
      async chooseDirty(snapshot) { prompts.push(snapshot.revision); return 'cancel' },
      async save() { throw new Error('Unexpected save') },
      closeIfIdle: (snapshot, discard) => host.closeIdleDocument(documentId, snapshot, discard, () => false),
    })
    const apply = async (action: Parameters<typeof operation>[1]) => {
      const result = await host.internalAPI.dispatch(operation(await host.internalAPI.read(documentId), action))
      expect(result.status).toBe('applied')
      return host.internalAPI.read(documentId)
    }
    expect(await apply({ title: '读一座城市' })).toMatchObject({ revision: 10, dirty: true })
    expect(await apply('undo')).toMatchObject({ revision: 11, dirty: false, model: { project: { title: '听见这座城', revision: 11 } } })
    expect(await host.operate({ type: 'read-head', documentId })).toMatchObject({ dirty: false, redoDepth: 1 })
    await legacyIndex(recovery, documentId, 11)
    const cold = new DocumentHostService(recovery)
    const update = vi.spyOn(JournalBindingIndex.prototype, 'update')
    try {
      expect(await cold.operate({ type: 'recovery-summaries' })).toEqual([])
      expect(await cold.operate({ type: 'recoverable' })).toEqual([])
      expect(update).toHaveBeenCalledOnce()
    } finally { update.mockRestore() }
    expect(await apply('redo')).toMatchObject({ revision: 12, dirty: true })
    expect(await close()).toBe(false)
    expect(prompts).toEqual([12])
    await apply('undo')
    expect(await close()).toBe(true)
    expect(prompts).toEqual([12])
    const reopened = await host.open(file)
    expect(reopened).toMatchObject({ revision: 9, dirty: false, model: { project: { title: '听见这座城' } } })
    await host.operate({ type: 'close', documentId: reopened.documentId })
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 30000)

it('reports the actual saved and current revisions after an undo in live and retained receipts', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-save-receipt-'))
  try {
    const recovery = path.join(directory, 'recovery'), host = new DocumentHostService(recovery)
    const { documentId } = await host.internalAPI.create(fixture(), '书店.glx')
    const session = host.registry.get(documentId)
    const identity = { runId: 'save', operationId: 'save-once', requestDigest: 'document-request' }
    await session.execute(operation(session.read(), { title: '初稿' }))
    await host.saveWithFact(documentId, path.join(directory, '书店.glx'), identity)
    await legacyIndex(recovery, documentId, 10)
    const update = vi.spyOn(JournalBindingIndex.prototype, 'update')
    try {
      expect(await new DocumentHostService(recovery).operate({ type: 'recovery-summaries' })).toEqual([])
      expect(update).not.toHaveBeenCalled()
    } finally { update.mockRestore() }
    await session.execute(operation(session.read(), { title: '继续修改' }))
    expect(await host.lookupSave(documentId, identity)).toMatchObject({ savedRevision: 10, currentRevision: 11, dirty: true })
    await session.execute(operation(session.read(), 'undo'))
    const expected = { savedRevision: 10, currentRevision: 12, dirty: false, warnings: [] }
    expect(await new DocumentHostService(recovery).lookupSave(documentId, identity)).toMatchObject(expected)
    expect(await host.lookupSave(documentId, identity)).toMatchObject(expected)
    await host.operate({ type: 'close', documentId })
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 30000)

it('recognizes a late save on return to its history point, never by stack depth alone', async () => {
  let release!: () => void, started!: () => void
  const writing = new Promise<void>(resolve => { started = resolve })
  const pending = new Promise<void>(resolve => { release = resolve })
  const binding = { kind: 'file' as const, path: '工作稿.glx', version: null, bindingVersion: 1 }
  const session = await DocumentSession.create({ documentId: 'work', epoch: 'first', model: fixture(), binding, saved: true },
    new CourseV10Driver(), { async append() {}, async save() { started(); await pending; return binding } })
  const apply = async (action: Parameters<typeof operation>[1]) => {
    expect(await session.execute(operation(session.read(), action))).toMatchObject({ status: 'applied' })
    return session.readIdentity()
  }
  await apply({ title: '已存' })
  const save = session.save()
  await writing
  await apply({ title: '保存中继续输入' })
  release()
  expect(await save).toMatchObject({ revision: 11, dirty: true })
  expect(await apply('undo')).toMatchObject({ revision: 12, dirty: false })
  expect(session.readRevision(12)).toMatchObject({ dirty: false })
  expect(await apply('undo')).toMatchObject({ revision: 13, dirty: true })
  expect(await apply('redo')).toMatchObject({ revision: 14, dirty: false })
  await apply('undo')
  expect(await apply({ title: '另一个分支' })).toMatchObject({ revision: 16, dirty: true })
  await expect(session.close()).rejects.toThrow('未保存')
  await apply('undo')
  expect(await session.save()).toMatchObject({ revision: 17, dirty: false, redoDepth: 1 })
  expect(await apply('redo')).toMatchObject({ revision: 18, dirty: true })
  expect(await apply('undo')).toMatchObject({ revision: 19, dirty: false })
  expect(await session.close()).toBe(true)
})
