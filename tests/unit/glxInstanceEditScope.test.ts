// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { ordinaryPage } from '../../src/main/workbench/execution/ordinaryReply'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block } from '../helpers/glxProjectGateway'

const instance = (instanceId: string) => ({ kind: 'course-instance' as const, instanceId, surfaceId: 'start' })
const denied = { kind: 'error', code: 'not-authorized' }

async function open(writable: ToolTarget[] = [instance('first')], readOnly = false) {
  const h = await glxOfficeSession({ 'index.html': '<p>页面</p>', 'a.html': '<p>原稿</p>', 'b.html': '<p>原稿</p>',
    'extra.js': '/* 原稿 */' })
  const data = h.snapshot()
  data.canvas.blocks.push(block('first', 'a.html'), block('second', 'b.html'))
  await h.session.commit(data, h.session.revision)
  const runId = randomUUID(), { tools } = h.host
  await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable }],
    fileAccess: { permission: readOnly ? 'read-only' : 'workspace', workspaceRoot: h.root } })
  onTestFinished(async () => { await tools.stop(runId) })
  const call = (name: string, input: object) => tools.execute(runId, randomUUID(), { name, input })
  const patch = (path: string, project?: string) => call('file.patch', {
    source: 'project', project, path, oldText: '原稿', newText: '修改',
  })
  const edit = (...operations: ProjectEditInput['operations']) => call('project.edit', {
    operationId: randomUUID(), expectedRevision: h.session.revision, operations,
  })
  return { ...h, runId, tools, call, patch, edit }
}

it('locks the actual original, keeps dependencies readable and does not turn the grant into document access', async () => {
  const h = await open()
  expect(await h.call('file.read', { source: 'project', path: 'extra.js' })).toMatchObject({ kind: 'read', data: { content: '/* 原稿 */' } })
  const project = await h.tools.issueTarget(h.runId, h.documentId, instance('first'))
  expect(await h.patch('a.html', project)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  for (const path of ['b.html', 'extra.js', 'index.html']) expect(await h.patch(path)).toMatchObject(denied)
  expect(await h.call('file.write', { source: 'project', path: 'new.html', mode: 'create', content: '新文件' })).toMatchObject(denied)
  expect(h.snapshot().files).toMatchObject({ 'a.html': '<p>修改</p>', 'b.html': '<p>原稿</p>' })
})

it('rejects newly shared, embedded, global and locked content, while placement-only changes stay local', async () => {
  const h = await open()
  const data = h.snapshot()
  data.canvas.blocks.push(block('copy', 'a.html'))
  await h.session.commit(data, h.session.revision)
  expect(await h.patch('a.html')).toMatchObject({ ...denied, message: expect.stringContaining('使用处') })
  expect(await h.edit({ op: 'block.move', blockId: 'first', x: 80, y: 120 },
    { op: 'block.update', blockId: 'first', patch: { opacity: 0.5 } })).toMatchObject({ kind: 'read' })
  expect(h.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([80, 40, 40])
  const live = h.snapshot()
  live.canvas.blocks.pop()
  live.files['index.html'] = '<iframe src="a.html"></iframe>'
  await h.session.commit(live, h.session.revision)
  expect(await h.patch('a.html')).toMatchObject({ ...denied, message: expect.stringContaining('使用处') })
  live.files['index.html'] = '<p>页面</p>'
  live.canvas.blocks[0].global = { layer: 'front', mode: 'all' }
  await h.session.commit(live, h.session.revision)
  expect(await h.patch('a.html')).toMatchObject({ ...denied, message: expect.stringContaining('全局') })
  delete live.canvas.blocks[0].global
  live.canvas.blocks[0].locked = true
  await h.session.commit(live, h.session.revision)
  expect(await h.patch('a.html')).toMatchObject({ ...denied, message: expect.stringContaining('锁定') })
  expect(await h.edit({ op: 'block.resize', blockId: 'first', w: 20, h: 10 })).toMatchObject(denied)
})

it('checks every operation before committing a group and keeps membership and lock changes out of scope', async () => {
  const h = await open()
  const move = { op: 'block.move' as const, blockId: 'first', x: 70, y: 130 }
  const before = h.session.revision
  expect(await h.edit(move, { ...move, blockId: 'second' })).toMatchObject(denied)
  expect(await h.edit(move, { op: 'block.update', blockId: 'first', patch: { locked: false } })).toMatchObject(denied)
  expect(await h.edit(move, { op: 'block.remove', blockId: 'first' })).toMatchObject(denied)
  expect(h.session.revision).toBe(before)
  const many = await open([instance('first'), instance('second')])
  expect(await many.edit(move, { ...move, blockId: 'second' })).toMatchObject({ kind: 'read' })
  expect(many.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([70, 70])
})

it('rechecks the effective owner if an in-flight edit meets a new layer lock', async () => {
  const h = await open()
  h.host.setDocumentInputPreparer(async () => {
    h.host.setDocumentInputPreparer()
    const current = h.snapshot()
    current.canvas.blocks[0].locked = true
    await h.session.commit(current, h.session.revision)
  })
  expect(await h.patch('a.html')).toMatchObject({ ...denied, message: expect.stringContaining('锁定') })
  expect(h.snapshot().files['a.html']).toBe('<p>原稿</p>')
})

it('keeps read-only and page-only grants narrow', async () => {
  const readonly = await open([instance('first')], true)
  expect(await readonly.patch('a.html')).toMatchObject(denied)
  expect((await readonly.tools.describeRun(readonly.runId)).map(t => t.name)).not.toContain('project.edit')
  const page = await open([{ kind: 'course-surface', surfaceId: 'start' }])
  expect(await page.patch('a.html')).toMatchObject(denied)
  expect(await page.call('file.patch', { source: 'project', path: 'index.html', oldText: '页面', newText: '本页' }))
    .toMatchObject({ kind: 'read' })
})

it('intersects whole-document access with an explicit writable block or page handle', async () => {
  const h = await open([{ kind: 'document' }])
  const first = await h.tools.issueTarget(h.runId, h.documentId, instance('first'))
  const surface = await h.tools.issueTarget(h.runId, h.documentId, { kind: 'course-surface', surfaceId: 'start' })
  const move = (blockId: string) => h.call('project.edit', { project: first, operationId: randomUUID(),
    expectedRevision: h.session.revision, operations: [{ op: 'block.move', blockId, x: 88, y: 24 }] })
  expect(await move('first')).toMatchObject({ kind: 'read' })
  expect(await move('second')).toMatchObject(denied)
  expect(await h.patch('b.html', first)).toMatchObject(denied)
  expect(await h.patch('a.html', surface)).toMatchObject(denied)
  const current = h.snapshot()
  current.canvas.blocks.push({ ...block('shared-page', 'index.html'), locked: true })
  await h.session.commit(current, h.session.revision)
  expect(await h.call('file.patch', { source: 'project', project: surface, path: 'INDEX.HTML', oldText: '页面', newText: '本页' }))
    .toMatchObject({ ...denied, message: expect.stringContaining('使用处') })
  expect(h.snapshot().files['index.html']).toBe('<p>页面</p>')
  expect(h.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([88, 40, 40])
})

it('does not treat a state handle as a whole page or a page grant as an explicit block lock', async () => {
  const h = await open([{ kind: 'document' }])
  const data = h.snapshot()
  data.canvas.states.push({ pageId: 'start', id: 'detail', name: '详情' })
  await h.session.commit(data, h.session.revision)
  const state = await h.tools.issueTarget(h.runId, h.documentId, { kind: 'course-surface', surfaceId: 'start', stateId: 'detail' })
  expect(await h.call('file.patch', { source: 'project', project: state, path: 'index.html', oldText: '页面', newText: '本页' }))
    .toMatchObject(denied)
  const page = await open([{ kind: 'course-surface', surfaceId: 'start' }])
  const nested = await page.tools.issueTarget(page.runId, page.documentId, instance('first'))
  expect(await page.patch('a.html', nested)).toMatchObject(denied)
})

it('keeps the current selected original in the ordinary request when a card limits writes', async () => {
  const h = await open()
  const selected = instance('first')
  const input = await ordinaryPage({
    conversationId: 'card', taskId: 'edit', instruction: '改第一处', permission: 'workspace',
    documents: [{ documentId: h.documentId, writable: [selected], selection: [selected] }],
    selectionSource: { role: 'conversation', reason: 'test' },
    inputContext: { id: 'card', capturedAt: 0, instruction: '改第一处', context: [], attachments: [] },
    selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
      baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
      billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } },
  }, h.owner.read(), h.runId, { registry: h.host.registry })
  expect(input?.files.map(item => item.path)).toEqual(['index.html', 'a.html'])
})
