// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { executionFinalReply, hasConfirmedWork } from '../../src/main/workbench/execution/executionOutcome'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest } from '../../src/shared/workbench/modelProvider'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const code = '  \n  export const ONLY_IN_THE_FILE = 47\n  '
const create = { name: 'write', input: { to: 'demo.js', body: code } }
const plan = { name: 'workflow', input: { files: [{ path: 'demo.js', task: '导出数字' }], finish: true } }
const load = (name: string) => ({ name: 'tools.load', input: { names: [name] } })
const direct = (turn: number) => turn === 1 ? create : '已收到回执。'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('State checks need no images') },
}
const page = '<!doctype html><meta charset=utf-8><title>讲座</title><p>ONLY_IN_PAGE</p>'
const target = { name: 'write', input: { to: 'show.html' } }

it.each(['chat', 'inline', 'original'])('distinguishes an example from a single HTML submission on the same complete pins (%s)', async mode => {
  const { requests, runs, send, workspaceRoot } = await creationWorkspace(turn => {
    if (mode === 'chat') return page
    if (turn === 1) return mode === 'original' ? target : { ...target, input: { ...target.input, body: page, finish: true } }
    return turn === 2 && mode === 'original' ? page : '到此为止。'
  }, undefined, false, preview)
  await writeFile(join(workspaceRoot, 'notes.txt'), '本周六公开活动')
  await writeFile(join(workspaceRoot, 'schedule.csv'), '节目,时长\n讲座,47')
  const end = await send(mode === 'chat' ? '只展示网页源码示例。' : '参考这两份材料交一份 show.html。', ['notes.txt', 'schedule.csv'])
  const first = requests[0].tools?.map(tool => tool.name) ?? []
  expect(first.sort()).toEqual(['read', 'run', 'tools.load', 'write'])
  expect(requests[0].tools?.find(t => t.name === 'write')?.inputSchema.properties).toMatchObject({
    body: { anyOf: expect.arrayContaining([expect.objectContaining({ type: 'array' })]) } })
  const run = requests[0].tools?.find(tool => tool.name === 'run')
  expect(run?.inputSchema.properties).toHaveProperty('input')
  expect(run?.inputSchema.properties).not.toHaveProperty('argv')
  const input = JSON.stringify(requests[0].messages)
  for (const text of ['本周六公开活动', '讲座,47']) expect(input.split(text)).toHaveLength(2)
  expect(end.status, JSON.stringify(end.tools)).toBe('completed')
  expect(requests).toHaveLength(mode === 'original' ? 2 : 1)
  if (mode === 'chat') {
    expect(end.tools).toEqual([])
    expect(executionFinalReply(end)).toContain(page)
    expect((await readdir(workspaceRoot)).sort()).toEqual(['notes.txt', 'schedule.csv'])
    return
  }
  if (mode === 'original') {
    expect(requests[1].tools ?? []).toHaveLength(0)
    expect(requests[1].selection).toEqual(requests[0].selection)
    expect(end.requests[1].kind).toBe('file-author')
    checkSources(requests, '本周六公开活动', '讲座,47')
    expect(JSON.stringify((await runs.read(end.runId))?.messages)).not.toContain('ONLY_IN_PAGE')
  }
  expect(end.requests.map(r => r.requestId)).toEqual(requests.map(r => r.requestId))
  expect(end.tools.map(t => t.call.name)).toEqual(mode === 'original'
    ? ['html.create', 'file.write', 'view.observe'] : ['file.write', 'view.observe'])
  expect(end.tools.at(-1)?.call.input).toMatchObject({ detail: 'state' })
  expect(executionFinalReply(end) ?? '').not.toContain('ONLY_IN_PAGE')
  expect(await readFile(join(workspaceRoot, target.input.to), 'utf8')).toBe(page)
})

it('reports an empty legacy single submission without a follow-up request or a write', async () => {
  const { requests, send, workspaceRoot } = await creationWorkspace(turn => turn === 1
    ? load('html.create') : turn === 2 ? { name: 'html.create', input: {} } : page, undefined, false, preview)
  const end = await send('只讨论网页代码示例。')
  expect(requests[1].tools?.map(t => t.name)).toContain('html.create')
  expect(end.tools[1].result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  expect(requests).toHaveLength(2)
  expect(end.status).toBe('partial')
  expect(await readdir(workspaceRoot)).toEqual([])
})

it.each(['changed', 'length'])('does not save a bound page from a stale or incomplete response (%s)', async mode => {
  const { requests, send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return target
    if (turn !== 2) return '未交付。'
    if (mode === 'length') return { content: page, finishReason: 'length' } as const
    await writeFile(join(workspaceRoot, 'note.txt'), '新时间')
    return page
  }, undefined, false, preview)
  await writeFile(join(workspaceRoot, 'note.txt'), '旧时间')
  const end = await send('用这份材料新建 show.html。', ['note.txt'])
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(hasConfirmedWork(end)).toBe(false)
  expect(await readdir(workspaceRoot)).toEqual(['note.txt'])
})

function checkSources(requests: ModelRequest[], ...originals: string[]) {
  expect(requests).toHaveLength(2)
  expect(requests[0].tools?.map(t => t.name)).toContain(create.name)
  const prompts = requests.map(request => JSON.stringify(JSON.parse(serializeModelPayload(request)).messages))
  for (const prompt of prompts) {
    for (const original of originals) expect(prompt.split(JSON.stringify(original).slice(1, -1))).toHaveLength(2)
  }
  return prompts[0]
}

it.each([false, true])('delivers an inline text attachment once per request (with a pinned note: %s)', async mixed => {
  const { send, requests, materials, workspaceRoot } = await creationWorkspace(direct)
  const schedule = '小熊剧场 22 分钟\n白兔剧场 25 分钟'
  const attachment = await materials.receiveBytes({ name: '剧目.txt', source: { kind: 'file' }, bytes: Buffer.from(schedule) })
  const note = '两场联演，不计转场时间。'
  if (mixed) await writeFile(join(workspaceRoot, '说明.txt'), note)
  const instruction = '根据附件新建 demo.js，导出联演时长。'
  const end = await send(instruction, mixed ? ['说明.txt'] : [], [], [
    { attachmentId: attachment.id, representationId: 'original-text', delivery: 'inline', role: 'reference' },
  ])
  expect(checkSources(requests, schedule, ...(mixed ? [note] : []))).toContain(instruction)
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.requests.map(r => r.requestId)).toEqual(requests.map(r => r.requestId))
  expect(await readFile(join(workspaceRoot, 'demo.js'), 'utf8')).toBe(code)
})

it('keeps a source-only text attachment available to read without inlining its content', async () => {
  const { send, requests, materials, workspaceRoot } = await creationWorkspace(turn => turn === 1
    ? { name: 'read', input: { from: attachment.id } } : '四十七分钟。')
  const text = '内部排演时长 47 分钟'
  const attachment = await materials.receiveBytes({ name: '场次.txt', source: { kind: 'file' }, bytes: Buffer.from(text) })
  const end = await send('查一下附件里的排演时长。', [], [], [
    { attachmentId: attachment.id, representationId: 'original-text', delivery: 'source', role: 'reference' },
  ])
  expect(requests).toHaveLength(2)
  expect(requests[0].tools?.map(t => t.name)).toContain('read')
  expect(JSON.stringify(requests[0].messages)).toContain(attachment.id)
  expect(JSON.stringify(requests[0].messages)).not.toContain(text)
  expect(end.tools[0].result).toMatchObject({ kind: 'read',
    data: { attachmentId: attachment.id, sections: [{ kind: 'text', text, truncated: false }] } })
  expect(JSON.stringify(requests[1].messages)).toContain(text)
  expect(await readdir(workspaceRoot)).toEqual([])
})

it('writes a new file from two pins without discovery and keeps the source out of the final reply', async () => {
  const { send, requests, runs, workspaceRoot } = await creationWorkspace(direct)
  const brief = '书屋课表\n只列公开场次', csv = '剧名,时长\n小熊,47'
  await writeFile(join(workspaceRoot, 'brief.txt'), brief)
  await writeFile(join(workspaceRoot, 'rows.csv'), csv)
  const instruction = '根据这两份资料新建 demo.js，导出总时长。'
  const end = await send(instruction, ['brief.txt', 'rows.csv'])
  expect(checkSources(requests, brief, csv)).toContain(instruction)
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.requests.map(r => r.requestId)).toEqual(requests.map(r => r.requestId))
  expect(end.tools.map(t => t.call.name)).toEqual(['file.write'])
  expect(end.workflow).toBeUndefined()
  expect(await readFile(join(workspaceRoot, 'demo.js'), 'utf8')).toBe(code)
  const saved = (await runs.read(end.runId))!
  expect(hasConfirmedWork(saved)).toBe(true)
  expect(executionFinalReply(saved) ?? '').not.toContain('ONLY_IN_THE_FILE')
})

it('uses the pinned unsaved Markdown source and leaves the original draft and disk untouched', async () => {
  const { host, workspaceRoot, requests, send } = await creationWorkspace(direct)
  await host.files.registerRoot(workspaceRoot)
  const file = join(workspaceRoot, '剧目.md')
  await writeFile(file, '旧稿时长三十分钟')
  const { documentId, epoch, revision } = await host.internalAPI.open(file)
  const current = '当前稿时长四十七分钟'
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'manual',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const draft = await host.internalAPI.read(documentId)
  const end = await send('根据固定剧目新建 demo.js，导出总时长。', [], [
    { documentId, epoch, revision: draft.revision, pinned: true, writable: [] },
  ])
  expect(checkSources(requests, current)).not.toContain('旧稿时长三十分钟')
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(await readFile(join(workspaceRoot, 'demo.js'), 'utf8')).toBe(code)
  expect(await readFile(file, 'utf8')).toBe('旧稿时长三十分钟')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, revision: draft.revision, model: { source: current } })
})

it('keeps an ordinary source example in chat without creating a file', async () => {
  const { workspaceRoot, requests, send } = await creationWorkspace(() => code)
  const end = await send('只展示 demo.js 的示例代码。')
  expect(requests).toHaveLength(1)
  expect(end.tools).toEqual([])
  expect(executionFinalReply(end)).toContain('ONLY_IN_THE_FILE')
  expect(await readdir(workspaceRoot)).toEqual([])
})

it.each([create, plan])('does not publish a truncated $name request even with valid JSON', async call => {
  const workflow = call.name === 'workflow'
  const index = workflow ? 1 : 0
  const fixture = await creationWorkspace(turn => turn === 1 && workflow ? load('workflow')
    : turn === index + 1 ? { content: call, finishReason: 'length' } : '未写入。')
  const end = await fixture.send('请新建 demo.js，导出数字 47。')
  expect(fixture.requests[index].tools?.map(t => t.name)).toContain(call.name)
  expect(end.requests[index].finishReason).toBe('length')
  expect(end.tools).toHaveLength(index + 1)
  expect(end.tools[index]).toMatchObject({ call: { name: workflow ? 'workflow' : 'file.write' },
    result: { kind: 'error', message: expect.stringContaining('截断') } })
  expect(end.workflow).toBeUndefined()
  expect(await readdir(fixture.workspaceRoot)).toEqual([])
  expect(hasConfirmedWork(end)).toBe(false)
})

it('does not publish write after stopping during the response', async () => {
  let stopping: Promise<unknown> | undefined
  const fixture = await creationWorkspace(() => {
    stopping = fixture.stop()
    return create
  })
  const end = await fixture.send('请新建 demo.js，导出数字 47。')
  await stopping
  expect(end.status).toBe('stopped')
  expect(await readdir(fixture.workspaceRoot)).toEqual([])
  expect(hasConfirmedWork(end)).toBe(false)
})

it.each(['stop', 'length'])('does not publish a stopped or incomplete workflow author response (%s)', async reason => {
  let stopping: Promise<unknown> | undefined
  const fixture = await creationWorkspace(turn => {
    if (turn === 1) return load('workflow')
    if (turn === 2) return plan
    if (turn > 3) return '未写入。'
    if (reason === 'length') return { content: code, finishReason: 'length' }
    stopping = fixture.stop()
    return code
  })
  const end = await fixture.send('请新建 demo.js，导出数字 47。')
  await stopping
  expect(fixture.requests[1].tools?.map(t => t.name)).toContain('workflow')
  expect(fixture.requests[2].tools ?? []).toHaveLength(0)
  if (reason === 'stop') expect(end.status).toBe('stopped')
  else expect(end.status).not.toBe('completed')
  expect(await readdir(fixture.workspaceRoot)).toEqual([])
  expect(hasConfirmedWork(end)).toBe(false)
  expect(JSON.stringify(end.messages)).not.toContain('ONLY_IN_THE_FILE')
})

it('does not overwrite an existing file or report the new source as saved', async () => {
  const { workspaceRoot, requests, send } = await creationWorkspace(direct)
  const path = join(workspaceRoot, 'demo.js')
  await writeFile(path, 'export const original = true')
  const end = await send('请新建 demo.js，导出数字 47。')
  expect(requests[0].tools?.map(t => t.name)).toContain(create.name)
  expect(end.tools[0]).toMatchObject({ call: { name: 'file.write' }, result: { kind: 'read', data: { saved: false } } })
  expect(await readFile(path, 'utf8')).toBe('export const original = true')
  expect(hasConfirmedWork(end)).toBe(false)
  expect(end.status).not.toBe('completed')
})

it('saves only the second identical phrase using its UTF-16 read reference after an emoji', async () => {
  const path = 'X.txt'
  let selected: unknown
  const { workspaceRoot, send, requests } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'read', input: { from: path, range: [5, 7] } }
    if (turn !== 2) return '未修改。'
    const { data } = JSON.parse(String(request.messages.find(m => m.role === 'tool')?.content))
    selected = data
    return { name: 'write', input: { to: path, body: [{ old: { ref: data.ref }, text: '替换' }], finish: true } }
  })
  const file = join(workspaceRoot, path)
  await writeFile(file, '🌱相同、相同。')
  const end = await send('只把 X.txt 中第二处“相同”改成“替换”并保存。')
  expect(selected).toMatchObject({ text: '相同', ref: expect.any(String) })
  expect(end.status, JSON.stringify(end.tools)).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(await readFile(file, 'utf8')).toBe('🌱相同、替换。')
})
