// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { isOrdinaryReply } from '../../src/main/workbench/execution/ordinaryReply'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

type RequestBody = { messages: ModelChatMessage[]; tools?: { function: { name: string } }[] }
function respond(reply: string | { name: 'file.read' | 'file.write' | 'file.list'; input: object }) {
  const content = typeof reply === 'string' ? { content: reply } : { tool_calls: [{ index: 0, id: 'read', type: 'function',
    function: { name: modelToolWireName(reply.name), arguments: JSON.stringify(reply.input) } }] }
  const chunk = { id: randomUUID(), model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', ...content },
    finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

async function fixture(replies: Parameters<typeof respond>[0][], tools: 'supported' | 'unsupported' = 'supported') {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-reply-'))
  const documents = new DocumentHostService(join(root, 'documents'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools, stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'fixture' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const requests: RequestBody[] = []
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    delegation: new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies') }),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return respond(replies[requests.length - 1] ?? '意外的额外请求')
    } })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (text: string, extra: Partial<ExecutionSendInput> = {}) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const result = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    expect(result.run?.runId, result.submission.failure?.message).toBeTruthy()
    const run = await service.engine.wait(result.run!.runId)
    expect(run.status, run.failure?.message).toBe('completed')
    return run
  }
  return { requests, service, workspace, send }
}

it('sends just the ordinary first message to a tool-capable API', async () => {
  const text = '请给我做一个《雨天的十分钟》的互动网页，读者能选择不同结局。'
  const { send, requests } = await fixture(['<!doctype html><html><body><h1>雨天的十分钟</h1><button onclick="this.hidden=true">读便签</button></body></html>'])
  const run = await send(text)
  expect(run.input.directOutput).toBeUndefined()
  expect(requests).toHaveLength(1)
  const [{ tools, messages }] = requests
  process.stdout.write('ORDINARY_API ' + JSON.stringify({ text, requests: requests.length, tools: tools?.map(t => t.function.name) ?? [],
    toolBytes: tools ? Buffer.byteLength(JSON.stringify(tools)) : 0, wireKeys: Object.keys(requests[0]!),
    messageRoles: messages.map(m => m.role), automatic: run.initialPayload?.automaticContext.map(m => [m.provenance.id, m.serializedBytes]),
    serializedBytes: run.requests[0]?.payload?.serializedBytes }) + '\n')
  expect(tools).toBeUndefined()
  expect(messages).toEqual([{ role: 'user', content: [{ type: 'text', text }] }])
  expect(run.initialPayload).toMatchObject({ automaticContext: [], tools: [], userMessageIndex: 0 })
  expect(isOrdinaryReply(run.input, run)).toBe(true)
})

it('keeps inline materials on a tool-free connection despite a namesake on disk and unrelated open tabs', async () => {
  const { service, send, requests, workspace } = await fixture(['报名人数是 23。'], 'unsupported')
  const text = '按附件 人数.txt 回答人数。'
  await writeFile(join(workspace.rootPath, '人数.txt'), '另一份材料')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  await send(text, { attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
    fileContext: { references: [], openFiles: [{ active: false, path: 'other.txt', format: 'txt' }] } })
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(requests[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text },
    { type: 'text', text: expect.stringContaining('报名人数为23') }] }])
  expect(JSON.stringify(requests)).not.toMatch(/other\.txt|attachmentId|material\.read|workspaceRoot/)
})

it.each(['查一下工作区里的排期，告诉我哪天开场。', '请读 ./排期.txt 再回答。'])('reads an identified root file at first submission (%s)', async text => {
  const { send, workspace, requests } = await fixture([{ name: 'file.read', input: { path: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '无关文件.txt'), '私人说明')
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  const run = await send(text, { permission: 'read-only' })
  expect(requests).toHaveLength(2)
  const names = requests[0].tools!.map(tool => tool.function.name)
  expect(names).toContain(modelToolWireName('file.read'))
  expect(names).not.toContain(modelToolWireName('file.write'))
  expect(names).not.toContain(modelToolWireName('workflow'))
  expect(JSON.stringify(requests[0].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[0].messages)).not.toMatch(/无关文件|私人说明|15:30/)
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
  expect(JSON.stringify(requests[1].messages)).toContain('15:30')
  expect(isOrdinaryReply(run.input, run)).toBe(false)
})

it('lists a workspace only through the authorized file operation', async () => {
  const { send, workspace, requests } = await fixture([{ name: 'file.list', input: {} }, '有一份记录。'])
  await writeFile(join(workspace.rootPath, '记录.txt'), '不应被读取')
  const run = await send('列出工作区中的全部文件。', { permission: 'read-only' })
  expect(requests[0].tools!.map(t => t.function.name)).toContain(modelToolWireName('file.list'))
  expect(JSON.stringify(requests[0])).not.toContain('记录.txt')
  expect(run.tools).toMatchObject([{ call: { name: 'file.list' }, result: { kind: 'read', data: { entries: [{ name: '记录.txt' }] } } }])
  expect(JSON.stringify(requests[1])).not.toContain('不应被读取')
})

it('offers a new file destination and writes only on an actual model tool call', async () => {
  const { send, workspace, requests } = await fixture([{ name: 'file.write', input: { path: '通知.txt', content: '周日', mode: 'create' } }, '已保存。'])
  const run = await send('请将“周日”保存到通知.txt。')
  expect(requests[0].tools!.map(t => t.function.name)).toContain(modelToolWireName('file.write'))
  expect(run.tools).toMatchObject([{ call: { name: 'file.write' }, result: { kind: 'read', data: { saved: true } } }])
  expect(await readFile(join(workspace.rootPath, '通知.txt'), 'utf8')).toBe('周日')
})

it('resolves a source stem paired with a new local destination', async () => {
  const { send, workspace, requests } = await fixture([
    { name: 'file.read', input: { path: '排期.txt' } },
    { name: 'file.write', input: { path: '新版.txt', content: '周六开场', mode: 'create' } }, '已另存。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场')
  await send('把排期内容另存为新版.txt。')
  expect(JSON.stringify(requests[0].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[1].messages)).toContain('周六开场')
  expect(await readFile(join(workspace.rootPath, '新版.txt'), 'utf8')).toBe('周六开场')
})

it('keeps a discussion direct even when the topic matches a filename and a different path contains that name', async () => {
  const { send, workspace, requests } = await fixture(['可以使用周历。', { name: 'file.read', input: { path: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  await writeFile(join(workspace.rootPath, 'sales.csv'), '本地文件')
  const first = await send('排期怎么设计？例子来自 https://example.org/sales.csv，另一份叫 presales.csv。')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(first.tools).toEqual([])
  const next = await send('请直接读排期.txt 再回答。')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
  expect(JSON.stringify(requests[1].messages)).toContain(first.input.instruction)
  expect(next.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
  expect(JSON.stringify(requests[2].messages)).toContain('15:30')
})

it.each(['只讨论“列出工作区中的全部文件”是什么意思。', '网页里放一行“保存为index.html”的教程。'])('leaves a quoted example as an ordinary reply (%s)', async text => {
  const { send, requests, workspace } = await fixture(['说明。'])
  await writeFile(join(workspace.rootPath, 'index.html'), '<h1>已有文件</h1>')
  await send(text)
  expect(requests[0].tools).toBeUndefined()
  expect(requests[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text }] }])
})
