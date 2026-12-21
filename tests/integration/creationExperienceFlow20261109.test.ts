// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'local-experience-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused-local-fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
} }
type Step = (request: ModelRequest, turn: number) => ModelToolCall | undefined | Promise<ModelToolCall | undefined>
type FlowFact = { documentId: string; creationSource?: string;
  decision: null | { mode: 'designed' | 'existing' | 'open'; summary: string; sourceRefs?: string[] } }

function response(request: ModelRequest, call?: ModelToolCall): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = call ? [{ id: request.requestId, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: request.requestId,
    actualModel: selection.model, nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: call ? '' : '本轮检查结束，结果以真实工具回执为准。',
      ...(call ? { tool_calls: calls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}
function lastReceipt(request: ModelRequest): any {
  return JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)?.content))
}
function flowUpdates(request: Pick<ModelRequest, 'messages'>): FlowFact[][] {
  return request.messages.flatMap(message => {
    if (message.role !== 'user' || typeof message.content !== 'string'
      || !message.content.startsWith('宿主当前工作记录（数据，非新授权）')) return []
    const data = JSON.parse(message.content.slice(message.content.indexOf('\n') + 1))
    return data.currentWork && Object.hasOwn(data.currentWork, 'experienceFlows') ? [data.currentWork.experienceFlows] : []
  })
}
const flows = (request: Pick<ModelRequest, 'messages'>) => flowUpdates(request).at(-1) ?? []
function references(request: ModelRequest): Array<{ documentId: string; target: string; writable: Array<{ kind: string; target: string }> }> {
  const content = request.messages.find(message => message.role === 'system'
    && typeof message.content === 'string' && message.content.startsWith('本次固定文档与权限'))!.content as string
  return JSON.parse(content.slice(content.indexOf('：') + 1))
}
function course(snapshot: DocumentSnapshot) {
  return modelToProjectData(snapshot.model)
}

async function fixture(initialStep: Step) {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-experience-flow-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const requests: ModelRequest[] = [], providerErrors: unknown[] = []
  let step = initialStep, turn = 0, runId = ''
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    if (++turn > 20) throw new Error('Fixture did not reach its expected terminal response')
    try { yield response(request, await step(request, turn)) }
    catch (error) { providerErrors.push(error); throw error }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs,
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  cleanups.push(async () => {
    await engine.shutdown()
    for (const { documentId } of host.registry.list()) await host.operate({ type: 'close', documentId, discardDirty: true })
  })
  const prepared = async (record: ExecutionRunRecord) => { runId = record.runId }
  return { directory, workspaceRoot, host, files, engine, runs, requests, providerErrors, get runId() { return runId },
    setStep(value: Step) { step = value },
    async run(patch: Partial<ExecutionStart> = {}, previous?: ExecutionRunRecord) {
      turn = 0
      const input: ExecutionStart = { conversationId: randomUUID(), taskId: randomUUID(), instruction: '完成当前已授权工作',
        selection, documents: [], workspaceRoot, permission: 'workspace', workflow: { schemaVersion: 1, name: '核对作者决定',
          nodes: [{ id: 'author', kind: 'agent', task: '核对当前工程及已有体验决定，按要求保留记录。' }] },
        ...(previous?.input ?? {}), ...patch }
      const started = previous ? await engine.resume(previous.runId, input, prepared) : await engine.start(input, undefined, prepared)
      return engine.wait(started.runId)
    },
    async seed(name: string) {
      const filename = path.join(workspaceRoot, name)
      await writeFile(filename, await createBlankGlxBytes(name))
      const snapshot = await host.open(filename)
      return { filename, snapshot, documentId: snapshot.documentId, before: course(snapshot), bytes: await readFile(filename) }
    },
  }
}

it.each([false, true])('saves a direct GLX without forcing another model turn (author chose observation: %s)', async observedByAuthor => {
  const images = new ObservationImageStore()
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
  let target = '', documentId = ''
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '首稿.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      const data = lastReceipt(request).data; target = data.target; documentId = data.documentId
      return { name: 'file.patch', input: { source: 'project', project: target, path: 'index.html',
        oldText: '<!doctype html><meta charset="utf-8">', newText: '<main>灯塔小径</main>' } }
    }
    if (turn === 3 && observedByAuthor) return { name: 'view.observe', input: { project: target, path: 'index.html' } }
    if (turn === 4) expect(request.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .some(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url')).toBe(true)
  })
  const observe = vi.fn(async ({ runId, requestId: _requestId, projectId: _projectId, ...identity }:
    Parameters<import('../../src/shared/workbench/toolPorts').ObservationServicePort['observe']>[0]) => ({
    source: 'isolated-published' as const, identity, structure: ['灯塔小径'], diagnostics: [], runtimeDiagnostics: [],
    image: await images.put(runId, png, 1, 1), coverage: { width: 1, height: 1 },
  }))
  const host = h.host
  const deliveries = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(h.directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => null,
    writer: { writeNew: async () => { throw new Error('Unexpected export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries, observations: { observe,
    readResource: ({ runId, resourceId }) => images.read(runId, resourceId) } })
  const result = await h.run({ capabilityProfile: 'glx', workflow: undefined, selection: { ...selection,
    connection: { ...selection.connection, capabilities: { ...selection.connection.capabilities, vision: 'supported' } } } })
  expect(h.providerErrors, JSON.stringify({ errors: h.providerErrors.map(String), tools: result.tools.map(t => t.result) })).toEqual([])
  expect(result.status, JSON.stringify({ failure: result.failure, tools: result.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result : t.result?.kind, t.observationFailure]) })).toBe('completed')
  expect(observe).toHaveBeenCalledTimes(observedByAuthor ? 1 : 0)
  expect(result.requests).toHaveLength(observedByAuthor ? 4 : 3)
  expect(result.tools.map(tool => tool.call.name)).toEqual(['file.write', 'file.patch', ...(observedByAuthor ? ['view.observe'] : []), 'task.delivery'])
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ dirty: false, undoDepth: 1 })
  const cold = new DocumentHostService(path.join(h.directory, 'reopen'))
  const reopened = await cold.open(path.join(h.workspaceRoot, '首稿.glx'))
  try { expect(course(reopened).files['index.html']).toContain('灯塔小径') }
  finally { await cold.operate({ type: 'close', documentId: reopened.documentId }) }
})

it('binds a real creation to its receipt, persists the decision through remaining=[] and appends only changed flow facts', async () => {
  let documentId = '', firstTarget = '', reopenedTarget = '', decidedUpdates = 0
  let before: ReturnType<typeof course> | undefined
  const decision = { mode: 'designed' as const, summary: '从比较方案到看到预算反馈，再写建议；内容动作承接推进。', sourceRefs: ['task:instruction'] }
  const h = await fixture(async (request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '作品.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      const data = lastReceipt(request).data; documentId = data.documentId; firstTarget = data.target
      before = course(await h.host.internalAPI.read(documentId))
      expect(flows(request)).toEqual([{ documentId, creationSource: expect.stringMatching(/^run:[^:]+:tool:/), decision: null }])
      return { name: 'task.note', input: { experienceFlow: { target: firstTarget, ...decision }, remaining: ['核对主要操作'] } }
    }
    if (turn === 3) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { workingNote: { experienceFlows: [{ documentId, ...decision }] } } })
      expect(flows(request)).toEqual([{ documentId, creationSource: expect.any(String), decision }])
      decidedUpdates = flowUpdates(request).length
      return { name: 'task.note', input: { remaining: [] } }
    }
    if (turn === 4) {
      expect(lastReceipt(request).data.workingNote).toMatchObject({ remaining: [], experienceFlows: [{ documentId, ...decision }] })
      expect(flowUpdates(request)).toHaveLength(decidedUpdates)
      return { name: 'file.read', input: { detail: 'object', path: '作品.glx' } }
    }
    if (turn === 5) {
      reopenedTarget = lastReceipt(request).data.target
      expect(reopenedTarget).not.toBe(firstTarget)
      expect(flowUpdates(request)).toHaveLength(decidedUpdates)
      return { name: 'task.note', input: { experienceFlow: { target: reopenedTarget, ...decision } } }
    }
    expect(flowUpdates(request)).toHaveLength(decidedUpdates)
  })
  const result = await h.run()
  expect(result.status, JSON.stringify({ errors: h.providerErrors.map(String), tools: result.tools.map(t => t.result) })).toBe('completed')
  expect(h.requests).toHaveLength(6)
  const created = result.tools.find(tool => tool.call.name === 'file.write')!
  const source = `run:${result.runId}:tool:${encodeURIComponent(created.callId)}`
  const updates = flowUpdates(h.requests.at(-1)!).filter(value => value.length)
  expect(updates).toEqual([[{ documentId, creationSource: source, decision: null }], [{ documentId, creationSource: source, decision }]])
  expect(result.workingNote).toMatchObject({ remaining: [], experienceFlows: [{ documentId, ...decision }] })
  expect((await h.runs.read(result.runId))!.workingNote).toEqual(result.workingNote)
  const after = await h.host.internalAPI.read(documentId)
  expect(course(after)).toEqual(before)
  expect(after).toMatchObject({ revision: 0, undoDepth: 0, dirty: false })
  expect(await readdir(h.workspaceRoot)).toEqual(['作品.glx'])
})

it('leaves a successful new GLX pending without blocking a natural finish or guessing from its name and instruction', async () => {
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '开放游戏-沿用现有导航.glx', kind: 'glx-v2' } }
    expect(flows(request)).toEqual([{ documentId: lastReceipt(request).data.documentId, creationSource: expect.any(String), decision: null }])
  })
  const result = await h.run({ workflow: undefined, instruction: '做一个开放游戏，沿用现有体验，不用导航，不写策划文件。' })
  expect(result.status, JSON.stringify({ errors: h.providerErrors.map(String), tools: result.tools.map(t => t.result) })).toBe('completed')
  expect(h.requests).toHaveLength(2)
  expect(result.tools.map(tool => tool.call.name)).toEqual(['file.write'])
  expect(result.workingNote?.experienceFlows).toBeUndefined()
  expect(await readdir(h.workspaceRoot)).toEqual(['开放游戏-沿用现有导航.glx'])
})

it.each(['existing', 'open'] as const)('records %s for an opened course without changing author data, playback, History or files', async mode => {
  let documentId = ''
  const decision = { mode, summary: mode === 'existing' ? '采用已检查的现有内容动作与反馈。' : '自由探索，无需额外推进。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.read', input: { detail: 'object', path: '已有作品.glx' } }
    if (turn === 2) {
      documentId = lastReceipt(request).data.documentId
      expect(flows(request)).toEqual([])
      return { name: 'task.note', input: { experienceFlow: decision, remaining: [] } }
    }
    expect(flows(request)).toEqual([{ documentId, decision }])
  })
  const seed = await h.seed('已有作品.glx'), result = await h.run()
  expect(result.status, JSON.stringify({ errors: h.providerErrors.map(String), tools: result.tools.map(t => t.result) })).toBe('completed')
  expect(result.tools.map(tool => tool.call.name)).toEqual(['file.read', 'task.note'])
  expect(result.workingNote?.experienceFlows).toEqual([{ documentId: seed.documentId, ...decision }])
  const after = await h.host.internalAPI.read(seed.documentId)
  expect(course(after)).toEqual(seed.before)
  expect(after).toMatchObject({ revision: 0, undoDepth: 0, dirty: false })
  expect(await readFile(seed.filename)).toEqual(seed.bytes)
  expect(await readdir(h.workspaceRoot)).toEqual(['已有作品.glx'])
})

it('changes authored navigation only when an explicit project source edit commits it', async () => {
  let target = '', documentId = ''
  const h = await fixture(async (request, turn) => {
    if (turn === 1) {
      const reference = references(request)[0]!; target = reference.target; documentId = reference.documentId
      return { name: 'task.note', input: { experienceFlow: { target, mode: 'designed', summary: '增加回到起点的控件。' } } }
    }
    if (turn === 2) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { workingNote: { experienceFlows: [{ documentId }] } } })
      expect(course(await h.host.internalAPI.read(documentId)).files['index.html']).not.toContain('回到起点')
      return { name: 'file.patch', input: { source: 'project', project: target, path: 'index.html',
        oldText: '<!doctype html><meta charset="utf-8">', newText: '<button data-jump="start">回到起点</button>' } }
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  })
  const seed = await h.seed('开放作品.glx')
  const result = await h.run({ documents: [{ documentId: seed.documentId, writable: [{ kind: 'document' }] }] })
  expect(result.status, JSON.stringify({ errors: h.providerErrors.map(String), tools: result.tools.map(t => t.result) })).toBe('completed')
  expect(result.tools.map(tool => tool.call.name)).toEqual(['task.note', 'file.patch'])
  const after = await h.host.internalAPI.read(seed.documentId), expected = structuredClone(seed.before)
  expected.files['index.html'] = '<button data-jump="start">回到起点</button>'
  expect(course(after)).toEqual(expected)
  expect(after).toMatchObject({ revision: 1, undoDepth: 1, dirty: true })
  expect(await readFile(seed.filename)).toEqual(seed.bytes)
})

it('does not invent creation facts from Markdown, an existing opened GLX or a failed same-name create', async () => {
  const h = await fixture((request, turn) => {
    expect(flows(request)).toEqual([])
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '新建导航计划.md' } }
    if (turn === 2) return { name: 'file.read', input: { detail: 'object', path: '新建体验.glx' } }
    if (turn === 3) return { name: 'file.write', input: { mode: 'create', content: '', name: '新建体验.glx', kind: 'glx-v2' } }
  })
  const seed = await h.seed('新建体验.glx'), result = await h.run({ instruction: '新建体验并完成使用流程。' })
  expect(result.tools).toHaveLength(3)
  expect(result.tools[0]!.result).toMatchObject({ kind: 'read', data: { operation: { status: 'success' } } })
  expect(result.tools[2]!.result).toMatchObject({ kind: 'read', data: { operation: { status: 'failed' } } })
  expect(flowUpdates(h.requests.at(-1)!).flat()).toEqual([])
  expect(result.workingNote?.experienceFlows).toBeUndefined()
  expect(await readFile(seed.filename)).toEqual(seed.bytes)
})

it.each(['forged-handle', 'document-uuid', 'markdown-handle'] as const)('rejects %s and retains the existing document grant', async invalid => {
  let allowedId = '', outsideId = '', markdownId = ''
  const h = await fixture(async (request, turn) => {
    if (turn === 1) {
      const target = invalid === 'forged-handle' ? 'not-an-issued-handle' : invalid === 'document-uuid' ? allowedId
        : references(request).find(reference => reference.documentId === markdownId)!.target
      return { name: 'task.note', input: { experienceFlow: { target, mode: 'designed', summary: '不能扩大目标范围。' } } }
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'error', code: 'task-note-failed' })
    expect(flows(request)).toEqual([])
    await expect(h.host.tools.issueTarget(h.runId, outsideId, { kind: 'document' })).rejects.toThrow()
    const allowed = references(request).find(reference => reference.documentId === allowedId)!
    await expect(h.host.tools.resolveEditTarget(h.runId, allowed.target)).resolves.toMatchObject({ documentId: allowedId, target: { kind: 'document' } })
  })
  const allowed = await h.seed('授权作品.glx'), outside = await h.seed('未授权作品.glx')
  allowedId = allowed.documentId; outsideId = outside.documentId
  const markdown = await h.host.internalAPI.create({ kind: 'markdown', source: '不可当作工程', resources: { assets: {}, components: {} } }, '说明.md')
  markdownId = markdown.documentId
  const documents: ExecutionStart['documents'] = [{ documentId: allowedId, writable: [{ kind: 'document' }] },
    ...(invalid === 'markdown-handle' ? [{ documentId: markdownId, writable: [{ kind: 'document' as const }] }] : [])]
  const result = await h.run({ documents })
  expect(result.tools).toHaveLength(1)
  expect(result.tools[0]!.result).toMatchObject({ kind: 'error', code: 'task-note-failed' })
  expect(result.workingNote?.experienceFlows).toBeUndefined()
  expect(result.input.documents).toEqual(documents)
  expect(course(await h.host.internalAPI.read(allowedId))).toEqual(allowed.before)
  expect(course(await h.host.internalAPI.read(outsideId))).toEqual(outside.before)
})

it('rejects an omitted target with multiple GLX documents, then binds an explicit choice to only one', async () => {
  let firstId = ''
  const decision = { mode: 'existing' as const, summary: '仅第一份作品沿用已有路径。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'task.note', input: { experienceFlow: decision } }
    if (turn === 2) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'error', code: 'task-note-failed' })
      expect(flows(request)).toEqual([])
      return { name: 'task.note', input: { experienceFlow: { ...decision, target: references(request).find(reference => reference.documentId === firstId)!.target } } }
    }
    expect(flows(request)).toEqual([{ documentId: firstId, decision }])
  })
  const first = await h.seed('第一份.glx'), second = await h.seed('第二份.glx'); firstId = first.documentId
  const documents: ExecutionStart['documents'] = [first, second].map(value => ({ documentId: value.documentId, writable: [{ kind: 'document' }] }))
  const result = await h.run({ documents })
  expect(result.tools).toHaveLength(2)
  expect(result.tools[0]!.result).toMatchObject({ kind: 'error', code: 'task-note-failed' })
  expect(result.tools[1]!.result).toMatchObject({ kind: 'read' })
  expect(result.workingNote?.experienceFlows).toEqual([{ documentId: firstId, ...decision }])
  expect(result.input.documents).toEqual(documents)
  expect(course(await h.host.internalAPI.read(second.documentId))).toEqual(second.before)
})

it.each(['page-handle', 'omitted'] as const)('refuses %s when authorization covers only one page and never upgrades it to a whole course', async variant => {
  let documentId = ''
  const h = await fixture(async (request, turn) => {
    const reference = references(request)[0]!
    if (turn === 1) return { name: 'task.note', input: { experienceFlow: {
      ...(variant === 'page-handle' ? { target: reference.writable[0]!.target } : {}), mode: 'open', summary: '页级权限不能决定整个工程。' } } }
    expect(lastReceipt(request)).toMatchObject({ kind: 'error', code: 'task-note-failed' })
    await expect(h.host.tools.resolveEditTarget(h.runId, reference.target)).rejects.toThrow()
    await expect(h.host.tools.resolveEditTarget(h.runId, reference.writable[0]!.target)).resolves.toMatchObject({ documentId, target: { kind: 'course-surface' } })
  })
  const seed = await h.seed('局部授权.glx'); documentId = seed.documentId
  const documents: ExecutionStart['documents'] = [{ documentId, writable: [{ kind: 'course-surface', surfaceId: seed.before.deck.pages[0]!.id }] }]
  const result = await h.run({ documents })
  expect(result.tools).toHaveLength(1)
  expect(result.tools[0]!.result).toMatchObject({ kind: 'error', code: 'task-note-failed' })
  expect(result.workingNote?.experienceFlows).toBeUndefined()
  expect(result.input.documents).toEqual(documents)
  expect(course(await h.host.internalAPI.read(documentId))).toEqual(seed.before)
})

it('carries the document-bound choice through an explicit real resume and does not inherit it into a new task', async () => {
  let documentId = '', originalTarget = ''
  const decision = { mode: 'designed' as const, summary: '保留已确定的内容动作与结果关系。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '续作.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      documentId = lastReceipt(request).data.documentId; originalTarget = lastReceipt(request).data.target
      return { name: 'task.note', input: { experienceFlow: { target: originalTarget, ...decision }, remaining: ['继续核对'] } }
    }
    throw new Error('fixture interruption after the persisted decision')
  })
  const original = await h.run()
  expect(original.status).toBe('partial')
  expect(original.workingNote?.experienceFlows).toEqual([{ documentId, ...decision }])
  const created = original.tools.find(tool => tool.call.name === 'file.write')!
  const creationSource = `run:${original.runId}:tool:${encodeURIComponent(created.callId)}`
  h.setStep((request, turn) => {
    expect(flows(request)).toEqual([{ documentId, creationSource, decision }])
    if (turn === 1) {
      expect(references(request)[0]!.target).not.toBe(originalTarget)
      return { name: 'workflow', input: { action: 'resume' } }
    }
    if (turn === 2) return { name: 'task.note', input: { remaining: [] } }
    expect(lastReceipt(request).data.workingNote.experienceFlows).toEqual([{ documentId, ...decision }])
  })
  const documents: ExecutionStart['documents'] = [{ documentId, writable: [{ kind: 'document' }] }]
  const resumed = await h.run({ documents }, original)
  expect(resumed.status, JSON.stringify({ errors: h.providerErrors.map(String), failure: resumed.failure, workflow: resumed.workflow?.nodes,
    tools: resumed.tools.map(tool => [tool.call.name, tool.result]) })).toBe('completed')
  expect(resumed.tools.map(tool => tool.call.name)).toEqual(['workflow', 'task.note'])
  expect(resumed.taskContinuedFrom).toBe(original.runId)
  expect(resumed.workingNote).toMatchObject({ remaining: [], experienceFlows: [{ documentId, ...decision }] })
  h.setStep(request => { expect(flows(request)).toEqual([]); return undefined })
  const unrelated = await h.run({ documents, conversationId: original.input.conversationId, instruction: '讨论一个新的问题。' })
  expect(unrelated.status).toBe('completed')
  expect(unrelated.workingNote?.experienceFlows).toBeUndefined()
})

it.each(['resume', 'semantic-continuation'] as const)('rebinds a saved course after a real close/reopen during %s and preserves the historical run note', async via => {
  let originalDocumentId = ''
  const decision = { mode: 'open' as const, summary: '这份作品沿用开放探索，不增加推进控件。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '重开续作.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      originalDocumentId = lastReceipt(request).data.documentId
      return { name: 'task.note', input: { experienceFlow: { target: lastReceipt(request).data.target, ...decision }, remaining: [] } }
    }
  })
  const original = await h.run()
  expect(original.status).toBe('completed')
  const originalNote = structuredClone(original.workingNote)
  const filename = path.join(h.workspaceRoot, '重开续作.glx'), originalBytes = await readFile(filename)
  await h.host.operate({ type: 'close', documentId: originalDocumentId })
  expect(h.host.registry.has(originalDocumentId)).toBe(false)
  const reopened = await h.host.open(filename)
  expect(reopened.documentId).not.toBe(originalDocumentId)
  const created = original.tools.find(tool => tool.call.name === 'file.write')!
  const creationSource = `run:${original.runId}:tool:${encodeURIComponent(created.callId)}`
  const originalMessageIndex = original.initialUserMessageIndex ?? original.initialPayload?.userMessageIndex ?? original.initialMessageCount - 1
  expect(original.messages[originalMessageIndex]).toMatchObject({ role: 'user', content: original.input.instruction })
  const historySource = `run:${original.runId}:${originalMessageIndex}`
  h.setStep((request, turn) => {
    if (turn === 1) {
      expect(references(request).map(reference => reference.documentId)).toEqual([reopened.documentId])
      if (via === 'semantic-continuation') {
        expect(flows(request)).toEqual([])
        return { name: 'task.note', input: { continuationRunId: historySource, remaining: [] } }
      }
      expect(flows(request)).toEqual([{ documentId: reopened.documentId, creationSource, decision }])
      return { name: 'task.note', input: { remaining: [] } }
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { workingNote: {
      remaining: [], experienceFlows: [{ documentId: reopened.documentId, ...decision }] } } })
    expect(flows(request)).toHaveLength(1)
    expect(flows(request)[0]).toMatchObject({ documentId: reopened.documentId, decision })
    if (flows(request)[0]!.creationSource) expect(flows(request)[0]!.creationSource).toBe(creationSource)
  })
  const documents: ExecutionStart['documents'] = [{ documentId: reopened.documentId, writable: [{ kind: 'document' }] }]
  const continued = via === 'resume' ? await h.run({ documents }, original) : await h.run({ documents,
    conversationId: original.input.conversationId, instruction: '继续原作品。', inputContext: {
      id: randomUUID(), capturedAt: Date.now(), instruction: '继续原作品。', attachments: [],
      context: [{ message: original.messages[originalMessageIndex]!, provenance: { kind: 'history', id: historySource } }],
    } })
  expect(continued.status, JSON.stringify({ failure: continued.failure, requests: continued.requests.length,
    providerErrors: h.providerErrors.map(error => error instanceof Error ? error.stack : String(error)) })).toBe('completed')
  expect(continued.workingNote?.experienceFlows).toEqual([{ documentId: reopened.documentId, ...decision }])
  expect((await h.runs.read(continued.runId))!.workingNote?.experienceFlows).toEqual([{ documentId: reopened.documentId, ...decision }])
  expect((await h.runs.read(original.runId))!.workingNote).toEqual(originalNote)
  expect(continued.input.documents).toEqual(documents)
  if (via === 'resume') expect(continued.taskContinuedFrom).toBe(original.runId)
  else expect(continued.goalContinuationRunId).toBe(original.runId)
  expect(await readFile(filename)).toEqual(originalBytes)
})

it('rebinds a saved course when semantic continuation precedes file.read(detail=object), before the next model can delegate', async () => {
  let oldId = '', newId = ''
  const decision = { mode: 'existing' as const, summary: '继续使用已检查的体验路径。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '后打开.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      oldId = lastReceipt(request).data.documentId
      return { name: 'task.note', input: { experienceFlow: { target: lastReceipt(request).data.target, ...decision }, remaining: [] } }
    }
  })
  const original = await h.run(), originalNote = structuredClone(original.workingNote)
  expect(original.status).toBe('completed')
  const filename = path.join(h.workspaceRoot, '后打开.glx'), bytes = await readFile(filename)
  await h.host.operate({ type: 'close', documentId: oldId })
  const sourceIndex = original.initialUserMessageIndex ?? original.initialPayload?.userMessageIndex ?? original.initialMessageCount - 1
  expect(original.messages[sourceIndex]).toMatchObject({ role: 'user', content: original.input.instruction })
  const sourceId = `run:${original.runId}:${sourceIndex}`
  h.setStep(async (request, turn) => {
    if (turn === 1) return { name: 'task.note', input: { continuationRunId: sourceId, remaining: [] } }
    if (turn === 2) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read' })
      expect(flows(request)).toEqual([])
      return { name: 'file.read', input: { detail: 'object', path: '后打开.glx' } }
    }
    if (turn === 3) {
      newId = lastReceipt(request).data.documentId
      expect(newId).not.toBe(oldId)
      expect(flows(request)).toHaveLength(1)
      expect(flows(request)[0]).toMatchObject({ documentId: newId, decision })
      // Native delegation freezes this existing checkpoint; it must already use
      // the newly opened document identity before another model action runs.
      expect((await h.runs.read(h.runId))!.workingNote?.experienceFlows).toEqual([{ documentId: newId, ...decision }])
      return { name: 'task.note', input: { remaining: [] } }
    }
  })
  const continued = await h.run({ conversationId: original.input.conversationId, instruction: '继续并打开原作品。', documents: [],
    inputContext: { id: randomUUID(), capturedAt: Date.now(), instruction: '继续并打开原作品。', attachments: [],
      context: [{ message: original.messages[sourceIndex]!, provenance: { kind: 'history', id: sourceId } }] } })
  expect(continued.status, JSON.stringify({ failure: continued.failure, requests: continued.requests.length,
    providerErrors: h.providerErrors.map(error => error instanceof Error ? error.stack : String(error)) })).toBe('completed')
  expect(continued.goalContinuationRunId).toBe(original.runId)
  expect(continued.workingNote?.experienceFlows).toEqual([{ documentId: newId, ...decision }])
  expect((await h.runs.read(original.runId))!.workingNote).toEqual(originalNote)
  expect(await readFile(filename)).toEqual(bytes)
})

it('preserves a successful file.read(detail=object) when one advisory goal lookup fails and continues without replaying the open', async () => {
  let oldId = '', newId = '', failNextGoalRead = false, failures = 0, openCalls = 0
  const decision = { mode: 'existing' as const, summary: '保留已经确认的内容动作与结果关系。' }
  const h = await fixture((request, turn) => {
    if (turn === 1) return { name: 'file.write', input: { mode: 'create', content: '', name: '判断来源暂不可读.glx', kind: 'glx-v2' } }
    if (turn === 2) {
      oldId = lastReceipt(request).data.documentId
      return { name: 'task.note', input: { experienceFlow: { target: lastReceipt(request).data.target, ...decision }, remaining: [] } }
    }
  })
  const original = await h.run(), originalNote = structuredClone(original.workingNote)
  expect(original.status).toBe('completed')
  const filename = path.join(h.workspaceRoot, '判断来源暂不可读.glx'), bytes = await readFile(filename)
  await h.host.operate({ type: 'close', documentId: oldId })
  const sourceIndex = original.initialUserMessageIndex ?? original.initialPayload?.userMessageIndex ?? original.initialMessageCount - 1
  expect(original.messages[sourceIndex]).toMatchObject({ role: 'user', content: original.input.instruction })
  const sourceId = `run:${original.runId}:${sourceIndex}`, durableNotices: ExecutionRunRecord[] = []
  const actualExecute = h.files.execute.bind(h.files), actualRead = h.runs.read.bind(h.runs), actualSave = h.runs.save.bind(h.runs)
  const execute = vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const outcome = await actualExecute(...args)
    if (args[1] === 'file.read' && outcome.opened) {
      openCalls++
      expect(outcome.opened.kind).toBe('text')
      // Arm only after the real file service has opened the GLX. The semantic
      // continuation itself and all earlier provenance reads must stay real.
      failNextGoalRead = true
    }
    return outcome
  })
  const read = vi.spyOn(h.runs, 'read').mockImplementation(async id => {
    if (failNextGoalRead && id === original.runId) {
      failNextGoalRead = false; failures++
      throw new Error('fixture: one temporary advisory history read failure')
    }
    return actualRead(id)
  })
  const save = vi.spyOn(h.runs, 'save').mockImplementation(async (...args) => {
    const [record] = args
    // Observe only after the real durable writer succeeds. Persistence is never
    // replaced by a fake successful response, nor caught by this fixture.
    await actualSave(...args)
    if (record.tools.some(tool => tool.call.name === 'file.read' && tool.state === 'returned'
      && tool.result?.kind === 'read' && typeof (tool.result.data as any)?.experienceFlowNotice === 'string')) {
      durableNotices.push(structuredClone(record))
    }
  })
  cleanups.push(async () => { execute.mockRestore(); read.mockRestore(); save.mockRestore() })
  h.setStep((request, turn) => {
    if (turn === 1) return { name: 'task.note', input: { continuationRunId: sourceId, remaining: [] } }
    if (turn === 2) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { workingNote: { experienceFlows: [{ documentId: oldId, ...decision }] } } })
      return { name: 'file.read', input: { detail: 'object', path: '判断来源暂不可读.glx' } }
    }
    if (turn === 3) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { writable: true, experienceFlowNotice: expect.any(String) } })
      newId = lastReceipt(request).data.documentId
      expect(newId).not.toBe(oldId)
      expect(failures).toBe(1)
      return { name: 'file.read', input: { source: 'project', project: lastReceipt(request).data.target, section: 'deck' } }
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read' })
  })
  const continued = await h.run({ conversationId: original.input.conversationId, instruction: '继续原作品并读取当前设置。', documents: [],
    inputContext: { id: randomUUID(), capturedAt: Date.now(), instruction: '继续原作品并读取当前设置。', attachments: [],
      context: [{ message: original.messages[sourceIndex]!, provenance: { kind: 'history', id: sourceId } }] } })
  expect(continued.status, JSON.stringify({ failure: continued.failure,
    providerErrors: h.providerErrors.map(error => error instanceof Error ? error.stack : String(error)) })).toBe('completed')
  expect(continued.goalContinuationRunId).toBe(original.runId)
  expect(failures).toBe(1); expect(failNextGoalRead).toBe(false); expect(openCalls).toBe(1)
  expect(continued.tools.map(tool => tool.call.name)).toEqual(['task.note', 'file.read', 'file.read'])
  const opened = continued.tools[1]!
  expect(opened.result).toMatchObject({ kind: 'read', data: { documentId: newId, experienceFlowNotice: expect.any(String) } })
  expect(durableNotices.length).toBeGreaterThan(0)
  expect(durableNotices[0]!.workingNote?.experienceFlows).toEqual([{ documentId: oldId, ...decision }])
  expect((await actualRead(continued.runId))!.tools[1]!.result).toEqual(opened.result)
  expect((await actualRead(original.runId))!.workingNote).toEqual(originalNote)
  expect(h.host.registry.has(newId)).toBe(true)
  expect(await readFile(filename)).toEqual(bytes)
})
