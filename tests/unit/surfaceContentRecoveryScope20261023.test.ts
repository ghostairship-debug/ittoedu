// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const first = 'a/lesson.html', second = 'b/lesson.html'
const original = '<p style="color:red">同一行</p>'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-source-scope-'))
  const journal = path.join(root, 'journal'), file = path.join(root, 'lesson.glx')
  let host = new DocumentHostService(journal)
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  await fs.writeFile(file, await createGlxBytes(createGlxModel({ title: '原件',
    files: { [first]: Buffer.from(original), [second]: Buffer.from(original) } })))
  const { documentId, epoch } = await host.open(file)
  const read = () => host.registry.get(documentId).read()
  const files = () => modelToProjectData(read().model).files
  const edit = (path: string, source: string, baseRevision = read().revision, expectedEpoch = read().epoch) =>
    operateGlx(host, {} as Electron.BrowserWindow, { type: 'source', documentId, epoch: expectedEpoch, baseRevision, path, source })
  async function restart() {
    await host.glx(documentId).close(false)
    host = new DocumentHostService(journal)
    return host.restoreGlx(documentId)
  }
  return { get host() { return host }, documentId, epoch, read, files, edit, restart }
}

it('keeps independent same-name originals intact through an intervening edit, cold recovery and undo', async () => {
  const h = await fixture()
  const a = original.replace('同一行', '教师修改'), b = original.replace('red', 'blue')
  await h.edit(first, a, 0)
  await expect(h.edit(second, b, 0)).rejects.toThrow(/工程已更新/)
  expect(h.files()).toMatchObject({ [first]: a, [second]: original })
  await h.edit(second, b)
  const cold = await h.restart()
  expect(cold).toMatchObject({ dirty: true, undoDepth: 2 })
  expect(cold.epoch).not.toBe(h.epoch)
  expect(h.files()).toMatchObject({ [first]: a, [second]: b })
  await expect(h.edit(first, '过期输入', cold.revision, h.epoch)).rejects.toThrow(/重新打开/)
  expect(h.files()).toMatchObject({ [first]: a, [second]: b })
  expect((await h.host.internalAPI.dispatch({ documentId: h.documentId, epoch: cold.epoch, baseRevision: cold.revision,
    operationId: 'undo-b', actor: 'human', mutation: { type: 'undo' } })).status).toBe('applied')
  expect(h.files()).toMatchObject({ [first]: a, [second]: original })
})

it('never lets a late overlapping source write or an ordinary text recovery record replace the current GLX original', async () => {
  const h = await fixture(), current = original.replace('red', 'green')
  await h.edit(first, current)
  await expect(h.edit(first, original.replace('同一行', '过期输入'), 0)).rejects.toThrow(/工程已更新/)
  const { documentId, epoch } = h
  await expect(h.host.writeAuthoringDrafts(documentId, { advanced: [
    { kind: 'source', documentId, epoch, projectId: documentId, key: 'source', payload: '过期输入' },
  ] }, epoch)).rejects.toThrow(/原始输入不属于当前文档/)
  expect(await h.host.readAuthoringDrafts(documentId)).toBeNull()
  await h.restart()
  expect(h.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(h.files()).toMatchObject({ [first]: current, [second]: original })
})
