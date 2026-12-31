// @vitest-environment node
import { AppServer } from '../fixtures/ControlledAppServer'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { expect, it, vi, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'

import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName as wire } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { UnifiedSessionRuntime } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { CodexAppServerExecutor } from '../../src/main/workbench/execution/executors'
import { AcpExecutionController, type AcpExecutionControllerOptions } from '../../src/main/workbench/external/acp/AcpExecutionController'
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp'
import type { AcpSendInput } from '../../src/shared/workbench/acpDesktop'
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'

const gate = () => { let release!: () => void; const promise = new Promise<void>(done => { release = done }); return { promise, release } }
type WireItem = { role?: string; type?: string; call_id?: string; output?: string; name?: string
  content?: { type?: string; text?: string }[] }
type Wire = { input: WireItem[]; tools?: { name: string; parameters: object }[]; instructions?: string; prompt_cache_key?: string }
type Call = { name: string; input: object }

function nativeReply(i: number, answer: string | Call | Call[]) {
  const calls = Array.isArray(answer) ? answer : [answer]
  const output = typeof answer === 'string'
    ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }]
    : (calls as Call[]).map((call, j) => ({
      type: 'function_call', name: wire(call.name), call_id: 'call-' + i + '-' + j,
      arguments: JSON.stringify(call.input),
    }))
  return new Response('data: ' + JSON.stringify({
    type: 'response.completed',
    response: { id: 'response-' + i, status: 'completed', output },
  }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

const codex = { kind: 'codex-cli' as const }
async function desktop(server?: AppServer, answers: (string | Call | Promise<Call | string>)[] = [], screenshot?: Buffer) {
  const protocol = 'openai-responses', model = 'gpt-6-luna'
  const root = await mkdtemp(join(tmpdir(), 'stage1-session-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({
    directory: join(root, 'settings'),
    encryption: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text),
      decryptString: data => data.toString(),
    },
  })
  if (answers.length) {
    const { connection } = await settings.saveConnection({
      apiKey: 'fixture',
      connection: {
        provider: 'openai',
        protocol,
        baseURL: 'https://fixture.invalid/v1',
        accountId: 'fixture',
        authKind: 'api-key',
        billing: { kind: 'unknown' },
        capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
      },
    })
    await settings.saveProfile({
      roles: {
        conversation: { connectionId: connection.id, model },
        vision: null, imageGenerate: null, imageEdit: null,
      },
    })
  }
  const packets: Wire[] = []
  const service: ExecutionDesktopService = new ExecutionDesktopService({
    directory: join(root, 'desktop'),
    brainExecutors: server && { 'codex-cli': new CodexAppServerExecutor({ spawn: server.spawn }) },
    documents,
    settings,
    samplePageFrames: screenshot && (async (_snapshot, times) => ({
      duration: 10, warnings: [], frames: times.map(seconds => ({ seconds, pixelHash: 'solid-red', width: 4, height: 4,
        url: 'data:image/png;base64,' + screenshot.toString('base64') })),
    })),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      const body: Wire = JSON.parse(String(init?.body))
      packets.push(body)
      if (packets.length > answers.length) throw new Error('unexpected provider call')
      return nativeReply(packets.length, await answers[packets.length - 1])
    },
  })
  onTestFinished(async () => {
    await service.shutdown()
    for (const { documentId } of documents.registry.list()) await documents.operate({ type: 'close', documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const submit = async (text: string, extra: Partial<ExecutionSendInput> & Pick<ExecutionStart, 'brainExecutor'> = {}) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const sent = await service.operate({
      type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace',
      ...(server && { brainExecutor: codex }), documents: [], attachments: [], fileContext: { references: [], openFiles: [] }, ...extra,
    }) as ExecutionSendResult
    expect(sent.run, sent.submission.failure?.message).toBeDefined()
    return sent.run!.runId
  }
  return { workspace, documents, service, packets, submit }
}

function trace() {
  const steps: string[] = []
  const run = UnifiedSessionRuntime.prototype.run
  const spy = vi.spyOn(UnifiedSessionRuntime.prototype, 'run').mockImplementation(function (this: UnifiedSessionRuntime, options) {
    return run.call(this, { ...options, onStreamEvent(event) {
      if (event.phase === 'start') steps.push(event.nodeId)
      options.onStreamEvent?.(event)
    } })
  })
  onTestFinished(() => { spy.mockRestore() })
  return steps
}

it('runs each reply and the selected-field edit in one session node and preserves the hot Responses prefix', async () => {
  const { documents, service, packets, submit } = await desktop(undefined, [
    '白露。', '秋分。', { name: 'text.replace', input: { content: '北门', finish: true } },
  ])
  for (const text of ['九月的第一个节气？', '下一个呢？']) {
    const run = await service.engine.wait(await submit(text))
    expect(run.status, run.failure?.message).toBe('completed')
    expect(run.requests).toHaveLength(1)
  }
  expect(packets[0].input.length).toBeGreaterThan(0)
  expect(packets[1].input.slice(0, packets[0].input.length)).toEqual(packets[0].input)
  expect(packets[1].tools).toEqual(packets[0].tools)
  expect(packets[1].instructions).toEqual(packets[0].instructions)
  expect(JSON.stringify(packets[1].input.slice(packets[0].input.length))).toContain('白露')
  const html = '<html><body><h2>入口</h2><h2>入口</h2></body></html>'
  const start = html.lastIndexOf('入口')
  const { documentId, epoch, revision } = await documents.internalAPI.create({ kind: 'text', source: html,
    resources: { assets: {}, components: {} } }, '指示牌.html')
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'heading',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 1 }],
      baseline: '入口', textIndex: 0 } }, source: { from: start, to: start + 2 } }
  const edited = await service.engine.wait(await submit('改成北门', { documents: [{ documentId, epoch, revision,
    writable: [{ kind: 'document' }], selection: [target] }], contentOutput: { kind: 'content', documentId, target } }))
  expect(edited.status, edited.failure?.message).toBe('completed')
  expect(documents.registry.get(documentId).read()).toMatchObject({ undoDepth: 1,
    model: { source: html.slice(0, start) + '北门' + html.slice(start + 2) } })
  expect(packets).toHaveLength(3)
  expect(edited.requests).toHaveLength(1)
})

const goal = '艺博会展台'
const plan: StudioPlan = { name: goal, brief: goal, nodes: [
  { id: 'npage', label: '页面', task: '制作报名页', needs: [], kind: 'html', singlePass: true },
] }
plan.delivery = studioDeliverySelection(plan)
const html = '<!doctype html><html><body><button>预约参观</button></body></html>'


it('hands produce to the author and host check nodes and returns only the receipt to the session', async () => {
  const { service, workspace, packets, submit } = await desktop(undefined, [
    { name: 'produce', input: { action: 'create', to: 'index.html' } }, { name: 'write', input: { to: 'index.html', text: html } },
  ])
  const result = await service.engine.wait(await submit('制作报名页，保存到 index.html'))
  expect(result.status, result.failure?.message).toBe('completed')
  expect(packets).toHaveLength(2)
  expect(packets[1].tools?.map(t => t.name)).toContain('write')
  const receipt = result.messages[result.deliveryReplyIndex!].content
  expect(receipt).toContain('index.html')
  expect(receipt).not.toContain('预约参观')
  expect(await fs.readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(html)
})

it.each([false, true])('reanchors a conflicting author patch against the live human draft or stops after three repairs (%s)', async repeated => {
  const wait = gate()
  const patch = (old: string) => ({ name: 'patch', input: { to: 'index.html', changes: [{ old, text: '报名' }] } })
  const { service, workspace, packets, submit, documents } = await desktop(undefined, [
    { name: 'produce', input: { action: 'edit', to: 'index.html' } }, wait.promise.then(() => patch('预约参观')),
    { name: 'read', input: { from: 'index.html' } },
    ...repeated ? ['无法修改', ...Array(3).fill([patch('不存在'), '无法修改']).flat()] : [patch('人工预约'), '改好了'],
  ])
  const file = join(workspace.rootPath, 'index.html')
  await fs.writeFile(file, html)
  const { documentId, epoch, revision } = await documents.open(file)
  const id = await submit('改报名按钮', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const source = html.replace('预约参观', '人工预约').replace('</body>', '人工署名</body>')
  try {
    await vi.waitFor(() => expect(packets).toHaveLength(2), { timeout: 4000 })
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  } finally { wait.release() }
  const result = await service.engine.wait(id)
  expect(JSON.stringify(packets[3].input)).toContain('人工预约')
  expect(result.status, result.failure?.message).toBe(repeated ? 'partial' : 'completed')
  if (repeated) {
    expect(result.tools.filter(tool => tool.call.name === 'patch')).toHaveLength(4)
    expect(result.remainingGoal?.length).toBeGreaterThan(0)
  }
  const corrected = source.replace('人工预约', '报名')
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: repeated, model: { source: repeated ? source : corrected } })
  expect(await readFile(file, 'utf8')).toBe(repeated ? html : corrected)
})

it('returns a real observation image through the controlled CLI reverse call', async () => {
  const server = new AppServer()
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toBuffer()
  const { service, workspace, submit } = await desktop(server, [], png)
  await fs.writeFile(join(workspace.rootPath, 'index.html'), html)
  const id = await submit('看看报名页')
  const turn = await server.turn()
  const response = await turn.call('observe', { from: 'index.html', times: [1] })
  turn.finish('有预约按钮。')
  const result = await service.engine.wait(id)
  expect(response, JSON.stringify(response)).toMatchObject({ success: true, contentItems: [
    { type: 'inputText' }, { type: 'inputImage', imageUrl: expect.stringMatching(/^data:image\//) },
  ] })
  expect(result.status, result.failure?.message).toBe('completed')
  expect(server.turns).toBe(1)
})

it('sends an explicit Studio plan to the author without an extra coordinator turn', async () => {
  const { service, documents: host, workspace, submit, packets } = await desktop(undefined,
    [{ name: 'write', input: { to: 'index.html', text: html } }, '完成'])
  const result = await service.engine.wait(await submit(studioInstruction(plan), { studioPlan: plan }))
  expect(result.status, result.failure?.message).toBe('completed')
  expect(result.requests.map(r => r.kind)).toEqual(['file-author', 'file-author'])
  expect(JSON.stringify(packets[0].input)).toContain('制作报名页')
  const document = await host.open(join(workspace.rootPath, 'index.html'))
  expect(host.registry.get(document.documentId).read().model).toMatchObject({ source: html })
})

it('accepts a desktop CLI submission without any built-in connection and refuses a late write after stop', async () => {
  const server = new AppServer()
  const { service, packets, submit, workspace } = await desktop(server)
  const id = await submit('写一份清单')
  const turn = await server.turn()
  const thread = await server.sent('thread/start')
  expect(thread.isolatedDynamicTools).toBe(true)
  expect(thread.dynamicTools.some((t: { name: string }) => t.name === 'write')).toBe(true)
  const stopped = service.engine.stop(id)
  await server.sent('turn/interrupt')
  expect(await turn.call('write', { to: 'late.md', text: '迟到' })).toMatchObject({ success: false })
  expect(await stopped).toMatchObject({ status: 'stopped', brainExecutor: codex, tools: [] })
  expect(packets).toHaveLength(0)
  await expect(readFile(join(workspace.rootPath!, 'late.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('accepts project batches and distinct image reads inside one controlled turn, accounting cumulative usage once', async () => {
  const server = new AppServer()
  const { service, workspace, submit } = await desktop(server)
  const snapshots: ExecutionEventInput[] = []
  onTestFinished(service.events.subscribe(event => { if (event.type === 'usage') snapshots.push(event) }))
  for (const [file, background] of [['first.png', 'red'], ['second.png', 'blue']])
    await sharp({ create: { width: 4, height: 4, channels: 3, background } }).png().toFile(join(workspace.rootPath, file))
  const runId = await submit('请分批制作展台工程，参考两张配色图。')
  const turn = await server.turn()
  const first = await turn.call('read', { from: 'first.png' })
  expect(first).toMatchObject({ success: true, contentItems: [{ type: 'inputText' }, { type: 'inputImage' }] })
  turn.usage(1114, 105)
  expect(await turn.call('write', { to: 'index.html', text: html })).toMatchObject({ success: true })
  const extra = await turn.call('read', { from: 'second.png' })
  expect(extra).toMatchObject({ success: true, contentItems: [{ type: 'inputText' }, { type: 'inputImage' }] })
  expect(extra.contentItems[1].imageUrl).not.toBe(first.contentItems[1].imageUrl)
  turn.usage(1600, 175)
  expect(await turn.call('write', { to: 'palette.css', text: 'body{color:blue}' })).toMatchObject({ success: true })
  turn.usage(2372, 236)
  turn.finish('完成')
  const result = await service.engine.wait(runId)
  expect(result.status, result.failure?.message).toBe('completed')
  expect(result.requests).toMatchObject([{ kind: 'file-author', inputTokens: 2372, outputTokens: 236 }])
  await service.events.flushPending()
  expect(snapshots.map(e => [e.itemId, e.update, e.data.usage?.inputTokens])).toEqual(
    [1114, 1600, 2372].map(input => [result.requests[0].requestId + ':usage', 'snapshot', input]))
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(html)
  expect(await readFile(join(workspace.rootPath, 'palette.css'), 'utf8')).toBe('body{color:blue}')
}, 15000)

it('reports a rejected CLI usage consumer even when the turn finishes later', async () => {
  const server = new AppServer()
  const { service, submit } = await desktop(server)
  const runId = await submit('列出节气')
  const turn = await server.turn()
  const rejected = gate()
  const enqueue = service.events.enqueue.bind(service.events)
  const spy = vi.spyOn(service.events, 'enqueue').mockImplementation(event => {
    if (event.type === 'usage') { rejected.release(); throw new Error('用量事件消费失败') }
    enqueue(event)
  })
  try {
    turn.usage(90, 12)
    await rejected.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    turn.finish('白露')
    const result = await service.engine.wait(runId)
    expect(result.requests).toHaveLength(1)
    expect(result.requests[0].failure?.message).toContain('用量事件消费失败')
    expect(result.requests[0].usage?.inputTokens).toBe(90)
  } finally { spy.mockRestore() }
})

it('binds open mode only to the explicit whole-task handoff, independently of the raw main session', async () => {
  const server = new AppServer()
  const { service: { engine }, submit, workspace, packets: requests } = await desktop(server, [
    { name: 'open_task', input: { instruction: '查明排期记录的来源' } },
  ])
  const runId = await submit('查明排期记录的来源', {
    permission: 'full', brainExecutor: { kind: 'raw-model', openAgentExecutor: 'codex-cli' },
  })
  const open = await Promise.race([server.turn(), engine.wait(runId).then(r => {
    throw new Error(JSON.stringify([r.failure, r.tools.map(t => t.result)]))
  })])
  const thread = await server.sent('thread/start')
  expect(thread.cwd).toBe(workspace.rootPath)
  expect(thread).not.toHaveProperty('isolatedDynamicTools')
  expect(thread).not.toHaveProperty('dynamicTools')
  open.finish('记录来自会务组。')
  const run = await engine.wait(runId)
  expect(run.status, run.failure?.message).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(server.turns).toBe(1)
})

it('runs the original native ACP session in one graph node and cancels it once', async () => {
  const steps = trace(), prompt = gate()
  const directory = await mkdtemp(join(tmpdir(), 'stage1-acp-'))
  let record = { workspaceId: 'workspace', conversationId: 'conversation', revision: 1, title: '',
    inputDraft: 'Work', inputAttachments: [], frozenContextRefs: [], messages: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] } } as unknown as ConversationRecord
  const events: ExecutionEventInput[] = []
  const options: AcpExecutionControllerOptions = {
    runs: new ExecutionRunStore(directory),
    workspaceId: record.workspaceId, conversationId: record.conversationId, cwd: directory,
    read: async () => structuredClone(record),
    update: async change => {
      const patch = change(structuredClone(record))
      if (patch) record = { ...record, ...patch, revision: record.revision + 1 }
      return structuredClone(record)
    },
    stopBuiltin: async () => undefined, append: async event => { events.push(event) },
    flush: async () => undefined, onSnapshot: () => undefined, openDocumentation: async () => undefined,
    artifactFacts: () => [], createBinding: async () => { throw new Error('no native launch') },
  }
  const controller = new AcpExecutionController(options)
  const state: AcpHostSnapshot = { selectedAgentId: 'codex', phase: 'ready', agents: [], configuration: [], authenticationMethods: [],
    pendingPermissions: [], segments: [], nativeDiskAccess: true }
  vi.spyOn(controller.host, 'snapshot', 'get').mockImplementation(() => structuredClone(state))
  onTestFinished(async () => {
    prompt.release()
    await controller.dispose()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })
  const request = vi.spyOn(controller.host, 'prompt').mockImplementation(async () => {
    await prompt.promise
    return { stopReason: 'cancelled' }
  })
  const cancel = vi.spyOn(controller.host, 'cancel').mockImplementation(async () => {
    prompt.release()
    return state
  })
  const input: AcpSendInput = { workspaceId: record.workspaceId, conversationId: record.conversationId, submissionId: 'submission-1',
    expectedRevision: 1, text: 'Work', documents: [], permission: 'read-only' }
  await controller.send(input)
  await vi.waitFor(() => expect(steps).toEqual(['acp_session']))
  await controller.operate({ action: 'cancel', workspaceId: input.workspaceId, conversationId: input.conversationId })
  expect(steps).toEqual(['acp_session'])
  expect(request).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(events.filter(e => e.type === 'run.end')).toMatchObject([{ data: { status: 'stopped' } }])
  expect(record.runIndex.externalRunIds).toHaveLength(1)
})

it('refuses an unwired controlled ACP executor at desktop send without falling back to another provider', async () => {
  const { service, workspace, packets } = await desktop()
  const listed = await service.operate({ type: 'conversations', workspaceId: workspace.workspaceId }) as ConversationRecord[]
  const conversation = listed[0]
  await expect(service.operate({
    type: 'send', workspaceId: workspace.workspaceId, conversationId: conversation.conversationId,
    submissionId: randomUUID(), text: '制作报名页，保存到 index.html',
    expectedRevision: conversation.revision, mode: 'queue', permission: 'workspace',
    brainExecutor: { kind: 'antigravity-cli', openAgentExecutor: 'antigravity-cli' },
    documents: [], attachments: [], fileContext: { references: [], openFiles: [] },
  })).rejects.toMatchObject({
    code: 'execution-executor-unavailable',
    message: '当前选择的执行器尚未在桌面端接通，本次未发送请求。',
    suggestion: expect.stringContaining('不会自动切换供应商'),
  })
  expect(packets).toHaveLength(0)
  const after = await service.operate({ type: 'conversation', workspaceId: workspace.workspaceId, conversationId: conversation.conversationId }) as ConversationRecord
  expect(after.runIndex.builtinRunIds).toHaveLength(0)
})
