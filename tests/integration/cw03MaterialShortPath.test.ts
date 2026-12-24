// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'
import { beforeAll, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionModelImageProjection } from '../../src/main/workbench/execution/ExecutionModelImageProjection'
import { projectCurrentToolResult } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { hasMaterialPlaceholder, inlinePageImages } from '../../src/main/workbench/images/imageResultSources'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { formatExecutionFileContext } from '../../src/shared/workbench/fileContext'
import { initialWorkingNote, prepareTaskNote } from '../../src/core/tools/TaskNoteTools'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { compileStudioPlan, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { artifactGroupInput } from '../../src/core/tools/artifactGroup'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { evaluateMaterialShortPath, assembleMaterialPage } from '../../src/main/workbench/execution/materialHandoff'
import { isolatedWorkflowHandoff, workflowOutputValue } from '../../src/main/workbench/execution/workflowExecution'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { assemblePageAssets } from '../../src/main/workbench/execution/pageAssetAssembly'
import { pageSubmission } from '../../src/main/workbench/execution/htmlCreation'

const selection: ModelSelection = { model: 'controlled', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unsupported' } } }
const red = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AARwjWfwYGAG+qB/l/O6VpAAAAAElFTkSuQmCC'
const blue = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWNgYPgPRlgoAGe0B/lW3DQVAAAAAElFTkSuQmCC'
const fields = { date: '2026-05-16', capacity: 20, registered: 17, remaining: 3 }
const projection = { kind: 'workbook', source: 'schedule.xlsx', sourceVersion: 'schedule-v1',
  sheet: '排期', keyColumn: '场次', keyValue: 'A', fields }
const images = [
  { id: 'background', role: 'background', ref: 'cw-result:background', selector: '#hero-bg', source: 'red.png', sourceVersion: 'red-v1' },
  { id: 'character', role: 'character', ref: 'cw-result:character', selector: '#mascot', source: 'blue.png', sourceVersion: 'blue-v1' },
]
const material = { images, projection }
const sources: PreparedTaskSource[] = images.map(({ source, sourceVersion }, i) => ({
  source, name: source, version: sourceVersion, mimeType: 'image/png', bytes: Buffer.from([red, blue][i].split(',')[1], 'base64'),
})).reverse()
const html = '<!doctype html><html><body><img id="mascot" src="cw-result:character"><h1>校园艺术节</h1>' +
  '<img id="hero-bg" src="cw-result:background"><p>场次 A <time id="event-date"></time> 余位 <b id="remaining"></b></p></body></html>'
const privateData = /内部备注|联系人电话|后台借用礼堂钥匙|1380000000[12]|需准备话筒|schedule\.xlsx|file:\/\/|[A-Z]:\\/i

// Frozen CW04 first-delivery-example.json v1, materialized as a real, versioned workbook.
beforeAll(async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('排期')
  sheet.addRows([['场次', '日期', '容量', '已报', '余位', '内部备注', '联系人电话'],
    ['A', '2026-05-16', 20, 17, { formula: 'C2-D2', result: 3 }, '后台借用礼堂钥匙', '13800000001'],
    ['B', '2026-05-17', 30, 12, { formula: 'C3-D3', result: 18 }, '需准备话筒', '13800000002']])
  sources.push({ source: 'schedule.xlsx', name: 'schedule.xlsx', version: 'schedule-v1',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: new Uint8Array(await book.xlsx.writeBuffer()) })
})

function planFor(materialHandoff: Awaited<ReturnType<typeof evaluateMaterialShortPath>>) {
  const plan: StudioPlan = { name: '校园艺术节', brief: '', nodes: [
    { id: 'n1', label: '报名页', kind: 'html', task: '制作场次 A 报名页', needs: [], materialHandoff },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  return plan
}

async function studioFixture(reply: string) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'cw03-'))
  const workspaceRoot = path.join(directory, 'workspace')
  await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
      actualModel: selection.model, finishReason: 'stop', nativeResponse: {}, toolCalls: [],
      assistant: { role: 'assistant', content: reply } }
  } }
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const freeze = vi.fn(async (_runId: string, ids: readonly string[]) => sources.filter(s => ids.includes(s.source)))
  host.tools.configureHostServices({ jobs, taskInputs: { freeze }, artifacts: {
    lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
    portableHtml: group => preparePortableHtml(group),
    preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
      workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination, prepareParent }),
    save: ({ grant, operationId, source, bytes, assertActive, prepareParent }) => host.artifactDeliveries.deliver({
      runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission,
      destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent }),
  }, delegation: {
    availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => true,
    startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
    cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: runId => delegation.cancelRun(runId),
  } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host), provider, runs,
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  return { directory, workspaceRoot, engine, runs, freeze, requests }
}

it('isolates one text response, embeds the two existing PNGs and saves a standalone page with CW04 evidence', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  expect(decision).toMatchObject({ allowed: true, reasons: [] })
  const plan = planFor(decision)
  const workflow = compileStudioPlan(plan)
  expect(workflow.nodes[0]).toMatchObject({ singlePass: true, materialHandoff: { consumedMaterials: decision.consumedMaterials } })
  expect(decision.consumedMaterials).toHaveLength(3)
  const { directory, workspaceRoot, engine, runs, freeze, requests } = await studioFixture(html)
  try {
    const started = await engine.start({ conversationId: 'studio', taskId: 'signup', instruction: studioInstruction(plan),
      documents: [], workspaceRoot, workspaceId: 'local', selection, permission: 'workspace', orchestration: 'workflow', workflow })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify([ended.failure, ended.workflow?.nodes])).toBe('completed')
    expect(freeze).toHaveBeenCalledTimes(1)
    expect(ended.requests).toHaveLength(0)
    expect(requests).toHaveLength(1)
    expect(requests[0].tools ?? []).toHaveLength(0)
    const child = await runs.read(ended.workflow!.nodes.n1.childRunId!)
    expect(child?.tools).toEqual([])
    const message = JSON.stringify(requests[0].messages)
    for (const value of ['2026-05-16', '20', '17', 'remaining', '3', '#hero-bg', '#mascot', '#event-date', '#remaining'])
      expect(message).toContain(value)
    expect(message).not.toMatch(privateData)
    expect(message).not.toMatch(/base64|iVBOR|image_url|task-requirements/)
    const files = await fs.readdir(workspaceRoot)
    expect(files).toHaveLength(1)
    const page = await fs.readFile(path.join(workspaceRoot, files[0]), 'utf8')
    expect(page).not.toMatch(privateData)
    expect(page).not.toMatch(/cw-result|schedule-v1|cw04Handoff|linkedWorkbook|\.xlsx|red\.png|blue\.png/)
    const dom = await JSDOM.fromFile(path.join(workspaceRoot, files[0]))
    const doc = dom.window.document
    expect(doc.characterSet).toBe('UTF-8')
    expect(doc.body.textContent).toContain('场次 A')
    expect(doc.querySelector('#hero-bg')?.getAttribute('src')).toBe(red)
    expect(doc.querySelector('#mascot')?.getAttribute('src')).toBe(blue)
    expect(doc.querySelector('#event-date')?.textContent).toBe('2026-05-16')
    expect(doc.querySelector('#remaining')?.textContent).toBe(String(20 - 17))
    dom.window.close()
    const result = workflowOutputValue(ended.workflow!, 'n1', new Map([[ended.runId, ended]])) as any
    const receipt = (result.data.snapshot ?? result.data).materialReceipt
    expect(receipt).toMatchObject({ allowed: true, consumedMaterials: decision.consumedMaterials, cw04Handoff: {
      publicFields: fields, sourceVersion: 'schedule-v1', sheet: '排期', keyColumn: '场次', keyValue: 'A',
      targetLocators: { date: '#event-date', remaining: '#remaining' }, initialValues: { date: fields.date, remaining: 3 },
      consumedMaterials: decision.consumedMaterials,
    } })
    if (process.env.CW03_EVIDENCE_DIR) {
      await fs.writeFile(path.join(process.env.CW03_EVIDENCE_DIR, 'signup.html'), page)
      await fs.writeFile(path.join(process.env.CW03_EVIDENCE_DIR, 'cw04Handoff.json'), JSON.stringify(receipt.cw04Handoff, null, 2))
    }
    // Same saved run, but a mismatched launch, handoff or actual assembly must never auto-finish.
    const autoFinish = () => (engine as any).handoffStudio({ record: ended, ordinary: true })
    ended.input.documents = [{ documentId: 'unread', writable: [], selection: [{ kind: 'document' }] }]
    expect(await autoFinish()).toBe(false)
    ended.input.documents = []
    ended.input.inputContext = { attachments: [{}] } as any
    expect(await autoFinish()).toBe(false)
    delete ended.input.inputContext
    ended.input.fileContext = { openFiles: [], references: [{ path: 'unread.xlsx', scope: 'file', pinned: true }] }
    expect(await autoFinish()).toBe(false)
    delete ended.input.fileContext
    ended.steering = [{ submissionId: 'late', text: '改为场次 B', acceptedAt: 2 }]
    expect(await autoFinish()).toBe(false)
    delete ended.steering
    const binding = (ended.workflow!.definition.nodes[0] as any).materialHandoff.binding
    for (const [item, patch] of [
      [binding.images[0], { sourceVersion: 'other' }], [binding.images[1], { selector: '#wrong' }],
      [binding.images[0], { digest: '0'.repeat(64) }], [binding.images[1], { id: 'background' }],
      [binding.projection, { digest: '0'.repeat(64) }], [binding.projection, { sourceVersion: 'other' }],
    ]) {
      const original = { ...item }
      Object.assign(item, patch)
      expect(await autoFinish(), JSON.stringify(patch)).toBe(false)
      Object.assign(item, original)
    }
    for (const records of [(ended.workflow!.definition.nodes[0] as any).materialHandoff.consumedMaterials,
      receipt.consumedMaterials, receipt.cw04Handoff.consumedMaterials]) {
      const original = records[0]
      records[0] = { ...original, sourceVersion: 'other' }
      expect(await autoFinish()).toBe(false)
      records[0] = { ...original, slotId: 'other' }
      expect(await autoFinish()).toBe(false)
      records[0] = original
    }
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it.each([
  ['files', { projection: { kind: 'files', entries: ['schedule.xlsx'] } }, /目录清单/],
  ['shared', { projection: { kind: 'shared', text: '排期 A 余位 3' } }, /shared/],
  ['truncated', { projection: { ...projection, truncated: true } }, /截断/],
  ['paginated', { projection: { ...projection, paginated: true } }, /分页/],
  ['opaque', { projection: { ...projection, opaque: true } }, /不透明/],
  ['crop', { images: [{ ...images[0], needsCropReview: true }, images[1]] }, /裁切/],
  ['unresolved', { images: [images[0]] }, /未解析/],
  ['unauthorized', { images: [{ ...images[0], source: 'unknown.png' }, images[1]] }, /未授权/],
  ['private', { projection: { ...projection, fields: { ...fields, 联系人电话: '13800000001' } } }, /私有/],
  ['missing', { projection: { ...projection, fields: { ...fields, registered: undefined } } }, /字段/],
  ['invented', { projection: { ...projection, fields: { ...fields, registered: 16, remaining: 4 } } }, /读表/],
  ['selection', { selection: ['n'] }, /选区/],
  ['attachments', { attachments: ['more'] }, /附件/],
  ['extra', { references: ['more'] }, /引用/],
  ['steering', { steering: ['改成海报'] }, /指令/],
] as const)('keeps the tool route and the reason for %s', async (_name, patch, reason) => {
  const decision = await evaluateMaterialShortPath({ ...material, ...patch }, sources)
  expect(decision.allowed).toBe(false)
  expect(decision.reasons.join()).toMatch(reason)
  expect(decision.consumedMaterials).toEqual([])
  const definition = compileStudioPlan(planFor(decision))
  expect(definition.nodes[0]).not.toHaveProperty('singlePass')
  expect(definition.nodes[0]).toMatchObject({ delegation: { outputs: [expect.stringMatching(/html$/)] } })
  const parent = { workflow: createWorkflow(definition), input: { documents: [] } } as unknown as ExecutionRunRecord
  const worker = definition.nodes[0]
  if (worker.kind !== 'worker') throw new Error('expected worker')
  const handoff = isolatedWorkflowHandoff(parent, worker, new Map())
  expect(handoff.current.singlePass).toBeUndefined()
  expect(JSON.stringify(handoff)).toMatch(reason)
  expect(JSON.stringify(handoff)).not.toContain('13800000001')
})

function completeReply(child: ExecutionRunRecord, reply: string) {
  child.status = 'completed'
  child.messages = [{ role: 'assistant', content: reply }]
  child.requests = [{ requestId: 'answer', state: 'completed', finishReason: 'stop',
    assistantMessageIndex: 0 }] as ExecutionRunRecord['requests']
  return child
}

it.each(['version', 'corrupt', 'swapped', 'extra', 'steering', 'selection', 'attachments', 'references'])('checks the actual isolated inputs again on %s changes', async change => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const workflow = createWorkflow(compileStudioPlan(planFor(decision)))
  const worker = workflow.definition.nodes[0]
  if (worker.kind !== 'worker') throw new Error('expected worker')
  const parent = { runId: 'parent', workflow, status: 'running', input: { documents: [], permission: 'workspace', selection } } as unknown as ExecutionRunRecord
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _, onPrepared, params) => {
    child = { runId: 'child', input, delegatedBy: params?.delegatedBy, status: 'running',
      initialMessageCount: 0, messages: [], tools: [], requests: [] } as unknown as ExecutionRunRecord
    await onPrepared?.(child)
    return child
  })
  const runner = new NativeTaskRunner({ engine: () => ({ read: async () => parent,
    workflowHandoff: async () => isolatedWorkflowHandoff(parent, worker, new Map()), start,
    subscribe: () => () => {}, resume: vi.fn(), wait: async () => completeReply(child, html), stop: vi.fn(), message: vi.fn() }) })
  const intent = { delivery: 'text' as const, goal: worker.task, sources: sources.map(s => s.source) }
  const requirements = await runner.requirements('parent', { callId: 'call', intent })
  if (change === 'steering') parent.steering = [{ submissionId: 's', text: 'change', acceptedAt: 1 }]
  if (change === 'selection') parent.input.documents = [{ documentId: 'd', writable: [], selection: [{ kind: 'document' }] }]
  if (change === 'attachments') parent.input.inputContext = { attachments: [{}] } as any
  if (change === 'references') parent.input.fileContext = { openFiles: [], references: [{ path: 'extra.txt', scope: 'file', pinned: true }] }
  const prepared = structuredClone(sources)
  if (change === 'version') prepared[0].version = 'changed'
  if (change === 'corrupt') prepared[0].bytes = new Uint8Array([0x89, 80, 78, 71])
  if (change === 'swapped') prepared[0].bytes = prepared[1].bytes
  if (change === 'extra') prepared.push({ ...prepared[0], source: 'another.png', name: 'another.png' })
  const result = await runner.run({ runId: 'parent', taskId: 'task', jobId: 'job', permission: 'workspace',
    intent, sources: [...prepared, requirements], requirements, copyRoot: tmpdir() })
  expect(start, result.reason).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][3]?.singlePass).toBeUndefined()
  expect(result.materialReceipt?.allowed).toBe(false)
  expect(result.materialReceipt?.reasons.length).toBeGreaterThan(0)
  expect(child.input.instruction).not.toContain('"allowed":true')
  expect(result).toMatchObject({ status: 'failed', candidateComplete: false, reason: expect.stringMatching(/占位/) })
  expect(result.textDelivery).toBeUndefined()
})

it('rejects swapped images, hidden or incorrect targets, workbook links and private data', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  for (const content of [html.replace('cw-result:background', 'cw-result:character'), html.replace('id="remaining"', 'hidden id="remaining"'),
    html.replace('></b>', '>4</b>'), html.replace('</body>', '<script>fetch("schedule.xlsx")</script></body>'),
    html.replace('</body>', '<img src="more.png"></body>'), html.replace('</body>', 'D:/private/input</body>'),
    html.replace('</body>', '后台借用礼堂钥匙</body>')]) {
    await expect(assembleMaterialPage(content, decision, sources)).rejects.toThrow()
  }
})

// Use the real job owner, workspace and seal. The controlled child ends with an ordinary final answer.
async function workerJob(options: { reply: string; shared?: string; task?: string; versionChange?: boolean; truncated?: boolean
    files?: Record<string, string>; upstream?: boolean; inputs?: Record<string, number>; prepared?: PreparedTaskSource[] },
  check: (state: { child: ExecutionRunRecord; job: Awaited<ReturnType<DelegationJobService['wait']>>
    directory: string; runner: NativeTaskRunner; service: DelegationJobService; singlePass?: string }) => Promise<void>) {
  const prepared = structuredClone(options.prepared ?? sources)
  const decision = await evaluateMaterialShortPath({ ...material, truncated: options.truncated }, prepared)
  const plan = planFor(decision)
  plan.brief = options.shared ?? ''
  if (options.task) plan.nodes[0].task = options.task
  const workflow = createWorkflow(compileStudioPlan(plan))
  const worker = workflow.definition.nodes[0]
  if (worker.kind !== 'worker') throw new Error('expected worker')
  if (options.inputs) worker.inputs = options.inputs
  const parent = { runId: 'parent', workflow, status: 'running',
    input: { documents: [], permission: 'workspace', selection } } as unknown as ExecutionRunRecord
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'cw03-job-'))
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared, params) => {
    child = { runId: 'child', input, delegatedBy: params?.delegatedBy, status: 'running',
      initialMessageCount: 0, messages: [], tools: [], requests: [] } as unknown as ExecutionRunRecord
    await onPrepared?.(child)
    for (const [name, text] of Object.entries(options.files ?? {})) await fs.writeFile(path.join(input.workspaceRoot!, name), text)
    if (options.truncated) await fs.writeFile(path.join(input.workspaceRoot!, worker.product!.file), options.reply)
    return child
  })
  const runner = new NativeTaskRunner({ engine: () => ({
    read: async id => id === 'parent' ? parent : child,
    workflowHandoff: async () => {
      const handoff = isolatedWorkflowHandoff(parent, worker, new Map())
      if (options.upstream) for (let i = 0; i < 30; i++) handoff.current.inputs.dependencies['n' + i] = {
        status: 'succeeded', sourceId: 'run:parent:tool:' + i, output: 'x'.repeat(5000),
      }
      return handoff
    }, start,
    subscribe: () => () => {}, resume: vi.fn(), stop: vi.fn(), message: vi.fn(),
    wait: async () => completeReply(child, options.reply),
  }) })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: runner })
  if (options.versionChange) prepared[0].version = 'changed'
  try {
    await service.startNative({ runId: 'parent', taskId: 'call', jobId: 'job', permission: 'workspace', sources: prepared,
      intent: { goal: worker.task, sources: prepared.map(s => s.source), ...(options.truncated
        ? { outputs: [worker.product!.file] } : { delivery: 'text' as const }) } })
    const job = await service.wait('parent', 'job', 10000)
    expect(start, job.reason).toHaveBeenCalledOnce()
    expect(child.status, job.reason).toBe('completed')
    expect(parent.workflow!.nodes.n1.jobId).toBeUndefined()
    await check({ child, job, service, runner, directory, singlePass: start.mock.calls[0][3]?.singlePass })
  } finally {
    await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

const finished = html.replace('cw-result:character', 'blue.png').replace('cw-result:background', 'red.png')
  .replace('></time>', '>2026-05-16</time>').replace('></b>', '>3</b>')

function portableGroup(content: string, files: Record<string, string>) {
  return artifactGroupInput('index.html', [
    ...Object.entries({ 'index.html': content, ...files }).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) })),
    ...sources.slice(0, 2),
  ])
}

async function expectBlockedDependency(reply: string, files: Record<string, string>) {
  await workerJob({ reply, files, truncated: true }, async ({ job, directory }) => {
    expect(job).toMatchObject({ status: 'failed', candidateComplete: false, artifacts: [], reason: expect.stringMatching(/占位符/) })
    const [folder] = await fs.readdir(path.join(directory, 'jobs'))
    await expect(fs.stat(path.join(directory, 'jobs', folder, 'artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  await expect(preparePortableHtml(portableGroup(reply, files))).rejects.toThrow(/占位符/)
}

it.each([
  ['<link rel="stylesheet" href="theme.css">', { 'theme.css': '#hero { background-image: url(cw-result:background) }' }],
  ['<script src="app.js"></script>', { 'app.js': 'new Image().src = "workspace-image:old"' }],
  ['<script type="module" src="app.mjs"></script>', { 'app.mjs': 'import "./photo.js"', 'photo.js': 'new Image().src = "cw-result:background"' }],
  ['<link rel="stylesheet" href="theme.css">', { 'theme.css': '@import "a.css";', 'a.css': '#hero { background-image: image-set("cw-result:slot" 1x); }' }],
  ['<link rel="stylesheet" href="escaped.css">', { 'escaped.css': '#hero { background: u\\72l(workspace-image:x); }' }],
  ['<script src="background.js"></script>', { 'background.js': 'document.body.style.backgroundImage = "url(\\x63w-result:slot)"' }],
  ['<link rel="stylesheet" href="theme.css">', { 'theme.css': '@import "a.css";', 'a.css': '#hero { background: u\\72l("cw-result:slot"/**/); }' }],
  ['<script src="layers.js"></script>', { 'layers.js': 'const bg = "linear-gradient(red,blue),url(\\x63w-result:slot)"; document.body.style.backgroundImage = bg;' }],
  ['<script src="alert.js"></script>', { 'alert.js': 'const note = "cw-result:slot"; document.title = note; function alert(x) { document.querySelector("img").src = x; } alert(note);' }],
] as const)('rejects unassembled dependencies before sealing and packaging %s', async (tag, files) => {
  await expectBlockedDependency(finished.replace('<body>', '<body>' + tag), files)
})

it.each([
  ['class console', 'class console { static log(x) { document.querySelector("img").src = x } } console.log(note);'],
  ['document parameter', 'function show(document) { document.body.textContent = note; } ' +
    'show({ body: { set textContent(x) { window.document.querySelector("img").src = x } } });'],
])('rejects an image write through a shadowed %s before sealing and packaging', async (_, code) => {
  const reply = finished.replace('</body>', '<script src="shadow.js"></script></body>')
  await expectBlockedDependency(reply, { 'shadow.js': 'const note = "cw-result:slot"; ' + code })
})

const shadowConsole = 'class console { static log(x) { document.querySelector("img").src = x } }'
const logNote = 'const note = "cw-result:slot"; console.log(note);'

it('rejects a console shadowed across external classic scripts before sealing and packaging', async () => {
  const reply = finished.replace('</body>', '<script src="a.js"></script><script src="b.js"></script></body>')
  await expectBlockedDependency(reply, { 'a.js': shadowConsole, 'b.js': logNote })
})

it('rejects a classic-script note consumed as an image by another script (inline and external)', async () => {
  const consumer = 'document.querySelector("img").src = note;'
  const inline = finished.replace('</body>', `<script>${logNote}</script><script>${consumer}</script></body>`)
  expect(hasMaterialPlaceholder(inline)).toBe(true)
  await expectBlockedDependency(inline, {})
  const reply = finished.replace('</body>', '<script src="a.js"></script><script src="b.js"></script></body>')
  await expectBlockedDependency(reply, { 'a.js': logNote, 'b.js': consumer })
})

it('catches module reads of classic globals and escaped eval while allowing comments, local bindings and cross-script text reads', async () => {
  const modRead = finished.replace('</body>', `<script>${logNote}</script><script type="module">document.querySelector("img").src = note;</script></body>`)
  expect(hasMaterialPlaceholder(modRead)).toBe(true)
  await expectBlockedDependency(modRead, {})
  const escapedEval = finished.replace('</body>', `<script>${logNote}</script><script>ev\\u0061l('document.querySelector("img").src = note;')</script></body>`)
  expect(hasMaterialPlaceholder(escapedEval)).toBe(true)
  await expectBlockedDependency(escapedEval, {})
  const commentOnly = finished.replace('</body>', '<script src="note.js"></script></body>')
  await expect(preparePortableHtml(portableGroup(commentOnly, { 'note.js': logNote + '\n// with caption' }))).resolves.toBeDefined()
  const localParam = finished.replace('</body>', `<script>${logNote}</script><script>function f(note) { document.querySelector("img").src = note; } f("red.png");</script></body>`)
  expect(hasMaterialPlaceholder(localParam)).toBe(false)
  const textOnly = finished.replace('</body>', `<script>${logNote}</script><script>document.title = note;</script></body>`)
  expect(hasMaterialPlaceholder(textOnly)).toBe(false)
  const memberEval = finished.replace('</body>', `<script>${logNote}</script><script>window.eval('document.querySelector("img").src = note;')</script></body>`)
  expect(hasMaterialPlaceholder(memberEval)).toBe(true)
  await expectBlockedDependency(memberEval, {})
  const localFn = finished.replace('</body>', `<script>${logNote}</script><script type="module">function Function(x) { return x; } Function("caption");</script></body>`)
  expect(hasMaterialPlaceholder(localFn)).toBe(false)
  const defaultParam = finished.replace('</body>', `<script>${logNote}</script><script>function f(src = note) { var note = "red.png"; document.querySelector("img").src = src; } f();</script></body>`)
  expect(hasMaterialPlaceholder(defaultParam)).toBe(true)
  await expectBlockedDependency(defaultParam, {})
  const destructuredFn = finished.replace('</body>', `<script>${logNote}</script><script>const { Function } = globalThis; Function('document.querySelector("img").src = note;')();</script></body>`)
  expect(hasMaterialPlaceholder(destructuredFn)).toBe(true)
  await expectBlockedDependency(destructuredFn, {})
  const destructuredAssign = finished.replace('</body>', `<script>${logNote}</script><script>let Function; ({ Function } = globalThis); Function('document.querySelector("img").src = note;')();</script></body>`)
  expect(hasMaterialPlaceholder(destructuredAssign)).toBe(true)
  await expectBlockedDependency(destructuredAssign, {})
  const aliasAssign = finished.replace('</body>', `<script>${logNote}</script><script>let e; ({ eval: e } = self); e('document.querySelector("img").src = note;');</script></body>`)
  expect(hasMaterialPlaceholder(aliasAssign)).toBe(true)
  await expectBlockedDependency(aliasAssign, {})
})

it('keeps baseline CW02.5 generation for cross-script note and custom console.table in non-strict mode', async () => {
  const run = async (content: string) => {
    const runTool = vi.fn(async () => ({ result: { kind: 'read' as const, data: { status: 'ready', htmlSource: red } } }))
    await assemblePageAssets({ content, slots: [{ id: 'bg', role: 'background', prompt: 'red' }], canGenerate: true, runTool })
    return runTool.mock.calls.length
  }
  const mixed = '<img id="bg"><script>const note = "cw-result:bg"; console.log(note);</script><script>document.querySelector("img").src = note;</script>'
  const shadowed = '<img id="bg"><script>class console { static table(x) { document.querySelector("img").src = x; } } const note = "cw-result:bg"; console.table(note);</script>'
  expect(await run(mixed)).toBe(1)
  expect(await run(shadowed)).toBe(1)
})

it('rejects a console shadowed across inline classic scripts but keeps module declarations local', async () => {
  const reply = finished.replace('</body>', `<script>${shadowConsole}</script><script>${logNote}</script></body>`)
  expect(hasMaterialPlaceholder(reply)).toBe(true)
  await expectBlockedDependency(reply, {})
  expect(hasMaterialPlaceholder(reply.replace('<script>', '<script type="module">'))).toBe(false)
})

it('does not let a nested title assignment hide the outer consumer before sealing and packaging', async () => {
  const assignment = 'document.title = "cw-result:slot"'
  const reply = finished.replace('</body>', `<script>${shadowConsole} console.log(${assignment});</script></body>`)
  await expectBlockedDependency(reply, {})
  expect(hasMaterialPlaceholder(`function read() { return ${assignment} }`, 'module')).toBe(true)
  expect(hasMaterialPlaceholder(`console.log(${assignment});`, 'module')).toBe(false)
})

it('keeps the exact inline title assignment on an unshadowed DOM element', async () => {
  const script = 'const el = document.querySelector("img"); el.setAttribute("title", "cw-result:slot");'
  const reply = finished.replace('</body>', `<script>${script}</script></body>`)
  await workerJob({ reply, truncated: true }, async ({ job }) => {
    expect(job).toMatchObject({ status: 'ready', candidateComplete: true })
  })
  expect(new TextDecoder().decode(await preparePortableHtml(portableGroup(reply, {})))).toContain(script)
})

it('seals and packages a literal title on a const DOM element without replacing the text', async () => {
  const reply = finished.replace('</body>', '<script src="title.js"></script></body>')
  const files = { 'title.js': 'const el = document.querySelector("img"); el.setAttribute("title", "cw-result:slot");' }
  await workerJob({ reply, files, truncated: true }, async ({ job }) => {
    expect(job).toMatchObject({ status: 'ready', candidateComplete: true })
    expect(job.artifacts.map(item => item.name)).toContain('title.js')
  })
  const bytes = await preparePortableHtml(portableGroup(reply, files))
  expect(new TextDecoder().decode(bytes)).toContain('cw-result:slot')
})

it('allows a placeholder mentioned solely as text, rejecting mixed or unknown uses', async () => {
  const text = 'const note = "cw-result:slot"; document.body.textContent = note;'
  expect(hasMaterialPlaceholder(text, 'module')).toBe(false)
  const elements = 'const el = document.getElementById("label"), other = document.createElement("p"); '
  expect(hasMaterialPlaceholder(elements + 'let note = "workspace-image:x"; el.innerText = note; other.textContent = note', 'module')).toBe(false)
  for (const suffix of ['img.src = note', 'consume(note)', 'img.style.background = note', 'consume(el.innerText = note)', 'consume({ textContent: note })'])
    expect(hasMaterialPlaceholder(text + suffix, 'module')).toBe(true)
  const reply = finished.replace('<body>', '<body><script src="note.js"></script>')
  await expect(preparePortableHtml(portableGroup(reply, { 'note.js': text }))).resolves.toBeDefined()
})

it('checks the receiver of both literal and named text writes in its own scope', () => {
  const note = 'const note = "cw-result:slot"; '
  const element = 'const el = document.querySelector("img"); '
  for (const attr of ['title', 'alt', 'aria-label', 'data-note'])
    expect(hasMaterialPlaceholder(note + element + 'el.setAttribute("' + attr + '", note)', 'module'), attr).toBe(false)
  for (const use of ['document.title = note', 'document.querySelector("p").textContent = note',
    'const Logger = class console {}; console.log(note)', 'try {} catch (document) {} document.title = note'])
    expect(hasMaterialPlaceholder(note + use, 'module'), use).toBe(false)
  for (const use of ['const x = { set textContent(v) { img.src = v } }; x.textContent = note',
    'const Logger = class console { static run() { console.log(note) } }; Logger.run()',
    'function show(document) { document.querySelector("p").textContent = note }',
    'function show(document) { ' + element + 'el.setAttribute("title", note) }',
    'try {} catch (console) { console.log(note) }', 'el.innerText = note', element + 'el = other; el.title = note']) {
    expect(hasMaterialPlaceholder(note + use, 'module'), use).toBe(true)
    expect(hasMaterialPlaceholder(use.replace(/\bnote\b/, '"cw-result:slot"'), 'module'), use).toBe(true)
  }
})

it('only trusts unshadowed text calls when classifying placeholder strings', () => {
  const note = 'const note = "cw-result:slot"; '
  for (const use of ['document.body.textContent = note', 'console.log(note)', 'alert(note)', 'document.createTextNode(note)'])
    expect(hasMaterialPlaceholder(note + use, 'module'), use).toBe(false)
  for (const use of ['function alert(x) { img.src = x } alert(note)', 'function alert(x) { img.src = x } alert("cw-result:slot")',
    'function show(console) { console.log(note) }', 'function show(document) { document.createTextNode(note) }'])
    expect(hasMaterialPlaceholder(note + 'document.title = note; ' + use, 'module'), use).toBe(true)
})

it('maps commented CSS URLs and composite JS backgrounds back to their authored positions', async () => {
  const source = '<style>b{background:u\\72l(/**/ "cw-result:slot"/**/)}</style>' +
    '<script>const bg = "linear-gradient(red,blue),url(\\x63w-result:slot)"; document.body.style.backgroundImage = bg;</script>'
  const url = 'url(data:image/png;base64,AQID)'
  expect(await inlinePageImages(source, async () => ({ mimeType: 'image/png', bytes: Uint8Array.of(1, 2, 3) })))
    .toBe('<style>b{background:' + url + '}</style>' +
      '<script>const bg = "linear-gradient(red,blue),' + url + '"; document.body.style.backgroundImage = bg;</script>')
})

it('rewrites the authored spans of decoded CSS and JS without disturbing surrounding text', async () => {
  const read = vi.fn(async () => ({ mimeType: 'image/png', bytes: Uint8Array.of(1, 2, 3) }))
  const source = '<style>b{background:image-set("cw-result:slot" 1x, u\\72l(cw-result:slot) 2x)}</style>' +
    '<script>el.style.backgroundImage="url(\\x63w-result:slot), url(cw-result:slot)";</script>'
  const url = 'url(data:image/png;base64,AQID)'
  expect(await inlinePageImages(source, read)).toBe('<style>b{background:image-set(' + url + ' 1x, ' + url + ' 2x)}</style>' +
    '<script>el.style.backgroundImage="' + url + ', ' + url + '";</script>')
  expect(read).toHaveBeenCalledExactlyOnceWith('slot')
})

it('keeps relative images and ignores obsolete references in HTML, stylesheet and script comments', async () => {
  const reply = finished.replace('<body>', '<body><!-- cw-result:old --><link rel="stylesheet" href="theme.css"><script src="app.js"></script>')
  const files = { 'theme.css': '/* url(cw-result:old) */ body{background:url(red.png)}', 'app.js': '// pic.src = "workspace-image:old"\n' }
  await workerJob({ reply, files, truncated: true }, async ({ job }) => {
    expect(job).toMatchObject({ status: 'ready', candidateComplete: true })
    expect(job.artifacts.map(item => item.name)).toEqual(expect.arrayContaining(['theme.css', 'app.js', 'red.png', 'blue.png']))
  })
  const bytes = await preparePortableHtml(portableGroup(reply, { ...files, 'unused.css': 'body{background:url(cw-result:unused)}' }))
  expect(new TextDecoder().decode(bytes)).toContain(red)
})

function childBrief(child: ExecutionRunRecord) {
  return JSON.parse(child.input.instruction.split('共享约定、目标、来源版本和成果如下：\n')[1])
}

const phone = '13800000001'
async function privatePlan() {
  const plan = planFor(await evaluateMaterialShortPath(material, sources))
  plan.brief = '公开说明 联系人电话 ' + phone
  return plan
}

it('withholds a missing studio run’s brief but retains ordinary history through compilation and prepareContext', async () => {
  const text = studioInstruction(await privatePlan())
  const ordinary = '报名页请保留绿色标题'
  expect(text).toContain(phone)
  const { engine, directory, workspaceRoot, runs, requests } = await studioFixture('已收到')
  try {
    const { context } = await conversationHistoryIndex({ conversationId: 'private', workspaceId: 'local',
      title: '校园艺术节', attachmentIds: [], inputDraft: '', inputAttachments: [], frozenContextRefs: [],
      runIndex: { builtinRunIds: ['missing', 'missing-chat'], externalRunIds: [], externalPortIds: [] }, revision: 0, createdAt: 0, updatedAt: 0,
      messages: [
        { role: 'user', messageId: 'original', runId: 'missing', text, attachmentIds: [], createdAt: 0 },
        { role: 'user', messageId: 'chat', runId: 'missing-chat', text: ordinary, attachmentIds: [], createdAt: 1 },
      ],
    }, id => runs.read(id))
    expect(context[0].message.content).toContain('不可回读')
    expect(context[1].message.content).toBe(ordinary)
    const instruction = '继续'
    const prepare = vi.spyOn(engine as any, 'prepareContext')
    const started = await engine.start({ conversationId: 'private', taskId: 'followup', instruction,
      documents: [], workspaceRoot, selection, permission: 'workspace',
      inputContext: { id: 'followup', capturedAt: 2, instruction, context, attachments: [] } })
    const ended = await engine.wait(started.runId)
    expect(requests, JSON.stringify(ended.failure)).toHaveLength(1)
    const prepared = await prepare.mock.results[0].value
    for (const payload of [JSON.stringify(context), JSON.stringify(ended.messages.slice(0, ended.initialMessageCount)),
      prepared.serialized, JSON.stringify(requests[0].messages)]) {
      expect(payload).toContain(ordinary)
      expect(payload).not.toContain(phone)
    }
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('keeps the submitted goal on the host through forced compaction, prefix reuse and continuation', async () => {
  const plan = await privatePlan()
  const { engine, directory, workspaceRoot } = await studioFixture(finished)
  try {
    const started = await engine.start({ conversationId: 'private', taskId: 'compact', instruction: studioInstruction(plan),
      documents: [], workspaceRoot, selection, permission: 'workspace', orchestration: 'workflow', workflow: compileStudioPlan(plan) })
    const record = await engine.wait(started.runId)
    expect(record.input.instruction).toContain(phone)
    expect(record.workingNote!.goal).toContain(phone)
    const history = await conversationHistoryIndex({ conversationId: record.input.conversationId, workspaceId: 'local',
      title: '校园艺术节', attachmentIds: [], inputDraft: '', inputAttachments: [], frozenContextRefs: [],
      runIndex: { builtinRunIds: [record.runId], externalRunIds: [], externalPortIds: [] }, revision: 0, createdAt: 0, updatedAt: 0,
      messages: [{ role: 'user', messageId: 'original', runId: record.runId, text: record.input.instruction, attachmentIds: [], createdAt: 0 }],
    }, async () => record)
    expect(JSON.stringify(history.context)).toContain('汇总实际结果')
    expect(JSON.stringify(history.context)).not.toContain(phone)
    expect(new TextDecoder().decode(createNativeTaskRequirementsSource(record).bytes)).not.toContain(phone)
    record.messages.push({ role: 'assistant', content: '较早的答复'.repeat(5000) },
      { role: 'user', content: '继续' }, { role: 'assistant', content: '当前答复' })
    const local = engine as any
    vi.spyOn(local, 'checkpoint').mockResolvedValue(undefined)
    const active = { record, controller: new AbortController(), contextScale: 1, forceCompaction: true,
      modelImages: new ExecutionModelImageProjection(), previousAssemblyInputs: [] }
    const request = await local.prepareContext(active, [], [])
    expect(record.compacted?.fromMessage).toBeGreaterThan(record.initialMessageCount)
    const facts = JSON.parse(record.compacted!.facts)
    expect(facts.originalGoal).toContain('汇总实际结果')
    for (const text of [facts.originalGoal, request.serialized, (await local.prepareContext(active, [], [])).serialized,
      local.facts([record], true), local.facts([{ ...record, goalContinuationRunId: 'earlier' }], true)]) {
      expect(text).toContain('汇总实际结果')
      expect(text).not.toContain(phone)
    }
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('projects only the material task.note receipt while retaining the original host goal', async () => {
  const plan = await privatePlan()
  const instruction = studioInstruction(plan)
  for (const workflow of [compileStudioPlan(plan), undefined]) {
    const input = { instruction, workflow }
    const record = { input, status: 'running', version: 3, workingNote: initialWorkingNote(input), tools: [] } as unknown as ExecutionRunRecord
    const call = { name: 'task.note', input: { remaining: [] } }
    const { note, result } = prepareTaskNote(record, call.input, record.version)
    const projected = projectCurrentToolResult({ callId: 'note', call, result }, [], 'run:test:tool:note')
    expect(note.goal).toContain(phone)
    expect(record.workingNote!.goal).toContain(phone)
    expect(projected).toMatchObject({ kind: 'read', data: { workingNote: {
      goal: workflow ? expect.stringContaining('汇总实际结果') : instruction, remaining: [] } } })
    if (workflow) expect(JSON.stringify(projected)).not.toContain(phone)
  }
})

it('keeps file paths and versions host-only during initial compilation and attachment recompilation', async () => {
  const plan = await privatePlan()
  const fileContext = { openFiles: [], references: [{ scope: 'file' as const, pinned: true,
    path: '联系人电话-' + phone + '.png', fileVersion: 'v-' + phone }] }
  const { engine, directory, workspaceRoot } = await studioFixture(finished)
  try {
    const record = await engine.start({ conversationId: 'private', taskId: 'context', instruction: studioInstruction(plan),
      documents: [], workspaceRoot, selection, permission: 'workspace', orchestration: 'workflow', fileContext, workflow: compileStudioPlan(plan) })
    await engine.wait(record.runId)
    expect(record.input.fileContext).toEqual(fileContext)
    expect(JSON.stringify(record.messages.slice(0, record.initialMessageCount))).not.toContain(phone)
    // Exercise the older prepared prefix as well as the new initial compiler.
    record.messages.splice(record.initialMessageCount++ - 1, 0, { role: 'system', content: formatExecutionFileContext(fileContext) })
    const local = engine as any
    const retry = { ...record, initialPayload: { ...record.initialPayload, delivery: { status: 'prepared' },
      explicitAttachments: [{ delivery: 'inline' }] } }
    const compile = vi.spyOn(local.options.initialCompiler, 'compile')
    vi.spyOn(local, 'checkpoint').mockResolvedValue(undefined)
    await local.reduceRejectedInitialPayload({ record: retry, tools: [] })
    expect(compile).toHaveBeenCalledOnce()
    const rebuilt = compile.mock.calls[0][0] as { input: { instruction: string; context: unknown[] } }
    expect(rebuilt.input.instruction).toContain('汇总实际结果')
    expect(rebuilt.input.context.length).toBeGreaterThan(0)
    expect(JSON.stringify(rebuilt.input)).not.toContain(phone)
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('keeps the raw brief away from an unbound single-pass sibling without dropping its own context', async () => {
  const plan = await privatePlan()
  plan.nodes.push({ id: 'n2', kind: 'worker', label: '简介', task: '写简介', context: '使用短句', needs: [], singlePass: true })
  const runner = new NativeTaskRunner({ engine: () => undefined })
  for (const withMaterial of [true, false]) {
    if (!withMaterial) delete plan.nodes[0].materialHandoff
    const workflow = createWorkflow(compileStudioPlan(plan))
    const node = workflow.definition.nodes.find(n => n.id === 'n2')!
    if (node.kind !== 'worker') throw new Error('expected worker')
    const parent = { runId: 'parent', workflow, input: { instruction: studioInstruction(plan), selection, documents: [] } } as unknown as ExecutionRunRecord
    const requirements = createNativeTaskRequirementsSource(parent, isolatedWorkflowHandoff(parent, node, new Map()))
    const { input, singlePass } = (runner as any).input(parent, { runId: 'parent', jobId: 'writer', taskId: 'intro',
      requirements, sources: [requirements], intent: { delivery: 'text', goal: node.task } })
    expect(singlePass).toContain('写简介')
    expect(singlePass).toContain('使用短句')
    for (const text of [new TextDecoder().decode(requirements.bytes), input.instruction, singlePass]) {
      if (withMaterial) expect(text).not.toContain(phone)
      else expect(text).toContain(plan.brief)
    }
  }
})

it('keeps the frozen protocol isolated when a private workbook value is literally mode', async () => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(sources[2].bytes).buffer)
  book.worksheets[0].getCell('F2').value = 'mode'
  book.worksheets[0].getCell('F3').value = 'dependencies'
  const prepared = [...sources.slice(0, 2), { ...sources[2], bytes: new Uint8Array(await book.xlsx.writeBuffer()) }]
  await workerJob({ reply: finished, prepared, task: '制作报名页 ' + phone, truncated: true, shared: '公开说明',
    inputs: { mode: 1, remaining: 3 } }, async ({ child }) => {
    const brief = childBrief(child)
    const raw = await fs.readFile(path.join(child.input.workspaceRoot!, brief.requirements[0].path), 'utf8')
    const frozen = JSON.parse(raw)
    expect(frozen).toMatchObject({ mode: 'isolated', sharedBrief: '公开说明', advisory: { workflow: {
      context: { mode: 'isolated', shared: '公开说明' }, current: { task: frozen.instruction,
        inputs: { dependencies: {}, materialHandoff: { allowed: false } } } } } })
    expect(frozen.advisory.workflow.current.inputs.provided).toEqual({ remaining: 3 })
    expect(brief.goal).toBe(frozen.instruction)
    expect(brief.goal).toContain('制作报名页')
    expect(raw).not.toContain(phone)
    expect(JSON.stringify(child.input)).not.toContain(phone)
  })
})

it('recovers a legacy material declaration beyond thirty 5 KB dependency outputs from its complete frozen reference', async () => {
  await workerJob({ reply: html, upstream: true }, async ({ child, runner, directory }) => {
    const brief = childBrief(child)
    const projected = brief.requirements[0].advisory.workflow
    expect(projected.modelDelivery.complete).toBe(false)
    expect(projected.current?.inputs?.materialHandoff).toBeUndefined()
    const copyRoot = child.input.workspaceRoot!
    const frozen = JSON.parse(await fs.readFile(path.join(copyRoot, brief.requirements[0].path), 'utf8'))
    expect(frozen.advisory.workflow.current.inputs.materialHandoff).toMatchObject({ allowed: false })
    expect(Object.keys(frozen.advisory.workflow.current.inputs.dependencies)).toHaveLength(30)
    expect(await runner.settleExisting({ runId: 'parent', jobId: 'job', taskId: 'call', childRunId: child.runId,
      delivery: 'text', copyRoot })).toMatchObject({ status: 'unknown', candidateComplete: false, reason: expect.stringMatching(/装配回执未封存/) })
    const jobs = path.join(directory, 'jobs')
    const [folder] = await fs.readdir(jobs)
    const state = path.join(jobs, folder, 'state.json')
    const stored = JSON.parse(await fs.readFile(state, 'utf8'))
    delete stored.materialHandoff
    delete stored.materialReceipt
    delete stored.candidateComplete
    await fs.writeFile(state, JSON.stringify({ ...stored, status: 'running', terminal: false, artifacts: [] }))
    const reopened = new DelegationJobService({ directory: jobs, copyRootBase: path.join(directory, 'copies'), nativeRunner: runner })
    expect(await reopened.status('parent', 'job')).toMatchObject({ status: 'unknown', candidateComplete: false,
      artifacts: [], reason: expect.stringMatching(/装配回执未封存/) })
  })
})

it('keeps the submitted brief out of both compiled and dispatched model messages during material fallback', async () => {
  const plan = planFor(await evaluateMaterialShortPath(material, sources))
  plan.brief = '公开活动说明 联系人电话 13800000001 需准备话筒'
  const workflow = compileStudioPlan(plan)
  const { directory, workspaceRoot, engine, requests } = await studioFixture(finished)
  try {
    const started = await engine.start({ conversationId: 'studio', taskId: 'signup', instruction: studioInstruction(plan),
      documents: [], workspaceRoot, workspaceId: 'local', selection, permission: 'workspace', orchestration: 'workflow', workflow })
    const ended = await engine.wait(started.runId)
    const privateBrief = /联系人电话|13800000001|需准备话筒/
    expect(ended.input.instruction).toContain(plan.brief)
    expect(JSON.stringify(ended.messages.slice(0, ended.initialMessageCount))).not.toMatch(privateBrief)
    expect(requests, JSON.stringify(ended.failure)).toHaveLength(2)
    expect(JSON.stringify(requests[0].messages)).toContain('公开活动说明')
    expect(JSON.stringify(requests[1].messages)).toContain('汇总实际结果')
    for (const request of requests) expect(JSON.stringify(request.messages)).not.toMatch(privateBrief)
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('uses public file paths and versions in fallback sources and redacts sensitive keys and numeric values', async () => {
  const name = '联系人电话-13800000001.png'
  const prepared = [{ ...sources[0], source: name, name, version: 'v-13800000001' }, ...sources.slice(1)]
  const inputs = { 联系人电话: 13800000001, other: 13800000001, capacity: 20 }
  await workerJob({ reply: '<html><body>完成</body></html>', prepared, truncated: true, inputs }, async ({ child }) => {
    const root = child.input.workspaceRoot!
    const brief = childBrief(child)
    const frozen = await fs.readFile(path.join(root, brief.requirements[0].path), 'utf8')
    for (const text of [JSON.stringify(child.input), frozen, JSON.stringify(await fs.readdir(root))])
      expect(text).not.toMatch(/联系人电话|13800000001/)
    expect(JSON.parse(frozen).advisory.workflow.current.inputs.provided.capacity).toBe(20)
    const alias = brief.sources.find((s: { path: string }) => s.path.endsWith('.png') && s.path !== 'red.png')
    expect(alias.source).toBe(alias.path)
    expect(alias.version).toMatch(/^sha256:/)
    expect(JSON.parse(frozen).advisory.workflow.current.inputs.materialHandoff.sources).toContain(alias.path)
    expect((await fs.stat(path.join(root, alias.path))).isFile()).toBe(true)
  })
})

it.each([
  '#remaining,#mascot{display:none} @media (max-width:600px){#remaining,#mascot{display:block}}',
  '#remaining{display:none} :where(#remaining){display:block}',
  '#remaining{display:none} b{display:block}',
  '#mascot{visibility:hidden!important} img{visibility:visible!important}',
  '@media (min-width:900px){body{display:none}}',
  '#remaining{display:none} @layer base {#remaining{display:block}}',
  '@layer base {#remaining{display:none!important}} #remaining{display:block!important}',
  '@media not print {#remaining{display:none}} @layer base {#remaining{display:block}}',
  '@layer first, last; @layer last {b{display:none}} @layer first {#remaining{display:block}}',
  '@layer first, last; @layer first {b{display:none!important}} @layer last {#remaining{display:block!important}}',
  '@layer a.b, a.c; @layer a { @layer c {b{display:none}} } @layer a.b {#remaining{display:block}}',
  '@layer {#remaining{display:block}} @layer {b{display:none}}',
  ':nth-child(1 of #remaining){display:none}',
  ':nth-last-child(2n+1 of time, #remaining){display:none}',
  ':nth-child(1 of #remaining){display:none} #remaining{display:block}',
])('rejects a hidden material target or ancestor after the cascade (%#)', async css => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
    .rejects.toThrow(/不可见/)
})

it.each([
  '@layer base {#remaining{display:none}} #remaining{display:block}',
  ':nth-child(2 of #remaining){display:none}',
  'b:nth-last-child(2 of time, #remaining){display:none}',
  ':unknown-state(1){color:red}',
  '#remaining::before{display:none}',
])('keeps visible targets after layer and filtered sibling matching (%#)', async css => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
    .resolves.toHaveProperty('cw04Handoff')
})

it('gives inline important declarations precedence over important declarations in a layer', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const assemble = (inline: string, layered: string) => assembleMaterialPage(
    html.replace('id="remaining"', 'id="remaining" style="display:' + inline + '!important"')
      .replace('</body>', '<style>@layer base { #remaining { display:' + layered + '!important } }</style></body>'), decision, sources)
  await expect(assemble('none', 'block')).rejects.toThrow(/#remaining 目标不可见/)
  await expect(assemble('block', 'none')).resolves.toHaveProperty('cw04Handoff')
})

it.each(['@media (max-width:600px)', '@media not all', '@media print', '@supports (display:unknown)'])(
  'does not let a conditional layer statement reorder unconditional layers in %s', async condition => {
    const decision = await evaluateMaterialShortPath(material, sources)
    const css = condition + ' { @layer b; } @layer a,b; @layer b { #remaining { display:none } } @layer a { #remaining { display:block } }'
    await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
      .rejects.toThrow(/#remaining 目标不可见/)
  })

it.each(['@media (max-width:600px)', '@supports (display:block)'])(
  'rejects a target hidden only when the layer statement takes effect in %s', async condition => {
    const decision = await evaluateMaterialShortPath(material, sources)
    const css = condition + ' { @layer b; } @layer a,b; @layer b { #remaining { display:block } } @layer a { #remaining { display:none } }'
    await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
      .rejects.toThrow(/#remaining 目标不可见/)
  })

it.each(['@media not all', '@media print'])('uses only the unconditional layer order for %s', async condition => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const assemble = (order: string, a: string, b: string) => {
    const css = condition + ' { @layer b; } @layer ' + order + '; @layer b { #remaining { display:' + b + ' } } @layer a { #remaining { display:' + a + ' } }'
    return assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources)
  }
  // With ordinary declarations the last layer in the unconditional list wins.
  await expect(assemble('a,b', 'none', 'block')).resolves.toHaveProperty('cw04Handoff')
  await expect(assemble('b,a', 'none', 'block')).rejects.toThrow(/#remaining 目标不可见/)
  await expect(assemble('b,a', 'block', 'none')).resolves.toHaveProperty('cw04Handoff')
})

it.each(['', '</style><style>'])('skips the inactive layer block and its registration across %j', async split => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const styles = '<style>@media (max-width:600px) { @layer b; @layer b { p { color:red } } }' + split +
    '@layer a,b; @layer b { #remaining { display:none } } @layer a { #remaining { display:block } }</style>'
  await expect(assembleMaterialPage(html.replace('</body>', styles + '</body>'), decision, sources))
    .rejects.toThrow(/#remaining 目标不可见/)
})

it('limits independent conditional layer blocks to four groups', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const queries = ['max-width:600px', 'orientation:landscape', 'prefers-reduced-motion:reduce', 'hover:hover', 'prefers-color-scheme:dark']
  const css = queries.map((query, i) => `@media (${query}) { @layer l${i} { p { color:red } } }`).join('')
  await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
    .rejects.toThrow(/独立的条件层序超过四组/)
})

it('checks independent layer statements across styles even when both extreme orders are visible', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  // Only the first condition being true leaves b last.
  const styles = '<style>@media (max-width:600px) { @layer c; } @media (orientation:landscape) { @layer b; }</style>' +
    '<style>@layer a,b,c; @layer a { #remaining { display:block } }' +
    '@layer b { #remaining { display:none } } @layer c { #remaining { display:block } }</style>'
  await expect(assembleMaterialPage(html.replace('</body>', styles + '</body>'), decision, sources))
    .rejects.toThrow(/#remaining 目标不可见/)
})

it('limits independent layer conditions without counting repeated conditions twice', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const assemble = (last: string) => {
    const queries = ['max-width:600px', 'orientation:landscape', 'prefers-reduced-motion:reduce', 'hover:hover', last]
    const css = queries.map((query, i) => '@media (' + query + ') { @layer l' + i + '; }').join('')
    return assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources)
  }
  await expect(assemble('hover:hover')).resolves.toHaveProperty('cw04Handoff')
  await expect(assemble('prefers-color-scheme:dark')).rejects.toThrow(/可见性无法确定/)
})

it('matches :scope in a filtered nth-child selector against the HTML root', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const css = ':nth-child(1 of :scope #remaining) { display:none; }'
  await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
    .rejects.toThrow(/#remaining 目标不可见/)
})

it('reports indeterminate visibility for an unsupported selector with hidden declarations', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('</body>', '<style>:unknown-state(1){display:none}</style></body>'), decision, sources))
    .rejects.toThrow(/可见性无法确定|不可见/)
})

it('counts backwards among filtered siblings and hides the second match, the date', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('</body>', '<style>:nth-last-child(2 of time, #remaining){display:none}</style></body>'), decision, sources))
    .rejects.toThrow(/#event-date 目标不可见/)
})

it('accepts an unconditional higher priority reveal of a material target', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  const css = '@media(max-width:600px){#remaining{display:none}} b{display:block!important}'
  await expect(assembleMaterialPage(html.replace('</body>', '<style>' + css + '</style></body>'), decision, sources))
    .resolves.toHaveProperty('cw04Handoff')
})

it.each(['cw-result:', 'workspace-image:'])('refuses a completed fallback reply with %s before sealing', async prefix => {
  await workerJob({ reply: html.replaceAll('cw-result:', prefix), versionChange: true }, async ({ child, job, singlePass, service }) => {
    expect(singlePass).toBeUndefined()
    expect(child.input.instruction).not.toContain('"allowed":true')
    expect(child.input.instruction).toContain('来源版本不一致')
    const copy = JSON.parse(await fs.readFile(path.join(child.input.workspaceRoot!, '__task_requirements.json'), 'utf8'))
    expect(copy.advisory.workflow.current.inputs.materialHandoff).toMatchObject({ allowed: false, reasons: job.materialReceipt?.reasons })
    expect(job.materialReceipt).toMatchObject({ allowed: false, reasons: [expect.stringMatching(/版本/)] })
    expect(job).toMatchObject({ status: 'failed', candidateComplete: false, artifacts: [] })
    await expect(service.readArtifact('parent', 'job', job.outputNames![0])).rejects.toMatchObject({ code: 'artifact-not-ready' })
  })
})

it('still seals a complete tool-authored page on version fallback', async () => {
  await workerJob({ reply: finished, versionChange: true }, async ({ job, singlePass }) => {
    expect(singlePass).toBeUndefined()
    expect(job).toMatchObject({ status: 'ready', candidateComplete: true, materialReceipt: { allowed: false } })
    expect(job.artifacts.map(file => file.name)).toEqual(expect.arrayContaining([job.outputNames![0], 'red.png', 'blue.png']))
  })
})

it('does not recover an unassembled child as complete before the parent records its job id', async () => {
  await workerJob({ reply: html }, async ({ child, job, runner, directory }) => {
    expect(job).toMatchObject({ status: 'ready', materialReceipt: { allowed: true } })
    expect(await runner.settleExisting({ runId: 'parent', jobId: 'job', taskId: 'call', childRunId: child.runId,
      delivery: 'text', copyRoot: child.input.workspaceRoot! })).toMatchObject({ status: 'unknown', candidateComplete: false })
    // Restore the persisted running Job without its assembly receipt. The child itself has already completed.
    const [folder] = await fs.readdir(path.join(directory, 'jobs'))
    const state = path.join(directory, 'jobs', folder, 'state.json')
    const stored = JSON.parse(await fs.readFile(state, 'utf8'))
    expect(stored.materialHandoff).toBe(true)
    delete stored.materialReceipt
    delete stored.candidateComplete
    await fs.writeFile(state, JSON.stringify({ ...stored, status: 'running', terminal: false, artifacts: [] }))
    const reopened = new DelegationJobService({ directory: path.join(directory, 'jobs'),
      copyRootBase: path.join(directory, 'copies'), nativeRunner: runner })
    expect(await reopened.status('parent', 'job')).toMatchObject({ status: 'unknown', candidateComplete: false,
      artifacts: [], reason: expect.stringMatching(/装配/) })
  })
})

it.each(['13800000001', '需准备话筒', red.split(',')[1]])('removes shared private values and bare PNG data (%#)', async secret => {
  const shared = '公开活动说明 ' + secret
  expect(await evaluateMaterialShortPath({ ...material, shared }, sources)).toMatchObject({ allowed: false })
  const versioned = sources.map(s => s === sources[2] ? { ...s, version: secret } : s)
  expect(await evaluateMaterialShortPath({ images, projection: { ...projection, sourceVersion: secret } }, versioned))
    .toMatchObject({ allowed: false, reasons: [expect.stringMatching(/私有|图片字节/)] })
  await workerJob({ reply: finished, shared }, async ({ child, job, singlePass }) => {
    expect(singlePass).toBeUndefined()
    expect(job.materialReceipt?.allowed).toBe(false)
    expect(job.status).toBe('ready')
    expect(JSON.stringify(child.input)).not.toContain(secret)
    expect(child.input.instruction).not.toContain('"allowed":true')
    expect(await fs.readFile(path.join(child.input.workspaceRoot!, '__task_requirements.json'), 'utf8')).not.toContain(secret)
  })
})

it('limits file.read to public cells on truncated fallback and refuses the placeholder file', async () => {
  await workerJob({ reply: html, truncated: true }, async ({ child, directory, job }) => {
    const files = new AgentFileService(new DocumentHostService(path.join(directory, 'documents')))
    const result = await files.execute({ runId: child.runId, workspaceRoot: child.input.workspaceRoot!, permission: 'workspace' },
      'file.read', { path: 'schedule.xlsx' }, 'read')
    const message = JSON.stringify(modelToolResult('file.read', { kind: 'read', data: result.data }))
    expect(message).toContain('2026-05-16')
    expect(message).toContain('2026-05-17')
    expect(message).not.toMatch(/联系人电话|内部备注|1380000000[12]|后台借用礼堂钥匙|需准备话筒/)
    expect(job).toMatchObject({ status: 'failed', candidateComplete: false, artifacts: [] })
  })
})

it('checks formula-cached keys alongside literal keys before admitting a static row', async () => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(sources[2].bytes).buffer)
  book.worksheets[0].getCell('A3').value = { formula: 'A2', result: 'A' }
  const changed = [...sources.slice(0, 2), { ...sources[2], bytes: new Uint8Array(await book.xlsx.writeBuffer()) }]
  const decision = await evaluateMaterialShortPath(material, changed)
  expect(decision.allowed).toBe(false)
  expect(decision.reasons.join()).toMatch(/不唯一/)
})

it.each([
  '<style>#remaining,#mascot{display:none}</style>',
  '<style>body #event-date { visibility: hidden !important }</style>',
  '<style>#hero-bg {display: none}</style>',
  '<p>&#49;3800000001</p>',
  '<style>p:after{content:"\\31 3800000001"}</style>',
  '<script>const tel="\\u00313800000001"</script>',
  '<script>const tel="\\x313800000001"</script>',
  '<script>const note="\\u9700准备话筒"</script>',
  '<img src="d&#97;ta:image/png;base64,' + red.split(',')[1] + '">',
  '<source srcset="#other">',
  '<input type="image" src="#third">',
  '<svg><image href="#more"/></svg>',
  '<script>workbook.sheet("排期").cell("E2")</script>',
  '<meta http-equiv="refresh" content="0;url=https://fixture.invalid/redirect">',
])('rejects concealed, private, unbound or live content (%#)', async fragment => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('</body>', fragment + '</body>'), decision, sources)).rejects.toThrow()
})

it('rejects inline hidden ancestors of public targets', async () => {
  const decision = await evaluateMaterialShortPath(material, sources)
  await expect(assembleMaterialPage(html.replace('<p>', '<p style="visibility:hidden">'), decision, sources)).rejects.toThrow()
})

it('requires the complete terminating PNG IEND chunk even when image pixels decode', async () => {
  const changed = [{ ...sources[0], bytes: sources[0].bytes.slice(0, -12) }, ...sources.slice(1)]
  expect(await evaluateMaterialShortPath(material, changed)).toMatchObject({ allowed: false, reasons: [expect.stringMatching(/图片/)] })
})

it.each([{ truncated: true, nextCursor: null }, { needsCropReview: true, nextCursor: null }, { truncated: 'yes' }])(
  'does not ignore malformed top-level read flags (%#)', async flags => {
    const decision = await evaluateMaterialShortPath({ ...material, ...flags }, sources)
    expect(decision.allowed).toBe(false)
    expect(decision.reasons.join()).toContain('nextCursor' in flags ? 'nextCursor' : 'truncated')
  })

it.each([
  'document.body.textContent = String("cw-result:bg");',
  'console.log(String("cw-result:bg"));',
  'console.table("cw-result:bg");',
])('keeps CW02.5 text verbatim without requesting an image for %s', async script => {
  const content = `<script>${script}</script>`
  const runTool = vi.fn(async () => ({ result: { kind: 'read' as const, data: { status: 'ready', htmlSource: red } } }))
  const result = await assemblePageAssets({ content, slots: [{ id: 'bg', role: 'background', prompt: 'red' }], canGenerate: true, runTool })
  expect(runTool).not.toHaveBeenCalled()
  expect(result.content).toBe(content)
  expect(hasMaterialPlaceholder(content)).toBe(true)
})

it('keeps the legacy illustration and artwork request', async () => {
  const input = pageSubmission.parse({ content: '<img src="cw-result:artwork">', illustration: 'red' })
  const runTool = vi.fn(async () => ({ result: { kind: 'read' as const, data: { status: 'ready', htmlSource: red } } }))
  const result = await assemblePageAssets({ ...input, slots: [], canGenerate: true, runTool })
  expect(result.content).toBe('<img src="' + red + '">')
  expect(runTool).toHaveBeenCalledExactlyOnceWith('art', { name: 'image.generate', input: { prompt: 'red' } })
})
