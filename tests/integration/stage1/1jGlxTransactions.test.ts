// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { committedFact } from '../../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'

it('reports the actual queued result for GLX retries, unrelated edits, conflicts and failed recovery writes', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'glx-queue-'))
  const host = new DocumentHostService(path.join(folder, 'host'))
  const cold = new DocumentHostService(path.join(folder, 'cold'))
  const runId = 'review'
  try {
    const { documentId, epoch } = await host.createGlx(createGlxModel({
      title: '首页', entry: 'index.html', files: { 'detail.html': Buffer.from('<h1>2</h1>') },
    }))
    const session = host.registry.get(documentId)
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const execute = (callId: string, name: string, input: Record<string, unknown>) => host.tools.execute(runId, callId, { name, input })
    const edit = (operationId: string, expectedRevision: number, title: string, pageId = 'start') =>
      ({ operationId, expectedRevision, operations: [{ op: 'page.update', pageId, patch: { title } }] })
    const request = { operationId: 'add', expectedRevision: 0, operations: [{ op: 'page.add',
      page: { id: 'p2', path: 'detail.html', title: '第二页', width: 1280, height: 720 } }] }
    const first = await execute('1', 'project.edit', request)
    expect(committedFact('project.edit', first)).toMatchObject({ documentId, revision: 1, status: 'applied' })
    expect(await execute('2', 'project.edit', request)).toEqual(first)
    expect(await execute('3', 'project.edit', edit('add', 1, '错写'))).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
    expect(committedFact('project.edit', await execute('4', 'project.edit', edit('same', 1, '首页'))))
      .toMatchObject({ status: 'unchanged', revision: 1 })
    const edits = await Promise.all([execute('5', 'project.edit', edit('a', 1, '手改')),
      execute('6', 'project.edit', edit('b', 1, '续编', 'p2'))])
    expect(edits.map(result => committedFact('project.edit', result)?.revision).sort()).toEqual([2, 3])
    expect(await execute('7', 'project.edit', edit('c', 1, '丢失的改动', 'p2'))).toMatchObject({ kind: 'error', message: expect.stringContaining('conflict') })
    expect(await execute('8', 'file.read', { source: 'project', section: 'deck' })).toMatchObject({
      kind: 'read', data: { revision: 3, content: { pages: [{ title: '手改' }, { title: '续编' }] } },
    })
    const failure = vi.spyOn(host['journal'], 'appendTransition').mockRejectedValueOnce(new Error('模拟恢复写入失败'))
    try {
      const result = await execute('9', 'project.edit', edit('fail', 3, '未持久化'))
      expect(result).toMatchObject({ kind: 'error', message: expect.stringContaining('模拟恢复写入失败') })
      expect(committedFact('project.edit', result)).toBeNull()
    } finally { failure.mockRestore() }
    expect(session.read()).toMatchObject({ revision: 3, undoDepth: 3 })
    const patch = { source: 'project', path: 'detail.html', oldText: '>2<', newText: '>3<' }
    const noop = { ...patch, newText: patch.oldText }
    const same = await execute('same', 'file.patch', noop)
    expect(committedFact('file.patch', same)).toMatchObject({ status: 'unchanged', revision: 3 })
    const receipt = committedFact('file.patch', await execute('10', 'file.patch', patch))
    expect(receipt).toMatchObject({ documentId, status: 'applied', revision: 4 })
    expect(committedFact('file.patch', await execute('10', 'file.patch', patch))).toMatchObject(receipt!)
    expect(await execute('same', 'file.patch', noop)).toEqual(same)
    expect(await execute('11', 'file.read', { source: 'project', path: 'detail.html' })).toMatchObject({
      kind: 'read', data: { content: '<h1>3</h1>', revision: 4 },
    })
    await host.tools.stop(runId)
    expect(await execute('12', 'project.edit', edit('stopped', 4, '错写'))).toMatchObject({ kind: 'error', code: 'run-stopped' })
    await session.execute({ documentId, epoch, baseRevision: 4, actor: 'human', operationId: 'undo', mutation: { type: 'undo' } })
    const target = path.join(folder, 'current.glx')
    await host.saveGlx(documentId, target)
    const restored = modelToProjectData((await cold.open(target)).model)
    expect(restored.files['detail.html']).toBe('<h1>2</h1>')
    expect(restored.deck.pages.map(p => p.title)).toEqual(['手改', '续编'])
  } finally {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
})

it.each([
  ['detail.html', { op: 'page.remove', pageId: 'detail' }],
  ['note.html', { op: 'page.remove', pageId: 'detail' }],
  ['note.html', { op: 'block.remove', blockId: 'note' }],
] as const)('keeps an edited source visible when %s races a stale %j', async (file, removal) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'glx-removal-'))
  const host = new DocumentHostService(folder)
  const runId = 'delete'
  try {
    const { documentId } = await host.createGlx(createGlxModel({ title: '首页', files: {
      'detail.html': Buffer.from('<h1>旧</h1>'), 'note.html': Buffer.from('<p>旧</p>'),
    } }))
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const project = (operationId: string, expectedRevision: number, ...operations: object[]) =>
      host.tools.execute(runId, operationId, { name: 'project.edit', input: { operationId, expectedRevision, operations } })
    const added = await project('place', 0,
      { op: 'page.add', page: { id: 'detail', title: '介绍', path: 'detail.html', width: 960, height: 540 } },
      { op: 'block.place', block: { id: 'note', pageId: 'detail', path: 'note.html', frame: { x: 0, y: 0, w: 80, h: 40, z: 1 } } })
    expect(committedFact('project.edit', added)).toMatchObject({ revision: 1 })
    const edit = await host.tools.execute(runId, 'write', { name: 'file.patch', input: {
      source: 'project', path: file, oldText: '旧', newText: '刚编辑的内容',
    } })
    expect(committedFact('file.patch', edit)).toMatchObject({ revision: 2 })
    const stale = await project('stale', 1, removal)
    expect(stale).toMatchObject({ kind: 'error', message: expect.stringContaining('conflict') })
    const snapshot = host.registry.get(documentId).read()
    expect(snapshot).toMatchObject({ revision: 2, undoDepth: 2 })
    const data = modelToProjectData(snapshot.model)
    expect(data.files[file]).toContain('刚编辑的内容')
    expect(data.deck.pages).toHaveLength(2)
    expect(data.canvas.blocks).toHaveLength(1)
    const rename = await project('rename', 2, { op: 'page.update', pageId: 'start', patch: { title: '无关修改' } })
    expect(committedFact('project.edit', rename)).toMatchObject({ revision: 3 })
    expect(committedFact('project.edit', await project('confirmed', 2, removal))).toMatchObject({ revision: 4 })
    await host.tools.stop(runId)
  } finally {
    await closeTestDocuments(host)
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
})
