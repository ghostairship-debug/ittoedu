// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { componentRootInstance, componentContainers, createComponentContainerInstance } from '../../src/shared/contracts/component-platform/project'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
const cleanups: Array<() => Promise<unknown>> = []
beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'local-observation-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'never-resolved' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unsupported' },
} }
type Boundary = 'current' | 'non-root-program' | 'old-epoch' | 'changed-revision'
// Host notification sequence can advance while the complete author state stays unchanged.
const authorState = ({ sequence: _sequence, ...snapshot }: DocumentSnapshot) => snapshot

async function runObservation(kind: 'program' | 'nested-container', boundary: Boundary = 'current') {
  const directory = await mkdtemp(path.join(tmpdir(), 'program-root-observation-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const project = kind === 'program' ? createBlankProgramProject('自由程序') : createBlankCourseProjectV10('嵌套容器')
  const rootId = project.rootIds[0]!
  let locationId = rootId
  if (kind === 'program') {
    project.instances[rootId]!.data = { html: '<!doctype html><html><body><button>自由操作</button></body></html>', css: '' }
    project.instances['ordinary-program'] = { id: 'ordinary-program', definitionId: project.instances[rootId]!.definitionId,
      data: { html: '<button>局部程序</button>', css: '' } }
    project.instances[rootId]!.childIds = ['ordinary-program']
    expect(componentRootInstance(project, rootId)).toBeDefined()
    expect(componentRootInstance(project, 'ordinary-program')).toBeUndefined()
    expect(componentContainers(project)).toEqual([])
  } else {
    locationId = 'nested-container'
    project.instances[locationId] = createComponentContainerInstance({ id: locationId, kind: 'slide', title: '嵌套画面',
      childIds: [], designSize: { width: 1280, height: 720 } }, project.instances[rootId]!.definitionId)
    project.instances[rootId]!.childIds = [locationId]
    expect(componentRootInstance(project, locationId)).toBeUndefined()
    expect(componentContainers(project).some(value => value.id === locationId)).toBe(true)
  }
  const created = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'observed.glx')
  const before = await host.internalAPI.read(created.documentId)
  // The capture boundary supplies deterministic pixels. Document ownership,
  // capture identity, image ownership, Gateway and Engine are the real services.
  const capture = vi.fn(async ({ identity }: { identity: ObservationResult['identity'] }) => ({
    identity, png, width: 1, height: 1, structure: ['controlled pixels'], diagnostics: [],
  }))
  const service = new ViewObservationService({ snapshot: id => host.internalAPI.read(id), captureIsolated: capture,
    images: new ObservationImageStore() })
  const readResource = vi.fn((input: Parameters<ViewObservationService['readResource']>[0]) => service.readResource(input))
  const observe = vi.fn(async (input: Parameters<ViewObservationService['observe']>[0]) => {
    const result = await service.observe(input)
    if (boundary === 'changed-revision') {
      const current = await host.internalAPI.read(created.documentId)
      if (current.model.kind !== 'course-v10') throw new Error('Expected real GLX')
      expect(await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: captureComponentOperation(current.model.project,
          [{ type: 'instance.patch', instanceId: rootId, patch: { name: '捕获返回后的人工作品名称' } }]) } }))
        .toMatchObject({ status: 'applied' })
    }
    // Simulate a mismatched result reaching the final delivery boundary. The
    // original image remains owned by the real observation store and its run.
    if (boundary === 'non-root-program') return { ...result, identity: { ...result.identity, locationId: 'ordinary-program' } }
    if (boundary === 'old-epoch') return { ...result, identity: { ...result.identity, epoch: 'an-earlier-document-epoch' } }
    return result
  })
  host.tools.configureHostServices({ observations: { observe, readResource, stopRun: id => service.stopRun(id) } })
  const requests: ModelRequest[] = []
  let target = ''
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    if (requests.length > 2) throw new Error('Unexpected fixture continuation')
    const first = requests.length === 1
    const calls = first ? [{ id: 'observe-call', name: 'view.observe', argumentsText: JSON.stringify({ target }) }] : []
    const completed: Extract<ModelEvent, { type: 'response.completed' }> = { requestId: request.requestId, sequence: 1,
      type: 'response.completed', responseId: request.requestId, actualModel: selection.model, nativeResponse: {},
      finishReason: first ? 'tool_calls' : 'stop', toolCalls: calls, assistant: { role: 'assistant', content: first ? '' : '本轮观察结束。',
        ...(first ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
          function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    yield completed
  } }
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, runs, provider,
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  cleanups.push(() => engine.shutdown())
  const started = await engine.start({ conversationId: randomUUID(), taskId: randomUUID(), instruction: '观察已授权作品的当前画面。',
    selection, documents: [{ documentId: created.documentId, writable: [] }] }, undefined, async record => {
    target = await host.tools.issueTarget(record.runId, created.documentId, kind === 'program'
      ? { kind: 'course-instance', surfaceId: rootId, instanceId: rootId }
      : { kind: 'course-surface', surfaceId: locationId })
  })
  const result = await engine.wait(started.runId)
  const images = requests[1]?.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part =>
    part !== null && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url') : []) ?? []
  const imageText = requests[1]?.messages.flatMap(message => Array.isArray(message.content)
    ? message.content.flatMap(part => part !== null && typeof part === 'object' && !Array.isArray(part)
      && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []) : []) ?? []
  expect(observe).toHaveBeenCalledOnce()
  expect(capture).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(2)
  expect(result.tools).toHaveLength(1)
  expect(result.tools[0]!.result).toMatchObject({ kind: 'read', data: { source: 'isolated-published', image: {
    mimeType: 'image/png', width: 1, height: 1, byteLength: png.byteLength,
  } } })
  expect((await runs.read(result.runId))!.status).toBe(result.status)
  return { result, images, imageText, before, after: await host.internalAPI.read(created.documentId), readResource, locationId }
}

it('delivers the current formal program-root capture to the next model turn and finishes naturally', async () => {
  const h = await runObservation('program')
  expect(h.result.status, JSON.stringify(h.result.failure)).toBe('completed')
  expect(h.result.tools[0]!.observationFailure).toBeUndefined()
  expect(executionCompletionIssues(h.result)).toEqual([])
  expect(h.images).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(png).toString('base64'), detail: 'auto' } }])
  expect(h.imageText.some(text => text.includes('locationId=' + h.locationId))).toBe(true)
  expect(h.readResource).toHaveBeenCalled()
  expect(authorState(h.after)).toEqual(authorState(h.before))
})

it('preserves observation delivery for a nested container that is not a formal root', async () => {
  const h = await runObservation('nested-container')
  expect(h.result.status).toBe('completed')
  expect(h.result.tools[0]!.observationFailure).toBeUndefined()
  expect(h.images).toHaveLength(1)
  expect(h.imageText.some(text => text.includes('locationId=nested-container'))).toBe(true)
  expect(authorState(h.after)).toEqual(authorState(h.before))
})

it.each(['non-root-program', 'old-epoch', 'changed-revision'] as const)('does not deliver pixels for %s at the final Engine boundary', async boundary => {
  const h = await runObservation('program', boundary)
  expect(h.result.status).toBe('partial')
  expect(h.result.tools[0]!.observationFailure).toMatchObject({ message: '观察画面已过期，未完成当前版本的视觉检查' })
  expect(executionCompletionIssues(h.result)).toEqual([expect.objectContaining({ name: 'view.observe', status: 'unverified' })])
  expect(h.images).toEqual([])
  expect(h.readResource).not.toHaveBeenCalled()
  if (boundary === 'changed-revision') expect(h.after.revision).toBe(h.before.revision + 1)
  else expect(authorState(h.after)).toEqual(authorState(h.before))
})
