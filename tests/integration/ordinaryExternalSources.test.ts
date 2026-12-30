// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { connectedOrdinaryTools } from '../../src/core/tools/ordinaryTools'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { CHATGPT_RESPONSES_BASE_URL } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { ordinaryExternalCall } from '../../src/core/tools/ordinaryInput'
import { webSearchSources } from '../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture-model', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'https://fixture.invalid/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' },
} }
it.each(['openai-chat', 'openai-responses', 'chatgpt-responses', 'anthropic-messages'] as const)(
  'keeps the complete %s connection within the static tool budget', protocol => {
    const connection = { ...selection.connection, protocol, ...(protocol === 'chatgpt-responses' ? {
      auth: { kind: 'oauth' as const, credentialRef: 'fixture' }, baseURL: CHATGPT_RESPONSES_BASE_URL } : {}) }
    for (const external of [false, true]) {
      const tools = connectedOrdinaryTools({ web: external, images: external })
      const packet = JSON.parse(serializeModelPayload({ selection: { ...selection, connection, outputLimit: 1024 },
        tools, messages: [{ role: 'user', content: '离线测试' }] }))
      expect(packet).not.toHaveProperty('additional_tools')
      expect(packet.tools).toHaveLength(12)
      expect(Buffer.byteLength(JSON.stringify({ tools: packet.tools }))).toBeLessThanOrEqual(15_000)
    }
  })

const url = 'https://example.invalid/entry'
const hit = { title: '公开来源', url, sourceId: 'result-1' }

type Step = { name: string; input: unknown }
type Steps = (Step | Step[] | ((request: ModelRequest) => Step))[]
type Approval = (engine: ExecutionEngine, runId: string, callId: string) => Promise<unknown>
async function run(steps: Steps | ((root: string, host: DocumentHostService) => { actions: Steps; images?: HostToolServices['images']; jobs?: HostJobService }),
  deny = false, professional = false, configured = true, desktop = false, onApproval?: Approval) {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-external-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const host = new DocumentHostService(join(root, 'journal'))
  const { actions, images, jobs } = typeof steps === 'function' ? steps(root, host) : { actions: steps, images: undefined, jobs: undefined }
  const search = vi.fn(async () => ({ status: 'results', results: [hit] }))
  const open = vi.fn(async () => ({ status: 'opened', text: '离线网页替身', source: hit }))
  const generate = vi.fn(async () => { throw new Error('不应重复发送图片作业') })
  const imageConnection = vi.fn(() => { throw new Error('未授权的图片连接') })
  host.tools.configureHostServices({ jobs, web: { search, open }, htmlActions: {
    execute: async (_, { documentId, epoch, revision }) => ({ source: 'isolated-html-preview',
      identity: { documentId, epoch, revision }, detail: 'state', readyState: 'complete', errors: [], elements: [] }),
    readResource: async () => { throw Error('State checks need no images') },
  }, images: { selection: imageConnection, run: generate,
    describe: () => ({ generate: configured ? { status: 'configured' } : { status: 'unavailable', reason: '未配置' },
      edit: { status: 'unavailable', reason: '未配置' } }),
    async read() { throw Object.assign(new Error('无此作业'), { code: 'unknown-image-job' }) }, async stop() { throw new Error('无此作业') },
    async readResource() { throw new Error('无此资源') }, ...images } })
  const approvals: string[] = [], packets: ModelRequest[] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(request) {
      const next = actions[packets.length]
      const step = typeof next === 'function' ? next(request) : next
      const calls = (Array.isArray(step) ? step : step ? [step] : []).map((call, i) => ({
        id: 'call-' + packets.length + '-' + i, name: call.name, argumentsText: JSON.stringify(call.input),
      }))
      packets.push(structuredClone(request))
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'offline-' + packets.length,
        actualModel: 'fixture', nativeResponse: {}, finishReason: step ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: step ? '' : '已核对实际结果。', ...(step ? { tool_calls: calls.map(call => ({
          id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    } } })
  let response: Promise<unknown> | undefined
  engine.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval') {
      if (event.data.toolName) approvals.push(event.data.toolName)
      response = onApproval ? onApproval(engine, event.runId, event.itemId)
        : engine.decide({ runId: event.runId, callId: event.itemId, decision: deny ? 'deny' : 'allow' })
    }
  })
  const workspaceRoot = desktop ? await mkdtemp(join(root, 'new-')) : root
  const { runId } = await engine.start({ conversationId: 'demo', taskId: 'task', instruction: '核对资料', selection,
    ...(desktop && { inputContext: { id: 'new', capturedAt: Date.now(), instruction: '核对资料', context: [], attachments: [] } }),
    documents: [], workspaceRoot, permission: deny && !professional ? 'ask' : 'workspace',
    ...(professional && { orchestration: 'workflow' as const }) })
  const record = await engine.wait(runId)
  await response
  return { root: workspaceRoot, host, record, packets, approvals, search, open, generate, imageConnection }
}

const search = { name: 'file.grep', input: { source: 'web', query: '资料' } }
const create = { name: 'file.write', input: { mode: 'create', kind: 'image', prompt: '海岸线' } }

async function runWithImage(actions: Steps, pending?: Promise<void>, desktop = false,
  timing?: { approval: Approval; generationMs: number; receiptDelayMs: number }) {
  const bytes = await readFile('tests/fixtures/g20M17/local-media.png')
  let waitForResult: boolean | undefined
  onTestFinished(() => { vi.doUnmock('../../src/main/workbench/workbenchToolServices.js') })
  const f = await run(root => {
    const images = new ImageGenerationService({ directory: join(root, 'images'), provider: { async generate(request) {
      if (!waitForResult) await pending
      if (timing) vi.setSystemTime(Date.now() + timing.generationMs)
      return { status: 'completed', images: [{ bytes, mimeType: 'image/png', filename: 'coast.png' }], provenance: imageProvenance(request) }
    } } })
    if (timing) images.subscribe(job => {
      if (job.status === 'ready') vi.setSystemTime(Date.now() + timing.receiptDelayMs)
    })
    vi.doMock('../../src/main/workbench/workbenchToolServices.js', () => ({ workbenchImageService: () => images }))
    return { actions, jobs: new HostJobService({ images }), images: {
      selection: () => ({ imageModel: 'fixture', connection: { ...selection.connection, imageProtocol: 'openai-images' } }),
      run(request, options) {
        waitForResult = options?.waitForResult
        return waitForResult ? images.run(request, options) : images.start(request, options)
      },
      read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images),
      readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images),
    } }
  }, false, false, true, desktop, timing?.approval)
  return { ...f, waitForResult, bytes, data: 'data:image/png;base64,' + bytes.toString('base64') }
}

it.each([true, false])('runs a single illustrated submission through approval, embedding and review (finish=%s)', async finish => {
  const content = '<!doctype html><html><body><img src="cw-result:artwork" alt="海岸"></body></html>'
  const f = await runWithImage([{ name: 'html.create', input: { content, illustration: '海岸线', ...(!finish && { finish }) } }], undefined, true)
  expect(f.record.status, JSON.stringify(f.record.tools.filter(t => t.result?.kind === 'error'))).toBe('completed')
  expect(f.waitForResult, JSON.stringify(f.record.tools.map(t => [t.call.name, t.result]))).toBe(true)
  expect(f.approvals).toEqual(['image.generate'])
  // A finished submission hands a short receipt to the conversation for its reply.
  // An open submission instead keeps the editable page in the next author turn.
  expect(f.packets).toHaveLength(2)
  const followup = f.packets[1].messages
  if (finish) {
    const receipt = followup.at(-1)?.content
    expect(receipt).toContain('工作流回执')
    expect(receipt).toContain(join(f.root, 'index.html'))
    expect(receipt).toContain('网页预览加载成功')
  } else {
    expect(followup.some(m => typeof m.content === 'string' && m.content.includes('"savedPage"'))).toBe(true)
  }
  expect(f.record.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['html.create'])
  const [parent, art, write, desktop, mobile] = f.record.tools
  expect([art, write, desktop, mobile].map(t => t.call.name)).toEqual(['image.generate', 'file.write', 'view.observe', 'view.observe'])
  expect(parent.result).toMatchObject({ data: {
    effectiveDraft: { callId: write.callId, path: join(f.root, 'index.html'), inlined: true, status: 'verified', missing: [] },
    timing: { firstSaveAt: write.receiptTime, firstSaveLatencyMs: write.receiptTime! - f.record.createdAt,
      firstPreviewAt: desktop.receiptTime, firstPreviewLatencyMs: desktop.receiptTime! - f.record.createdAt,
      modelEndedAt: f.record.requests[0].timing!.completedAt, modelDurationMs: expect.any(Number),
      authorizationWaitMs: expect.any(Number), assetDurationMs: expect.any(Number),
      mechanicalCheckDurationMs: desktop.receiptTime! - desktop.startedAt! + mobile.receiptTime! - mobile.startedAt!,
      firstPassedAt: expect.any(Number) } } })
  expect(JSON.stringify([f.record.tools, f.record.messages])).not.toContain(f.bytes.toString('base64'))
  expect(await readFile(join(f.root, 'index.html'), 'utf8')).toBe(content.replace('cw-result:artwork', f.data))
  expect(JSON.stringify(f.packets)).not.toContain(f.bytes.toString('base64'))
})

it('does not complete a missing illustration when no artwork was delivered or saved', async () => {
  const f = await run([{ name: 'html.create', input: { content: '<img src="cw-result:artwork">', illustration: '云朵' } }],
    false, false, false, true)
  expect(f.record.tools[0].result).toMatchObject({ data: { savedPage: null, missing: ['cw-result:artwork'] } })
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.status).toBe('partial')
  expect(f.record.remainingGoal?.join(' ')).toContain('cw-result:artwork')
})

it('waits for one generated image and delivers a standalone page on the next request without polling or sending pixels', async () => {
  const { useChromiumReader } = await import('../helpers/useChromiumReader')
  await useChromiumReader()
  const page = (src: string) => `<!doctype html><html><body><img src="${src}" alt="海岸线"></body></html>`
  const f = await runWithImage([create, request => {
    const receipt = JSON.parse(String(request.messages.findLast(m => m.role === 'tool')?.content)).data
    return { name: 'file.write', input: { path: 'index.html', mode: 'create', content: page(receipt.resources[0].htmlSource), finish: true } }
  }])
  expect(f.waitForResult).toBe(true)
  expect(f.record.status, JSON.stringify(f.record.tools.filter(t => t.result?.kind === 'error'))).toBe('completed')
  // Two author requests create the image and page. The last request answers the user from the host receipt.
  expect(f.packets).toHaveLength(3)
  const reply = f.packets[2].messages.at(-1)?.content
  expect(reply).toContain('工作流回执')
  expect(reply).toContain(join(f.root, 'index.html'))
  expect(reply).toContain('网页预览加载成功')
  expect(f.record.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['image.generate', 'file.write'])
  expect(f.record.tools[0].result).toMatchObject({ kind: 'read', data: { status: 'ready', resources: [{ htmlSource: expect.stringMatching(/^cw-result:/) }] } })
  expect(await readFile(join(f.root, 'index.html'), 'utf8')).toBe(page(f.data))
  const [image, write, preview] = f.record.tools
  expect(write.result).toMatchObject({ data: { pageInspection: { status: 'passed', visibleImages: 1 }, timing: {
    firstSaveAt: write.receiptTime, firstPreviewAt: preview.receiptTime, authorizationWaitMs: expect.any(Number), assetDurationMs: expect.any(Number),
    firstPassedAt: expect.any(Number) }, effectiveDraft: { status: 'verified' } } })
  const { timing } = (write.result as { data: { timing: { authorizationWaitMs: number; assetDurationMs: number } } }).data
  expect(timing.authorizationWaitMs + timing.assetDurationMs).toBe(image.receiptTime! - image.startedAt!)
  expect(JSON.stringify([f.packets, f.record.messages, f.record.tools])).not.toContain(f.bytes.toString('base64'))
})

it.each([false, true])('keeps the original save receipt and persists the final page review on the same write (late hand edit=%s)', async handEdit => {
  const save = ExecutionRunStore.prototype.save
  let beforeReview: unknown
  let editAfterCapture: () => void
  const checkpoint = vi.spyOn(ExecutionRunStore.prototype, 'save').mockImplementation(async function (this: ExecutionRunStore, record, options) {
    const previewed = !beforeReview && record.tools.some(tool => tool.call.name === 'view.observe' && tool.state === 'returned')
    if (previewed) beforeReview = record.tools.find(tool => tool.call.name === 'file.write')?.result
    await save.call(this, record, options)
    if (previewed && handEdit) editAfterCapture()
  })
  onTestFinished(() => { checkpoint.mockRestore() })
  const original = '<!doctype html><html><body>海岸</body></html>'
  const changed = original.replace('海岸', '手工补充的海岸线')
  const { record, root, host } = await run((folder, owner) => {
    editAfterCapture = () => {
      // Let the preview read its exact source. The teacher types before the delivery recheck.
      const session = owner.registry.findOpenFile(join(folder, 'index.html'))!
      const drain = session.drain.bind(session)
      vi.spyOn(session, 'drain').mockImplementationOnce(async () => {
        const current = await drain()
        await owner.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch,
          baseRevision: current.revision, actor: 'human', operationId: 'edit-after-preview',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
        return current
      })
    }
    return { actions: [{ name: 'file.write', input: { path: 'index.html', mode: 'create', content: original, finish: true } }] }
  })
  const [write, preview] = record.tools
  expect(record.status).toBe(handEdit ? 'partial' : 'completed')
  expect(beforeReview).toMatchObject({ data: { saved: true, timing: { firstSaveAt: write.receiptTime } } })
  expect(beforeReview).not.toHaveProperty('data.effectiveDraft')
  const reviewed = { data: {
    effectiveDraft: { callId: write.callId, path: join(root, 'index.html'), status: handEdit ? 'stale' : 'verified' },
    timing: { firstSaveAt: write.receiptTime, firstPreviewAt: preview.receiptTime, ...(!handEdit && { firstPassedAt: expect.any(Number) }) },
  } }
  const reopened = await new ExecutionRunStore(join(root, 'runs')).read(record.runId)
  for (const result of [write.result, reopened?.tools.find(tool => tool.callId === write.callId)?.result]) {
    expect(result).toMatchObject(reviewed)
    if (handEdit) expect((result as { data: { timing: { firstPassedAt?: number } } }).data.timing.firstPassedAt).toBeUndefined()
  }
  if (handEdit) {
    const filename = join(root, 'index.html')
    expect(host.registry.findOpenFile(filename)?.read()).toMatchObject({ dirty: true, model: { source: changed } })
    expect(await readFile(filename, 'utf8')).toBe(original)
  }
})

function delayedApproval(decision: 'steering' | 'stopped' | 'allow'): Approval {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  return (engine, runId, callId) => {
    vi.setSystemTime(Date.now() + 30_000)
    if (decision === 'steering') return engine.steer(runId, 'omit-art', '不用生图了')
    if (decision === 'stopped') return engine.stop(runId)
    return engine.decide({ runId, callId, decision })
  }
}

it.each(['steering', 'stopped'] as const)('R2 B05 counts approval interrupted by %s without charging unstarted artwork', async decision => {
  const f = await run([{ name: 'html.create', input: { content: '<img src="cw-result:artwork">', illustration: '海岸线' } }],
    false, false, true, true, delayedApproval(decision))
  expect(f.approvals).toEqual(['image.generate'])
  expect(f.imageConnection).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  const [parent, artwork] = f.record.tools
  expect(artwork.result).toMatchObject(decision === 'steering'
    ? { kind: 'read', data: { status: 'not-started' } } : { kind: 'error', code: 'run-stopped' })
  expect(parent.result).toMatchObject({ data: { savedPage: null, timing: { authorizationWaitMs: 30_000 } } })
  expect(parent.result).not.toHaveProperty('data.timing.assetDurationMs')
})

async function saveWithAsyncImage(finish?: false) {
  let release!: () => void, jobId!: string
  const pending = new Promise<void>(resolve => { release = resolve })
  const f = await runWithImage([
    [create, search],
    request => {
      jobId = JSON.parse(String(request.messages.find(m => m.role === 'tool')?.content)).data.job
      release()
      return { name: 'file.read', input: { source: 'jobs', job: jobId, waitMs: 5000 } }
    },
    request => {
      const { snapshot } = JSON.parse(String(request.messages.findLast(m => m.role === 'tool')?.content)).data
      expect(snapshot).not.toHaveProperty('createdAt')
      expect(snapshot).not.toHaveProperty('updatedAt')
      const content = `<!doctype html><html><body><img src="${snapshot.resources[0].htmlSource}" alt="海岸"></body></html>`
      return { name: 'file.write', input: { path: 'index.html', mode: 'create', content, finish } }
    },
  ], pending, false, { approval: delayedApproval('allow'), generationMs: 750, receiptDelayMs: 1200 })
  expect(f.waitForResult).toBe(false)
  const [image, , read, write] = f.record.tools
  expect(image.result).toMatchObject({ data: { job: jobId, status: expect.stringMatching(/^(preparing|running)$/) } })
  expect(read.result).toMatchObject({ data: { kind: 'image', jobId, status: 'ready', snapshot: { jobId } } })
  return { ...f, write }
}

it('R2 B05 attributes the ready jobs snapshot to its asynchronous image approval and generation, excluding receipt delay', async () => {
  const { write } = await saveWithAsyncImage()
  expect(write.result).toMatchObject({ data: { timing: { authorizationWaitMs: 30_000, assetDurationMs: 750 } } })
})

it('R3 B04 keeps asynchronous image and save timing without preview or pass on finish=false followed by a text reply', async () => {
  const { record, packets, write } = await saveWithAsyncImage(false)
  expect(packets).toHaveLength(4)
  expect(write.result).toMatchObject({ data: { timing: {
    authorizationWaitMs: 30_000, assetDurationMs: 750,
    firstSaveAt: write.receiptTime, firstSaveLatencyMs: write.receiptTime! - record.createdAt,
  } } })
  const { timing } = (write.result as { data: { timing: { firstPreviewAt?: number; firstPassedAt?: number } } }).data
  expect(timing.firstPreviewAt).toBeUndefined()
  expect(timing.firstPassedAt).toBeUndefined()
})

it.each(['placeholder', 'src', 'target'] as const)('embeds a late image by patching the %s of the current page', async mode => {
  const path = 'index.html', open = mode !== 'placeholder'
  const img = (src: string) => `<img src="${src}" alt="海港">`
  const oldText = open ? 'about:blank' : '<!--HARBOR_IMAGE-->'
  const content = `<!doctype html><html><body>${open ? img(oldText) : oldText}</body></html>`
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const f = await runWithImage([
    [create, { name: 'file.write', input: { mode: 'create', path, finish: false, content } }],
    request => {
      const { job } = JSON.parse(String(request.messages.find(m => m.role === 'tool')?.content)).data
      ready()
      return { name: 'file.read', input: { source: 'jobs', job, waitMs: 5000 } }
    },
    ...(open ? [{ name: 'file.read', input: { path, detail: 'object' } }] : []),
    request => {
      const receipt = request.messages.filter(m => m.role === 'tool').map(m => JSON.parse(String(m.content)).data)
        .find(data => data?.snapshot?.resources?.length)
      const src = receipt.snapshot.resources[0].htmlSource
      const address = mode === 'target'
        ? { target: JSON.parse(String(request.messages.findLast(m => m.role === 'tool')?.content)).data.target } : { path }
      return { name: 'file.patch', input: { ...address, oldText, newText: open ? src : img(src) } }
    },
  ], pending)
  expect(f.waitForResult).toBe(false)
  const patch = f.record.tools.find(t => t.call.name === 'file.patch')
  expect(patch?.result, JSON.stringify(f.record.tools.filter(t => t.result?.kind === 'error')))
    .toMatchObject(mode === 'target' ? { kind: 'document-operation', result: { status: 'applied' } }
      : { kind: 'read', data: { saved: !open, dirty: open } })
  const file = join(f.root, path), expected = content.replace(oldText, open ? f.data : img(f.data))
  expect(await readFile(file, 'utf8')).toBe(open ? content : expected)
  if (open) expect(f.host.registry.findOpenFile(file)?.read()).toMatchObject({ dirty: true, model: { source: expected } })
  expect(JSON.stringify(f.packets)).not.toContain(f.bytes.toString('base64'))
})

it('does not dispatch external services based on local content, path or a hidden service name', () => {
  expect(ordinaryExternalCall('file.write', { mode: 'create', path: 'asset.png', content: '生成一张图片' })).toBeUndefined()
  expect(ordinaryExternalCall('file.read', { path: url })).toBeUndefined()
  expect(ordinaryExternalCall('image.generate', { prompt: '海岸线' })).toBeUndefined()
  expect(() => ordinaryExternalCall('file.write', { ...create.input, path: 'x.png' })).toThrow()
  expect(() => ordinaryExternalCall('file.grep', { ...search.input, path: 'secret.md' })).toThrow()
  expect(ordinaryExternalCall('file.write', { ...create.input, references: ['approved'] }))
    .toEqual({ name: 'image.edit', input: { prompt: '海岸线', references: ['approved'] } })
})

it('uses real source references and handles a configured image connection failing after approval', async () => {
  const f = await run([search, { name: 'file.read', input: { source: 'web', sourceId: hit.sourceId } }, create])
  expect(f.search).toHaveBeenCalledWith(expect.objectContaining({ query: '资料' }))
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({ sourceId: hit.sourceId }))
  expect(webSearchSources(f.record.tools[0].call.name, f.record.tools[0].result)).toEqual([{ title: hit.title, url }])
  expect(f.approvals).toContain('image.generate')
  expect(f.imageConnection).toHaveBeenCalledOnce()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[2].result).toMatchObject({ kind: 'error' })
  const definitions = f.packets.map(packet => JSON.parse(serializeModelRequest(packet)).tools)
  expect(definitions.length).toBeGreaterThanOrEqual(4)
  for (const tools of definitions) {
    expect(tools).toEqual(definitions[0])
    expect(tools.length).toBeLessThanOrEqual(12)
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThanOrEqual(15_000)
  }
})

it('only offers configured image operations and skips approval for unavailable roles', async () => {
  const off = await run([create], false, false, false)
  const generate = await run([{ ...create, input: { ...create.input, references: ['source'] } }])
  const write = (f: typeof off) => f.packets[0].tools!.find(t => t.name === 'file.write')!
  expect(write(off).inputSchema.properties).not.toHaveProperty('prompt')
  expect(write(generate).inputSchema.properties).toHaveProperty('prompt')
  expect(write(generate).inputSchema.properties).not.toHaveProperty('references')
  for (const f of [off, generate]) {
    expect(f.approvals).toEqual([])
    expect(f.imageConnection).not.toHaveBeenCalled()
    expect(f.record.tools[0].result).toMatchObject({ kind: 'error' })
  }
})

it('rejects image service work before any image delivery or file operation on denial', async () => {
  const f = await run([create], true)
  expect(f.approvals, JSON.stringify(f.record.tools[0])).toEqual(['image.generate'])
  expect(f.imageConnection).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[0].result).toMatchObject({ kind: 'error', code: 'user-denied' })
})

it('requires a separate image decision on the built-in professional path under workspace permission', async () => {
  const f = await run([{ name: 'tools.load', input: { names: ['image.generate'] } },
    { name: 'image.generate', input: { prompt: '海岸线' } }], true, true)
  expect(f.approvals, JSON.stringify(f.record.tools[1]?.result)).toEqual(['image.generate'])
  expect(f.imageConnection).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[1].result).toMatchObject({ kind: 'error', code: 'user-denied' })
})
