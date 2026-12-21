// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentProjection } from '../../src/renderer/documents/DocumentProjection'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentOperationResult, DocumentSnapshot } from '../../src/shared/workbench/document'

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'k0-agent-undo-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const api: DocumentHostAPI = { ...host.internalAPI,
    saveWithDialog: id => host.internalAPI.save(id, path.join(directory, 'document.md')),
    close: async (id, discardDirty) => { await host.operate({ type: 'close', documentId: id, discardDirty }) },
    closeWithDialog: async id => { await host.operate({ type: 'close', documentId: id }); return true },
    discardRecovery: async id => { await host.operate({ type: 'discard-recovery', documentId: id }) },
    subscribe: listener => host.subscribeEvents(listener) }
  const initial = await api.create({ kind: 'markdown', source: '原始标题', resources: { assets: {}, components: {} } }, 'document.md')
  const { documentId, epoch } = initial
  expect(await api.dispatch({ documentId, epoch, baseRevision: initial.revision, actor: 'agent', operationId: 'agent-title',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'AI 标题' } } })).toMatchObject({ status: 'applied' })
  const projection = await DocumentProjection.attach(api, documentId)
  return { host, api, documentId, projection, close: async () => {
    projection.dispose()
    for (const doc of await host.internalAPI.list()) await host.registry.close(doc.documentId, { discardDirty: true })
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  } }
}

it('flushes queued user input before deciding whether the latest AI change can be undone', async () => {
  const { projection, api, documentId, close } = await fixture()
  try {
    const edit = projection.edit({ type: 'markdown.replace', source: '必须保全的输入' })
    await expect(projection.undoLatestAgent('agent-title')).rejects.toThrow('最近一次操作不是 AI 修改')
    expect(await edit).toMatchObject({ status: 'applied' })
    expect(await api.read(documentId)).toMatchObject({ undoHead: { actor: 'human' }, model: { source: '必须保全的输入' } })
    await projection.undo()
    expect((await api.read(documentId)).model).toMatchObject({ source: 'AI 标题' })
    await projection.redo()
    const restored = await api.read(documentId)
    await expect(projection.undoLatestAgent()).rejects.toThrow('最近一次操作不是 AI 修改')
    expect(await api.read(documentId)).toEqual(restored)
  } finally { await close() }
})

it('does not undo the old document after switching tabs while draining input', async () => {
  const { projection, api, documentId, close } = await fixture()
  try {
    const other = await api.create({ kind: 'markdown', source: '文档 B', resources: { assets: {}, components: {} } }, 'other.md')
    const before = await api.read(documentId)
    let active = documentId
    const pending = projection.undoLatestAgent('agent-title', () => {
      if (active !== documentId) throw new Error('已切换文档')
    })
    active = other.documentId
    await expect(pending).rejects.toThrow('已切换文档')
    expect(await api.read(documentId)).toEqual(before)
    expect(await api.read(other.documentId)).toEqual(other)
  } finally { await close() }
})

it('rejects an undo overtaken by a human commit and keeps both entries available for subsequent undo', async () => {
  const { projection, api, documentId, close } = await fixture()
  try {
    const before = await api.read(documentId), dispatch = api.dispatch.bind(api)
    let concurrent: DocumentSnapshot | undefined, receipt: DocumentOperationResult | undefined
    api.dispatch = async operation => {
      if (operation.mutation.type === 'undo' && !concurrent) {
        expect(await dispatch({ documentId, epoch: before.epoch, baseRevision: before.revision, actor: 'human', operationId: 'concurrent-human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: '正式人工改稿' } } })).toMatchObject({ status: 'applied' })
        concurrent = await api.read(documentId)
      }
      const result = await dispatch(operation)
      if (operation.mutation.type === 'undo') receipt = result
      return result
    }
    expect(await projection.undoLatestAgent('agent-title')).toMatchObject({ status: 'conflict', applied: false })
    expect(receipt).toMatchObject({ status: 'conflict', code: 'stale-revision', applied: false })
    expect(await api.read(documentId)).toEqual(concurrent)
    expect(concurrent).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1, model: { source: '正式人工改稿' } })
    await projection.undo()
    expect((await api.read(documentId)).model).toMatchObject({ source: 'AI 标题' })
    expect(await projection.undoLatestAgent('agent-title')).toMatchObject({ status: 'applied' })
    expect((await api.read(documentId)).model).toMatchObject({ source: '原始标题' })
  } finally { await close() }
})
