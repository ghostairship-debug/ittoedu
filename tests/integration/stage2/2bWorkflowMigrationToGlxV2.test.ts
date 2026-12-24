// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { compileWorkflowPlan } from '../../../src/core/tools/WorkflowIntent'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { resolveWorkflowDefinition } from '../../../src/core/tools/WorkflowTools'
import { delegationArtifactSource } from '../../../src/core/tools/HostArtifactTools'
import { currentExport, currentSave, exportFact, saveFact } from '../../../src/core/tools/modelToolResult'
import { DocumentDeliveryService } from '../../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, resolveExportDestination, workbenchExportWriter } from '../../../src/main/workbench/workbenchDeliveryAdapters'
import { AgentFileService } from '../../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../src/shared/workbench/tools'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { createXlsx } from '../../../src/main/workbench/office/xlsxContent'
import { captureCreationCandidate, currentCreationScopes, prepareGlxWorkflowCreation, resolveGlxWorkflowSources,
  type CreationCandidateCapturePort } from '../../../src/main/workbench/execution/creationWorkflow'
import { ExecutionRunStore } from '../../../src/main/workbench/execution/ExecutionRunStore'
import { LangGraphWorkflowHost } from '../../../src/main/workbench/execution/LangGraphWorkflowHost'
import { validateWorkflowDefinition } from '../../../src/main/workbench/execution/workflowGraph'
import { bindGlxWorkflowNode, settleWorkflowTool, workflowContextData } from '../../../src/main/workbench/execution/workflowExecution'
import type { WorkflowNodeState } from '../../../src/shared/workbench/workflow'
import { externalSessions } from '../../../src/main/workbench/glx/glxExternalSession'
import { openReadings } from '../../helpers/glxOfficeSession'

const create = '潮汐.glx', offline = '潮汐.html'
const html = ['<h1>涨潮</h1>', '<h1>落潮</h1><button onclick="this.textContent=42">测量</button>']
const program = { create, html, offline, finish: true }

const selection: ModelSelection = { model: 'workflow-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused-workflow-fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
} }

function workflowEngine(dir: string, host: DocumentHostService, ...steps: ((request: ModelRequest) => ModelToolCall[])[]) {
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      glxSession: id => host.registry.get(id), readRevision: (id, revision) => host.registry.get(id).readRevision(revision),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(dir, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, id => host.tools.runFileAccess(id)),
    writer: workbenchExportWriter,
  })
  host.tools.configureHostServices({ deliveries })
  const provider: ModelProvider = { async *stream(request) {
    const { requestId } = request, step = steps.shift()
    if (!step) throw new Error('The program should finish from its host receipts')
    const calls = step(request).map(({ name, input }, index) => ({ id: requestId + '-' + index, name, argumentsText: JSON.stringify(input) }))
    yield { type: 'response.completed', requestId, sequence: 1, responseId: requestId, actualModel: selection.model,
      finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '已核对工作流回执。',
        tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } }
  } }
  return new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host), provider,
    runs: new ExecutionRunStore(path.join(dir, 'runs')), events: new ExecutionEventStore({ directory: path.join(dir, 'events') }) })
}

async function execute(engine: ExecutionEngine, workspaceRoot: string) {
  const started = await engine.start({ taskId: randomUUID(), conversationId: randomUUID(), instruction: '按要求完成作品并交付',
    selection, documents: [], workspaceRoot, permission: 'workspace', orchestration: 'workflow' })
  const record = await engine.wait(started.runId)
  const diagnostic = JSON.stringify({ failure: record.failure, remaining: record.remainingGoal, nodes: record.workflow?.nodes,
    tools: record.tools.map(tool => [tool.call.name, tool.result?.kind === 'error' ? tool.result.message : tool.state]) })
  expect(record.status, diagnostic).toBe('completed')
  return record
}

it('runs the default GLX workflow through the engine and resumes after project.edit without replay', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-workflow-'))
  const file = path.join(dir, create), reader = path.join(dir, offline)
  const host = new DocumentHostService(path.join(dir, 'host'))
  const engine = workflowEngine(dir, host, () => [{ name: 'workflow', input: { action: 'start', program } }])
  const { nodes } = resolveWorkflowDefinition({ action: 'start', program })!
  const steps = ['file.write', 'project.edit', 'file.save', 'document.export']
  expect(nodes.map(node => node.kind === 'tool' && node.call.name)).toEqual(steps)
  expect(JSON.stringify(nodes)).not.toMatch(/course-v10|project\.apply/)
  let opened: string | undefined
  const original = LangGraphWorkflowHost.prototype.run
  let paused: unknown
  const pause = vi.spyOn(LangGraphWorkflowHost.prototype, 'run').mockImplementationOnce(async function (this: LangGraphWorkflowHost, options) {
    paused = await original.call(this, { ...options, executeNode: async (node, signal) => {
      if (node.kind === 'tool' && node.call.name === 'file.save') throw new Error('pause before save')
      return options.executeNode(node, signal)
    } })
    return original.call(this, options)
  })
  try {
    const record = await execute(engine, dir)
    expect(paused).toMatchObject({ status: 'paused', reason: 'pause before save' })
    const tools = record.tools.filter(tool => tool.origin === 'host')
    expect(tools.map(tool => tool.call.name)).toEqual(steps)
    const sources = new Map([[record.runId, record]])
    const owner = tools[1].hostExpectedDocument!
    opened = owner.documentId
    expect(owner.revision).toBe(0)
    for (const tool of tools.slice(2)) expect(tool.hostExpectedDocument).toEqual({ ...owner, revision: 1 })
    expect(workflowContextData(record, sources, false)?.results).toMatchObject({
      [nodes[1].id]: { output: { beforeRevision: 0, revision: 1, pageCount: 2, overlaps: [], outOfBounds: [] } },
    })
    await expect(bindGlxWorkflowNode(record, nodes[1].id, { name: 'project.edit', input: {
      ...tools[1].call.input as object, operations: [{ op: 'page.remove', pageId: 'start' }],
    } }, sources, host.tools)).rejects.toThrow('建稿回执')
    expect(currentSave(saveFact('file.save', tools[2].result))).toBe(true)
    expect(currentExport(exportFact('document.export', tools[3].result))).toBe(true)
    expect(host.registry.get(opened).read()).toMatchObject({ revision: 1, undoDepth: 1, dirty: false })
    await host.registry.close(opened!)
    opened = undefined
    const result = await readFile(reader, 'utf8')
    expect(exportFact('document.export', tools[3].result)).toMatchObject({
      path: reader, documentId: owner.documentId, epoch: owner.epoch, format: 'html-offline',
      status: 'written', exportedRevision: 1, currentRevision: 1, warnings: [],
    })
    const { window } = new JSDOM(result, { runScripts: 'dangerously' })
    try {
      const frames = window.document.getElementsByTagName('iframe')
      expect(frames).toHaveLength(1)
      expect(frames[0].srcdoc).toContain('涨潮')
      window.document.querySelector<HTMLButtonElement>('#next')!.click()
      expect(frames).toHaveLength(2)
      expect(frames[1].srcdoc).toContain('落潮')
      expect(window.document.querySelector<HTMLElement>('section:not([hidden])')?.dataset.page).toBe('page-2')
    } finally { window.close() }
    expect(result).not.toMatch(/source-guoling\.|domTextOverrides/)
    const cold = new DocumentHostService(path.join(dir, 'cold'))
    const snapshot = await cold.open(file)
    try {
      const data = modelToProjectData(snapshot.model)
      expect(snapshot.revision).toBe(1)
      expect(data.deck.pages.map(page => page.title)).toEqual(['涨潮', '落潮'])
      expect(data.deck.pages.map(page => data.files[page.path])).toEqual(html)
      const runId = 'regional-candidate'
      await cold.tools.beginRun({ runId, actor: 'agent', fileAccess: { permission: 'workspace', workspaceRoot: dir },
        documents: [{ documentId: snapshot.documentId, writable: [{ kind: 'document' }] }] })
      try {
        const region = { width: 320, height: 180, transform: [1, 0, 0, 1, 120, 40] as [number, number, number, number, number, number] }
        const { path, width, height } = data.deck.pages[0]
        const captured = await cold.tools.prepareTaskTargetInputs(runId, { path, region })
        expect(captured.context).toMatchObject({ regionStatus: 'explicit', region, viewport: { width, height } })
        expect(await cold.tools.taskTargetContext(runId, undefined, captured.context)).toMatchObject({ region, regionStatus: 'explicit' })
        await expect(cold.tools.prepareNativeDocument(runId, { path, region })).rejects.toThrow('整页')
        await expect(cold.tools.prepareNativeDocument(runId, { path }, [captured.context])).rejects.toThrow()
      } finally { await cold.tools.stop(runId) }
      await freezeCandidate(cold, snapshot.documentId)
    } finally { await cold.registry.close(snapshot.documentId) }
  } finally {
    pause.mockRestore()
    await engine.shutdown()
    if (opened) await host.registry.close(opened)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 20000)

async function freezeCandidate(host: DocumentHostService, documentId: string) {
  const driver = host.glx(documentId), snapshot = host.registry.get(documentId).read()
  const { epoch, revision } = snapshot, entry = 'index.html'
  let runtime: Uint8Array | undefined
  const candidate = await captureCreationCandidate({
    project: documentId, paths: [entry], producer: 'author', review: { criteria: '测量', checks: ['interaction'] },
    production: { kind: 'read', data: { status: 'ready', candidateComplete: true, documentDelivery: {
      documentId, epoch, status: 'committed', commits: [{ status: 'applied' }], target: { kind: 'course-surface', surfaceId: 'start' },
    } } },
  }, {
    prepareTarget: async () => ({ glx: { snapshot, driver },
      context: { documentId, epoch, revision, target: { container: { kind: 'page', pageId: 'start' } } },
      sources: [{ name: entry, source: documentId + '#project:' + entry, mimeType: 'text/html', bytes: snapshot.model.resources.assets[entry] }] }),
    seal: async sources => sources.map(({ name, bytes }) => {
      if (name.endsWith('.glx')) runtime = bytes
      return { name, source: delegationArtifactSource('delegate-glx', name), byteLength: bytes.byteLength,
        digest: createHash('sha256').update(bytes).digest('hex') }
    }),
  })
  expect(candidate).toMatchObject({ kind: 'read', data: { candidate: { runtimes: [{ scope: entry, locationId: 'start', revision }] } } })
  expect(modelToProjectData(await driver.load(runtime!)).deck.pages).toHaveLength(2)

  const input = { storage: 'document' as const, project: documentId, paths: [entry], producer: 'author',
    production: { kind: 'read', data: { jobId: 'delegate-glx', status: 'ready', candidateComplete: true,
      documentDelivery: { documentId, epoch, status: 'committed', commits: [{ status: 'applied' }],
        target: { kind: 'course-surface', surfaceId: 'start' } } } } }
  const port: CreationCandidateCapturePort = {
    prepareTarget: async () => ({ glx: { snapshot, driver }, sources: [],
      context: { storage: 'document', documentId, epoch, revision, target: { container: { kind: 'page', pageId: 'start' } } } }),
    seal: async () => { throw Error('ordinary formal review should read the live page') },
  }
  expect(await captureCreationCandidate(input, port)).toMatchObject({ kind: 'read', data: { candidate: {
    storage: 'document', sourceJob: 'delegate-glx', scopes: [{ path: entry, storage: 'document', files: [] }],
    runtimes: [{ locationId: 'start', file: '', revision }],
  } } })
  const assets = snapshot.model.resources.assets
  // Work on the detached snapshot so no diagnostic changes reach the saved file.
  assets[entry] = Buffer.from('<base href="pages/"><script src="Measure.js"></script>')
  assets['pages/measure.js'] = Buffer.from('window.value = 1')
  const version = async () => (await currentCreationScopes(input, port.prepareTarget))[0].version
  const initial = await version()
  assets['page-2.html'] = Buffer.from('无关页')
  expect(await version()).toBe(initial)
  assets['pages/measure.js'] = Buffer.from('window.value = 2')
  expect(await version()).not.toBe(initial)
  const handoff = await captureCreationCandidate({ ...input, handoff: true }, {
    ...port, seal: async sources => {
      expect(sources.map(s => s.name).sort()).toEqual(['__creation_candidate.json', 'index.html', 'pages/measure.js'])
      return sources.map(({ name, bytes }) => ({ name, source: delegationArtifactSource('delegate-glx', name),
        byteLength: bytes.byteLength, digest: createHash('sha256').update(bytes).digest('hex') }))
    },
  })
  expect(handoff).toMatchObject({ kind: 'read', data: { candidate: { storage: 'document' } } })
}

it('resumes a sealed creation after reopening the workspace without replaying file.write', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-continuation-'))
  const host = new DocumentHostService(path.join(dir, 'host'))
  const start = workflowEngine(dir, host, () => [{ name: 'workflow', input: { action: 'start', program } }])
  const original = LangGraphWorkflowHost.prototype.run
  const pause = vi.spyOn(LangGraphWorkflowHost.prototype, 'run').mockImplementationOnce(async function (this: LangGraphWorkflowHost, options) {
    const stop = new AbortController()
    await original.call(this, { ...options, signal: AbortSignal.any([options.signal, stop.signal]), executeNode: async (node, signal) => {
      await options.executeNode(node, signal)
      if (node.kind === 'tool' && node.call.name === 'file.write') stop.abort()
    } })
    throw new Error('Interrupted after admitting file.write')
  })
  const cold = new DocumentHostService(path.join(dir, 'cold'))
  let resume: ExecutionEngine | undefined
  try {
    const started = await start.start({ taskId: randomUUID(), conversationId: randomUUID(), instruction: '制作讲演',
      selection, documents: [], workspaceRoot: dir, permission: 'workspace', orchestration: 'workflow' })
    const first = await start.wait(started.runId)
    expect(first.tools.map(tool => tool.call.name)).toEqual(['workflow', 'file.write'])
    expect(first.tools[1].hostCreatedCourse).toMatchObject({ savedRevision: 0 })
    await start.shutdown()
    for (const doc of host.registry.list()) await host.registry.close(doc.documentId)
    resume = workflowEngine(dir, cold, () => [{ name: 'workflow', input: { action: 'resume' } }], () => [])
    const continued = await resume.resume(first.runId, { ...first.input, taskId: randomUUID() })
    const result = await resume.wait(continued.runId)
    expect(result.status, JSON.stringify(result.failure ?? result.workflow?.nodes)).toBe('completed')
    expect(result.tools.map(tool => tool.call.name)).toEqual(['workflow', 'project.edit', 'file.save', 'document.export'])
    const { window } = new JSDOM(await readFile(path.join(dir, offline), 'utf8'), { runScripts: 'dangerously' })
    try {
      window.document.querySelector<HTMLButtonElement>('#next')!.click()
      expect(window.document.querySelector<HTMLIFrameElement>('[data-page="page-2"] iframe')?.srcdoc).toContain('落潮')
    } finally { window.close() }
  } finally {
    pause.mockRestore()
    await resume?.shutdown()
    await start.shutdown()
    for (const doc of cold.registry.list()) await cold.registry.close(doc.documentId)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 20_000)

it('delivers an existing GLX after project.edit without overwriting the original', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-existing-'))
  const host = new DocumentHostService(path.join(dir, 'host'))
  const copy = '潮汐-改版.glx'
  const engine = workflowEngine(dir, host, () => [{ name: 'file.read', input: { path: create, detail: 'object' } }],
    () => [{ name: 'tools.load', input: { names: ['project.edit'] } }], request => {
    const { target, revision } = JSON.parse(String(request.messages.find(message => message.role === 'tool')!.content)).data
    return [
      { name: 'project.edit', input: { operationId: 'rename-page', expectedRevision: revision,
        operations: [{ op: 'page.update', pageId: 'start', patch: { title: '落潮' } }] } },
      { name: 'workflow', input: { action: 'start', delivery: { target, saveAs: copy, offline } } },
    ]
  })
  try {
    await writeFile(path.join(dir, create), await createGlxBytes(createGlxModel({ title: '涨潮', files: { 'index.html': Buffer.from(html[0]) } })))
    const record = await execute(engine, dir)
    expect(record.tools.map(tool => tool.call.name)).toEqual(['file.read', 'tools.load', 'project.edit', 'workflow', 'file.save', 'document.export'])
    const cold = new DocumentHostService(path.join(dir, 'cold'))
    for (const [filename, title] of [[create, '涨潮'], [copy, '落潮']]) {
      const doc = await cold.open(path.join(dir, filename))
      expect(modelToProjectData(doc.model).deck.pages[0].title).toBe(title)
      await cold.registry.close(doc.documentId)
    }
    expect(await readFile(path.join(dir, offline), 'utf8')).toContain('涨潮')
  } finally {
    await engine.shutdown()
    for (const snapshot of host.registry.list()) await host.registry.close(snapshot.documentId)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('uses sealed worker sources and the same GLX v2 defaults for programs and slide scripts', async () => {
  const graph = validateWorkflowDefinition(compileWorkflowPlan({ tasks: [
    { name: '海报', task: '制作互动', output: { path: 'demo.html', program: { create, save: true } } },
    { name: '讲稿', task: '分幕', output: { path: '稿.md', slides: { create: '稿.glx', save: true } } },
    { name: '核对', task: '核对保存结果', after: ['讲稿'] },
  ] }))
  const edits = graph.nodes.filter(node => node.kind === 'tool' && node.call.name === 'project.edit')
  expect(edits).toHaveLength(2)
  expect(graph.nodes[1]).toMatchObject({ call: { input: { manuscript: { from: {
    $artifact: { node: graph.nodes[0].id, name: 'demo.html' },
  } } } } })
  expect(graph.nodes.at(-1)?.needs).toContain(graph.nodes.at(-2)?.id)
  const source = { mode: 'create', kind: 'glx-v2', destination: create, manuscript: { from: 'delegate-job@demo.html' } }
  await expect(prepareGlxWorkflowCreation(source)).rejects.toThrow('已授权')
  const draft = await prepareGlxWorkflowCreation(source, async request => {
    expect(request).toEqual(source.manuscript)
    return { pages: [{ path: 'demo.html' }], files: { 'demo.html': Buffer.from(html[0]) } }
  })
  expect(modelToProjectData(draft.model).manifest.entry).toBe('demo.html')
  expect(() => resolveWorkflowDefinition({ action: 'start', program: { ...program, projectFormat: 'course-v10' } })).toThrow()
})

it('keeps the authorized relative source tree, workbook read scope and script navigation in GLX', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-sources-'))
  const root = path.join(dir, 'workspace'), runId = randomUUID()
  const host = new DocumentHostService(path.join(dir, 'host'))
  await mkdir(path.join(root, 'app'), { recursive: true })
  await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { workspaceRoot: root, permission: 'workspace' } })
  try {
    const resolve = resolveGlxWorkflowSources(host.tools, runId)
    const input = { mode: 'create', kind: 'glx-v2', destination: create }
    const source = '<h1>涨潮</h1><script src="../measure.js"></script>'
    await writeFile(path.join(root, 'app/index.html'), source)
    await writeFile(path.join(root, 'measure.js'), 'window.measure = 42')
    await writeFile(path.join(root, '数据.xlsx'), await createXlsx({ operation: 'create', format: 'xlsx',
      sheets: [{ name: '涨潮', rows: [[1]] }, { name: '落潮', rows: [[2]] }] }))
    const workbook = { from: '数据.xlsx', sheet: '涨潮', read: ['A1', '落潮!A1'] }
    const draft = await prepareGlxWorkflowCreation({ ...input, manuscript: { from: 'app/index.html', workbook } }, resolve)
    const data = modelToProjectData(draft.model)
    expect(data.manifest.entry).toBe('app/index.html')
    expect(data.files['app/index.html']).toBe(source)
    expect(data.files['measure.js']).toBe('window.measure = 42')
    expect(data.files['originals/数据.xlsx']).toBeInstanceOf(Uint8Array)
    expect(data.bindings.publicCells).toEqual(['涨潮', '落潮'].map(sheet => ({ path: 'originals/数据.xlsx', sheet, cells: ['A1'] })))
    expect(draft.liveWorkbook).toBeUndefined()
    const live = await resolve({ content: source, workbook: { ...workbook, live: true } })
    expect(live.liveWorkbook).toEqual({ path: 'originals/数据.xlsx', filename: path.join(root, '数据.xlsx') })
    await writeFile(path.join(root, '稿.md'), ['# 水位', '~~~html', '<button data-guoling-nav="page-2">继续</button>',
      '~~~', '# 时间', '~~~html', html[1], '~~~'].join('\n'))
    const slides = await prepareGlxWorkflowCreation({ ...input, manuscript: { pagesFrom: '稿.md' } }, resolve)
    expect(modelToProjectData(slides.model).files['index.html']).toContain('data-jump="page-2"')
    expect(slides.operations).toMatchObject([{ patch: { title: '水位' } }, { page: { title: '时间' } }])
    expect(slides.operations[0]).not.toHaveProperty('navigation')
    await host.tools.stop(runId)
    await expect(resolve({ from: 'app/index.html' })).rejects.toThrow()
  } finally {
    await host.tools.stop(runId)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('links a saved workspace workbook only on explicit live workflow creation, reusing its original session', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-workflow-link-'))
  let host = new DocumentHostService(path.join(dir, 'host'))
  let opened: string | undefined
  try {
    const from = '外部表.xlsx'
    await writeFile(path.join(dir, from), await createXlsx({ operation: 'create', format: 'xlsx',
      sheets: [{ name: '涨潮', rows: [[1]] }] }))
    const input = { action: 'start', program: { create, html: html[0], finish: true,
      workbook: { from, sheet: '涨潮', read: ['A1'], live: true } } }
    const engine = workflowEngine(dir, host, () => [{ name: 'workflow', input }])
    const record = await execute(engine, dir)
    const tools = record.tools.filter(tool => tool.origin === 'host')
    opened = tools[1].hostExpectedDocument!.documentId
    const sessions = externalSessions(host.registry.get(opened))
    expect(sessions.size).toBe(1)
    const [session] = sessions.values()
    expect(session.info).toMatchObject({ sourcePath: 'originals/' + from, origin: path.join(dir, from), version: 'saved', linked: true })
    const context = workflowContextData(record, new Map([[record.runId, record]]), false)
    expect(context?.results).toMatchObject({ [record.workflow!.definition.nodes[0].id]: { output: {
      linkedWorkbook: { sessionId: session.info.sessionId, path: 'originals/' + from, version: 'saved' },
    } } })
    await host.registry.close(opened)
    opened = undefined
    host = new DocumentHostService(path.join(dir, 'host'))
    opened = (await host.open(path.join(dir, create))).documentId
    const owner = host.registry.get(opened)
    // No workflow replay, external dialog, explicit refresh or followSource call.
    await expect.poll(() => externalSessions(owner).get(session.info.sessionId)?.info.linked).toBe(true)
    const reading = async () => (await openReadings(modelToProjectData(owner.read().model))).sheet('涨潮').cell('A1')
    expect(await reading()).toBe(1)
    const before = owner.readIdentity().revision
    await writeFile(path.join(dir, from), await createXlsx({ operation: 'create', format: 'xlsx',
      sheets: [{ name: '涨潮', rows: [[26]] }] }))
    await expect.poll(() => owner.readIdentity().revision, { timeout: 6000 }).toBeGreaterThan(before)
    expect(await reading()).toBe(26)
    await host.saveGlx(opened)
    await host.registry.close(opened)
    opened = (await host.open(path.join(dir, create))).documentId
    const persisted = modelToProjectData(host.registry.get(opened).read().model)
    expect((await openReadings(persisted)).sheet('涨潮').cell('A1')).toBe(26)
  } finally {
    if (opened) await host.operate({ type: 'close', documentId: opened, discardDirty: true })
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 20000)

it('settles the public project.edit receipt and blocks delivery on missing or mismatched evidence', () => {
  const receipt = { operationId: 'op', beforeRevision: 2, revision: 3, overlaps: [], outOfBounds: [] }
  const settle = (data: unknown) => {
    const state: WorkflowNodeState = { status: 'running' }
    settleWorkflowTool(state, { origin: 'host', callId: 'edit', requestId: 'run', providerCallId: 'edit', state: 'returned',
      call: { name: 'project.edit', input: { operationId: 'op', expectedRevision: 2 } }, result: { kind: 'read', data } }, 1)
    return state
  }
  expect(settle(receipt).status).toBe('succeeded')
  for (const invalid of [{}, { ...receipt, revision: 2 }, { ...receipt, operationId: 'other' }, { commit: 'committed' }])
    expect(settle(invalid)).toMatchObject({ status: 'failed', failureKind: 'unknown' })
})
