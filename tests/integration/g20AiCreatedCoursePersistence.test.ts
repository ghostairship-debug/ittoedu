// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { serializeOpenAIResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { DocumentSaveFailure } from '../../src/shared/workbench/documentSave'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unknown' } } }

function response(request: ModelRequest, call?: ModelToolCall): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = call ? [{ id: request.requestId, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId, actualModel: 'fixture',
    nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: call ? '' : '本轮结果已按工具回执确认。',
      ...(call ? { tool_calls: calls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}
function lastData(request: ModelRequest): Record<string, any> {
  return JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content)).data
}
async function fixture(step: (request: ModelRequest, turn: number) => Promise<ModelToolCall | undefined> | ModelToolCall | undefined,
  initialCompiler?: PayloadCompiler) {
  const directory = await mkdtemp(path.join(tmpdir(), 'g20-ai-course-save-'))
  cleanups.push(async () => {
    if (!path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
  })
  const workspace = path.join(directory, 'workspace'), journal = path.join(directory, 'documents')
  await mkdir(workspace)
  const host = new DocumentHostService(journal)
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')),
    authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export requested') },
    writer: { writeNew: async () => { throw new Error('No export requested') }, inspect: async () => null },
  })
  const unused = async (): Promise<never> => { throw new Error('Unexpected external call') }
  host.tools.configureHostServices({ deliveries, ...(initialCompiler && {
    office: { execute: unused },
    jobs: { status: unused, wait: unused, logs: unused, cancel: unused },
    compute: { start: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    web: { search: unused, open: unused },
  }) })
  let turn = 0
  const provider: ModelProvider = { async *stream(request) { yield response(request, await step(request, ++turn)) } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, initialCompiler,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  let current = host
  cleanups.push(async () => {
    if (current === host) await engine.shutdown()
    for (const { documentId } of current.registry.list()) await current.operate({ type: 'close', documentId, discardDirty: true })
  })
  async function recover(documentId: string) {
    await engine.shutdown()
    await host.glx(documentId).close(false)
    current = new DocumentHostService(journal)
    return current.restoreGlx(documentId)
  }
  const run = async (instruction = '新建并生成演示') => {
    const started = await engine.start({ conversationId: randomUUID(), taskId: randomUUID(), instruction,
      documents: [], workspaceRoot: workspace, permission: 'workspace', selection })
    return engine.wait(started.runId)
  }
  const disk = async (name = '演示.glx') => modelToProjectData(await readGlxModel(path.join(workspace, name))).files['index.html']
  return { directory, workspace, host, engine, run, disk, recover }
}

const blank = '<!doctype html><meta charset="utf-8">'
const source = (snapshot: DocumentSnapshot) => modelToProjectData(snapshot.model).files['index.html']
const create = (): ModelToolCall => ({ name: 'file.write', input: { name: '演示.glx', kind: 'glx-v2', mode: 'create', content: '' } })
const read = (project: string): ModelToolCall => ({ name: 'file.read', input: { source: 'project', project, path: 'index.html' } })
const edit = (project: string, newText: string, oldText = blank): ModelToolCall => ({ name: 'file.patch',
  input: { source: 'project', project, path: 'index.html', oldText, newText } })

it.each([
  { format: 'glx', withServices: true },
  { format: 'html', withServices: true },
  { format: 'glx', withServices: false },
])('keeps a new $format draft editable from opening chat with services $withServices', async ({ format, withServices }) => {
  const name = '新展.' + format, html = '<main>本季首展</main>', catalogs: ModelRequest['tools'][] = []
  let target = ''
  const h = await fixture((request, turn) => {
    catalogs.push(structuredClone(request.tools))
    for (const [index, message] of request.messages.entries()) {
      if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
      expect(request.messages.slice(index + 1, index + 1 + message.tool_calls.length).map(m => m.tool_call_id))
        .toEqual((message.tool_calls as { id: string }[]).map(call => call.id))
    }
    if (turn === 1) return { name: 'file.write', input: { name, mode: 'create', content: '', kind: format === 'glx' ? 'glx-v2' : 'html' } }
    if (turn === 2) {
      target = lastData(request).target
      return format === 'glx' ? edit(target, html) : { name: 'file.write', input: { target, mode: 'replace', content: html } }
    }
    if (turn === 3) return format === 'glx' ? read(target) : { name: 'file.read', input: { path: name } }
    if (turn === 4) return { name: 'file.list', input: { query: name } }
    if (turn === 5) return { name: 'file.save', input: { target } }
  }, withServices ? new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
    serializePayload: serializeModelPayload }) : undefined)
  const run = await h.run('创建并保存' + name)
  expect(run.status, JSON.stringify(run.failure ?? run.tools.map(t => t.result))).toBe('completed')
  expect(run.tools[2].result).toMatchObject({ kind: 'read', data: format === 'glx' ? { content: html } : { text: html } })
  expect(run.tools[3].result).toMatchObject({ kind: 'read', data: { matches: [path.join(h.workspace, name)] } })
  expect(run.tools[4].result).toMatchObject({ kind: 'read', data: { status: 'saved', dirty: false } })
  expect(format === 'glx' ? await h.disk(name) : await readFile(path.join(h.workspace, name), 'utf8')).toBe(html)
  for (const tools of catalogs) {
    const names = tools!.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['file.list', 'file.write', 'file.read', 'file.patch', 'file.save', 'document.export']))
    expect(names.length).toBeLessThanOrEqual(12)
    expect(names).not.toContain('web.search')
    const wire = JSON.parse(serializeOpenAIResponsesRequest({ selection: { ...selection,
      connection: { ...selection.connection, protocol: 'openai-responses' } }, messages: [{ role: 'user', content: name }], tools }))
    expect(wire.tools).toHaveLength(names.length)
  }
}, 20_000)

it('saves a new GLX once when initial generation ends and leaves later-run edits unsaved', async () => {
  let target = '', documentId = ''
  const h = await fixture(async (request, turn) => {
    if (turn === 1) return create()
    if (turn === 2) {
      target = lastData(request).target; documentId = lastData(request).documentId
      expect(await h.disk()).toBe(blank)
      return read(target)
    }
    if (turn === 3) return edit(target, '生成中的框架')
    if (turn === 4) {
      expect(await h.disk()).toBe(blank)
      return read(target)
    }
    if (turn === 5) return edit(target, 'AI 已生成的演示内容', '生成中的框架')
    if (turn === 6) { expect(await h.disk()).toBe(blank); return }
    if (turn === 7) return { name: 'file.read', input: { detail: 'object', path: '演示.glx' } }
    if (turn === 8) { target = lastData(request).target; return read(target) }
    if (turn === 9) return edit(target, '后续未保存编辑', 'AI 已生成的演示内容')
  })
  const result = await h.run()
  expect(result.status, JSON.stringify(result.failure ?? result.tools.map(t => t.result))).toBe('completed')
  expect(result.tools.filter(tool => tool.origin === 'host')).toMatchObject([{ call: { name: 'task.delivery', input: { target } },
    result: { kind: 'read', data: { status: 'saved', documentId, savedRevision: 2, dirty: false } } }])
  expect(await h.disk()).toBe('AI 已生成的演示内容')
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: false, revision: 2, undoDepth: 2 })
  const cold = new DocumentHostService(path.join(h.directory, 'independent-open'))
  const reopened = await cold.open(path.join(h.workspace, '演示.glx'))
  try {
    expect(reopened.dirty).toBe(false)
    expect(source(reopened)).toBe('AI 已生成的演示内容')
  } finally { await cold.operate({ type: 'close', documentId: reopened.documentId }) }
  const edited = await h.run('修改已有演示，暂不保存')
  expect(edited.status).toBe('completed')
  expect(edited.tools.some(tool => tool.call.name === 'task.delivery' || tool.call.name === 'file.save')).toBe(false)
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: true, revision: 3, undoDepth: 3 })
  expect(source(h.host.registry.get(documentId).read())).toBe('后续未保存编辑')
  expect(await h.disk()).toBe('AI 已生成的演示内容')
})

it('saves the created course target after opening other files, leaving an existing course edit unsaved', async () => {
  let first = '', firstId = '', second = '', secondId = ''
  const h = await fixture(async (request, turn) => {
    if (turn === 1) return create()
    if (turn === 2) {
      first = lastData(request).target; firstId = lastData(request).documentId
      return { name: 'file.read', input: { detail: 'object', path: '其他演示.glx' } }
    }
    if (turn === 3) { second = lastData(request).target; secondId = lastData(request).documentId; return { name: 'file.read', input: { detail: 'object', path: '教学策划.md' } } }
    if (turn === 4) return read(first)
    if (turn === 5) return edit(first, '正确的演示内容')
    if (turn === 6) return read(second)
    if (turn === 7) return edit(second, '既有工程的待保存修改')
  })
  await h.host.agentFiles.execute({ runId: 'fixture', workspaceRoot: h.workspace, permission: 'workspace' },
    'file.write', { name: '其他演示.glx', mode: 'create', content: '', kind: 'glx-v2' }, 'existing-course')
  await writeFile(path.join(h.workspace, '教学策划.md'), '# 人工策划', 'utf8')
  const result = await h.run()
  expect(result.status, JSON.stringify(result.failure ?? result.tools.map(t => t.result))).toBe('completed')
  expect(await h.disk()).toBe('正确的演示内容')
  expect(await h.disk('其他演示.glx')).toBe(blank)
  expect(await readFile(path.join(h.workspace, '教学策划.md'), 'utf8')).toBe('# 人工策划')
  expect(result.tools.filter(tool => tool.origin === 'host')).toMatchObject([{ result: { kind: 'read', data: { documentId: firstId } } }])
  expect(h.host.registry.get(secondId).read()).toMatchObject({ dirty: true, revision: 1 })
  expect(source(h.host.registry.get(secondId).read())).toBe('既有工程的待保存修改')
})

it('saves initial generation after an interrupted task continues with a fresh run and document grant', async () => {
  let target = '', documentId = ''
  const h = await fixture((request, turn) => {
    if (turn === 1) return create()
    if (turn === 2) {
      target = lastData(request).target; documentId = lastData(request).documentId
      return read(target)
    }
    if (turn === 3) return edit(target, '中断前的框架')
    if (turn === 4) throw new Error('fixture: model connection interrupted')
    if (turn === 5) return read(documentId)
    if (turn === 6) return edit(documentId, '继续后完成的首次成果', '中断前的框架')
  })
  const interrupted = await h.run()
  expect(interrupted.status).toBe('partial')
  expect(interrupted.tools.some(tool => tool.call.name === 'task.delivery')).toBe(false)
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: true, revision: 1 })
  expect(await h.disk()).toBe(blank)
  const resumed = await h.engine.resume(interrupted.runId, { ...interrupted.input,
    documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const completed = await h.engine.wait(resumed.runId)
  expect(completed.taskContinuedFrom).toBe(interrupted.runId)
  expect(completed.status).toBe('completed')
  expect(completed.tools.some(tool => tool.call.name === 'file.write')).toBe(false)
  expect(completed.tools.filter(tool => tool.call.name === 'task.delivery')).toMatchObject([{ result: { kind: 'read',
    data: { status: 'saved', documentId, savedRevision: 2, dirty: false } } }])
  expect(await h.disk()).toBe('继续后完成的首次成果')
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: false, revision: 2, undoDepth: 2 })
})

it('keeps one committed edit recoverable and reports a failed save without replaying the content', async () => {
  let target = '', documentId = ''
  const h = await fixture((request, turn) => {
    if (turn === 1) return create()
    if (turn === 2) { target = lastData(request).target; documentId = lastData(request).documentId; return read(target) }
    if (turn === 3) return edit(target, '保留的生成内容')
  })
  const saving = vi.spyOn(h.host, 'saveWithFact').mockRejectedValue(new DocumentSaveFailure('not-published', new Error('保存文件被占用')))
  const result = await h.run()
  expect(result.status).toBe('partial')
  expect(result.requests).toHaveLength(4)
  expect(saving).toHaveBeenCalledOnce()
  expect(result.tools.filter(tool => tool.call.name === 'file.patch')).toHaveLength(1)
  expect(result.tools.filter(tool => tool.origin === 'host')).toMatchObject([{ result: { kind: 'error', code: 'delivery-rejected', message: '保存文件被占用' } }])
  expect(await h.disk()).toBe(blank)
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: true, revision: 1, undoDepth: 1 })
  expect(source(h.host.registry.get(documentId).read())).toBe('保留的生成内容')
  const recovered = await h.recover(documentId)
  expect(recovered).toMatchObject({ dirty: true, revision: 1, undoDepth: 1 })
  expect(source(recovered)).toBe('保留的生成内容')
})
