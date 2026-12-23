// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { block, programSession } from '../helpers/glxProgramSession'

it('lets a locked card inspect a reference and patch only its own original while retaining concurrent unsaved edits', async () => {
  const path = 'life.html', reference = 'example.html'
  const h = await programSession({ 'index.html': '<main></main>',
    [path]: '<h1>标题</h1><p>藤壶</p><p>海星</p>', [reference]: '<p>仅作参考</p>' })
  expect(await h.project([path, reference].map((file, i) => ({ op: 'block.place', block: block('item' + i, file) }))))
    .toMatchObject({ kind: 'read' })
  await h.author(path, '标题', '未存标题')
  const tools = h.host.tools, runId = randomUUID()
  await tools.beginRun({ runId, actor: 'agent', coeditProgram: true, fileAccess: { permission: 'workspace', workspaceRoot: h.root },
    documents: [{ documentId: h.documentId, writable: [{ kind: 'course-instance', surfaceId: 'start', instanceId: 'item0' }] }] })
  const call = (verb: string, file: string, params: object = {}) => tools.execute(runId, randomUUID(), {
    name: 'file.' + verb, input: { source: 'project', path: file, ...params },
  })
  try {
    expect(await call('read', reference)).toMatchObject({ kind: 'read', data: { content: '<p>仅作参考</p>' } })
    expect(await call('patch', reference, { oldText: '仅作参考', newText: '越权' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
    const observed = await call('read', path)
    expect(observed).toMatchObject({ kind: 'read', data: { content: expect.stringContaining('未存标题') } })
    await h.author(path, '未存标题', '继续手改的未存标题')
    const result = await call('patch', path, { oldText: '藤壶', newText: '藤壶靠蔓足滤食' })
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
    expect(h.snapshot().files).toMatchObject({ [path]: '<h1>继续手改的未存标题</h1><p>藤壶靠蔓足滤食</p><p>海星</p>',
      [reference]: '<p>仅作参考</p>' })
    expect(h.owner.read().dirty).toBe(true)
    await call('read', path)
    await h.author(path, '藤壶靠蔓足滤食', '手改藤壶')
    expect(await call('patch', path, { oldText: '藤壶靠蔓足滤食', newText: '冲突覆盖' })).toMatchObject({ kind: 'error' })
    expect(h.snapshot().files[path]).toContain('手改藤壶')
  } finally { await tools.stop(runId) }
})
