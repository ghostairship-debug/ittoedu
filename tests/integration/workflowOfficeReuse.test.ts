// @vitest-environment node
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { compileStudioPlan, studioInstruction, type StudioNode } from '../../src/shared/workbench/studioPlan'
import { composeWorkflows, libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { mediaDeliveries } from '../helpers/glxMediaResources'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }

function reply(request: ModelRequest, content: string, create?: object): ModelEvent {
  const calls = create ? [{ id: request.requestId + '-create', name: 'office.create', argumentsText: JSON.stringify(create) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: create ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls: calls,
    assistant: { role: 'assistant', content, ...(create && { tool_calls: calls.map(call => ({ id: call.id,
      type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) }) } }
}

it('shares one check across two library fragments, publishes Word and PowerPoint, and saves human edits to both', async () => {
  const nodes: StudioNode[] = [
    { id: 'n1', kind: 'worker', label: '客流核查', task: '核对当日入馆人数', needs: [], singlePass: true },
    { id: 'n2', kind: 'docx', label: '场馆简报', task: '以核对结果作首段', needs: ['n1'] },
    { id: 'n3', kind: 'pptx', label: '例会演示', task: '以核对结果作首页标题', needs: ['n1'] },
  ]
  const catalog = nodes.map(({ id }) => ({ ...libraryDraft({ name: '工作日', nodes, brief: '' }, [id]),
    id, revision: 1, enabled: true, updatedAt: 1 }))
  const composition = composeWorkflows(catalog, { goals: [{ goal: '场馆简报', kind: 'docx' },
    { goal: '例会演示', kind: 'pptx' }], shared: '同一批当日记录' }, '两份材料共用核对结果')
  if (composition.status !== 'ready') throw new Error(JSON.stringify(composition.gaps))
  const workflow = compileStudioPlan(composition.plan)
  const checks: string[] = []
  const provider: ModelProvider = { async *stream(request) {
    const payload = JSON.stringify(request.messages)
    if (!request.tools?.length && payload.includes(nodes[0].task)) {
      const result = '核对结果为' + (137 + checks.length) + '人'
      checks.push(result)
      yield reply(request, result)
      return
    }
    // Each writer can use only what actually reached its own prompt.
    const name = payload.match(/\d+-[\p{L}\d_-]+\.(?:docx|pptx)/u)?.[0]
    const text = payload.match(/核对结果为\d+人/)?.[0]
    if (name && text && request.tools?.some(tool => tool.name === 'office.create')
        && !request.messages.some(message => message.role === 'tool')) {
      const content = name.endsWith('.docx') ? { format: 'docx', blocks: [{ type: 'paragraph', text }] }
        : { format: 'pptx', slides: [{ title: text }] }
      yield reply(request, '', { name, content })
    } else yield reply(request, '已完成。')
  } }
  const directory = await mkdtemp(join(tmpdir(), 'workflow-office-'))
  const workspaceRoot = join(directory, 'workspace')
  await mkdir(workspaceRoot)
  const host = new DocumentHostService(join(directory, 'documents'))
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: join(directory, 'jobs'), copyRootBase: join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation, images: {} as ImageGenerationService }), artifacts: mediaDeliveries(host),
    delegation: {
      availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => delegation.nativeAvailable(),
      startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
      cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: id => delegation.cancelRun(id),
    },
    office: { execute: async ({ grant, operationId, name, input, assertActive, signal }) => {
      const { data } = await host.agentFiles.executeOffice({ runId: grant.runId, workspaceRoot: grant.fileAccess!.workspaceRoot!,
        permission: grant.fileAccess!.permission, assertActive, signal }, name, input, operationId)
      return { kind: 'read', data }
    } },
  })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(join(directory, 'runs')), events: new ExecutionEventStore({ directory: join(directory, 'events') }) })
  try {
    const started = await engine.start({ conversationId: 'studio', taskId: 'two-files', instruction: studioInstruction(composition.plan),
      selection, documents: [], workspaceRoot, permission: 'workspace', orchestration: 'workflow', workflow, nativeConcurrencyLimit: 2 })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
    expect(checks).toEqual(['核对结果为137人'])
    expect(ended.tools.filter(t => t.origin === 'host' && t.call.name === 'file.save')).toHaveLength(2)
    const files = await readdir(workspaceRoot)
    expect(files).toHaveLength(2)
    const office = new OfficeFileService(host)
    for (const format of ['docx', 'pptx'] as const) {
      const file = join(workspaceRoot, files.find(name => name.endsWith('.' + format))!)
      const readText = async () => {
        const opened = inspectOfficeContent(await readFile(file), format)
        if (opened.format === 'docx') return opened.paragraphs[0].text
        if (opened.format === 'pptx') return opened.slides[0].shapes.find(shape => shape.name === 'title')?.text
      }
      expect(await readText()).toBe(checks[0])
      const text = checks[0] + '（人工确认）'
      const edited = await office.edit(await office.bindWorking(file, true), format === 'docx'
        ? { format, operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] }
        : { format, operation: 'edit', edits: [{ slide: 0, shape: 'title', text }] }, { actor: 'human' })
      await office.saveWorking(edited.binding)
      expect(await readText()).toBe(text)
    }
  } finally {
    await engine.shutdown()
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
}, 30_000)
