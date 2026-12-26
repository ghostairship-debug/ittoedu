// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('offers new files in ordinary chat without discovery, preserving the brief and both pinned sources', async () => {
  const files = [{ path: 'test.js', task: '写逻辑' }, { path: 'guide.md', task: '写使用说明' }]
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) =>
    turn === 1 ? { name: 'workflow', input: { files } } : request.tools?.length ? '已收到' :
      JSON.stringify(request.messages).includes('写逻辑') ? 'export const n = 14' : '本周有十四名。')
  await writeFile(join(workspaceRoot, 'notes.txt'), '计划在星期五发布')
  await writeFile(join(workspaceRoot, 'data.csv'), '班级,人数\n丙,14')
  const end = await send('请做一个签到工具并给份说明。', ['notes.txt', 'data.csv'])
  const diagnostic = JSON.stringify({ status: end.status, failure: end.failure, tools: end.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.message]) })
  expect(requests[0].tools?.map(t => t.name)).toContain('file.write')
  expect(requests[0].tools?.[0].name).toBe('workflow')
  expect(end.workflow?.status, diagnostic).toBe('completed')
  expect(end.status, diagnostic).toBe('completed')
  expect(requests, diagnostic).toHaveLength(3)
  expect(end.requests).toHaveLength(1)
  for (const child of requests.slice(1)) {
    expect(child.tools ?? []).toHaveLength(0)
    const prompt = JSON.stringify(child.messages)
    for (const input of ['请做一个签到工具', '计划在星期五发布', '丙,14']) expect(prompt.split(input)).toHaveLength(2)
  }
  expect(await readFile(join(workspaceRoot, 'test.js'), 'utf8')).toContain('n = 14')
  expect(await readFile(join(workspaceRoot, 'guide.md'), 'utf8')).toContain('十四名')
})

it('leaves the author in charge of checking the actual delivery when requested', async () => {
  const { send, requests } = await creationWorkspace(turn => turn === 1
    ? { name: 'workflow', input: { files: [{ path: 'index.html', task: '做交互' }], finish: false } }
    : turn === 2 ? '<!doctype html><p>原文</p>' : '已交件')
  const end = await send('做一个新网页，完成后我还要提问。')
  expect(end.status).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[2].tools?.map(t => t.name)).toContain('file.read')
  expect(requests[2].tools?.map(t => t.name)).not.toContain('delegate.agent')
  expect(JSON.stringify(requests[2].messages)).toContain('已保存 index.html')
  expect(JSON.stringify(requests[2].messages)).not.toContain('needsReview=true')
})

it('returns a skipped same-batch follow-up to the author without replaying it', async () => {
  const { send, requests } = await creationWorkspace(turn => turn === 1
    ? [{ name: 'workflow', input: { files: [{ path: 'notes.md', task: '写介绍' }] } },
      { name: 'file.read', input: { path: 'notes.md' } }]
    : turn === 2 ? '正文' : '收到')
  const end = await send('写一份介绍并查看。')
  expect(end.tools.find(t => t.call.name === 'file.read')?.notInvokedReason).toBe('workflow')
  expect(requests).toHaveLength(3)
  expect(requests[2].tools?.map(t => t.name)).toContain('file.read')
})

it('keeps discovery available on the baseline and never converts chat prose to a write', async () => {
  for (const enabled of [true, false]) {
    const { send, requests } = await creationWorkspace(() => '<html>示例</html>', undefined, enabled)
    const end = await send('只解释网页的含义')
    expect(end.tools).toEqual([])
    expect(requests[0].tools?.some(t => t.name === 'workflow')).toBe(enabled)
    expect(requests[0].tools?.map(t => t.name)).toContain('tools.load')
  }
})
