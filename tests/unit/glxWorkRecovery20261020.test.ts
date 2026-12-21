// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'

it('preserves current, saved, undo, redo and the original operation receipt through a GLX restart', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-work-recovery-'))
  const journal = path.join(root, 'journal'), filename = path.join(root, 'work.glx')
  let host = new DocumentHostService(journal)
  const independent = new DocumentHostService(path.join(root, 'independent'))
  try {
    const asset = new Uint8Array([7, 8, 9])
    const original = createGlxModel({ title: '已保存', files: { 'assets/media.bin': asset } })
    await fs.writeFile(filename, await createGlxBytes(original))
    const { documentId, epoch } = await host.open(filename)
    const projectId = modelToProjectData(original).manifest.projectId
    const session = host.registry.get(documentId)
    for (const [operationId, title] of [['first-edit', '未保存修改'], ['later-edit', '随后修改']] as const) {
      const port = createGlxProjectSession(session, { actor: 'human', operationId })
      const draft = port.snapshot()
      draft.manifest.title = title
      await port.commit(draft, port.revision)
    }
    const receipt = session.lookupOperation('first-edit')
    expect(receipt).toMatchObject({ status: 'applied', revision: 1 })
    const history = (type: 'undo' | 'redo', operationId: string) => {
      const active = host.registry.get(documentId), head = active.readIdentity()
      return active.execute({ documentId, epoch: head.epoch, baseRevision: head.revision, operationId, actor: 'human', mutation: { type } })
    }
    expect((await history('undo', 'before-restart')).status).toBe('applied')
    await host.glx(documentId).close(false)
    host = new DocumentHostService(journal)
    const cold = await host.restoreGlx(documentId)
    expect(cold).toMatchObject({ documentId, dirty: true, undoDepth: 1, redoDepth: 1 })
    expect(cold.epoch).not.toBe(epoch)
    const restored = host.registry.get(documentId)
    expect(restored.lookupOperation('first-edit')).toEqual(receipt)
    function check(model: typeof cold.model, title: string) {
      expect(modelToProjectData(model).manifest).toMatchObject({ title, projectId })
      expect(model.resources.assets['assets/media.bin']).toEqual(asset)
    }
    check(cold.model, '未保存修改')
    check(restored.readSavedModel()!, '已保存')
    expect((await history('redo', 'cold-redo')).status).toBe('applied')
    check(restored.read().model, '随后修改')
    for (const [operationId, title] of [['cold-undo', '未保存修改'], ['back-to-saved', '已保存']] as const) {
      expect((await history('undo', operationId)).status).toBe('applied')
      check(restored.read().model, title)
    }
    expect(restored.read().dirty).toBe(false)
    check((await independent.open(filename)).model, '已保存')
  } finally {
    await closeTestDocuments(independent)
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
