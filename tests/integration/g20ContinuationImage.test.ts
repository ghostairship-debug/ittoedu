// @vitest-environment node
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import sharp from 'sharp'
import { summarizeRelMixedRun } from '../e2e/helpers/g20RelMixedEvidence'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { imageProvenance } from '../../src/main/workbench/images/ChatGPTImageProvider'
import type { ImageJobSnapshot, ImageModelSelection } from '../../src/shared/workbench/images'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'

const done = (request: ModelRequest, calls: { name: string; input: unknown }[] = []) => ({
  requestId: request.requestId, sequence: 1, type: 'response.completed' as const, responseId: randomUUID(), actualModel: 'free-fixture',
  nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
  toolCalls: calls.map((call, index) => ({ id: `call-${request.requestId}-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) })),
  assistant: { role: 'assistant' as const, content: calls.length ? '' : '已查看图片',
    ...(calls.length ? { tool_calls: calls.map((call, index) => ({ id: `call-${request.requestId}-${index}`, type: 'function' as const,
      function: { name: call.name, arguments: JSON.stringify(call.input) } })) } : {}) },
})

it.each([false, true, '1C-13 Windows case change'])('reopens GLX and reissues its ready image for visual inspection with a new document ID (initially frozen: %s)', async variant => {
  const frozenInitially = variant !== false
  const { root, host, owner: session, save } = await glxOfficeSession({ 'lesson.html': '<h1>课堂</h1>' })
  const { registry, tools: gateway, agentFiles: files } = host
  await save('lesson.glx')
  const png = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#4285f4' } }).png().toBuffer()
  const resourceId = `image_${createHash('sha256').update(png).digest('hex')}`
  const imageSelection: ImageModelSelection = { imageModel: 'free-fixture-image', connection: {
    id: 'image-fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture-only' }, billing: { kind: 'subscription' },
    capabilities: { tools: 'unknown', stream: 'unknown', vision: 'unknown', reasoning: 'unknown' } } }
  const jobs = new Map<string, ImageJobSnapshot>()
  let generated = 0, reissued = 0, oldResource = '', newResource = '', reopenedDocumentId = ''
  const services: HostToolServices = { images: {
    selection: async () => imageSelection,
    async run(request) {
      generated++
      const now = new Date().toISOString()
      const job: ImageJobSnapshot = { version: 1, jobId: request.jobId, runId: request.runId, documentId: request.documentId,
        requestDigest: 'fixture', operation: request.operation, status: 'ready', stopped: false, createdAt: now, updatedAt: now,
        provenance: imageProvenance(request), resources: [{ resourceId, digest: resourceId.slice(6), mimeType: 'image/png', width: 32, height: 24, byteLength: png.length }] }
      jobs.set(request.jobId, job)
      return job
    },
    async read(jobId) { const job = jobs.get(jobId); if (!job) throw Object.assign(new Error('Unknown image job'), { code: 'unknown-image-job' }); return job },
    async stop(jobId) { return jobs.get(jobId)! },
    async readResource() { return { bytes: png, mimeType: 'image/png', filename: 'fixture.png' } },
    async readReadyResourceFromJob({ jobId, sourceRunId, sourceDocumentId, resourceId: requested }) {
      const job = jobs.get(jobId)
      if (!job || job.runId !== sourceRunId || job.documentId !== sourceDocumentId || job.status !== 'ready'
        || !job.resources.some(resource => resource.resourceId === requested)) throw new Error('source image rejected')
      reissued++
      return { bytes: png, mimeType: 'image/png', filename: 'fixture.png' }
    },
  } }
  gateway.configureHostServices(services)
  let opened = frozenInitially, requested = false, inspected = false, resumedRunId = ''
  const provider: ModelProvider = { async *stream(request) {
    if (!opened) {
      opened = true
      yield done(request, [{ name: 'file.read', input: { path: 'lesson.glx', detail: 'object' } }]); return
    }
    if (!requested) {
      requested = true
      const openedResult = request.messages.findLast(message => message.role === 'tool')
      const target = frozenInitially ? JSON.parse(String(request.messages[1]!.content).split('：')[1]!)[0].target
        : JSON.parse(String(openedResult?.content)).data.target
      yield done(request, [{ name: 'image.generate', input: { target, prompt: 'a single blue illustration' } }]); return
    }
    if (!resumedRunId) {
      yield { requestId: request.requestId, sequence: 1, type: 'response.failed', failure: {
        outcome: 'unknown', kind: 'transport', code: 'connection-lost', message: '连接中断' } }
      return
    }
    if (!inspected) {
      inspected = true
      const hint = request.messages.find(message => message.role === 'system' && String(message.content).includes('本次可用短句柄'))!
      const text = String(hint.content)
      const ready = JSON.parse(text.slice(text.indexOf('{'))).ready
      expect(ready).toMatchObject([{ resourceId, sourceDocumentId: session.documentId }])
      newResource = ready[0].resource; reopenedDocumentId = ready[0].destinationDocumentId
      await expect(gateway.readImageResource(resumedRunId, reopenedDocumentId, oldResource)).rejects.toThrow()
      yield done(request, [{ name: 'image.preview', input: { images: [newResource], representation: 'original' } }]); return
    }
    expect(JSON.stringify(request.messages)).toContain(png.toString('base64'))
    yield done(request)
  } }
  const engine = new ExecutionEngine({ registry, gateway, provider, files, runs: new ExecutionRunStore(path.join(root, 'runs')),
    events: new ExecutionEventStore({ directory: path.join(root, 'events') }) })
  const selection: ExecutionStart['selection'] = { model: 'free-fixture', connection: { id: 'text-fixture', revision: 1,
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
    auth: { kind: 'api-key', credentialRef: 'fixture-only' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' } } }
  const input: ExecutionStart = { conversationId: 'same-conversation', taskId: 'image-task', instruction: '创建课件并生成插图',
    selection, documents: frozenInitially ? [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] : [],
    workspaceRoot: root, permission: 'workspace' }
  const worker = { delegatedBy: { runId: 'parent', jobId: 'illustrate' } }
  engine.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval')
      void engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  const first = await engine.start(input, undefined, undefined, worker), exhausted = await engine.wait(first.runId)
  expect(['failed', 'partial']).toContain(exhausted.status)
  expect(exhausted.failure?.code, JSON.stringify(exhausted.failure)).toBe('connection-lost')
  expect(exhausted.tools.map(tool => tool.call.name)).toEqual(frozenInitially ? ['image.generate'] : ['file.read', 'image.generate'])
  const generatedResult = exhausted.tools.find(tool => tool.call.name === 'image.generate')!.result
  if (generatedResult?.kind !== 'read') throw new Error(JSON.stringify(exhausted.tools))
  const data = generatedResult.data as { job: string; resources: Array<{ resource: string }> }
  oldResource = data.resources[0]!.resource
  expect(oldResource).toEqual(expect.any(String))
  await registry.close(session.documentId)
  if (typeof variant === 'string') {
    // The original run and the reopened session report the same Windows path
    // with different casing. Keep real GLX opening, grants and image lookup.
    const runs = engine['options'].runs, read = runs.read.bind(runs), execute = files.execute.bind(files)
    const original = 'D:\\Work\\Lesson.GLX'
    vi.spyOn(runs, 'read').mockImplementation(async id => {
      const record = await read(id)
      if (id === exhausted.runId && record) record.documentPaths = { [session.documentId]: original }
      return record
    })
    vi.spyOn(files, 'execute').mockImplementation(async (context, name, input, operationId) => {
      if (name !== 'file.open' || (input as { path: string }).path !== original) return execute(context, name, input, operationId)
      const outcome = await execute(context, name, { path: path.join(root, 'lesson.glx') }, operationId)
      const reopened = registry.get(outcome.opened!.documentId), drain = reopened.drain.bind(reopened)
      vi.spyOn(reopened, 'drain').mockImplementation(async () => {
        const snapshot = await drain()
        if (snapshot.binding.kind !== 'file') throw new Error('Expected the reopened GLX file')
        return { ...snapshot, binding: { ...snapshot.binding, path: 'd:/work/lesson.glx' } }
      })
      return outcome
    })
  }
  const resumed = await engine.start({ ...input, documents: [] }, { runId: exhausted.runId, facts: '' },
    async prepared => { resumedRunId = prepared.runId }, worker)
  const final = await engine.wait(resumed.runId)
  expect(final.status, JSON.stringify({ failure: final.failure, tools: final.tools, images: final.hostContinuationImages })).toBe('completed')
  expect(final.tools.find(tool => tool.call.name === 'image.preview')?.result).toMatchObject({ kind: 'read', data: { status: 'prepared',
    previews: [{ image: newResource, byteLength: png.length }] } })
  expect(reopenedDocumentId).not.toBe(session.documentId)
  expect(registry.get(reopenedDocumentId).read()).toMatchObject({ binding: { path: path.join(root, 'lesson.glx') }, undoDepth: 0 })
  expect(generated).toBe(1)
  expect(reissued).toBe(1)
  expect(newResource).not.toBe(oldResource)
  expect(final.hostContinuationImages).toEqual([{ sourceRunId: exhausted.runId, sourceJobId: data.job,
    resourceId, sourceDocumentId: session.documentId, destinationDocumentId: reopenedDocumentId,
    documentId: reopenedDocumentId, resource: newResource }])
  expect(summarizeRelMixedRun([exhausted, final]).previews).toEqual([{ sourceRunId: exhausted.runId, job: data.job, resourceId,
    documentId: reopenedDocumentId }])
  await engine.shutdown()
})
