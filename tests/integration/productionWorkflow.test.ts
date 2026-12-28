// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
}
const html = '<!DOCTYPE html><meta charset=utf-8><title>已手改</title><p>WORKER_ONLY 3</p>'
it.each(['create', 'edit', 'repair'])('hands %s to one author, then returns just delivery facts', async action => {
  const { requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action, to: 'index.html', ...action === 'create' ? {} : { sources: ['notes.txt'] } } }
    if (turn === 2) return action === 'create' ? html : JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
    return '完成。'
  }, undefined, true, preview)
  await writeFile(join(workspaceRoot, 'notes.txt'), 'CURRENT_SOURCE')
  await writeFile(join(workspaceRoot, 'private.txt'), 'UNRELATED_ARCHIVE')
  if (action !== 'create') await writeFile(join(workspaceRoot, 'index.html'), html)
  const end = await send('按说明处理 index.html', action === 'create' ? ['notes.txt'] : [])
  expect(requests[0].tools?.map(t => t.name)).toContain('produce')
  expect(end.status, JSON.stringify([end.failure,end.remainingGoal,end.tools.map(t=>t.result?.kind==='error'?t.result:null)])).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const author = JSON.stringify(requests[1].messages)
  expect(author).toContain('CURRENT_SOURCE')
  expect(author).not.toContain('UNRELATED_ARCHIVE')
  const returned = JSON.stringify(requests[2].messages)
  expect(returned).toContain('工作流回执')
  expect(returned).toContain('已保存')
  expect(returned).not.toContain('WORKER_ONLY')
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(action === 'create' ? html : html.replace('3', '4'))
})

it('packages the live CSV and text notice selected by the single-page author without saving or echoing them', async () => {
  const body = '<!doctype html><meta charset="utf-8"><p></p><script type="module">'
    + 'import rows from "./场次.csv?raw";import notice from "./许可.txt?raw";'
    + 'document.querySelector("p").textContent=rows+notice</script>'
  const { host, workspaceRoot, send, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', sources: ['场次.csv', '许可.txt'] } }
    if (turn === 2) return body
    return '已交付。'
  }, undefined, true, preview, true)
  await host.files.registerRoot(workspaceRoot)
  const source = join(workspaceRoot, '许可.txt')
  await writeFile(join(workspaceRoot, '场次.csv'), '日期,剧名\n初六,春台')
  await writeFile(source, '旧公告')
  const { documentId, epoch, revision } = await host.internalAPI.open(source)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '保留手改许可' } } })
  const run = await send('交一份单页，同时公开全部场次和许可。')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).toContain('?raw')
  const saved = await readFile(join(workspaceRoot, 'index.html'), 'utf8')
  expect(saved).toContain('初六,春台')
  expect(saved).toContain('保留手改许可')
  expect(saved).not.toContain('旧公告')
  expect(saved).toContain('type="importmap"')
  expect(JSON.stringify(requests[2].messages)).not.toContain('保留手改许可')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true })
  expect(await readFile(source, 'utf8')).toBe('旧公告')
})

it('merges a disjoint edit made during production and leaves the new human draft unsaved', async () => {
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'index.html' } }
    if (turn !== 2) return '已修改，保留在未存稿。'
    await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
    return JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
  }, undefined, true, preview, true)
  const file = join(f.workspaceRoot, 'index.html'), hand = html.replace('已手改', '又改过')
  await writeFile(file, html)
  const { documentId, epoch, revision } = await f.host.open(file)
  const end = await f.send('把 3 改为 4。')
  expect(await f.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: hand.replace('3', '4') } })
  expect(await readFile(file, 'utf8')).toBe(html)
  expect(end.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(JSON.stringify(f.requests[2].messages)).toContain('合入了新的手改')
})

it('keeps a requested handoff lookup separate from the earlier folder search', async () => {
  const f = await creationWorkspace(n => n === 1 ? { name: 'read', input: { from: '.' } }
    : n === 2 ? { name: 'produce', input: { action: 'create', to: 'index.html', sources: ['notes.txt'] } }
    : n === 3 ? html : n === 4 ? { name: 'read', input: { from: 'index.html', find: ['WORKER_ONLY'] } } : '说明在页面正文。',
    undefined, true, preview)
  await writeFile(join(f.workspaceRoot, 'notes.txt'), 'CURRENT_SOURCE')
  await writeFile(join(f.workspaceRoot, 'old.notes.txt'), 'UNRELATED_ARCHIVE')
  const end = await f.send('用目录内本届说明做网页，告诉我在哪改文字。')
  expect(end.status).toBe('completed')
  expect(JSON.stringify(f.requests[1].messages)).toContain('old.notes.txt')
  expect(JSON.stringify(f.requests[2].messages)).not.toContain('old.notes.txt')
  const last = JSON.stringify(f.requests[4].messages)
  expect(last).not.toContain('old.notes.txt')
  expect(last).toContain('工作流回执')
  expect(last).toContain('WORKER_ONLY')
})

it('passes a fixed inline attachment and a prior choice once, without the discussion', async () => {
  const f = await creationWorkspace(n => n === 1 ? { name: 'produce', input: {
    action: 'create', to: 'index.html', issue: '用已选北极星，消息八字',
  } } : n === 2 ? html : '完成。', undefined, true, preview)
  const attachment = await f.materials.receiveBytes({ name: '细则.txt', source: { kind: 'file' }, bytes: Buffer.from('当晚开放四场') })
  const end = await f.send('用刚才定的方案做一个网页。', [], [], [
    { attachmentId: attachment.id, representationId: 'original-text', delivery: 'inline', role: 'reference' },
  ], [{ message: { role: 'user', content: '讨论过日出和北极星，选北极星八字。' }, provenance: { kind: 'history', id: 'turn' } }])
  expect(end.status).toBe('completed')
  expect(f.requests).toHaveLength(3)
  const worker = JSON.stringify(f.requests[1].messages)
  expect(worker.split('当晚开放四场')).toHaveLength(2)
  expect(worker).toContain('已选北极星')
  expect(worker).not.toContain('日出')
})

it.each(['create', 'edit'])('keeps the optional %s explanation in the receipt, outside the work', async action => {
  const f = await creationWorkspace(n => n === 1 ? { name: 'produce', input: { action, to: 'index.html' } }
    : n === 2 ? '<delivery-note>在 CATALOG 修改标题。</delivery-note>\r\n' + (action === 'create' ? html
      : JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])) : '在 CATALOG 修改标题。', undefined, true, preview)
  const file = join(f.workspaceRoot, 'index.html')
  if (action === 'edit') await writeFile(file, html)
  const run = await f.send('完成网页，告诉我改哪里。')
  expect(run.status).toBe('completed')
  expect(await readFile(file, 'utf8')).toBe(action === 'create' ? html : html.replace('3','4'))
  expect(f.requests).toHaveLength(3)
  const receipt = JSON.stringify(f.requests[2].messages)
  expect(receipt).toContain('在 CATALOG 修改标题。')
  expect(receipt).not.toContain('WORKER_ONLY')
  expect(receipt).toContain('加载状态 complete')
})
