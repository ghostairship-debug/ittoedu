// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { expect, it, onTestFinished, vi } from 'vitest'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { studioMaterialsSettled } from '../../src/main/workbench/execution/materialHandoff'
import { resolveLibraryWorkflow, studioDeliveryReport } from '../../src/main/workbench/execution/studioExecution'
import { prepareWorkflowMaterials } from '../../src/main/workbench/execution/workspaceWorkflowMaterials'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { projectEmbeddedWorkbookOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { advanceOfficeDraft, closeOfficeDraft, openOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { ModelEvent, ModelRequest } from '../../src/shared/workbench/modelProvider'
import { compileStudioPlan, studioDeliveryName, type StudioNode } from '../../src/shared/workbench/studioPlan'
import { libraryDraft, workflowCompositionSchema } from '../../src/shared/workbench/workflowComposition'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

// Count actual projections, using the same in-process workbook worker entry as CW08.
vi.mock('../../src/main/workbench/office/officeContentWorker', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/workbench/office/officeContentWorker')>(),
  projectEmbeddedWorkbookOffThread: vi.fn((await import('../../src/main/workbench/office/embeddedWorkbookProjection')).projectEmbeddedWorkbook),
}))
vi.mock('../../src/main/workbench/htmlImport/htmlResourceAnalysis', async () => ({
  analyzeHtmlResources: (await import('../../src/core/htmlImport/extractHtmlResources')).extractHtmlResources,
}))

const image = 'ink.png'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AARwjWfwYGAG+qB/l/O6VpAAAAAElFTkSuQmCC', 'base64')
const replacement = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWO4o6b2HxkzoAsAACNFETnwzX1mAAAAAElFTkSuQmCC', 'base64')
const privateData = /电话|备注|内部编号|经费|非公开|名单|secret-|13500001234/
const goals = [{ goal: '预约表单', kind: 'html' as const, targetFile: 'signup.html' },
  { goal: '图文海报', kind: 'html' as const, targetFile: 'poster.html' }]
const request = { goals, shared: '使用同一份日程和插画' }
const items = goals.map(({ goal }, i) => ({
  ...libraryDraft({ name: goal, brief: '', nodes: [{ id: 'n' + i, label: goal, kind: 'html', needs: [], task: goal,
    materials: [{ slot: '日程', kind: 'fields', fields: i ? ['日期'] : ['日期', '容量', '已报', '余位'] },
      { slot: '插画', kind: 'image' }] }] }),
  id: 'recipe' + i, enabled: true, revision: 1, updatedAt: 1,
}))
const instruction = '按日程和插画新建预约表单和图文海报'
async function workbook(registered: number, duplicate = false) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('日程')
  sheet.addRows([
    ['电话', '日期', '场次', '容量', '已报', '余位', '备注', '内部编号', '经费', '非公开', '名单'],
    ['13500001234', '2027-04-18', '午后', 25, registered, { formula: 'D2-E2', result: 25 - registered },
      'secret-a', 'secret-b', 'secret-c', 'secret-d', 'secret-e'],
    ['13500001234', '2027-04-17', duplicate ? '午后' : '清晨', 8, 6, { formula: 'D3-E3', result: 2 }],
  ])
  return new Uint8Array(await book.xlsx.writeBuffer())
}

async function fixture() {
  vi.mocked(projectEmbeddedWorkbookOffThread).mockClear()
  const root = await mkdtemp(join(tmpdir(), 'cw-fix-b-')), workspaceRoot = join(root, 'workspace')
  const host = new DocumentHostService(join(root, 'documents'))
  const file = join(workspaceRoot, 'roster.xlsx')
  onTestFinished(async () => {
    closeOfficeDraft(host.artifacts, file)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  await mkdir(join(workspaceRoot, 'art'), { recursive: true })
  await writeFile(join(workspaceRoot, 'art', image), png)
  await writeFile(file, await workbook(4))
  const draft = openOfficeDraft(host.artifacts, await host.artifacts.bind(file))
  advanceOfficeDraft(host.artifacts, draft, await workbook(19), true)
  return { host, root, workspaceRoot, draft, file }
}

function answer(model: ModelRequest, call?: { name: string; input: unknown }): ModelEvent {
  const toolCalls = call ? [{ id: randomUUID(), name: call.name, argumentsText: JSON.stringify(call.input) }] : []
  return { type: 'response.completed', requestId: model.requestId, sequence: 1, responseId: model.requestId,
    actualModel: 'fixture', finishReason: call ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    assistant: { role: 'assistant', content: call ? '' : '已完成', ...(call && {
      tool_calls: toolCalls.map(c => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })),
    }) } }
}

it.each([
  { scenario: 'publishes both isolated workers from the live workbook and frozen image with one parent request', swap: false },
  { scenario: 'returns to the parent after replacing the same image between worker freezes even if both saves succeed', swap: true },
])('$scenario', async ({ swap }) => {
  const { host, root, workspaceRoot, draft, file } = await fixture()
  const imagePath = join(workspaceRoot, 'art', image)
  let replaced: Promise<void> | undefined
  const versions: string[] = []
  let engine!: ExecutionEngine
  const runner = new NativeTaskRunner({ engine: () => engine })
  const start = runner.run.bind(runner)
  const copies: string[][] = []
  vi.spyOn(runner, 'run').mockImplementation(async (job, options) => {
    copies.push(await readdir(job.copyRoot))
    expect((await readFile(join(job.copyRoot, image))).length).toBeGreaterThan(0)
    expect(await readFile(join(job.copyRoot, job.requirements!.name), 'utf8')).not.toMatch(privateData)
    return start(job, options)
  })
  const delegation = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'), nativeRunner: runner })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ jobs, taskInputs: { freeze: async (runId, sources, options) => {
    const access = { runId, workspaceRoot, permission: 'workspace' as const }
    if (replaced) await replaced
    const frozen = freezeTaskInputs(sources, {
      assertActive: () => options?.signal?.throwIfAborted(), isMaterial: () => false,
      material: async () => { throw new Error('unexpected attachment') },
      authorize: source => host.agentFiles.authorizeTaskInput(access, source),
      opened: path => host.readOpenedTaskInput(path),
      disk: source => host.agentFiles.readAuthorizedFile(access, source),
    }, options)
    // Even when dispatched concurrently, the second capture reads the replacement.
    if (swap && !replaced && sources.includes(imagePath)) {
      replaced = frozen.then(() => writeFile(imagePath, replacement))
      await replaced
    }
    return frozen
  } }, artifacts: {
    lookup: (id, op) => host.artifactDeliveries.lookup(op, id),
    portableHtml: group => preparePortableHtml(group),
    preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
      workspaceRoot, permission: grant.fileAccess!.permission, destination, prepareParent }),
    save: ({ grant, operationId, source, bytes, assertActive, prepareParent }) => host.artifactDeliveries.deliver({
      runId: grant.runId, operationId, workspaceRoot, permission: grant.fileAccess!.permission,
      destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent }),
  }, delegation: {
    availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => delegation.nativeAvailable(),
    startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
    cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: id => delegation.cancelRun(id),
  } })
  const seen = new Set<string>(), requests: ModelRequest[] = []
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  const reports: string[] = []
  events.subscribe(event => { if (event.data.label === '工作流交付') reports.push(String(event.data.text)) })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workflowLibrary: { enabled: async () => items, hasEnabled: async () => true },
    prepareWorkflowMaterials: context => prepareWorkflowMaterials(host.agentFiles, context),
    runs: new ExecutionRunStore(join(root, 'runs')), events,
    provider: { async *stream(model) {
      requests.push(model)
      if (requests.length === 1) {
        yield answer(model, { name: 'workflow', input: request })
        return
      }
      const marker = '共享约定、目标、来源版本和成果如下：\n'
      const brief = model.messages.map(m => String(m.content)).find(text => text.includes(marker))
      if (!brief) { yield answer(model); return }
      const info = JSON.parse(brief.split(marker)[1])
      const path = info.outputs[0]
      if (seen.has(path)) { yield answer(model); return }
      seen.add(path)
      const [table, illustration] = info.requirements[0].advisory.workflow.current.inputs.provided.materials
      const picture = info.sources.find((entry: { path: string }) => entry.path === image)
      versions.push(picture.version)
      if (!swap) expect(picture).toMatchObject({ version: illustration.sourceVersion })
      expect(table).toMatchObject({ sourceVersion: draft.binding.fileVersion, keyColumn: '场次' })
      const content = '<!doctype html><meta charset="utf-8"><img src="' + picture.path
        + '"><p>' + JSON.stringify(table.records) + '</p>'
      yield answer(model, { name: 'file.write', input: { mode: 'create', path, content } })
    } },
  })
  try {
    const input = langGraphHostRecord(workspaceRoot, [hostTool('seed')]).input
    const started = await engine.start({ ...input, workspaceId: 'local', instruction,
      fileContext: { openFiles: [{ ...draft.binding, format: 'xlsx', active: true }],
        references: [{ scope: 'file', pinned: true, ...draft.binding }] },
      selectionSource: { role: 'conversation', reason: 'fixture' },
      inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
    const result = await engine.wait(started.runId)
    const diagnostics = JSON.stringify([result.failure, result.tools.map(t => t.result), result.workflow?.nodes])
    expect(result.workflow?.status, diagnostics).toBe('completed')
    expect(result.status, diagnostics).toBe('completed')
    expect(versions).toHaveLength(2)
    expect(new Set(versions).size).toBe(swap ? 2 : 1)
    expect(result.requests, diagnostics).toHaveLength(swap ? 2 : 1)
    expect(result.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow'])
    expect(result.tools.filter(t => t.call.name === 'file.save').map(t => t.result)).toMatchObject([
      { kind: 'read', data: { status: 'written' } }, { kind: 'read', data: { status: 'written' } },
    ])
    expect(reports).toEqual(swap ? [] : ['已保存 signup.html\n\n已保存 poster.html'])
    expect(projectEmbeddedWorkbookOffThread).toHaveBeenCalledTimes(1)
    expect(copies).toHaveLength(2)
    for (const names of copies) expect(names.sort()).toEqual(['__task_requirements.json', image])
    expect(JSON.stringify(requests.map(model => model.messages))).not.toMatch(privateData)
    expect(JSON.stringify(result.workflow!.definition)).not.toMatch(/\.xlsx|authorizationId/)
    for (const { targetFile } of goals) {
      const html = await readFile(join(workspaceRoot, targetFile), 'utf8')
      expect(html).toContain('data:image/png;base64,')
      expect(html).not.toMatch(privateData)
      const rows = JSON.parse(html.match(/<p>(.*?)<\/p>/)![1])
      const dates = [{ 场次: '午后', 日期: '2027-04-18' }, { 场次: '清晨', 日期: '2027-04-17' }]
      expect(rows).toEqual(targetFile === 'poster.html' ? dates
        : [{ ...dates[0], 容量: 25, 已报: 19, 余位: 6 }, { ...dates[1], 容量: 8, 已报: 6, 余位: 2 }])
    }
    expect(draft.dirty).toBe(true)
    expect(studioMaterialsSettled(result, () => undefined)).toBe(false)
    const graph = structuredClone(result.workflow!)
    const sources = new Map([[result.runId, result]])
    const publication = graph.nodes[graph.definition.nodes.at(-1)!.id]
    publication.output = { kind: 'read', data: { status: 'pending' } }
    expect(studioDeliveryReport(graph, sources)).toBeUndefined()
    delete publication.output
    graph.nodes[graph.definition.nodes[0].id].status = 'failed'
    expect(studioDeliveryReport(graph, sources)).toBeUndefined()
  } finally { await engine.shutdown() }
}, 30000)

it('resolves each material once when relative bound paths overlap absolute file.list matches', async () => {
  const { host, workspaceRoot, draft, file } = await fixture()
  const reads = vi.spyOn(host.agentFiles, 'readCurrentMaterial')
  const lookup = await prepareWorkflowMaterials(host.agentFiles, { runId: 'bound', workspaceId: 'local', workspaceRoot,
    permission: 'workspace', boundPaths: ['roster.xlsx', join('art', image)], signal: new AbortController().signal, items })
  for (const item of items) {
    const origin = { id: item.id, revision: item.revision, node: item.plan.nodes[0].id }
    expect(lookup(origin, '日程')).toMatchObject({ kind: 'fields', workbook: file, sourceVersion: draft.binding.fileVersion })
    expect(lookup(origin, '插画')).toMatchObject({ kind: 'image', source: join(workspaceRoot, 'art', image) })
  }
  expect(reads).toHaveBeenCalledTimes(2)
})

it('reuses a version on a supplement, refreshes a changed draft, and rejects ambiguous keys', async () => {
  const { host, workspaceRoot, draft } = await fixture()
  const context = { runId: 'one', workspaceId: 'local', workspaceRoot, permission: 'workspace' as const,
    signal: new AbortController().signal, items }
  const library = { enabled: async () => items }
  const lookup = () => prepareWorkflowMaterials(host.agentFiles, context)
  const partial = { ...request, goals: [goals[0], { ...goals[1], goal: '竖版海报' }] }
  const previous = await resolveLibraryWorkflow(library, 'local', partial, instruction, await lookup())
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous.gaps))
  const choices = [{ index: 1, use: 'recipe1@1' }]
  expect(previous.gaps).toMatchObject([{ index: 1, choices: [{ use: 'recipe1@1' }] }])
  const first = await resolveLibraryWorkflow(library, 'local', partial, instruction, await lookup(), { previous, choices })
  if (first.status !== 'ready') throw new Error(JSON.stringify(first.gaps))
  expect(first.matched).toMatchObject([{ use: 'recipe0@1' }, { use: 'recipe1@1', reason: '主创选用' }])
  expect(projectEmbeddedWorkbookOffThread).toHaveBeenCalledTimes(1)
  const record = langGraphHostRecord(workspaceRoot, first.definition.nodes)
  for (const state of Object.values(record.workflow!.nodes)) state.status = 'succeeded'
  const art = await host.artifacts.bind(join(workspaceRoot, 'art', image))
  const settled = () => studioMaterialsSettled(record, () => ({ kind: 'read',
    data: { inputs: [{ source: art.path, version: art.fileVersion }] } }), first.bindings)
  const reference = { ...draft.binding, pinned: true, scope: 'file' as const }
  record.input.fileContext = { openFiles: [], references: [reference] }
  expect(settled()).toBe(true)
  expect(studioMaterialsSettled(record, () => undefined, first.bindings)).toBe(false)
  record.input.fileContext.references = [{ ...reference, fileVersion: 'other' }]
  expect(settled()).toBe(false)
  record.input.fileContext.references = [{ ...reference, scope: 'range', focus: { sheet: '日程', range: 'B2' } }]
  expect(settled()).toBe(false)
  record.input.fileContext.references = [reference]
  record.input.inputContext = { id: 'new', capturedAt: 1, instruction, context: [],
    attachments: [{ attachmentId: randomUUID(), representationId: 'original-file' }] }
  expect(settled()).toBe(false)
  delete record.input.inputContext
  record.steering = [{ submissionId: 'new', text: '更改日期', acceptedAt: 1 }]
  expect(settled()).toBe(false)
  advanceOfficeDraft(host.artifacts, draft, await workbook(21, true), true)
  expect(await resolveLibraryWorkflow(library, 'local', request, instruction, await lookup()))
    .toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('重复') },
    { reason: expect.stringContaining('重复') }] })
  expect(projectEmbeddedWorkbookOffThread).toHaveBeenCalledTimes(2)
})

it('rejects a private field even with unique business keys', async () => {
  const { host, workspaceRoot } = await fixture()
  const privateItems = structuredClone(items)
  privateItems[0].plan.nodes[0].materials = [{ slot: '日程', kind: 'fields', fields: ['经费'] }]
  const refused = await resolveLibraryWorkflow({ enabled: async () => privateItems }, 'local', { goals: [goals[0]] }, instruction,
    await prepareWorkflowMaterials(host.agentFiles, { runId: 'private', workspaceId: 'local', workspaceRoot,
      permission: 'workspace', signal: new AbortController().signal, items: privateItems }))
  expect(refused).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('仅可使用公开字段') }] })
  expect(JSON.stringify(refused)).not.toMatch(privateData)
})

async function resolveSchedule(book: ExcelJS.Workbook | Uint8Array) {
  const { host, workspaceRoot, draft } = await fixture()
  const bytes = book instanceof Uint8Array ? book : new Uint8Array(await book.xlsx.writeBuffer())
  advanceOfficeDraft(host.artifacts, draft, bytes, true)
  const method = structuredClone(items[1])
  method.plan.nodes[0].materials = [{ slot: '排期', kind: 'fields', fields: ['日期'] }]
  const lookup = await prepareWorkflowMaterials(host.agentFiles, { runId: 'schedule', workspaceId: 'local', workspaceRoot,
    permission: 'workspace', signal: new AbortController().signal, items: [method] })
  return resolveLibraryWorkflow({ enabled: async () => [method] }, 'local', { goals: [goals[1]] }, instruction, lookup)
}

it.each([
  { separator: 'a missing row', row: [] },
  { separator: 'a row with only a private cell', row: [null, null, 'secret-note'] },
])('stops the public table at $separator before a second table containing phone numbers', async ({ row }) => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('排期').addRows([
    ['场次', '日期', '备注'], ['午后', '2027-04-18'], row, ['姓名', '电话'], ['小李', '13500001234'],
  ])
  const result = await resolveSchedule(book)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result.gaps))
  expect(result.definition.nodes[0]).toMatchObject({ inputs: { materials: [{ records: [{ 场次: '午后', 日期: '2027-04-18' }] }] } })
  expect(JSON.stringify(result.definition)).not.toMatch(privateData)
})

it.each(['empty', 'duplicate headers', 'hidden', 'formula headers'])('leaves an unusable named sheet (%s) unresolved despite valid history', async invalid => {
  const book = new ExcelJS.Workbook()
  const target = book.addWorksheet('排期')
  if (invalid === 'duplicate headers') target.addRows([['场次', '日期', '日期'], ['午后', '2027-04-18', '2027-04-19']])
  if (invalid === 'hidden') {
    target.addRows([['场次', '日期'], ['午后', '2027-04-18']])
    target.state = 'hidden'
  }
  if (invalid === 'formula headers') target.addRows([
    ['场次', '日期'].map(result => ({ formula: '"' + result + '"', result })), ['午后', '2027-04-18'], [],
    ['场次', '日期'], ['清晨', '2027-04-19'],
  ])
  book.addWorksheet('历史').addRows([['场次', '日期'], ['旧场次', '2026-04-18']])
  expect(await resolveSchedule(book)).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('缺少「排期」') }] })
})

it('does not skip uncalculated formula headers to bind the static table below a blank row', async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('排期').addRows([
    ['场次', '日期'].map(result => ({ formula: '"' + result + '"', result })), ['午后', '2027-04-18'], [],
    ['场次', '日期'], ['清晨', '2027-04-19'],
  ])
  const pkg = new OfficePackage(new Uint8Array(await book.xlsx.writeBuffer()))
  children(pkg.xml(pkg.main()).documentElement, NS.sheet, 'calcPr')[0].setAttribute('iterate', '1')
  pkg.write(pkg.main())
  const result = await resolveSchedule(pkg.save())
  const projection = await vi.mocked(projectEmbeddedWorkbookOffThread).mock.results[0].value
  expect(projection.snapshot.inspection.sheets[0].cells[0]).toMatchObject({ cell: 'A1', formula: '"场次"', value: null })
  expect(result).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('缺少「排期」') }] })
})

it('keeps visible records on both sides of a hidden row', async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('排期')
  sheet.addRows([['场次', '日期'], ['午后', '2027-04-18'], ['隐藏', '2027-04-19'], ['清晨', '2027-04-20']])
  sheet.getRow(3).hidden = true
  const result = await resolveSchedule(book)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result.gaps))
  const records = [{ 场次: '午后', 日期: '2027-04-18' }, { 场次: '清晨', 日期: '2027-04-20' }]
  expect(result.definition.nodes[0]).toMatchObject({ inputs: { materials: [{ records }] } })
})

it('does not bind a static #N/A as a date', async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('排期').addRows([['场次', '日期'], ['午后', '#N/A']])
  expect(await resolveSchedule(book)).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('缺少已授权字段「日期」') }] })
})

it('prefers an identifier over capacity in the sole sheet when there is no named match', async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('活动').addRows([['容量', '日期', '编号'], [20, '2027-04-18', { formula: '"#A01"' }], [20, '2027-04-19', 'B']])
  const result = await resolveSchedule(book)
  const records = [{ 编号: '#A01' }, { 编号: 'B' }]
  expect(result).toMatchObject({ status: 'ready', definition: { nodes: [{ inputs: { materials: [{ keyColumn: '编号', records }] } }, {}] } })
})

it('maps reversed bundle goals to their own saves, keeps default names and rejects unsafe or duplicate destinations', async () => {
  const nodes: StudioNode[] = goals.map(({ goal }, i) => ({ id: 'n' + i, kind: 'html', task: goal, needs: [], label: goal }))
  const plan = { name: '双件', brief: '', nodes }
  const library = { enabled: async () => [{ ...libraryDraft(plan), id: 'pair', revision: 1, updatedAt: 1, enabled: true }] }
  const result = await resolveLibraryWorkflow(library, 'local', { goals: [...goals].reverse() }, instruction)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result.gaps))
  expect(result.definition.nodes).toMatchObject([
    { product: { file: 'signup.html', portableHtml: true } }, { product: { file: 'poster.html', portableHtml: true } },
    { call: { input: { destination: 'signup.html' } } }, { call: { input: { destination: 'poster.html' } } },
  ])
  const repeated = await resolveLibraryWorkflow({ enabled: async () => [
    { ...libraryDraft({ ...plan, nodes: [nodes[0]] }), id: 'single', revision: 1, updatedAt: 1, enabled: true },
  ] }, 'local', { shared: goals[0].goal, goals: [goals[0], { ...goals[0], targetFile: 'second.html' }] }, instruction)
  expect(repeated).toMatchObject({ status: 'ready', definition: { nodes: [
    { product: { file: 'signup.html' } }, { product: { file: 'second.html' } },
    { call: { input: { destination: 'signup.html' } } }, { call: { input: { destination: 'second.html' } } },
  ] } })
  const delivery = { key: '0123456789ab', nodes: nodes.map(n => n.id) }
  const compile = () => compileStudioPlan({ ...plan, delivery })
  expect(compile().nodes[0]).toMatchObject({ product: { file: '01-预约表单-0123456789ab.html' } })
  nodes[0].targetFile = studioDeliveryName(nodes[1], 1, delivery.key)
  expect(compile).toThrow('重复')
  for (const targetFile of ['../x.html', 'a\\b.html', '/x.html', 'D:\\x.html', 'x..y.html', 'a.docx', 'a.exe', 'NUL.html']) {
    expect(workflowCompositionSchema.safeParse({ goals: [{ ...goals[0], targetFile }] }).success).toBe(false)
    nodes[0].targetFile = targetFile
    expect(compile).toThrow()
  }
  expect(workflowCompositionSchema.safeParse({ goals: [goals[0], { ...goals[1], targetFile: 'SIGNUP.html' }] }).success).toBe(false)
})
