// @vitest-environment node
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { VisualAnalysisService } from '../../src/main/workbench/execution/VisualAnalysisService'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { DocumentBinding } from '../../src/shared/workbench/document'
import { HtmlActionService, type HtmlActionObservation, type PublishedActionPreviewPort } from '../../src/main/workbench/observation/HtmlActionService'
import type { HtmlActionFramePort, PublishedActionAutomationContext } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import type { HtmlPageElement } from '../../src/main/workbench/observation/HtmlActionPageScript'
import type { HtmlPreviewAutomationContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vS8AAAAASUVORK5CYII=', 'base64'))
const opened: HtmlActionService[] = []
afterEach(() => { for (const service of opened.splice(0)) service.dispose() })

function fixture(rootCount = 260, childCount = 2,
  doc: { documentId: string; epoch: string; revision: number; binding?: DocumentBinding } = { documentId: 'doc', epoch: 'epoch', revision: 1 }) {
  let revision = doc.revision, observes = 0, captures = 0, actions = 0, frameToken = 'root', failAction = false
  const context = (): HtmlPreviewAutomationContext => ({ webContentsId: 1, tabId: 'preview',
    bindingPath: doc.binding?.kind === 'file' ? doc.binding.path : 'D:\\lesson\\demo.html',
    lease: { leaseId: `lease-${revision}`, loadId: `load-${revision}`, documentId: doc.documentId, epoch: doc.epoch, revision,
      bindingVersion: doc.binding?.kind === 'file' ? doc.binding.bindingVersion : 1, url: 'courseware-preview://preview.app/file/demo.html' } })
  const elements: HtmlPageElement[] = Array.from({ length: rootCount }, (_, index) => ({ path: [index], fingerprint: `root-${index}`,
    tag: index === rootCount - 1 ? 'input' : 'button', role: index === 17 ? 'RoleOnlyMarker' : '',
    label: index % 50 === 0 ? `Needle ${index}` : `Root item ${index}`,
    text: index === rootCount - 1 ? `${'long text '.repeat(80)}TEXT_TAIL_MARKER` : `Root text ${index}`,
    editable: index === rootCount - 1, ...(index === rootCount - 1 ? { value: 'ValueOnlyMarker' } : {}),
    rect: { x: 1, y: 1, width: 80, height: 20 } }))
  elements.push(...Array.from({ length: childCount }, (_, index): HtmlPageElement => ({ path: [index], fingerprint: `child-${index}`,
    frameToken: 'nested', frameProcessId: 2, tag: 'button', role: '', label: `Nested control ${index}`, text: `Nested text ${index}`,
    editable: false, rect: { x: 100, y: 100, width: 80, height: 20 } })))
  const frames: HtmlActionFramePort = {
    async frameToken() { return frameToken },
    async observe(current) {
      observes++
      return { url: 'lease' in current ? current.lease.url : current.url, title: 'Paging', readyState: 'complete', pageIndex: 0, pageCount: 1,
        structure: ['Needle feedback tail', 'Unrelated structure'], diagnostics: [], elements,
        viewport: { width: 500, height: 400 }, observationScope: { kind: 'visible-preview-frames', viewport: { width: 400, height: 300 },
          frames: [{ frameId: 1, url: context().lease.url, status: 'observed', returnedElements: rootCount, matchedElements: rootCount, truncatedElements: 0 },
            ...(childCount ? [{ frameId: 2, url: 'about:srcdoc', status: 'observed' as const, returnedElements: childCount, matchedElements: childCount, truncatedElements: 0 }] : [])] } }
    },
    async capture() { captures++; return { png, width: 800, height: 600 } },
    async act() { actions++; if (failAction) { failAction = false; throw new Error('Lost action result') } return { applied: true } },
    async navigate() {}, onDiagnostic() { return () => {} },
  }
  const model = createGlxModel({ title: 'Paging' })
  const publishedContext: PublishedActionAutomationContext = { kind: 'published', runId: 'published', webContentsId: 9,
    frameToken: 'root', frameProcessId: 3, url: 'courseware-editor://app/observation.html',
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: JSON.parse(model.source).projectId, locationId: 'start', stateId: null } }
  const published: PublishedActionPreviewPort = { async contextForTarget() { return publishedContext }, async currentContext(current) { return current },
    async readState() { return { locationId: 'start', stateId: null, structure: ['Published page'], diagnostics: [] } } }
  const service = new HtmlActionService({ frames, images: new ObservationImageStore(), published, preview: {
    async automationContext(leaseId, loadId, expected) {
      const current = context()
      if (leaseId !== current.lease.leaseId || loadId !== current.lease.loadId || expected !== revision) throw new Error('HTML 源码版本已变化')
      return current
    },
    async automationContextForDocument(input) {
      if (input.documentId !== doc.documentId || input.epoch !== doc.epoch || input.revision !== revision) throw new Error('HTML 文档来源不匹配')
      return context()
    },
  } })
  opened.push(service)
  const snapshot: ViewObservationSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1,
    model, binding: { kind: 'untitled', suggestedName: 'Paging' },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  return { service, frames, publishedTarget: { identity: publishedContext.identity, snapshot },
    document: () => ({ documentId: 'doc', epoch: 'epoch', revision }),
    async begin() { await service.beginDocumentRun('run', { documentId: 'doc', epoch: 'epoch', revision }) },
    counts: () => ({ observes, captures, actions }), setRevision(next: number) { revision = next },
    setDocument(next: typeof doc) { doc = next; revision = next.revision },
    replaceFrame() { frameToken = 'replaced' }, failNextAction() { failAction = true } }
}

it('reads live text and controls without capturing pixels until a visual observation is requested', async () => {
  const f = fixture(); await f.begin()
  const state = await f.service.observe('run', { detail: 'state', limit: 2 })
  expect(state.image).toBeUndefined()
  expect(state.structure).toContain('Needle feedback tail')
  expect(state.elements[0]?.handle).toBeTruthy()
  expect(state.diagnostics.join(' ')).toContain('未截屏')
  const page = await f.service.observe('run', { cursor: state.elementsPage!.nextCursor })
  expect(page.generation).toBe(state.generation)
  expect(page.image).toBeUndefined()
  expect(f.counts()).toMatchObject({ observes: 1, captures: 0 })
  const visual = await f.service.observe('run', { detail: 'overview' })
  expect(visual.image?.resourceId).toBeTruthy()
  expect(f.counts()).toMatchObject({ observes: 2, captures: 1 })
})

it('permits a redundant HTML path only for the same active document and live first-step handle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'html-handle-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const file = join(root, 'index.html')
  await writeFile(file, '<button>Needle 0</button>')
  await writeFile(join(root, 'other.html'), '<button>Needle 0</button>')
  let f: ReturnType<typeof fixture>
  host.tools.configureHostServices({
    viewActionElements: (run, handle) => f.service.viewActionElements(run, handle),
    htmlActions: { execute: (run, doc, action) => {
      f ??= fixture(3, 0, doc)
      return f.service.executeDocumentAction(run, doc, action)
    }, readResource: (run, resourceId) => f.service.readResource(run, resourceId) },
  })
  await host.tools.beginRun({ runId: 'run', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(async () => { await host.tools.stop('run'); await rm(root, { recursive: true, force: true }) })
  const before = await host.tools.executeOrdinary('run', 'observe', { name: 'view.observe',
    input: { path: 'index.html', detail: 'state', query: 'Needle' } })
  if (before.kind !== 'read') throw new Error('Expected preview')
  const { handle } = (before.data as HtmlActionObservation).elements[0]!
  const check = (id: string, path: string) => host.tools.executeOrdinary('run', id, { name: 'view.check',
    input: { path, detail: 'state', steps: [{ action: 'click', target: { handle } }] } })
  const stale = { data: { check: { status: 'unverified', fault: 'not_dispatched', initial: { code: 'observation-stale' } } } }
  expect(await check('wrong-page', 'other.html')).toMatchObject(stale)
  expect(f!.counts()).toEqual({ observes: 1, captures: 0, actions: 0 })
  expect(await check('same', 'index.html')).toMatchObject({ data: { check: { status: 'unverified', fault: 'dispatched_unverified' } } })
  expect(await check('retired', file)).toMatchObject(stale)
  expect(f!.counts()).toEqual({ observes: 2, captures: 0, actions: 1 })
})

it('compares the first handle click with its complete capture and continues only on a new match', async () => {
  const root = await mkdtemp(join(tmpdir(), 'html-before-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const document = await host.registry.open({ kind: 'file', path: join(root, 'index.html'), version: null, bindingVersion: 0 },
    async () => ({ kind: 'text', source: '<button>Needle 0</button>', resources: { assets: {}, components: {} } }))
  const f = fixture(3, 0, document.read()), sample = f.frames.observe
  f.frames.observe = async (...args) => {
    const state = await sample(...args)
    if (f.counts().actions) state.elements = state.elements.map((item, i) => i === 1 ? { ...item, text: 'Empty tank' } : item)
    return state
  }
  let provideBefore = true
  host.tools.configureHostServices({
    viewActionElements: (run, handle) => provideBefore ? f.service.viewActionElements(run, handle) : undefined,
    htmlActions: { execute: (run, doc, action) => f.service.executeDocumentAction(run, doc, action),
      readResource: (run, resourceId) => f.service.readResource(run, resourceId) },
  })
  await host.tools.beginRun({ runId: 'run', actor: 'agent', documents: [{ documentId: document.documentId, writable: [] }] })
  onTestFinished(async () => { await host.tools.stop('run'); await rm(root, { recursive: true, force: true }) })
  const check = async (id: string) => {
    const before = await host.tools.executeOrdinary('run', id + '-before', { name: 'view.observe', input: { detail: 'state', limit: 1 } })
    if (before.kind !== 'read') throw new Error('Expected preview')
    const { handle } = (before.data as HtmlActionObservation).elements[0]!
    const result = await host.tools.executeOrdinary('run', id, { name: 'view.check', input: { detail: 'state', steps: [
      { action: 'click', target: { handle }, expect: { text: 'Empty tank' } },
      { action: 'click', target: { label: 'Root item 1' } },
    ] } })
    expect(f.service.viewActionElements('run', handle)).toBeUndefined()
    return result
  }
  expect(await check('new')).toMatchObject({ data: { check: { observationStep: 1,
    steps: [{ expectation: { status: 'matched' } }, { index: 1 }] } } })
  expect(f.counts()).toEqual({ observes: 3, captures: 0, actions: 2 })
  expect(await check('already')).toMatchObject({ data: { check: { observationStep: 0,
    steps: [{ expectation: { status: 'unverified', reason: 'already-matched' } }] } } })
  provideBefore = false
  expect(await check('unavailable')).toMatchObject({ data: { check: { observationStep: 0,
    steps: [{ expectation: { status: 'unverified', reason: 'missing-before' } }] } } })
  expect(f.counts()).toEqual({ observes: 7, captures: 0, actions: 4 })
})

it.each(['current', 'stale'])('checks the %s HTML binding against the authorized page after Save As', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'html-rebind-'))
  const host = new DocumentHostService(join(root, 'documents'))
  await writeFile(join(root, 'source.html'), '<button>Needle 0</button>')
  const source = await host.open(join(root, 'source.html')), f = fixture(3, 0, source)
  host.tools.configureHostServices({ htmlActions: {
    execute: (run, doc, action) => f.service.executeDocumentAction(run, doc, action),
    readResource: (run, id) => f.service.readResource(run, id),
  } })
  await host.tools.beginRun({ runId: 'run', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(async () => { await host.tools.stop('run'); await rm(root, { recursive: true, force: true }) })
  const observe = (path: string) => host.tools.executeOrdinary('run', path, { name: 'view.observe', input: { path, detail: 'state', limit: 1 } })
  const first = await observe('source.html')
  if (first.kind !== 'read') throw new Error('Expected preview')
  const old = first.data as HtmlActionObservation
  const saved = await host.saveToPath(source.documentId, join(root, 'offline.html'))
  expect(saved).toMatchObject({ documentId: source.documentId, epoch: source.epoch, revision: source.revision, dirty: false })
  if (saved.binding.kind !== 'file') throw new Error('Expected saved binding')
  if (mode === 'current') f.setDocument(saved)
  const result = await observe('offline.html')
  if (mode === 'stale') expect(result).toMatchObject({ kind: 'error', message: expect.stringContaining('绑定') })
  else expect(result).toMatchObject({ kind: 'read', data: {
    generation: old.generation + 1, identity: { documentId: source.documentId, bindingVersion: saved.binding.bindingVersion },
  } })
  expect(f.service.viewActionElements('run', old.elements[0]!.handle)).toBeUndefined()
  expect(f.counts()).toEqual({ observes: mode === 'current' ? 2 : 1, captures: 0, actions: 0 })
})

it('opens the named page for HTML errors and never reuses the prior page log or controls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'html-errors-page-'))
  const host = new DocumentHostService(join(root, 'documents'))
  for (const name of ['source.html', 'offline.html']) await writeFile(join(root, name), '<button>Needle 0</button>')
  const source = await host.open(join(root, 'source.html')), offline = await host.open(join(root, 'offline.html'))
  const f = fixture(3, 0, source)
  f.frames.onDiagnostic = (context, _frame, report) => {
    if ('lease' in context) report({ level: 'error', message: context.lease.documentId, source: 'script.js', line: 3 })
    return () => {}
  }
  host.tools.configureHostServices({ htmlActions: {
    execute: (run, doc, action) => f.service.executeDocumentAction(run, doc, action),
    readResource: (run, id) => f.service.readResource(run, id),
  } })
  await host.tools.beginRun({ runId: 'run', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(async () => { await host.tools.stop('run'); await rm(root, { recursive: true, force: true }) })
  const observe = (id: string, input: object) => host.tools.executeOrdinary('run', id, { name: 'view.observe', input })
  const first = await observe('first', { path: 'source.html', detail: 'state' })
  if (first.kind !== 'read') throw new Error('Expected source preview')
  const oldHandle = (first.data as HtmlActionObservation).elements[0]!.handle
  expect(first.data).toMatchObject({ errors: [{ message: source.documentId }] })
  f.setDocument(offline)
  const result = await observe('switch', { path: 'offline.html', purpose: 'required', detail: 'errors' })
  const expected = { kind: 'read', data: { identity: { documentId: offline.documentId }, errors: [{ message: offline.documentId }] } }
  expect(result).toMatchObject(expected)
  expect(result).not.toHaveProperty('data.elements')
  expect(await observe('current', { detail: 'errors' })).toMatchObject(expected)
  expect(f.service.viewActionElements('run', oldHandle)).toBeUndefined()
  expect(f.counts()).toEqual({ observes: 2, captures: 0, actions: 0 })
})

it('reads late HTML errors without replacing the current image, cursor or check handle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'html-errors-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const document = await host.registry.open({ kind: 'file', path: join(root, 'index.html'), version: null, bindingVersion: 0 },
    async () => ({ kind: 'text', source: '<button>Needle 0</button>', resources: { assets: {}, components: {} } }))
  const before = document.read(), f = fixture(3, 0, before)
  let report!: Parameters<HtmlActionFramePort['onDiagnostic']>[2]
  f.frames.onDiagnostic = (_context, _frame, receive) => { report = receive; return () => {} }
  host.tools.configureHostServices({ htmlActions: {
    execute: (run, doc, action) => f.service.executeDocumentAction(run, doc, action),
    readResource: (run, resourceId) => f.service.readResource(run, resourceId),
  } })
  await host.tools.beginRun({ runId: 'run', actor: 'agent', documents: [{ documentId: before.documentId, writable: [] }] })
  onTestFinished(async () => { await host.tools.stop('run'); await rm(root, { recursive: true, force: true }) })
  const observe = (id: string, input: object) => host.tools.executeOrdinary('run', id, { name: 'view.observe', input })
  const first = await observe('first', { limit: 1 })
  expect(first).toMatchObject({ kind: 'read', data: { errors: [], generation: 1 } })
  if (first.kind !== 'read') throw new Error('Expected preview')
  const { image, elements, elementsPage } = first.data as HtmlActionObservation
  const viewport = { width: 400, height: 300 }, requestedViewport = { width: 420, height: 900 }
  const otherSize = { path: join(root, 'index.html'), detail: 'errors', viewport: requestedViewport }
  const missing = await observe('other-size', otherSize)
  expect(missing).toMatchObject({ kind: 'read', data: { status: 'unverified', requestedViewport, viewport,
    currentErrors: [], message: expect.stringContaining('detail=state') } })
  expect(missing).not.toHaveProperty('data.errors')
  const issue = { level: 'error' as const, message: 'Failed after first paint', source: 'index.html', line: 3 }
  report(issue)
  expect(await observe('errors', { detail: 'errors' })).toMatchObject({ kind: 'read', data: { errors: [issue] } })
  expect(await observe('same-size', { ...otherSize, viewport })).toMatchObject({ kind: 'read', data: { viewport, errors: [issue] } })
  expect(await observe('other-again', otherSize)).toMatchObject({ kind: 'read', data: { status: 'unverified',
    requestedViewport, viewport, currentErrors: [issue] } })
  expect(await observe('next', { cursor: elementsPage!.nextCursor })).toMatchObject({
    kind: 'read', data: { image, generation: 1, elementsPage: { offset: 1 } },
  })
  expect(f.counts()).toEqual({ observes: 1, captures: 1, actions: 0 })
  const result = await host.tools.executeOrdinary('run', 'check', { name: 'view.check', input: { detail: 'state', steps: [
    { action: 'click', target: { handle: elements[0]!.handle } },
    { action: 'input', target: { label: 'Root item 2' }, value: '42' },
  ] } })
  expect(result).toMatchObject({ kind: 'read', data: { generation: 3, errors: [issue], check: { observationStep: 1,
    steps: [0, 1].map(index => ({ index, result: { data: { actionReceipt: { application: 'applied', observation: 'complete' } } } })) } } })
  expect(f.counts()).toEqual({ observes: 3, captures: 1, actions: 2 })
  expect((await host.tools.prepareResultImages('run', first))[0]?.bytes).toEqual(png)
  expect(document.read()).toEqual(before)
})

it.each(['main', 'auxiliary'] as const)('delivers one HTML image per capture across cursor pages on the %s vision path', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'html-paging-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const document = await host.registry.open({ kind: 'file', path: join(root, 'index.html'), version: null, bindingVersion: 0 },
    async () => ({ kind: 'text', source: '<button>One</button>', resources: { assets: {}, components: {} } }))
  const f = fixture(3, 0, document.read())
  let reads = 0, turn = 0, pageSource = ''
  const imageDetails: string[][] = []
  host.tools.configureHostServices({ htmlActions: {
    execute: (run, doc, action) => f.service.executeDocumentAction(run, doc, action),
    async readResource(run, id) {
      reads++
      if (mode === 'main' && reads === 1) throw new Error('First read unavailable')
      if (turn > 6) throw new Error('Original resource released')
      return f.service.readResource(run, id)
    },
  } })
  const selection = (model: string, vision: 'supported' | 'unsupported'): ModelSelection => ({
    model, connection: { id: model, revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1',
      accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', reasoning: 'unknown', vision } },
  })
  const provider: ModelProvider = { async *stream(request) {
    const auxiliary = request.selection.model === 'vision'
    const details = request.messages.flatMap(message => Array.isArray(message.content)
      ? message.content.flatMap(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url'
        ? [(part.image_url as { detail: string }).detail] : []) : [])
    let call: { name: string; input: object } | undefined
    if (!auxiliary) {
      turn++
      imageDetails.push(details)
      const previous = request.messages.findLast(message => message.role === 'tool')
      const data = previous && JSON.parse(String(previous.content)).data
      if (turn === 1) call = { name: 'view.observe', input: { detail: 'state', limit: 1 } }
      if (turn === 3 || turn === 6) call = { name: 'view.observe', input: { detail: 'high', limit: 1 } }
      if ([2, 4, 5].includes(turn)) call = { name: 'view.observe', input: { cursor: data?.elementsPage?.nextCursor } }
      if (turn === 6) pageSource = data?.fullObservationSource?.sourceId
      if (turn === 7 && mode === 'main') call = { name: 'file.read', input: { source: 'history', sourceId: pageSource, imageIndexes: [0] } }
    }
    const toolCalls = call ? [{ id: 'page-' + turn, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', sequence: 1, requestId: request.requestId, responseId: request.requestId,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls, assistant: { role: 'assistant', content: call ? '' : '完成。',
        ...(call && { tool_calls: toolCalls.map(t => ({ type: 'function' as const, id: t.id, function: { name: t.name, arguments: t.argumentsText } })) }) } }
  } }
  const visionSelection = selection('vision', 'supported')
  const { ExecutionEngine } = await import('../../src/main/workbench/execution/ExecutionEngine')
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    visualAnalysis: new VisualAnalysisService({ provider, frozenSelection: () => visionSelection,
      observation: { readResource: input => host.tools.readObservationResource(input.runId, input.resourceId) } }) })
  onTestFinished(async () => { await engine.shutdown(); await rm(root, { recursive: true, force: true }) })
  const start = await engine.start({ conversationId: 'c', taskId: 't', instruction: '检查页面控件', workspaceRoot: root,
    documents: [{ documentId: document.documentId, writable: [] }], selection: selection('main', mode === 'main' ? 'supported' : 'unsupported'),
    ...(mode === 'auxiliary' && { visionSelection }) })
  const run = await engine.wait(start.runId)
  expect(run.tools[1]?.result).toMatchObject({ kind: 'read', data: { detail: 'state', elementsPage: { offset: 1 } } })
  expect(run.tools[3]?.result).toMatchObject({ kind: 'read', data: { elementsPage: { offset: 1 } } })
  expect(run.tools[4]?.result).toMatchObject({ kind: 'read', data: { elements: [{ label: 'Root item 2', editable: true }] } })
  expect(f.counts()).toMatchObject({ observes: 3, captures: 2 })
  if (mode === 'main') {
    expect(run.tools[2]?.observationFailure).toBeTruthy()
    expect(reads).toBe(3)
    expect(imageDetails).toEqual([[], [], [], [], ['high'], ['high'], ['high', 'high'], ['high', 'high', 'high']])
    expect(run.tools[6]?.result).toMatchObject({ kind: 'read', data: { imagesPrepared: 1 } })
  } else {
    expect(reads).toBe(2)
    expect(imageDetails.flat()).toEqual([])
    expect(run.requests.filter(item => item.kind === 'visual-analysis' && item.state === 'completed')).toHaveLength(2)
  }
}, 20000)

it('keeps each frame reachable in the first overview and pages the same complete capture without replacing handles', async () => {
  const f = fixture(); await f.begin()
  const first = await f.service.observe('run')
  expect(first.elements).toHaveLength(240)
  expect(first.elements.some(element => element.label === 'Nested control 0')).toBe(true)
  expect(first.elements.some(element => element.label === 'Nested control 1')).toBe(true)
  expect(first.elementsPage).toMatchObject({ generation: 1, query: '', offset: 0, limit: 240, total: 262 })
  const cursor = first.elementsPage!.nextCursor!
  const next = await f.service.observe('run', { cursor })
  const repeated = await f.service.observe('run', { cursor })
  expect(next.elements).toHaveLength(22)
  expect(next.elementsPage).toMatchObject({ generation: 1, offset: 240, limit: 240, total: 262 })
  expect(next.elementsPage!.nextCursor).toBeUndefined()
  expect(next.elements.at(-1)).toMatchObject({ label: 'Root item 259', value: 'ValueOnlyMarker' })
  expect(next.elements.at(-1)!.text).toContain('TEXT_TAIL_MARKER')
  expect(next.elements.at(-1)!.text.length).toBeGreaterThan(240)
  expect(repeated.elements).toEqual(next.elements)
  expect(next.image?.resourceId).toBe(first.image.resourceId)
  expect(f.counts()).toEqual({ observes: 1, captures: 1, actions: 0 })
  await f.service.input('run', { operationId: 'last-control', handle: next.elements.at(-1)!.handle, value: 'new answer' })
  expect(f.counts()).toEqual({ observes: 2, captures: 2, actions: 1 })
  await expect(f.service.observe('run', { cursor })).rejects.toMatchObject({ code: 'html-observation-cursor-expired', refresh: { tool: 'view.observe', input: { query: '' } } })
})

it('filters all searchable element fields and structure, and binds continuation to its original filter', async () => {
  const f = fixture(); await f.begin()
  const first = await f.service.observe('run', { query: 'Needle', limit: 2 })
  expect(first.elementsPage).toMatchObject({ query: 'Needle', total: 6, offset: 0, limit: 2 })
  expect(first.structure).toEqual(['Needle feedback tail'])
  const cursor = first.elementsPage!.nextCursor!
  const next = await f.service.observe('run', { cursor })
  expect(next.elements.map(element => element.label)).toEqual(['Needle 100', 'Needle 150'])
  await expect(f.service.observe('run', { cursor, query: 'Other' })).rejects.toMatchObject({ refresh: { input: { query: 'Needle' } } })
  expect(f.counts()).toEqual({ observes: 1, captures: 1, actions: 0 })
  for (const query of ['RoleOnlyMarker', 'ValueOnlyMarker', 'TEXT_TAIL_MARKER', 'input']) {
    const result = await f.service.observe('run', { query, detail: 'full' })
    expect(result.elements).toHaveLength(1)
    expect(result.elementsPage).toMatchObject({ query, offset: 0, total: 1 })
  }
  const full = await f.service.observe('run', { detail: 'full' })
  expect(full.elements).toHaveLength(262)
  expect(full.elementsPage!.nextCursor).toBeUndefined()
  const explicit = await f.service.observe('run', { detail: 'full', offset: 250, limit: 10_000 })
  expect(explicit.elements).toHaveLength(12)
  expect(explicit.elementsPage).toMatchObject({ offset: 250, limit: 10_000, total: 262 })
})

it('rejects old-generation and changed-source cursors with the original query and no implicit fresh capture', async () => {
  const f = fixture(); await f.begin()
  const first = await f.service.observe('run', { query: 'Needle', limit: 2 }), cursor = first.elementsPage!.nextCursor!
  const refreshed = await f.service.observe('run', { query: 'Needle', limit: 2 })
  expect(refreshed.generation).toBe(2)
  await expect(f.service.observe('run', { cursor })).rejects.toMatchObject({ refresh: { input: { query: 'Needle' } } })
  const currentCursor = refreshed.elementsPage!.nextCursor!
  f.setRevision(2)
  await expect(f.service.executeDocumentAction('run', f.document(), { name: 'html.observe', input: { cursor: currentCursor } }))
    .rejects.toMatchObject({ code: 'html-observation-cursor-expired', refresh: { input: { query: 'Needle' } } })
  expect(f.counts()).toEqual({ observes: 2, captures: 2, actions: 0 })
  const fresh = await f.service.executeDocumentAction('run', f.document(), { name: 'html.observe', input: { query: 'Needle', limit: 2 } })
  expect('generation' in fresh && fresh.generation).toBe(3)
  await expect(f.service.observe('run', { cursor: currentCursor })).rejects.toMatchObject({ refresh: { input: { query: 'Needle' } } })
  expect(f.counts()).toEqual({ observes: 3, captures: 3, actions: 0 })
})

it('checks current frame ownership for continuation and invalidates cursors on unknown actions', async () => {
  const f = fixture(); await f.begin()
  const first = await f.service.observe('run', { query: 'Needle', limit: 2 }), cursor = first.elementsPage!.nextCursor!
  f.failNextAction()
  const input = { operationId: 'one-click', handle: first.elements[0]!.handle }
  await expect(f.service.click('run', input)).rejects.toMatchObject({ code: 'html-action-outcome-unknown' })
  await expect(f.service.observe('run', { cursor })).rejects.toMatchObject({ refresh: { input: { query: 'Needle' } } })
  await expect(f.service.click('run', input)).rejects.toMatchObject({ code: 'html-action-outcome-unknown' })
  expect(f.counts()).toEqual({ observes: 1, captures: 1, actions: 1 })
  const refreshed = await f.service.observe('run', { query: 'Needle', limit: 2 })
  f.replaceFrame()
  await expect(f.service.observe('run', { cursor: refreshed.elementsPage!.nextCursor! })).rejects.toMatchObject({ refresh: { input: { query: 'Needle' } } })
  expect(f.counts()).toEqual({ observes: 2, captures: 2, actions: 1 })
  f.service.stopRun('run')
  await expect(f.service.observe('run', { cursor })).rejects.toThrow('停止')
})

it('returns all Published controls without an HTML page window and carries the captured CSS viewport', async () => {
  const f = fixture()
  const observed = await f.service.observePublished('published', f.publishedTarget)
  expect(observed.elements).toHaveLength(262)
  const { handle } = observed.elements[0]!
  expect(f.service.viewActionElements('published', handle)).toEqual(observed.elements)
  await f.service.observePublished('published', f.publishedTarget)
  expect(f.service.viewActionElements('published', handle)).toBeUndefined()
  expect(observed.elementsPage).toBeUndefined()
  expect(observed.coverage).toEqual({ width: 800, height: 600, viewport: { width: 400, height: 300 } })
  expect(observed.structure).toContain('Published page')
  expect(observed.structure).toContain('Needle feedback tail')
})

it('retains each raw complete observation after a new generation without changing its historical handles', async () => {
  const f = fixture(); await f.begin()
  const first = await f.service.observe('run') as HtmlActionObservation & { fullObservation: HtmlActionObservation }
  const originalHandles = first.fullObservation.elements.map(element => element.handle)
  expect(first.elements).toHaveLength(240)
  expect(first.fullObservation.elements).toHaveLength(262)
  expect(first.fullObservation.generation).toBe(1)
  expect(Object.hasOwn(first.fullObservation, 'fullObservation')).toBe(false)
  const next = await f.service.observe('run', { query: 'Needle', limit: 2 }) as HtmlActionObservation & { fullObservation: HtmlActionObservation }
  expect(next.elements).toHaveLength(2)
  expect(next.fullObservation.elements).toHaveLength(262)
  expect(next.fullObservation.generation).toBe(2)
  expect(next.fullObservation.elements.every(element => !originalHandles.includes(element.handle))).toBe(true)
  expect(first.fullObservation.elements.map(element => element.handle)).toEqual(originalHandles)
  expect(first.fullObservation.generation).toBe(1)
  expect(first.fullObservation.image.resourceId).toBe(first.image.resourceId)
  expect(next.fullObservation.image.resourceId).not.toBe(first.image.resourceId)
})
