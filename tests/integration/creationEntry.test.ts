// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

function enableExport(host: Awaited<ReturnType<typeof creationWorkspace>>['host']) {
  const tools = host.tools.ordinaryTools.bind(host.tools)
  const delivery = ordinaryTools.find(tool => tool.name === 'document.export')!
  vi.spyOn(host.tools, 'ordinaryTools').mockImplementation(options => [...tools(options), delivery])
}

it('passes original text attachments by admitted identity even without a workspace path', async () => {
  const { workspaceRoot, send, materials, requests } = await creationWorkspace(turn => turn === 1
    ? { name: 'workflow', input: { files: [{ path: 'intro.md', task: '写简介' }], finish: true } } : '新简介')
  const attachment = await materials.receiveBytes({ name: '版本.txt', source: { kind: 'file' },
    bytes: new TextEncoder().encode('第三版在周二发布') })
  const end = await send('请整合这份附件。', [], [], [{ attachmentId: attachment.id, representationId: 'original-text' }])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages).split('第三版在周二发布')).toHaveLength(2)
  expect(await readFile(join(workspaceRoot, 'intro.md'), 'utf8')).toBe('新简介')
})

it('offers new files in ordinary chat without discovery, preserving the brief and both pinned sources', async () => {
  const files = [{ path: 'test.js', task: '写逻辑' }, { path: 'guide.md', task: '写使用说明' }]
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) =>
    turn === 1 ? { name: 'workflow', input: { files, finish: true } } : request.tools?.length ? '已收到' :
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
  const { send, requests, host } = await creationWorkspace(turn => turn === 1
    ? { name: 'workflow', input: { files: [{ path: 'index.html', task: '做交互' }], finish: false } }
    : turn === 2 ? '<!doctype html><p>原文</p>' : '已交件')
  enableExport(host)
  const end = await send('做一个新网页，完成后我还要提问。')
  expect(end.status).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[2].tools?.map(t => t.name)).toContain('file.read')
  expect(requests[2].tools?.map(t => t.name)).toContain('document.export')
  expect(requests[2].tools?.map(t => t.name)).not.toContain('delegate.agent')
  expect(JSON.stringify(requests[2].messages)).toContain('已保存 index.html')
  expect(JSON.stringify(requests[2].messages)).not.toContain('needsReview=true')
})

it('exposes export on the first request after a direct page write following a partial delivery', async () => {
  const { send, requests, host } = await creationWorkspace(n => {
    if (n === 1) return { name: 'workflow', input: { files: [{ path: 'guide.md', task: '写说明' }] } }
    if (n === 2) return '操作说明'
    if (n === 3) return { name: 'file.write', input: { mode: 'create', path: 'demo.html', content: '<!doctype html><p>演示</p>' } }
    return '已保存'
  })
  enableExport(host)
  const end = await send('做一个带说明的演示。')
  expect(end.status).toBe('completed')
  expect(requests[3].tools?.map(t => t.name)).toContain('document.export')
})

it('returns a skipped same-batch follow-up to the author without replaying it', async () => {
  const { send, requests } = await creationWorkspace(turn => turn === 1
    ? [{ name: 'workflow', input: { files: [{ path: 'notes.md', task: '写介绍' }], finish: true } },
      { name: 'file.read', input: { path: 'notes.md' } }]
    : turn === 2 ? '正文' : '收到')
  const end = await send('写一份介绍并查看。')
  expect(end.tools.find(t => t.call.name === 'file.read')?.notInvokedReason).toBe('workflow')
  expect(requests).toHaveLength(3)
  expect(requests[2].tools?.map(t => t.name)).toContain('file.read')
})

it('returns a partial delivery to the author who can add a dependent file without repeating the first', async () => {
  const { send, workspaceRoot, requests } = await creationWorkspace(n => {
    if (n === 1) return { name: 'workflow', input: { files: [{ path: 'guide.md', task: '写说明' }] } }
    if (n === 2) return '示例共十步'
    if (n === 3) return { name: 'workflow', input: { files: [{ path: 'demo.html', task: '做演示', after: ['guide.md'] }], finish: true } }
    if (n === 4) return '<!doctype html><p>示例</p>'
    return '收到'
  })
  const end = await send('请制作可运行的演示并附使用说明。')
  expect(requests[2].tools?.map(t => t.name)).toEqual(expect.arrayContaining(['workflow', 'file.patch', 'file.write']))
  expect(JSON.stringify(requests[2].messages)).toContain('已保存 guide.md')
  expect(end.workflow?.status, JSON.stringify(end.tools.map(t => t.result?.kind === 'error' && t.result.message))).toBe('completed')
  expect(requests).toHaveLength(4)
  expect(requests[3].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[3].messages)).toContain('示例共十步')
  expect(await readFile(join(workspaceRoot, 'demo.html'), 'utf8')).toContain('<p>示例</p>')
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
