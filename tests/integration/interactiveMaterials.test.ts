// @vitest-environment node
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { revisionCheck, withRevisionDelivery } from '../../src/main/workbench/execution/creationEntry'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([true, false])('keeps the granted export menu stable through a pinned creation (available: %s)', async enabled => {
  const { workspaceRoot, host, requests, send } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', path: 'a.css', content: 'p{color:red}' } }
    if (turn === 2) return { name: 'file.write', input: { mode: 'create', path: 'a.html',
      content: '<!doctype html><link rel="stylesheet" href="a.css"><p>初稿</p>', finish: false } }
    return '已保存'
  })
  const tools = host.tools.ordinaryTools.bind(host.tools)
  vi.spyOn(host.tools, 'ordinaryTools').mockImplementation(options => [
    ...tools(options).filter(t => t.name !== 'document.export'),
    ...ordinaryTools.filter(t => enabled && t.name === 'document.export'),
  ])
  await writeFile(join(workspaceRoot, 'note.txt'), '两件原件')
  if (!enabled) await writeFile(join(workspaceRoot, 'unrelated.txt'), '其他文件')
  const end = await send('写出两件原件。', ['note.txt'])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests).toHaveLength(3)
  for (const request of requests)
    expect(request.tools?.filter(t => t.name === 'document.export')).toHaveLength(enabled ? 1 : 0)
  expect(requests[2].tools).toEqual(requests[1].tools)
  const first = JSON.stringify(requests[0].messages)
  expect(first.includes('根目录仅有以下固定文件')).toBe(enabled)
  expect(first).not.toContain('unrelated.txt')
  expect(end.tools.map(t => t.call.name)).toEqual(['file.write', 'file.write'])
})

it('starts a new original after discussion with the current pins and prior agreement each supplied once', async () => {
  const question = '先讨论，浮标应显示哪种单位？', answer = '建议使用厘米。'
  const target = '标记.js', code = 'export const level = 75'
  const { workspaceRoot, requests, runs, send } = await creationWorkspace(turn => turn === 1 ? answer
    : turn === 2 ? { name: 'file.write', input: { path: target, mode: 'create', content: code } } : '已保存。')
  const note = '只用东岸读数', table = '地点,米\n东岸,0.75'
  const pins = ['要求.txt', '观测.csv']
  await writeFile(join(workspaceRoot, pins[0]), note)
  await writeFile(join(workspaceRoot, pins[1]), '旧读数')
  const { runId, tools } = await send(question, pins)
  expect(tools).toEqual([])
  expect(await readdir(workspaceRoot)).toHaveLength(2)
  const { context } = await conversationHistoryIndex({
    conversationId: 'chat', workspaceId: 'local', title: '标记', attachmentIds: [], inputDraft: '',
    inputAttachments: [], frozenContextRefs: [], revision: 0, createdAt: 0, updatedAt: 0,
    runIndex: { builtinRunIds: [runId], externalRunIds: [], externalPortIds: [] },
    messages: [
      { runId, role: 'user', messageId: 'q', text: question, attachmentIds: [], createdAt: 0 },
      { runId, role: 'assistant', messageId: 'a', text: answer, attachmentIds: [], createdAt: 1 },
    ],
  }, id => runs.read(id))
  await writeFile(join(workspaceRoot, pins[1]), table)
  const instruction = '按刚才商量的单位和最新资料生成标记.js。'
  const end = await send(instruction, pins, [], [], context)
  expect(requests[1].tools?.map(t => t.name)).toContain('file.write')
  expect(end.tools.map(t => t.call.name)).toEqual(['file.write'])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests).toHaveLength(3)
  for (const request of requests.slice(1)) {
    const prompt = JSON.stringify(request.messages)
    for (const value of [question, answer, note, table, instruction])
      expect(prompt.split(JSON.stringify(value).slice(1, -1)), value).toHaveLength(2)
    expect(prompt).not.toContain('旧读数')
  }
  expect(await readFile(join(workspaceRoot, target), 'utf8')).toBe(code)
})

it('previews the actual pinned paths and resumes an oversized table at the displayed offset', async () => {
  const table = '\uFEFF站点,记录\r\n' + Array.from({ length: 1200 }, (_, i) => '浮标🦀,' + i).join('\r\n')
  const name = '东/观测.csv'
  let offset = 0
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn !== 1) return '收到。'
    const prompt = request.messages.map(item => item.content).join('\n')
    offset = Number(prompt.match(/offset=(\d+)/)?.[1])
    return { name: 'file.read', input: { path: name, view: 'raw', offset, limit: table.indexOf('\r\n', offset) - offset } }
  })
  for (const dir of ['东', '西']) await mkdir(join(workspaceRoot, dir))
  await writeFile(join(workspaceRoot, name), table)
  await writeFile(join(workspaceRoot, '西/观测.csv'), '站点,记录\n西岸,24')
  await writeFile(join(workspaceRoot, '参数.toml'), 'unit = "米"')
  const run = await send('先核对资料。', [name, '西/观测.csv', '参数.toml'])
  const first = requests[0].messages.map(item => item.content).join('\n')
  expect(first).toContain('西/观测.csv\n站点,记录\n西岸,24')
  expect(first).toContain('参数.toml\nunit = "米"')
  expect(offset).toBeGreaterThan(0)
  expect(first).toContain(table.slice(0, offset))
  expect(first).not.toContain('浮标🦀,1199')
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { offset, text: table.slice(offset).split('\r\n')[0] } })
  expect(await readdir(workspaceRoot)).toHaveLength(3)
})

it('uses the saved page for optional frames and returns only the final view for ordinary delivery steps', () => {
  const step = { action: 'click', target: { label: '测量' } }
  const steps = [step], path = 'index.html'
  const frames = { durationMs: 300, clip: { x: 0, y: 0, width: 120, height: 90 } }
  expect(revisionCheck({ steps, frames }, path)).toEqual({ path, steps, frames })
  expect(revisionCheck({ steps }, path)).toEqual({ path, steps, detail: 'final' })
  expect(revisionCheck({ steps, frames, path: 'other.html' }, path)).toBeUndefined()
  expect(revisionCheck({ steps: [{ ...step, target: { handle: 'stale' } }], frames }, path)).toBeUndefined()
  const patch = { name: 'file.patch', description: '', inputSchema: { type: 'object' as const, properties: {} } }
  expect(withRevisionDelivery(patch, true).inputSchema).toHaveProperty('properties.check.properties.frames')
  expect(withRevisionDelivery(patch, false).inputSchema).not.toHaveProperty('properties.check')
})
