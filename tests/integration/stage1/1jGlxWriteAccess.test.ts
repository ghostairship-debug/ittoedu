// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../../src/main/workbench/attachments/AttachmentService'
import { importGlxMedia } from '../../../src/main/workbench/glx/GlxInsert'
import { applyProjectEditToSession, createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { wavFixture } from '../../helpers/glxMediaResources'

async function fixture() {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'glx-access-'))
  const host = new DocumentHostService(path.join(folder, 'host'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  })
  const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '首页' }))
  const session = host.registry.get(documentId)
  return { folder, host, documentId, epoch, session }
}

const titleEdit = (operationId: string, title: string) => ({ operationId, expectedRevision: 0,
  operations: [{ op: 'page.update' as const, pageId: 'start', patch: { title } }] })

it('reports the generation lock if the agent advances the draft during a human media import', async () => {
  const { folder, host, documentId, epoch, session } = await fixture()
  const port = createGlxProjectSession(session, { actor: 'human' })
  const previous = port.snapshot()
  const filename = path.join(folder, '解说.wav')
  await writeFile(filename, wavFixture())
  const stage = AttachmentService.importSelectedMedia
  const interleave = vi.spyOn(AttachmentService, 'importSelectedMedia').mockImplementationOnce(async (...args) => {
    const staged = await stage(...args)
    await host.tools.beginRun({ runId: 'busy', actor: 'agent', holdHumanEditing: true,
      documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    await applyProjectEditToSession(session, titleEdit('first', '正在生成'), { runId: 'busy' })
    return staged
  })
  try {
    await expect(importGlxMedia(session, filename, { epoch, pageId: 'start', baseRevision: 0 })).rejects.toThrow('AI 正在生成此作品')
    await expect(port.commit(previous, 0)).rejects.toMatchObject({ status: 'denied', code: 'generation-in-progress' })
    expect(session.read()).toMatchObject({ revision: 1, undoDepth: 1 })
    expect(port.snapshot().canvas.blocks).toHaveLength(0)
  } finally {
    interleave.mockRestore()
    await host.tools.stop('busy')
  }
  await expect(port.commit(previous, 0)).rejects.toMatchObject({ code: 'stale-revision' })
})

it('returns durable project receipts before rejecting stale work from a stopped lease', async () => {
  const { session } = await fixture()
  const access = { runId: 'agent', runLeaseId: 'lease' }
  const apply = (id: string, title: string) => applyProjectEditToSession(session, titleEdit(id, title), access)
  const accepted = await apply('a', '新标题')
  await session.stopRun(access.runLeaseId)
  await expect(apply('a', '新标题')).resolves.toEqual(accepted)
  await expect(apply('a', '不同内容')).rejects.toMatchObject({ code: 'operation-payload-mismatch' })
  await expect(apply('b', '过期任务')).rejects.toMatchObject({ status: 'cancelled', code: 'run-stopped' })
  await expect(applyProjectEditToSession(session, titleEdit('c', '其他任务'))).rejects.toThrow('project-edit-conflict')
  expect(session.read()).toMatchObject({ revision: 1, undoDepth: 1 })
})
