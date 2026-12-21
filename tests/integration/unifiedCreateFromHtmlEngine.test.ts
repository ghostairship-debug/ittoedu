// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ModelEvent, ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { CreatedCourseFromHtml } from '../../src/main/workbench/htmlImport/CreateCourseFromHtml'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import { webDataSchema } from '../../src/components/web/data'
import { componentDefinitionBuiltinKey } from '../../src/shared/contracts/component-platform/project'

vi.mock('../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement.js', async () => {
  const { sourceProgramAssembly } = await import('../../src/core/contentApply/assembly/htmlAssembly')
  return { measureHtmlAtDesignViewport: async (input: HtmlDesignMeasurementRequest) => sourceProgramAssembly(input.viewport, { html: input.html }, 'fixture-retained-program') }
})

it('creates, imports and saves an external HTML from an actual document-free Engine run without exposing mechanical child calls to the provider', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unified-html-engine-'))
  try {
    const workspaceRoot = path.join(root, 'workspace')
    await fs.mkdir(workspaceRoot)
    const html = '<!doctype html><html><head><!--' + '背景'.repeat(4000) + '--><style>main{display:grid;grid-template-columns:1fr 1fr;gap:24px}</style></head><body><main><h1>外部互动页面</h1><button onclick="this.textContent=\'已观察\'">观察</button></main></body></html>'
    const sourcePath = path.join(workspaceRoot, 'external.html')
    await fs.writeFile(sourcePath, html)
    const host = new DocumentHostService(path.join(root, 'journal'))
    const files = new AgentFileService(host)
    const access = { workspaceRoot, permission: 'workspace' as const }
    const deliveries = new DocumentDeliveryService({
      documents: { read: host.internalAPI.read, saveWithFact: (...args) => host.saveWithFact(...args),
        lookupSave: (...args) => host.lookupSave(...args),
        withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
      operations: new DocumentDeliveryOperationStore(path.join(root, 'deliveries')),
      authorize: async ({ documentId }) => {
        const snapshot = await host.internalAPI.read(documentId)
        if (snapshot.binding.kind !== 'file' || path.dirname(snapshot.binding.path) !== workspaceRoot) throw new Error('outside frozen workspace')
      },
      resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, () => access),
      resolveExportDestination: async () => null,
      build: { build: async () => { throw new Error('This task does not export') } }, writer: workbenchExportWriter,
    })
    host.tools.configureHostServices({ deliveries })
    const requests: ModelRequest[] = []
    const complete = (request: ModelRequest, call = false): Extract<ModelEvent, { type: 'response.completed' }> => {
      const calls = requests.length === 1 ? [{ id: 'import-capability', name: 'tools.load', argumentsText: JSON.stringify({ names: ['course.createFromHtml'] }) }] : call ? [{ id: 'create-html-course', name: 'course.createFromHtml', argumentsText: JSON.stringify({ sourcePath }) }] : []
      return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: `response-${requests.length}`,
        actualModel: 'controlled-provider', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: call ? null : '课件已导入并保存。', ...(call ? { tool_calls: calls.map(value => ({
          id: value.id, type: 'function' as const, function: { name: value.name, arguments: value.argumentsText },
        })) } : {}) } }
    }
    const provider: ModelProvider = { async *stream(request) {
      requests.push(structuredClone(request))
      if (requests.length === 1) {
        expect(host.registry.list()).toHaveLength(0)
        expect(request.tools?.some(tool => tool.name === 'tools.load')).toBe(true)
        yield complete(request, true); return
      }
      if (requests.length === 2) {
        expect(request.tools?.some(tool => tool.name === 'course.createFromHtml')).toBe(true)
        yield complete(request, true); return
      }
      const responses = request.messages.filter(message => message.role === 'tool')
      expect(responses).toHaveLength(2)
      expect(responses[1]!.tool_call_id).toBe('create-html-course')
      expect(JSON.parse(String(responses[1]!.content))).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
      const modelCallIds = request.messages.flatMap(message => message.role === 'assistant' && Array.isArray(message.tool_calls)
        ? message.tool_calls.map(call => typeof call === 'object' && call !== null && !Array.isArray(call) ? call.id : null) : [])
      expect(modelCallIds).toEqual(['import-capability', 'create-html-course'])
      yield complete(request)
    } }
    const runs = new ExecutionRunStore(path.join(root, 'runs'))
    const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files, runs,
      events: new ExecutionEventStore({ directory: path.join(root, 'events') }) })
    const started = await engine.start({ conversationId: 'html-from-no-target', taskId: 'create-html-course', instruction: '将这个第三方 HTML 新建为可编辑课件并保存',
      documents: [], workspaceRoot, permission: 'workspace', selection: { model: 'controlled-provider', connection: {
        id: 'controlled', revision: 1, provider: 'controlled', protocol: 'openai-chat', baseURL: 'https://controlled.invalid/v1', accountId: 'controlled',
        auth: { kind: 'api-key', credentialRef: 'controlled' }, billing: { kind: 'unknown' },
        capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' },
      } } }, undefined, undefined, { delegatedBy: { runId: 'parent', jobId: 'importer' } })
    const final = await engine.wait(started.runId)
    expect(final.status, JSON.stringify(final.tools.map(tool => tool.result))).toBe('completed')
    expect(requests, JSON.stringify(final.tools.map(tool => tool.result))).toHaveLength(3)
    const outer = final.tools.find(tool => tool.call.name === 'course.createFromHtml')!
    if (outer.result?.kind !== 'read') throw new Error('Expected saved course receipt')
    const delivered = outer.result.data as CreatedCourseFromHtml
    expect(delivered).toMatchObject({ status: 'saved', saved: true, path: path.join(workspaceRoot, 'external.glx') })
    const hostTools = final.tools.filter(tool => tool.origin === 'host')
    expect(hostTools.map(tool => tool.call.name)).toEqual(['file.read', 'file.read', 'file.write', 'project.apply', 'file.save'])
    const first = hostTools[0]!.result
    if (first?.kind !== 'read') throw new Error('Missing source page')
    const { nextCursor } = first.data as { nextCursor: string }
    expect(nextCursor).toBeTruthy()
    expect(hostTools[1]!.call.input).toMatchObject({ path: sourcePath, cursor: nextCursor, view: 'raw' })
    expect(hostTools.find(tool => tool.call.name === 'project.apply')!.call.input).toMatchObject({ path: 'entry.html', intent: 'program.set' })
    expect(hostTools.every(tool => tool.state === 'returned')).toBe(true)
    expect(final.messages.filter(message => message.role === 'tool')).toHaveLength(2)
    expect((await runs.read(final.runId))?.tools.filter(tool => tool.origin === 'host')).toHaveLength(5)
    expect(host.registry.get(delivered.documentId).read()).toMatchObject({ undoDepth: 1, dirty: false })
    const reopened = await new DocumentHostService(path.join(root, 'reopened-journal')).open(delivered.path)
    if (reopened.model.kind !== 'course-v10') throw new Error('Saved file is not a current V10 course')
    const project = reopened.model.project
    const instances = Object.values(project.instances).filter(instance =>
      componentDefinitionBuiltinKey(project.definitions[instance.definitionId]) === 'guoling.html-program')
    expect(instances).toHaveLength(1)
    expect(project.rootIds).toEqual([instances[0]!.id])
    expect(project.entry).toEqual({ rootInstanceId: instances[0]!.id })
    expect(webDataSchema.parse(instances[0]!.data).html).toBe(html)
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(html)
  } finally { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) }
}, 30000)
