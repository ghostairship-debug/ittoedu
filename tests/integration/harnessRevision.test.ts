// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const preview: NonNullable<Parameters<typeof creationWorkspace>[3]> = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [], elements: [],
  }),
  readResource: async () => { throw Error('Unexpected screenshot') },
}

it('merges an independent live title change without implicitly saving it with a short write', async () => {
  const path = 'index.html'
  const original = '<!doctype html><meta charset="utf-8"><title>原题</title><p>早场</p>'
  const hand = original.replace('原题', '新题')
  const { host, send, workspaceRoot, requests } = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'read', input: { from: path } }
    if (turn !== 2) return '收到。'
    await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
    return { name: 'write', input: { to: path, body: [{ old: '早场', text: '晚场' }] } }
  }, undefined, true, undefined, true)
  const file = join(workspaceRoot, path)
  await writeFile(file, original)
  const { documentId, epoch, revision } = await host.open(file)
  const end = await send('把 index.html 的早场改成晚场并保存，告知保存结果。')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: hand.replace('早场', '晚场') } })
  expect(await readFile(file, 'utf8')).toBe(original)
  expect(end.tools.some(t => t.call.name === 'file.save')).toBe(false)
  const patch = end.tools.find(t => t.call.name === 'file.patch')!
  const message = requests[2].messages.find(m => m.role === 'tool' && m.tool_call_id === patch.providerCallId)
  expect(JSON.parse(String(message?.content))).toMatchObject({ data: { rebased: true, saved: false, dirty: true } })
})

it.each(['adjacent', 'overlap', 'human'])('tracks an observed quote across committed disk edits (%s)', async mode => {
  const to = 'trip.html', heading = '<h1>旧</h1>', title = '<h1>本月出游</h1>'
  const block = '<ol>第一站</ol>', text = '<ol>双月比较</ol>', final = '<footer>望亭</footer>'
  const previous = heading + block + final
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'read', input: { from: to } }
    if (turn === 2) return { name: 'write', input: { to, body: [
      { old: heading, text: title }, { old: final, text: '署名' },
      ...(mode === 'overlap' ? [{ old: '第一站', text: '第三站' }] : []),
    ] } }
    if (turn === 3) {
      if (mode === 'human') await writeFile(file, title + block + '手改署名')
      return { name: 'write', input: { to, body: [{ old: { start: '<ol>', end: '</ol>' }, text }] } }
    }
    return '已结束。'
  }, undefined, true, preview)
  const file = join(f.workspaceRoot, to)
  await writeFile(file, previous)
  const end = await f.send('先改标题和署名，再把列表换成双月比较。')
  expect(JSON.stringify(f.requests.map(r => r.messages))).not.toContain('sourceSplices')
  const expected = mode === 'adjacent' ? text + '署名' : mode === 'human' ? block + '手改署名' : '<ol>第三站</ol>署名'
  expect(await readFile(file, 'utf8'), JSON.stringify(end.tools.map(t => t.result?.kind))).toBe(title + expected)
})

it('reuses the rejected group and its export once, without retyping changes or technical parameters', async () => {
  const file = 'page.html'
  const before = '<h1>春季</h1><p>第一场</p><button>提交</button>'
  const { workspaceRoot, send } = await creationWorkspace(async (turn, request) => {
    if (turn === 1) return { name: 'read', input: { from: file } }
    if (turn === 2) return { name: 'write', input: { to: file, offline: 'show.html', body: [
      { old: '春天', text: '夏季' }, { old: '第一场', text: '第二场' }, { old: '确认', text: '返回' },
    ] } }
    if (turn === 3) {
      const receipt = request.messages.findLast(m => m.role === 'tool')
      expect(JSON.parse(String(receipt?.content))).toMatchObject({ data: { failed: [1, 3] }, message: expect.stringContaining('失败顺序') })
      expect(await readFile(join(workspaceRoot, file), 'utf8')).toBe(before)
      return { name: 'write', input: { finish: true, body: [{ old: '春季' }, { old: '提交' }] } }
    }
    return '收到。'
  }, undefined, true, preview, true)
  await writeFile(join(workspaceRoot, file), before)
  const run = await send('修改 page.html，把结果另导出为 show.html。')
  const expected = '<h1>夏季</h1><p>第二场</p><button>返回</button>'
  expect(await readFile(join(workspaceRoot, file), 'utf8'), JSON.stringify(run.remainingGoal)).toBe(expected)
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('第二场')
  expect(run.tools.filter(tool => tool.call.name === 'document.export')).toHaveLength(1)
})
