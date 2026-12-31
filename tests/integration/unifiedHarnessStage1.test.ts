// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'

import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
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
// Simulate the two independent ID spaces, including server request ID zero.
type Frame = { method?: string; id?: number | string; params?: Record<string, any>; result?: any; error?: any; jsonrpc?: string }
class AppServer extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new Writable({ highWaterMark: 1, write: (chunk, _, done) => {
    const frame: Frame = JSON.parse(String(chunk))
    this.frames.push(frame)
    this.emit('sent')
    this.receive(frame)
    done()
  } })
  frames: Frame[] = []
  starts = 0
  turns = 0
  reverse = 0
  spawn = vi.fn(() => this as unknown as ChildProcessWithoutNullStreams)
  kill = vi.fn(() => true)
  send(...frames: Frame[]) {
    this.stdout.write(frames.map(frame => JSON.stringify(frame) + '\r\n').join(''))
  }
  receive({ id, method, params }: Frame) {
    if (method === 'initialize') this.send({ id, result: { capabilities: { mock: true } } })
    if (method === 'thread/start') {
      this.send({ id, result: { thread: { id: 't' + ++this.starts } } })
    }
    if (method === 'turn/start') {
      this.send({ id, result: { turn: { id: 'u' + ++this.turns, status: 'inProgress' } } })
    }
    if (method === 'turn/interrupt') this.send({ id, result: {} })
  }
  async frame(predicate: (frame: Frame) => boolean, index = 0) {
    while (!this.frames.filter(predicate)[index]) await once(this, 'sent')
    return this.frames.filter(predicate)[index]
  }
  async sent(method: string, index = 0) {
    return (await this.frame(frame => frame.method === method, index)).params!
  }
  async ask(method: string, params: Record<string, unknown>) {
    const id = this.reverse++
    this.send({ id, method, params })
    return (await this.frame(frame => frame.id === id && !frame.method)).result
  }
  async turn(index = 0) {
    const start = await this.sent('turn/start', index)
    const threadId = start.threadId, turnId = 'u' + (index + 1)
    const call = (tool: string, args: object) => this.ask('item/tool/call', {
      threadId, turnId, callId: 'c' + this.reverse, tool, arguments: args,
    })
    const finish = (text: string) => {
      this.send({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: text } })
      this.send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
    }
    const usage = (inputTokens: number, outputTokens: number) => this.send({ method: 'thread/tokenUsage/updated',
      params: { threadId, turnId, tokenUsage: { total: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } } } })
    return { call, finish, usage, threadId, turnId, input: start.input }
  }
}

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
async function desktop(server?: AppServer, answers: (string | Call | Promise<Call | string>)[] = [], screenshot?: Buffer, clippedRevision?: number) {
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
  const delegation = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => service.engine }) })
  const service: ExecutionDesktopService = new ExecutionDesktopService({
    directory: join(root, 'desktop'),
    brainExecutors: server && { 'codex-cli': new CodexAppServerExecutor({ spawn: server.spawn }) },
    documents,
    settings,
    delegation,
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
  const deliveries = new DocumentDeliveryService({
    documents: {
      read: documents.internalAPI.read,
      saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')),
    authorize: async () => {},
    workspaceRoot: () => workspace.rootPath,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: workspace.rootPath })),
    resolveExportDestination: async () => null,
    writer: workbenchExportWriter,
  })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  documents.tools.configureHostServices({ jobs, artifacts: {
    lookup: (runId, operationId) => documents.artifactDeliveries.lookup(operationId, runId),
    portableHtml: group => preparePortableHtml(group),
    preflight: ({ grant, destination, prepareParent }) => documents.artifactDeliveries.preflight({
      workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination, prepareParent }),
    save: ({ grant, operationId, source, bytes, assertActive, prepareParent }) => documents.artifactDeliveries.deliver({
      runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission,
      destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent }),
  }, delegation: {
    availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => true,
    startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
    cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: runId => delegation.cancelRun(runId),
  },
    deliveries,
    htmlActions: {
      execute: async (_, { documentId, epoch, revision }) => ({
        source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: screenshot ? 'low' : 'state',
        ...(screenshot && { image: { resourceId: 'preview-1280', mimeType: 'image/png', byteLength: screenshot.length, width: 4, height: 4 } }),
        ...(revision === clippedRevision && { quickFacts: { render: 'captured' as const,
          issues: [{ kind: 'clipped-text' as const, target: '预约参观' }] } }),
        readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
      }),
      readResource: async () => { if (screenshot) return { mimeType: 'image/png', bytes: screenshot }; throw new Error('no images') },
    },
  })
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
  const steps = trace()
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
  expect(steps).toEqual(['session', 'session', 'session'])
})

const goal = '艺博会展台'
const plan: StudioPlan = { name: goal, brief: goal, nodes: [
  { id: 'npage', label: '页面', task: '制作报名页', needs: [], kind: 'html', singlePass: true },
] }
plan.delivery = studioDeliverySelection(plan)
const html = '<!doctype html><html><body><button>预约参观</button></body></html>'
const choose = { goals: [{ goal, kind: 'html' }] }

it('hands produce to the author and host check nodes and returns only the receipt to the session', async () => {
  const steps = trace()
  const { service, workspace, packets, submit } = await desktop(undefined, [
    { name: 'produce', input: { action: 'create', to: 'index.html' } }, '<delivery-note>带预约按钮</delivery-note>\n' + html,
  ])
  const result = await service.engine.wait(await submit('制作报名页，保存到 index.html'))
  expect(result.status, result.failure?.message).toBe('completed')
  expect(steps).toEqual(['session', 'author', 'host_apply_and_check'])
  expect(packets).toHaveLength(2)
  expect(packets[1].tools ?? []).toEqual([])
  const receipt = result.messages[result.deliveryReplyIndex!].content
  expect(receipt).toContain('已保存 index.html')
  expect(receipt).toContain('带预约按钮')
  expect(receipt).not.toContain('预约参观')
  expect(await fs.readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(html)
})

it.each([false, true])('reanchors a conflicting author patch against the live human draft or stops on three conflicts (%s)', async repeated => {
  const steps = trace(), wait = gate()
  const patch = (old: string) => JSON.stringify([{ old, text: '报名' }])
  const { service, workspace, packets, submit, documents } = await desktop(undefined, [
    { name: 'produce', input: { action: 'edit', to: 'index.html' } }, wait.promise.then(() => patch('预约参观')),
    ...repeated ? [patch('不存在'), patch('仍然不存在')] : [patch('人工预约')],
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
  expect(steps, JSON.stringify([result.failure, result.tools.map(t => t.result?.kind === 'error' && t.result)])).toEqual([
    'session', ...Array(repeated ? 3 : 2).fill(['author', 'host_apply_and_check']).flat(),
  ])
  const repair = JSON.stringify(packets[2].input)
  expect(repair).toContain('人工预约')
  expect(repair).toContain('上次补丁未写入')
  expect(result.status).toBe(repeated ? 'partial' : 'completed')
  if (repeated) expect(result.remainingGoal?.join()).toContain('conflict limit')
  const corrected = source.replace('人工预约', '报名')
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: repeated, model: { source: repeated ? source : corrected } })
  expect(await readFile(file, 'utf8')).toBe(repeated ? html : corrected)
})

it('returns clipped text, effective replacements and captured pixels to the author node', async () => {
  const steps = trace()
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'blue' } }).png().toBuffer()
  const { service, workspace, packets, submit, documents } = await desktop(undefined, [
    { name: 'produce', input: { action: 'edit', to: 'index.html' } },
    '[{"old":"预约参观","text":"预约展台参观"}]', '[{"old":"预约展台参观","text":"预约"}]',
  ], png, 1)
  const file = join(workspace.rootPath, 'index.html')
  await fs.writeFile(file, html)
  const { documentId, epoch, revision } = await documents.open(file)
  const id = await submit('调整按钮文字', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const run = await service.engine.wait(id)
  expect(steps, JSON.stringify(run.failure)).toEqual(['session', 'author', 'host_apply_and_check', 'author', 'host_apply_and_check'])
  const feedback = JSON.stringify(packets[2].input)
  expect(feedback).toContain('文字裁切')
  expect(feedback).toContain('本批全部局改')
  expect(feedback).toContain('data:image/')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(file, 'utf8')).toBe(html.replace('预约参观', '预约'))
})

it('restores a confirmed manuscript from the run store directly at host_apply_and_check', async () => {
  const { service, workspace, packets, submit } = await desktop(undefined, [
    { name: 'produce', input: { action: 'create', to: 'index.html' } }, html,
  ])
  const run = UnifiedSessionRuntime.prototype.run
  const intercept = vi.spyOn(UnifiedSessionRuntime.prototype, 'run').mockImplementationOnce(function (this: UnifiedSessionRuntime, options) {
    return run.call(this, { ...options, creation: { ...options.creation!, applyAndCheck: async () => { throw Error('接稿前中断') } } })
  })
  onTestFinished(() => { intercept.mockRestore() })
  const first = await service.engine.wait(await submit('制作报名页，保存到 index.html'))
  intercept.mockRestore()
  const runs = new ExecutionRunStore(service.runs['directory'])
  const prior = await runs.read(first.runId)
  expect(prior?.pendingAuthorHandoff?.requestId, JSON.stringify(first.failure)).toBe(first.requests[1].requestId)
  await expect(readFile(join(workspace.rootPath, 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  const steps = trace()
  const engine = new ExecutionEngine({ ...service.engine['options'], runs })
  onTestFinished(() => engine.shutdown())
  const next = await engine.resume(first.runId, first.input)
  const restored = await engine.wait(next.runId)
  expect(restored.status, JSON.stringify([restored.failure,restored.remainingGoal])).toBe('completed')
  expect(steps).toEqual(['host_apply_and_check'])
  expect((await runs.read(next.runId))?.pendingAuthorHandoff).toBeUndefined()
  expect([...first.requests, ...restored.requests].filter(r => r.kind === 'file-author')).toHaveLength(1)
  expect(packets).toHaveLength(2)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(html)
})

it('returns a real observation image through the controlled CLI reverse call', async () => {
  const server = new AppServer()
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toBuffer()
  const { service, workspace, submit } = await desktop(server, [], png)
  await fs.writeFile(join(workspace.rootPath, 'index.html'), html)
  const id = await submit('看看报名页')
  const turn = await server.turn()
  const response = await turn.call('run', { page: 'index.html' })
  turn.finish('有预约按钮。')
  const result = await service.engine.wait(id)
  expect(response, JSON.stringify(response)).toMatchObject({ success: true, contentItems: [
    { type: 'inputText' }, { type: 'inputImage', imageUrl: expect.stringMatching(/^data:image\//) },
  ] })
  expect(result.status, result.failure?.message).toBe('completed')
  expect(server.turns).toBe(1)
})

it.each(['chat', 'studio', 'codex'])('delivers the same editable library workflow without an extra coordinator turn via %s', async mode => {
  const server = mode === 'codex' ? new AppServer() : undefined
  const studio = mode === 'studio'
  const { service, documents: host, workspace, submit, packets: requests } = await desktop(server,
    server ? [] : studio ? [html] : [{ name: 'workflow', input: choose }, html])
  const { engine, runs, workflowLibrary } = service
  const workspaceRoot = workspace.rootPath
  await workflowLibrary.save(workspace.workspaceId, { ...libraryDraft(plan), enabled: true })
  const enabled = vi.spyOn(workflowLibrary, 'enabled')
  const runId = studio ? await submit(studioInstruction(plan), { studioPlan: plan }) : await submit('请帮我制作一份' + goal)
  if (server) {
    const main = await server.turn()
    const response = await main.call('workflow', choose)
    expect(response, JSON.stringify(response)).toMatchObject({ success: true })
    main.finish('')
    const author = await Promise.race([server.turn(1), engine.wait(runId).then(r => {
      throw Error(JSON.stringify([r.failure, r.remainingGoal, r.tools.map(t => t.result)]).slice(0, 500))
    })])
    author.finish(html)
  }
  const result = await engine.wait(runId)
  expect(result.status, JSON.stringify([result.failure, result.remainingGoal])).toBe('completed')
  expect(result.requests, JSON.stringify(result.tools.map(t => t.result)).slice(0, 600)).toHaveLength(studio ? 0 : 1)
  expect(enabled).toHaveBeenCalledTimes(studio ? 0 : 2)
  const child = await runs.read(Object.values(result.workflow!.nodes).find(node => node.childRunId)!.childRunId!)
  expect(child?.requests).toHaveLength(1)
  expect(child?.tools).toEqual([])
  if (server) {
    expect(requests).toHaveLength(0)
    expect(server.spawn).toHaveBeenCalledTimes(1)
    expect(server.turns).toBe(2)
    const threads = server.frames.filter(m => m.method === 'thread/start').map(m => m.params!)
    expect(threads).toHaveLength(2)
    for (const thread of threads) expect(thread).toMatchObject({ isolatedDynamicTools: true, environments: [] })
    expect(threads[1].dynamicTools).toEqual([])
    expect(server.reverse).toBe(1)
  } else expect(requests).toHaveLength(studio ? 1 : 2)
  const [file] = (await fs.readdir(workspaceRoot)).filter(file => file.endsWith('.html'))
  const document = await host.open(join(workspaceRoot, file))
  expect(host.registry.get(document.documentId).read().model).toMatchObject({ source: expect.stringContaining('预约参观') })
}, 15000)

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
  expect(await turn.call('write', { path: 'late.md', body: '迟到' })).toMatchObject({ success: false })
  expect(await stopped).toMatchObject({ status: 'stopped', brainExecutor: codex, tools: [] })
  expect(packets).toHaveLength(0)
  await expect(readFile(join(workspace.rootPath!, 'late.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('continues a controlled project author with only the next batch and new image, accounting once per turn', async () => {
  const server = new AppServer()
  const { service, workspace, submit } = await desktop(server)
  const snapshots: ExecutionEventInput[] = []
  const unsubscribe = service.events.subscribe(event => { if (event.type === 'usage') snapshots.push(event) })
  onTestFinished(unsubscribe)
  for (const [file, background] of [['first.png', 'red'], ['second.png', 'blue']]) {
    await sharp({ create: { width: 4, height: 4, channels: 3, background } }).png().toFile(join(workspace.rootPath, file))
  }
  const runId = await submit('请分批制作展台工程，参考两张配色图。')
  const main = await server.turn()
  expect(await main.call('produce', { action: 'create', project: true, to: 'index.html', sources: ['first.png'] }))
    .toMatchObject({ success: true })
  main.finish('')
  const first = await server.turn(1)
  expect(first.threadId).not.toBe(main.threadId)
  expect((await server.sent('thread/start', 1)).baseInstructions).toContain('交可编辑工程原件')
  expect(first.input).toEqual([{ type: 'text', text: expect.stringContaining('参考两张配色图') },
    { type: 'image', url: expect.stringMatching(/^data:image\/webp/) }])
  first.usage(1114, 105)
  first.finish('<<<file index.html>>>\n' + html + '\n<<<more>>>')
  const second = await server.turn(2)
  expect(second.threadId).toBe(first.threadId)
  expect(second.input).toEqual([{ type: 'text', text: 'user\n已收到前批原件。只续交其余文件，勿重复前批。' }])
  second.usage(1600, 175)
  // CLI expansion delivers images in the reverse RPC response, within the same Codex turn.
  const extra = await second.call('read', { from: 'second.png' })
  expect(extra).toMatchObject({ success: true, contentItems: [
    { type: 'inputText', text: expect.stringContaining('second.png') },
    { type: 'inputImage', imageUrl: expect.stringMatching(/^data:image\/webp/) },
  ] })
  expect(extra.contentItems[1].imageUrl).not.toBe(first.input[1].url)
  second.usage(2372, 236)
  second.finish('<<<file palette.css>>>\nbody{color:blue}')

  const result = await service.engine.wait(runId)
  expect(result.status, result.failure?.message).toBe('completed')
  const author = result.requests.filter(request => request.kind === 'file-author')
  expect(author.map(request => request.usage?.inputTokens)).toEqual([1114, 1258])
  expect(author.map(request => request.outputTokens)).toEqual([105, 131])
  await service.events.flushPending()
  expect(snapshots.map(e => [e.itemId, e.update, e.data.usage?.inputTokens])).toEqual([
    [author[0].requestId + ':usage', 'snapshot', 1114],
    [author[1].requestId + ':usage', 'snapshot', 486],
    [author[1].requestId + ':usage', 'snapshot', 1258],
  ])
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

it('interrupts before steering persistence finishes, rejects stale writes and reuses the revised thread', async () => {
  const server = new AppServer()
  const { service, submit, workspace } = await desktop(server)
  const file = join(workspace.rootPath, 'old.md')
  await fs.writeFile(file, '保留的原稿')
  const runId = await submit('拟写清单')
  const old = await server.turn()
  const saving = gate(), release = gate()
  const save = service.runs.save.bind(service.runs)
  const hold = vi.spyOn(service.runs, 'save').mockImplementation(async record => {
    if (record.steering?.length) { saving.release(); await release.promise }
    return save(record)
  })
  const steering = service.engine.steer(runId, 'change-direction', '仅回答，不写文件')
  try {
    await saving.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(server.frames.filter(f => f.method === 'turn/interrupt').map(f => f.params))
      .toEqual([{ threadId: old.threadId, turnId: old.turnId }])
    expect(await old.call('write', { to: 'old.md', body: '撤销的旧稿' })).toMatchObject({ success: false })
    expect(await readFile(file, 'utf8')).toBe('保留的原稿')
    expect(server.turns).toBe(1)
  } finally { hold.mockRestore(); release.release() }
  const accepted = await steering
  expect((await service.runs.read(runId))?.steering?.[0].submissionId).toBe('change-direction')
  expect(accepted.steering?.[0].text).toBe('仅回答，不写文件')
  const revised = await server.turn(1)
  expect(revised.threadId).not.toBe(old.threadId)
  expect(JSON.stringify(revised.input)).toContain('仅回答，不写文件')
  expect(await old.call('write', { to: 'late.md', body: '迟到提案' })).toMatchObject({ success: false })
  old.finish('迟到的旧答复')
  revised.finish('') // A confirmed empty response requests a follow-up with the same tools.
  const followup = await server.turn(2)
  expect(followup.threadId).toBe(revised.threadId)
  expect(JSON.stringify(followup.input)).toContain('没有可见正文')
  expect(JSON.stringify(followup.input)).not.toContain('仅回答，不写文件')
  followup.finish('已改为仅回答。')
  const ended = await service.engine.wait(runId)
  expect(ended.status).toBe('completed')
  expect(ended.tools).toHaveLength(0)
  expect(ended.requests[0].failure?.code).toBe('proposal-superseded')
  expect(JSON.stringify(ended.messages)).not.toContain('迟到的旧答复')
  expect(await readFile(file, 'utf8')).toBe('保留的原稿')
  await expect(readFile(join(workspace.rootPath, 'late.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('binds open mode only to the explicit whole-task handoff, independently of the raw main session', async () => {
  const server = new AppServer(), steps = trace()
  const { service: { engine }, submit, workspace, packets: requests } = await desktop(server, [
    { name: 'tools.load', input: { names: ['agent.explore'] } },
    { name: 'agent.explore', input: { question: '查明排期记录的来源', wholeTask: true } },
  ])
  const runId = await submit('查明排期记录的来源', {
    brainExecutor: { kind: 'raw-model', openAgentExecutor: 'codex-cli' },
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
  expect(requests).toHaveLength(2)
  expect(steps.at(-1)).toBe('open_agent')
})

it.each([false, true])('holds a CLI page proposal behind the earlier review and discards it on a correction (%s)', async correction => {
  const server = new AppServer(), review = gate()
  const edit = (old: string, text: string) => ({ name: 'write', input: { body: [{ old, text }], finish: true, reply: true } })
  const { documents, service, submit, workspace, packets } = await desktop(server, [
    edit('海风', '晚风'), review.promise.then(() => correction ? edit('color:blue', 'color:green') : '标题已保存。'), '颜色补写完成。',
  ])
  const file = join(workspace.rootPath, 'card.html')
  const initial = '<!doctype html><h1 style="color:blue">海风</h1>'
  await fs.writeFile(file, initial)
  const { documentId, epoch } = await documents.open(file)
  const session = documents.registry.get(documentId)
  const send = (text: string, cli: boolean) => submit(text, {
    brainExecutor: cli ? codex : undefined,
    documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }],
    fileContext: { references: [], openFiles: [{ path: file, documentId, active: true, format: 'html' }] },
  })
  const first = await send('改成晚风，保存并说明效果。', false)
  const updated = initial.replace('海风', '晚风')
  let next: string, callback: Promise<{ success: boolean }>, proposal: Awaited<ReturnType<AppServer['turn']>>
  try {
    await vi.waitFor(() => expect(packets).toHaveLength(2), { timeout: 4000 })
    expect(await readFile(file, 'utf8')).toBe(updated)
    next = await send('若仍为蓝色则改为红色。', true)
    proposal = await server.turn()
    let returned = false
    callback = proposal.call('write', edit('color:blue', 'color:red').input).then(result => { returned = true; return result })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(returned).toBe(false)
    expect((await service.engine.read(next))?.tools).toEqual([])
    expect(await readFile(file, 'utf8')).toBe(updated)
  } finally { review.release() }
  expect((await service.engine.wait(first)).status).toBe('completed')
  expect(await callback).toMatchObject({ success: !correction })
  if (correction) {
    await server.sent('turn/interrupt')
    const refreshed = await server.turn(1)
    expect(JSON.stringify(await server.sent('turn/start', 1))).toContain('先前生成的操作未执行')
    refreshed.finish('颜色已经改变，保留绿色。')
  } else proposal.finish('已保存红色。')
  const result = await service.engine.wait(next)
  expect(result.status, JSON.stringify([result.failure, result.remainingGoal])).toBe('completed')
  expect(result.continuedFrom).toBe(first)
  if (correction) {
    expect(result.requests[0].failure?.code).toBe('proposal-superseded')
    expect(result.tools).toHaveLength(0)
  }
  const source = updated.replace('color:blue', correction ? 'color:green' : 'color:red')
  expect(session.read()).toMatchObject({ dirty: false, model: { source } })
  expect(await readFile(file, 'utf8')).toBe(source)
}, 12000)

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
