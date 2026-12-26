// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { executionFinalReply, hasConfirmedWork } from '../../src/main/workbench/execution/executionOutcome'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest } from '../../src/shared/workbench/modelProvider'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const expand = { name: 'tools.load', input: {} }
const deliver = { name: 'file.deliver', input: { path: 'demo.js' } }
const code = '  \n  export const ONLY_IN_THE_FILE = 47\n  '
const direct = (turn: number) => turn === 1 ? expand : turn === 2 ? deliver : code

function checkAuthorTurn(requests: ModelRequest[], ...originals: string[]) {
  expect(requests).toHaveLength(3)
  expect(requests[0].tools?.map(t => t.name)).not.toContain(deliver.name)
  expect(requests[1].tools?.map(t => t.name)).toContain(deliver.name)
  const [first, expanded, author] = requests.map(request => JSON.parse(serializeModelPayload(request)))
  expect(author.tools ?? []).toHaveLength(0)
  for (const request of [first, expanded, author]) {
    const prompt = JSON.stringify(request.messages)
    for (const original of originals) expect(prompt.split(JSON.stringify(original).slice(1, -1))).toHaveLength(2)
  }
  return JSON.stringify(author.messages)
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
  expect(checkAuthorTurn(requests, schedule, ...(mixed ? [note] : []))).toContain(instruction)
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.requests.map(r => r.requestId)).toEqual(requests.map(r => r.requestId))
  expect(await readFile(join(workspaceRoot, 'demo.js'), 'utf8')).toBe(code)
})

it('keeps a source-only text attachment available to file.read without offering direct delivery', async () => {
  const { send, requests, materials, workspaceRoot } = await creationWorkspace(turn => turn === 1
    ? { name: 'file.read', input: { source: 'material', sourceId: attachment.id } } : '四十七分钟。')
  const text = '内部排演时长 47 分钟'
  const attachment = await materials.receiveBytes({ name: '场次.txt', source: { kind: 'file' }, bytes: Buffer.from(text) })
  const end = await send('查一下附件里的排演时长。', [], [], [
    { attachmentId: attachment.id, representationId: 'original-text', delivery: 'source', role: 'reference' },
  ])
  expect(requests).toHaveLength(2)
  const tools = requests[0].tools?.map(t => t.name)
  expect(tools).not.toContain(deliver.name)
  expect(tools).toContain('file.read')
  expect(JSON.stringify(requests[0].messages)).toContain(attachment.id)
  expect(JSON.stringify(requests[0].messages)).not.toContain(text)
  expect(end.tools[0].result).toMatchObject({ kind: 'read',
    data: { attachmentId: attachment.id, sections: [{ kind: 'text', text, truncated: false }] } })
  expect(JSON.stringify(requests[1].messages)).toContain(text)
  expect(await readdir(workspaceRoot)).toEqual([])
})

it('binds the author response after discovery to one new file in the same run and keeps the source out of chat', async () => {
  const { send, requests, runs, workspaceRoot } = await creationWorkspace(direct)
  const brief = '书屋课表\n只列公开场次', csv = '剧名,时长\n小熊,47'
  await writeFile(join(workspaceRoot, 'brief.txt'), brief)
  await writeFile(join(workspaceRoot, 'rows.csv'), csv)
  const instruction = '根据这两份资料新建 demo.js，导出总时长。'
  const end = await send(instruction, ['brief.txt', 'rows.csv'])
  expect(checkAuthorTurn(requests, brief, csv)).toContain(instruction)
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.requests.map(r => r.requestId)).toEqual(requests.map(r => r.requestId))
  expect(end.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual([expand.name, deliver.name])
  expect(end.workflow).toBeUndefined()
  expect(await readFile(join(workspaceRoot, 'demo.js'), 'utf8')).toBe(code)
  const saved = (await runs.read(end.runId))!
  expect(hasConfirmedWork(saved)).toBe(true)
  expect(JSON.stringify(saved.messages)).not.toContain('ONLY_IN_THE_FILE')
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
  expect(checkAuthorTurn(requests, current)).not.toContain('旧稿时长三十分钟')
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

it.each(['stop', 'length'])('does not publish a stopped or incomplete author response (%s)', async reason => {
  let stopping: Promise<unknown> | undefined
  const fixture = await creationWorkspace(turn => {
    if (turn < 3) return direct(turn)
    if (turn === 3 && reason === 'length') return { content: code, finishReason: 'length' }
    if (turn === 3) stopping = fixture.stop()
    return code
  })
  const end = await fixture.send('请新建 demo.js，导出数字 47。')
  await stopping
  checkAuthorTurn(fixture.requests)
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
  expect(requests[1].tools?.map(t => t.name)).toContain(deliver.name)
  expect(await readFile(path, 'utf8')).toBe('export const original = true')
  expect(hasConfirmedWork(end)).toBe(false)
  expect(end.status).not.toBe('completed')
})
