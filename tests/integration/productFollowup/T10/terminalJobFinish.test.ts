// @vitest-environment node
// Settlement proof: the compute owner and its durable job receipts are real;
// the backend execution result is controlled, not a Python/runtime acceptance.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../../../src/main/workbench/execution/ExecutionEventStore'
import { executionAuditWarnings, executionCompletionIssues } from '../../../../src/main/workbench/execution/executionOutcome'
import { ComputeJobService } from '../../../../src/main/workbench/compute/ComputeJobService'
import { HostJobService } from '../../../../src/main/workbench/jobs/HostJobService'
import { DocumentDeliveryService } from '../../../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { prepareExecutionContentOutput } from '../../../../src/core/tools/ToolTargets'
import type { ComputeBackend, ComputeProcessResult } from '../../../../src/main/workbench/compute/ComputeBackend'
import { ImageGenerationService } from '../../../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../../../src/shared/workbench/modelProvider'
import { callTool, residentMcpFixture } from '../../../helpers/residentMcpFixture'

const selection: ModelSelection = { model: 'controlled', connection: { id: 'controlled', revision: 1, provider: 'controlled', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'controlled', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
function reply(request: ModelRequest, tools: Array<{ name: string; input: unknown }>, content = ''): Extract<ModelEvent, { type: 'response.completed' }> {
  for (const tool of tools) expect(request.tools?.some(value => value.name === tool.name), `Actual default catalog: ${tool.name}`).toBe(true)
  const calls = tools.map((tool, index) => ({ id: `${request.requestId}-${index}`, name: tool.name, argumentsText: JSON.stringify(tool.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId, actualModel: 'controlled', nativeResponse: {},
    finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls, assistant: { role: 'assistant', content,
      ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function lastReceipt(request: ModelRequest): any {
  const message = request.messages.filter(value => value.role === 'tool').at(-1)
  if (!message || typeof message.content !== 'string') throw new Error('A real tool receipt must reach the provider')
  return JSON.parse(message.content)
}
function namedReceipt(request: ModelRequest, name: string): any {
  const call = request.messages.filter(value => value.role === 'assistant').flatMap(value =>
    value.role === 'assistant' && Array.isArray(value.tool_calls) ? value.tool_calls.flatMap(call => {
      if (!call || typeof call !== 'object' || Array.isArray(call) || typeof call.id !== 'string') return []
      const fn = call.function
      return fn && typeof fn === 'object' && !Array.isArray(fn) && typeof fn.name === 'string' ? [{ id: call.id, name: fn.name }] : []
    }) : []).filter(value => value.name === name).at(-1)
  const message = request.messages.find(value => value.role === 'tool' && value.tool_call_id === call?.id)
  if (!message || typeof message.content !== 'string') throw new Error(`Real paired receipt required: ${name}`)
  return JSON.parse(message.content)
}
function currentDocuments(request: ModelRequest): any[] {
  const message = request.messages.at(-1)
  if (!message || typeof message.content !== 'string') throw new Error('Current canonical snapshot facts must reach the provider')
  return JSON.parse(message.content.split('\n').at(-1)!).currentDocuments
}

it.each(['same response','separate save'] as const)('completes saved current results through %s while keeping a definite intermediate rejection as audit warning',async ending=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'T10-result-settlement-'))
  const host=new DocumentHostService(path.join(directory,'documents'))
  const initial=await host.internalAPI.create({kind:'markdown',source:'原稿',resources:{assets:{},components:{}}},'result.md')
  const filename=path.join(directory,'result.md')
  const unavailable=async():Promise<never>=>{throw new Error('No export requested')}
  let requests=0,saves=0
  const deliveries=new DocumentDeliveryService({documents:{read:host.internalAPI.read,
    saveWithFact:async(id,path,identity)=>{saves++;return host.saveWithFact(id,path,identity)},lookupSave:(id,identity)=>host.lookupSave(id,identity),
    withFileLease:(id,work)=>host.registry.get(id).withFileLease(lease=>work(()=>lease.read()))},
    operations:new DocumentDeliveryOperationStore(path.join(directory,'delivery')),authorize:async()=>undefined,
    resolveSaveDestination:async({requested})=>requested,resolveExportDestination:unavailable,writer:{writeNew:unavailable,inspect:unavailable}})
  host.tools.configureHostServices({deliveries})
  const provider:ModelProvider={async *stream(request){
    requests++
    const current=currentDocuments(request)[0]
    if(requests===1){yield reply(request,[{name:'file.patch',input:{oldText:'原稿',newText:'已完成'}},{name:'file.read',input:{target:'not-an-issued-target'}},
      ...(ending==='same response'?[{name:'file.save',input:{target:current.target,destination:filename}}]:[])]);return}
    if(requests===2&&ending==='separate save'){yield reply(request,[{name:'file.save',input:{target:current.target,destination:filename}}]);return}
    expect(requests).toBe(ending==='same response'?2:3)
    yield reply(request,[],'已保存；中间错误留作诊断。')
  }}
  const contentOutput=prepareExecutionContentOutput(initial,{kind:'markdown-range',from:0,to:2})!
  const engine=new ExecutionEngine({registry:host.registry,gateway:host.tools,files:host.agentFiles,provider,
    runs:new ExecutionRunStore(path.join(directory,'runs')),events:new ExecutionEventStore({directory:path.join(directory,'events')})})
  try{
    const started=await engine.start({conversationId:'settlement',taskId:'saved-result',selection,instruction:'改完并保存正文；中间拒绝保留作警告',
      workspaceRoot:directory,permission:'workspace',documents:[{documentId:initial.documentId,writable:[{kind:'document'}],selection:[contentOutput.target]}],contentOutput})
    const ended=await engine.wait(started.runId)
    expect(ended.status,JSON.stringify(ended.failure)).toBe('completed')
    expect(ended.tools.find(tool=>tool.call.name==='file.read')?.result).toMatchObject({kind:'error',code:'invalid-target'})
    expect(requests).toBe(ending==='same response'?2:3);expect(saves).toBe(1)
    expect(await fs.readFile(filename,'utf8')).toBe('已完成')
    expect(await host.internalAPI.read(initial.documentId)).toMatchObject({dirty:false,revision:1})
    expect(executionAuditWarnings(ended)).toEqual(expect.arrayContaining([expect.objectContaining({name:'file.read',status:'failed'})]))
    expect(ended.failure).toBeUndefined()
  }finally{await engine.shutdown()}
})

it('exposes current dirty facts after saving then editing an existing document while preserving the historical save receipt and allowing an intentional unsaved finish', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-current-document-facts-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const initial = await host.internalAPI.create({ kind: 'markdown', source: '原稿', resources: { assets: {}, components: {} } }, 'answer.md')
  const filename = path.join(directory, 'answer.md')
  const unavailable = async (): Promise<never> => { throw new Error('Export is not part of this save request') }
  let saves = 0, requests = 0
  const deliveries = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read,
      saveWithFact: async (id, path, identity) => { saves++; return host.saveWithFact(id, path, identity) },
      lookupSave: (id, identity) => host.lookupSave(id, identity),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'delivery')),
    authorize: async () => undefined, resolveSaveDestination: async ({ requested }) => requested,
    resolveExportDestination: unavailable, writer: { writeNew: unavailable, inspect: unavailable },
  })
  host.tools.configureHostServices({ deliveries })
  const mcp = await residentMcpFixture({ host, directory, workspaceRoot: directory })
  mcp.ui.state = { workspaceId: 'space', activeDocumentId: initial.documentId }
  const client = await mcp.connect('current-document-facts')
  const provider: ModelProvider = { async *stream(request) {
    requests++
    const documents = currentDocuments(request)
    expect(documents).toHaveLength(1)
    const current = documents[0]
    expect(current).toMatchObject({ documentId: initial.documentId, epoch: initial.epoch, kind: 'markdown', target: expect.any(String) })
    expect(current).not.toHaveProperty('savedRevision')
    if (requests === 1) {
      yield reply(request, [{ name: 'file.save', input: { target: current.target, destination: filename } }]); return
    }
    const saved = namedReceipt(request, 'file.save')
    expect(saved).toMatchObject({ kind: 'read', data: { status: 'saved', savedRevision: 0, currentRevision: 0, dirty: false, path: filename } })
    if (requests === 2) {
      expect(current).toMatchObject({ revision: 0, dirty: false, path: filename })
      yield reply(request, [{ name: 'file.patch', input: { oldText: '原稿', newText: '保存后继续修改的正文' } }]); return
    }
    if (requests !== 3) throw new Error('Current dirty state must allow an intentional unsaved finish without another save or provider request')
    expect(lastReceipt(request)).toMatchObject({ kind: 'document-operation', result: { status: 'applied', revision: 1 } })
    expect(current).toMatchObject({ revision: 1, dirty: true, path: filename })
    const state = await callTool(client, 'workbench.state')
    expect(state.isError, JSON.stringify(state.structuredContent.result)).toBe(false)
    expect(state.structuredContent.result.data.documents).toEqual(expect.arrayContaining([
      expect.objectContaining({ documentId: current.documentId, epoch: current.epoch, revision: current.revision, dirty: current.dirty, kind: current.kind, path: current.path }),
    ]))
    yield reply(request, [], '原稿已保存；随后修改仍未保存，按要求保留。')
  } }
  const contentOutput = prepareExecutionContentOutput(initial, { kind: 'markdown-range', from: 0, to: 2 })!
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'current-save-facts', taskId: 'edit-after-save', selection,
      instruction: '先保存原稿到 answer.md，然后将正文改为保存后继续修改的正文；最后保留未保存修改并如实结束。', workspaceRoot: directory, permission: 'workspace',
      documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }], selection: [contentOutput.target] }], contentOutput })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools })).toBe('completed')
    expect(requests).toBe(3)
    expect(saves).toBe(1)
    expect(ended.tools.find(tool => tool.call.name === 'file.save')!.result).toMatchObject({ kind: 'read', data: { currentRevision: 0, dirty: false } })
    expect(await host.internalAPI.read(initial.documentId)).toMatchObject({ revision: 1, dirty: true, model: { source: '保存后继续修改的正文' } })
    expect(await fs.readFile(filename, 'utf8')).toBe('原稿')
  } finally {
    await engine.shutdown()
    await mcp.close()
    expect(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)).toBe(true)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

async function journey(pending: boolean) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-terminal-job-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const initial = await host.internalAPI.create({ kind: 'markdown', source: '原稿', resources: { assets: {}, components: {} } }, 'finish.md')
  const target = { kind: 'markdown-range' as const, from: 0, to: 2 }
  const contentOutput = prepareExecutionContentOutput(initial, target)
  expect(contentOutput).toBeTruthy()
  let backendStarts = 0, resolveProcess!: (value: ComputeProcessResult) => void
  const processResult = new Promise<ComputeProcessResult>(resolve => { resolveProcess = resolve })
  const failed: ComputeProcessResult = { exitCode: 3, stdout: '', stderr: 'diagnostic computation exited 3', truncated: false, cancelled: false, outputs: [] }
  const backend: ComputeBackend = { kind: 'pyodide', async availability() { return { available: true } }, async start() {
    backendStarts++
    if (pending) setTimeout(() => resolveProcess(failed), 650)
    else resolveProcess(failed)
    return { done: processResult, async cancel() {
      resolveProcess({ ...failed, exitCode: null, cancelled: true }); return true
    } }
  } }
  const compute = new ComputeJobService({ directory: path.join(directory, 'compute'), backend })
  const jobs = new HostJobService({ compute, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ compute, jobs })
  let requests = 0, job = ''
  const provider: ModelProvider = { async *stream(request) {
    requests++
    if (requests === 1) {
      yield reply(request, [{ name: 'file.patch', input: { oldText: '原稿', newText: '已提交正文保留，计算未成功。' } }]); return
    }
    if (requests === 2) {
      expect(namedReceipt(request, 'file.patch')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
      yield reply(request, [{ name: 'compute.run', input: { code: 'raise SystemExit(3)', outputNames: [] } }]); return
    }
    if (requests === 3) {
      const receipt = lastReceipt(request)
      expect(receipt.kind).toBe('read'); job = receipt.data.job; expect(job).toBeTruthy()
      if (pending) {
        expect(receipt.data).toMatchObject({ job })
        yield reply(request, [], '计算仍在运行，等待原作业后如实结束。')
      } else yield reply(request, [{ name: 'file.read', input: { source: 'jobs', job, waitMs: 1000 } }])
      return
    }
    if (requests === 4) {
      expect(namedReceipt(request, 'file.read')).toMatchObject({ kind: 'read', data: { kind: 'compute', jobId: job,
        status: 'failed', terminal: true, snapshot: { exitCode: 3, artifacts: [] } } })
      yield reply(request, [], '正文修改已保留；原诊断计算失败，未重新提交。'); return
    }
    throw new Error('A terminal failed job must not trigger another provider request after the final reply')
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'terminal-job', taskId: 'diagnostic', selection,
      instruction: '修改正文；计算诊断若失败，保留修改并如实结束。', workspaceRoot: directory, permission: 'workspace',
      documents: [{ documentId: initial.documentId, writable: [target], selection: [target] }], contentOutput: contentOutput! })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools })).toBe('completed')
    const waited = ended.tools.find(tool => tool.call.name === 'file.read')!
    expect(waited.call.input).toMatchObject({ job })
    expect(waited.result).toMatchObject({ kind: 'read', data: { kind: 'compute', jobId: job,
      status: 'failed', terminal: true, snapshot: { exitCode: 3, artifacts: [] } } })
    if (pending) expect(waited.origin).toBe('host')
    expect(ended.failure).toBeUndefined()
    expect(executionAuditWarnings(ended)).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'failed' })]))
    expect(requests).toBe(pending ? 3 : 4)
    expect(backendStarts).toBe(1)
    const current = await host.internalAPI.read(initial.documentId)
    expect(current).toMatchObject({ undoDepth: 1, model: { source: '已提交正文保留，计算未成功。' } })
    expect(ended.tools.filter(tool => tool.call.name === 'file.patch')).toHaveLength(1)
  } finally {
    resolveProcess({ ...failed, exitCode: null, cancelled: true })
    await engine.shutdown()
    expect(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)).toBe(true)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
}
it('finishes from a definite failed job receipt with an audit warning and no replay or extra request', () => journey(false))
it('continues a plain stop for the original running job, then finishes from its terminal receipt', () => journey(true))

it('applies a text edit and an explicit save in one tool batch using one real delivery operation', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-explicit-finish-save-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const initial = await host.internalAPI.create({ kind: 'markdown', source: '原稿', resources: { assets: {}, components: {} } }, 'answer.md')
  const filename = path.join(directory, 'answer.md')
  const unavailable = async (): Promise<never> => { throw new Error('Export is not part of this save request') }
  let saves = 0, requests = 0
  const deliveries = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read,
      saveWithFact: async (id, path, identity) => { saves++; return host.saveWithFact(id, path, identity) },
      lookupSave: (id, identity) => host.lookupSave(id, identity),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'delivery')),
    authorize: async () => undefined,
    resolveSaveDestination: async ({ requested }) => requested,
    resolveExportDestination: unavailable, writer: { writeNew: unavailable, inspect: unavailable },
  })
  host.tools.configureHostServices({ deliveries })
  const provider: ModelProvider = { async *stream(request) {
    requests++
    if (requests === 2) { yield reply(request, [], '正文已修改并保存。'); return }
    if (requests > 2) throw new Error('The successful explicit delivery needs only its final reply')
    yield reply(request, [{ name: 'file.patch', input: { oldText: '原稿', newText: '已完成并保存的正文' } },
      { name: 'file.save', input: { target: currentDocuments(request)[0].target, destination: filename } }])
  } }
  const contentOutput = prepareExecutionContentOutput(initial, { kind: 'markdown-range', from: 0, to: 2 })!
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events })
  try {
    const started = await engine.start({ conversationId: 'explicit-save', taskId: 'save', selection,
      instruction: '将正文改为已完成并保存的正文，然后保存到 answer.md。', workspaceRoot: directory, permission: 'workspace',
      documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }], selection: [contentOutput.target] }], contentOutput })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools })).toBe('completed')
    expect(requests).toBe(2)
    expect(saves).toBe(1)
    expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toMatchObject([
      { result: { kind: 'read', data: { status: 'saved', dirty: false, savedRevision: 1, currentRevision: 1, path: filename } } },
    ])
    const timeline = await events.snapshot('explicit-save')
    expect(timeline.items.find(item => item.itemId === ended.tools.find(tool => tool.call.name === 'file.save')!.callId))
      .toMatchObject({ type: 'tool', data: { toolName: 'file.save', saveStatus: 'saved', documentId: initial.documentId, revision: 1 } })
    expect(await fs.readFile(filename, 'utf8')).toBe('已完成并保存的正文')
    const reopened = await new DocumentHostService(path.join(directory, 'reopened')).internalAPI.open(filename)
    expect(reopened.model).toMatchObject({ kind: 'markdown', source: '已完成并保存的正文' })
  } finally {
    await engine.shutdown()
    expect(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)).toBe(true)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('settles a corrected text from its real canonical scope while retaining the rejected receipt as history', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-canonical-finish-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const initial = await host.internalAPI.create({ kind: 'markdown', source: '原稿', resources: { assets: {}, components: {} } }, 'answer.md')
  const originalExecute = host.tools.executeOrdinary.bind(host.tools)
  let rejected = false, requests = 0
  const execute = vi.spyOn(host.tools, 'executeOrdinary').mockImplementation(async (runId, callId, call) => {
    if (call.name === 'file.patch' && !rejected) {
      rejected = true
      return { kind: 'error', code: 'invalid-operation', message: '该内容表示需要修正' }
    }
    return originalExecute(runId, callId, call)
  })
  const provider: ModelProvider = { async *stream(request) {
    requests++
    if (requests === 3) { yield reply(request, [], '正文已按当前范围修正。'); return }
    if (requests > 3) throw new Error('The corrected canonical result needs only its final reply')
    if (requests === 2) expect(namedReceipt(request, 'file.patch')).toMatchObject({ kind: 'error', code: 'invalid-operation' })
    yield reply(request, [{ name: 'file.patch', input: { oldText: '原稿', newText: requests === 1 ? '待修正' : '修正后的正文' } }])
  } }
  const contentOutput = prepareExecutionContentOutput(initial, { kind: 'markdown-range', from: 0, to: 2 })!
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'canonical-correction', taskId: 'correct', selection,
      instruction: '将正文改为修正后的正文。', workspaceRoot: directory, permission: 'workspace',
      documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }], selection: [contentOutput.target] }], contentOutput })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools })).toBe('completed')
    expect(requests).toBe(3)
    const writes = ended.tools.filter(tool => tool.call.name === 'file.patch')
    expect(writes[0]).toMatchObject({ result: { kind: 'error', code: 'invalid-operation' } })
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject({ result: { kind: 'document-operation', result: { status: 'applied' } } })
    expect(await host.internalAPI.read(initial.documentId)).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '修正后的正文' } })
  } finally {
    execute.mockRestore()
    await engine.shutdown()
    expect(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)).toBe(true)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('retains an unknown source write receipt across a subsequent read and ends without replay', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-unknown-stop-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const initial = await host.createGlx(createGlxModel({ title: '未知写入回执' }))
  let attempts = 0, requests = 0
  const originalExecute = host.tools.executeOrdinary.bind(host.tools)
  const intercepted = vi.spyOn(host.tools, 'executeOrdinary').mockImplementation(async (runId, callId, call) => {
    if (call.name === 'file.write') {
      attempts++
      return { kind: 'error', code: 'tool-outcome-unknown', message: '模拟丢失副作用回执' }
    }
    return originalExecute(runId, callId, call)
  })
  const provider: ModelProvider = { async *stream(request) {
    requests++
    if (requests === 1) {
      yield reply(request, [{ name: 'file.write', input: { source: 'project', path: 'theme.css', mode: 'create', content: 'body { color: #123456; }' } }]); return
    }
    expect(namedReceipt(request, 'file.write')).toMatchObject({ kind: 'error', code: 'tool-outcome-unknown' })
    if (requests === 2) {
      yield reply(request, [{ name: 'file.read', input: { source: 'project', path: 'index.html' } }]); return
    }
    if (requests === 3) {
      expect(namedReceipt(request, 'file.read')).toMatchObject({ kind: 'read' })
      yield reply(request, [], '查询后仍直接结束。'); return
    }
    throw new Error('A natural exit with the same unknown operation must terminate')
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'unknown-stop', taskId: 'unknown-insert', selection,
      instruction: '写入工程样式并确认交付结果。', workspaceRoot: directory, permission: 'workspace',
      documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' },
        { kind: 'course-surface', surfaceId: 'start' }] }] })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify({ failure: ended.failure, tools: ended.tools })).toBe('partial')
    expect(ended.failure).toBeUndefined()
    expect(executionCompletionIssues(ended)).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'unknown', name: 'file.write' }), expect.objectContaining({ status: 'unverified', name: '交付' })]))
    expect(attempts).toBe(1)
    expect(requests).toBe(3)
    expect(await host.internalAPI.read(initial.documentId)).toMatchObject({ revision: 0 })
  } finally {
    intercepted.mockRestore()
    await engine.shutdown()
    expect(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)).toBe(true)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
