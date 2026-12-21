// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ModelEvent, ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it.each(['read-only', 'workspace'] as const)('honors %s in the workflow that imports an HTML page without a prior document', async permission => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unified-html-engine-'))
  const workspaceRoot = path.join(root, 'workspace')
  await fs.mkdir(workspaceRoot)
  const html = '<!doctype html><html><head><!--' + '背景'.repeat(4000) + '--><style>main{display:grid;grid-template-columns:1fr 1fr;gap:24px}</style></head><body><main><h1>外部互动页面</h1><button onclick="this.textContent=\'已观察\'">观察</button></main></body></html>'
  const sourcePath = path.join(workspaceRoot, 'external.html')
  await fs.writeFile(sourcePath, html)
  const host = new DocumentHostService(path.join(root, 'journal'))
  const files = new AgentFileService(host)
  const access = { workspaceRoot, permission }
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), glxSession: id => host.registry.get(id),
      readRevision: (id, revision) => host.registry.get(id).readRevision(revision), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'deliveries')),
    authorize: async ({ documentId }) => {
      const snapshot = await host.internalAPI.read(documentId)
      if (snapshot.binding.kind !== 'file' || path.dirname(snapshot.binding.path) !== workspaceRoot) throw new Error('outside frozen workspace')
    },
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, () => access),
    resolveExportDestination: async () => null,
    writer: workbenchExportWriter,
  })
  host.tools.configureHostServices({ deliveries })
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    expect(host.registry.list()).toHaveLength(0)
    expect(request.tools?.some(tool => tool.name === 'workflow')).toBe(true)
    if (requests.length > 1) {
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
        actualModel: 'controlled-provider', nativeResponse: {}, finishReason: 'stop', toolCalls: [],
        assistant: { role: 'assistant', content: '当前为只读，未创建文件。', tool_calls: [] } } satisfies Extract<ModelEvent, { type: 'response.completed' }>
      return
    }
    const calls = [{ id: 'import-page', name: 'workflow', argumentsText: JSON.stringify({
      action: 'start', program: { create: 'external.glx', from: 'external.html', finish: true },
    }) }]
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
      actualModel: 'controlled-provider', nativeResponse: {}, finishReason: 'tool_calls', toolCalls: calls,
      assistant: { role: 'assistant', content: '', tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText },
      })) } } satisfies Extract<ModelEvent, { type: 'response.completed' }>
  } }
  const runs = new ExecutionRunStore(path.join(root, 'runs'))
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files, runs,
    events: new ExecutionEventStore({ directory: path.join(root, 'events') }) })
  const cold = new DocumentHostService(path.join(root, 'reopened-journal'))
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  const started = await engine.start({ conversationId: 'html-from-no-target', taskId: 'create-html-course', instruction: '将这个第三方 HTML 新建为可编辑课件并保存',
    documents: [], workspaceRoot, permission, orchestration: 'workflow', selection: { model: 'controlled-provider', connection: {
      id: 'controlled', revision: 1, provider: 'controlled', protocol: 'openai-chat', baseURL: 'https://controlled.invalid/v1', accountId: 'controlled',
      auth: { kind: 'api-key', credentialRef: 'controlled' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' },
    } } })
  const final = await engine.wait(started.runId)
  if (permission === 'read-only') {
    expect(final.tools.map(tool => tool.call.name)).toEqual(['workflow'])
    expect(final.tools[0]!.result).toMatchObject({ kind: 'error', message: expect.stringMatching(/file\.write|只读|写入权限/) })
    expect(host.registry.listIdentities()).toHaveLength(0)
    expect(await fs.readdir(workspaceRoot)).toEqual(['external.html'])
    return
  }
  expect(final.status, JSON.stringify(final.tools.map(tool => tool.result))).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(final.tools.map(tool => tool.call.name)).toEqual(['workflow', 'file.write', 'project.edit', 'file.save'])
  expect(final.tools.every(tool => tool.state === 'returned')).toBe(true)
  expect((await runs.read(final.runId))?.tools.map(tool => tool.call.name)).toEqual(final.tools.map(tool => tool.call.name))
  const filename = path.join(workspaceRoot, 'external.glx')
  const reopened = await cold.open(filename)
  const project = modelToProjectData(reopened.model)
  expect(project.deck.pages).toHaveLength(1)
  expect(project.files[project.manifest.entry]).toBe(html)
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(html)
}, 30000)
