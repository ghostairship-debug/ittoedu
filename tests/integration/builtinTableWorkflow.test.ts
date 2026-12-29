// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchTestChromium } from '../helpers/launchTestChromium'
import ExcelJS from 'exceljs'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { libraryInputSchema } from '../../src/main/workbench/execution/studioExecution'
import { expandTableRequest } from '../../src/main/workbench/execution/tableWorkflow'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { advanceOfficeDraft, closeOfficeDraft, openOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import { descendants, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { captureFileContext } from '../../src/renderer/workbench/composerFileReferences'
import type { ModelEvent, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries } from '../helpers/glxMediaResources'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const file = 'data.json'
const output = '结算.xlsx'
const source = JSON.stringify({ 清单: [
  { 数量: 3, 单价: 8.5, 备注: 'SAMPLE_VISIBLE_ONLY_IN_WORKBOOK' },
  { 数量: 5, 单价: 0, 备注: '保留原值' },
] })
const replacement = JSON.stringify({ 清单: [{ 单价: 20, 数量: 10, 备注: '另一批' }] })
const documentFile = '交接.docx'
const documentSource = JSON.stringify({ 清单: [
  { 编号: '0007', 数量: 3, 备注: 'A&B <西仓> “暂存”' },
  { 编号: '0008', 数量: 0, 备注: '=B2 & "$1" 📦' },
] })
const pairRequest = { method: 'builtin.table@1', targetFile: output, companionFile: documentFile }
const pairInstruction = '请用同一份清单做两件文件。结算.xlsx 末列用数量乘单价 12 元的公式算合计。交接.docx 标题为交接，下面附上原表。'
const documentPlan = { blocks: [{ type: 'paragraph', heading: 'title', text: '交接' }, { source: '清单' }] }
const briefFile = '简报.pptx'
const briefSource = (visits: number) => JSON.stringify({ 提示: '到馆', 月度: [['月', '人次'], ['一月', visits], ['二月', 0]] })
const briefSlides = [
  { title: '到馆', body: '要点', notes: '讲解趋势', line: '月度' },
  { title: '列表', body: ['正文'], notes: '讲解明细', table: '月度' },
]

const notesTable = [['口径', '说明'], ['到馆', '人次'], ['基数', '1,200'], ['增长率', '12.5%']]
async function briefWorkbook(visits: number, volatile = false, single = false) {
  const book = new ExcelJS.Workbook()
  const monthly = book.addWorksheet('月度')
  monthly.addRows([
    ['月', 'SECRET_COLUMN', '人次'],
    ['一月', 'SECRET_PHONE', visits === 5 ? 5 : { formula: 'SUM(' + visits + ',0)', result: 99999 }],
    ['SECRET_ROW', null, 81],
    ['二月', null, 0],
  ])
  monthly.getRow(3).hidden = true
  monthly.getColumn(2).hidden = true
  monthly.getCell('C4').value = 1200
  monthly.getCell('C4').numFmt = '#,##0'
  monthly.getCell('D1').value = '比例'
  monthly.getCell('D2').value = 0.125
  monthly.getCell('D2').numFmt = '0.0%'
  monthly.getCell('D4').value = 0
  monthly.getCell('D4').numFmt = '0.0%'
  if (volatile) {
    monthly.getCell('E1').value = '抽签'
    monthly.getCell('E2').value = { formula: 'RAND()', result: -1 }
  }
  if (single) {
    book.properties.date1904 = true
    monthly.getCell('E1').value = '2025'
    monthly.getCell('F1').value = '开始'
    monthly.getCell('G1').value = '日期'
    for (const index of [2, 4]) {
      monthly.getCell('E' + index).value = 20 + index
      monthly.getCell('F' + index).value = index === 2 ? 8 / 24 : 0.5
      monthly.getCell('F' + index).numFmt = 'hh:mm'
      monthly.getCell('G' + index).value = 44196
      monthly.getCell('G' + index).numFmt = 'yyyy-mm-dd'
    }
    return new Uint8Array(await book.xlsx.writeBuffer())
  }
  const notes = book.addWorksheet('提示')
  notes.addRows([['口径', '说明'], ['到馆', '人次'], ['基数', 1200], ['增长率', 0.125]])
  notes.getCell('B3').numFmt = '#,##0'
  notes.getCell('B4').numFmt = '0.0%'
  book.addWorksheet('SECRET_SHEET', { state: 'veryHidden' }).addRows([['内部'], ['SECRET_VALUE']])
  return new Uint8Array(await book.xlsx.writeBuffer())
}

function reply(request: ModelRequest, text: string, input?: object, name = 'workflow'): ModelEvent {
  const calls = input ? [{ id: request.requestId + '-' + name, name, argumentsText: JSON.stringify(input) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: input ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls: calls,
    assistant: { role: 'assistant', content: text, ...(input && { tool_calls: calls.map(call => ({ id: call.id,
      type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) }) } }
}

type Mode = 'create' | 'direct-json' | 'library' | 'replace' | 'read-only' | 'unbound' | 'dirty' | 'selection' | 'divide' | 'document' | 'pair' | 'invalid-word'
  | 'plan' | 'stale-plan' | 'changed-after-save' | 'pair-plan' | 'pair-workbook' | 'workbook-page' | 'brief-xlsx-selected'
  | 'brief' | 'brief-dirty' | 'brief-stale' | 'brief-invalid' | 'brief-xlsx' | 'brief-xlsx-stale' | 'brief-xlsx-range' | 'brief-xlsx-mixed'

async function run(mode: Mode, wordSource = documentSource) {
  const paired = mode === 'pair-workbook' || mode === 'pair' || mode === 'invalid-word' || mode === 'pair-plan'
  const inline = mode === 'plan' || mode === 'stale-plan' || mode === 'changed-after-save'
  const brief = mode.startsWith('brief')
  const workbook = mode.startsWith('brief-xlsx') || mode === 'pair-workbook' || mode === 'workbook-page'
  const ask = mode === 'brief' || mode === 'brief-stale' || workbook
  const instruction = mode === 'brief-xlsx-mixed' ? '按当前稿更新来访网站的数字，另存简报.pptx 和核对.md。'
    : mode === 'brief-xlsx-selected' ? '只发布一月的比例柱形图，附表只列一月的人次和月份。'
    : brief ? '请根据引用资料做两页简报.pptx，第一页用折线图，第二页附原表，两页都有正文和演讲备注。'
    : mode === 'pair-workbook' ? '用可见数据新建结算.xlsx，末列按实算人次乘 12 算合计，另写交接.docx 列出一月合计。'
    : mode === 'workbook-page' ? '按当前表做结算.xlsx，公式算人次乘12。来访.html 点击显示一月人次，只发布一月的月份和人次。'
    : paired ? pairInstruction
    : mode === 'document' ? '请制作交接.docx，标题为交接，下方以可编辑表格完整附上引用的清单。'
    : mode === 'divide' ? '请把引用数据做成结算.xlsx，用数量除以单价，结果放清单末列合计。'
    : '请把引用的数据做成结算.xlsx，每张表可筛选，清单末列加合计，用数量乘单价的公式。'
  const root = await mkdtemp(join(tmpdir(), 'builtin-table-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  const original = join(workspaceRoot, workbook ? '到馆.xlsx' : file)
  await writeFile(original, workbook ? await briefWorkbook(5) : brief ? briefSource(5) : mode === 'document' || paired ? wordSource : source)
  if (mode === 'brief-xlsx-mixed') await writeFile(join(workspaceRoot, 'visits.js'), 'const count = 5')
  const host = new DocumentHostService(join(root, 'documents'))
  const officeDraft = workbook ? openOfficeDraft(host.artifacts, await host.artifacts.bind(original)) : undefined
  if (officeDraft) advanceOfficeDraft(host.artifacts, officeDraft, await briefWorkbook(17, mode === 'brief-xlsx-selected',
    mode === 'pair-workbook' || mode === 'workbook-page'), true)
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  const reports: string[] = []
  events.subscribe(event => { if (event.data.label === '工作流交付') reports.push(String(event.data.text)) })
  const library = mode === 'library' ? [{ ...libraryDraft({ name: '已有流程', brief: '', nodes: [
    { id: 'n1', kind: 'html', label: '简报', task: '生成简报', needs: [] },
  ] }), id: 'existing', enabled: true, updatedAt: 1, revision: 1 }] : []
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation, images: {} as ImageGenerationService }),
    artifacts: { ...mediaDeliveries(host)!, portableHtml: group => preparePortableHtml(group),
      save: ({ grant, operationId, source, bytes, prepareParent, approvedPaths, assertActive }) =>
        host.artifactDeliveries.deliver({ runId: grant.runId, operationId, workspaceRoot, permission: grant.fileAccess!.permission,
          destination: source.destination, ...artifactDeliverySource(source), bytes, prepareParent, assertActive,
          approvedTargetPath: approvedPaths?.find(p => resolve(p) === resolve(workspaceRoot, source.destination)) }) },
    delegation: {
      availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => delegation.nativeAvailable(),
      startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
      cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: id => delegation.cancelRun(id),
    },
    office: { execute: async ({ grant, operationId, name, input, assertActive, signal }) => {
      const access = grant.fileAccess!
      const { data } = await host.agentFiles.executeOffice({ runId: grant.runId, workspaceRoot: access.workspaceRoot!,
        permission: access.permission, boundPaths: Object.values(access.boundPaths ?? {}), assertActive, signal }, name, input, operationId)
      if (mode === 'changed-after-save') await writeFile(original, replacement)
      return { kind: 'read', data }
    } },
  })
  const requests: ModelRequest[] = []
  engine = new ExecutionEngine({
    registry: host.registry, gateway: host.tools, files: host.agentFiles, runs, events,
    workflowLibrary: { enabled: async () => library, hasEnabled: async () => library.length > 0 },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      if (mode === 'workbook-page') {
        if (requests.length === 1) yield reply(request, '', { method: 'builtin.table@1', targetFile: output, companionFile: '来访.html',
          plan: { 月度: { add: { 合计: '=B2*12' } } }, embed: { where: { 月: '一月' }, fields: ['月', '人次'] } })
        else if (!request.tools?.length) yield reply(request, '<button onclick="this.textContent=window.DATA[0].人次">一月</button>')
        else yield reply(request, '未收到其余操作。')
      } else if (mode === 'direct-json') {
        if (requests.length === 1) yield reply(request, '', {}, 'tools.load')
        else if (requests.length === 2) yield reply(request, '', { name: output,
          content: { format: 'xlsx', sheets: [{ name: '清单', rows: [['数量', '单价', '合计'], [2, 12, { formula: 'A2*B2' }]] }] } }, 'office.create')
        else yield reply(request, '已保存。')
      } else if (mode === 'brief-xlsx-mixed') {
        const calls = [
          ['tools.load', {}],
          ['file.read', { path: 'visits.js' }],
          // The catalog lasts one turn. Select the remaining operations by name.
          ['tools.load', { names: ['file.patch', 'office.create', 'file.write'] }],
          ['file.patch', { path: 'visits.js', oldText: 'count = 5', newText: 'count = 17' }],
          ['office.create', { name: briefFile, content: { format: 'pptx', slides: [
            { title: '一月来访', table: { rows: [['人次'], ['17']] } },
          ] } }],
          ['file.write', { mode: 'create', path: '核对.md', content: '一月来访 17 人次' }],
        ] as const
        const call = calls[requests.length - 1]
        if (call) yield reply(request, '', call[1], call[0])
        else yield reply(request, '三件已保存。')
      } else if (mode === 'brief-xlsx-range') yield reply(request, '只处理所选区域。')
      else if (mode === 'brief-xlsx-selected' && requests.length === 1) yield reply(request, '', {}, 'tools.load')
      else if (mode === 'brief-xlsx-selected' && requests.length === 2) yield reply(request, '', { path: '到馆.xlsx' }, 'file.read')
      else if (brief) {
        const slides = mode === 'brief-xlsx-selected' ? [
          { title: '比例', column: '月度', embed: { where: { 月: '一月' }, fields: ['月', '比例'] } },
          { title: '明细', table: '月度', embed: { where: { 月: '一月' }, fields: ['人次', '月'] } },
        ] : workbook || mode === 'brief-invalid' ? [briefSlides[0], { ...briefSlides[1], table: '提示' }] : briefSlides
        if (requests.length === (mode === 'brief-xlsx-selected' ? 3 : 1)) yield reply(request, '', { targetFile: briefFile, slides })
        else yield reply(request, '没有其他操作。')
      } else if (inline && requests.length === 1) {
        // The request has already been built from the original column order.
        if (mode === 'stale-plan') await writeFile(original, replacement)
        yield reply(request, '', { method: 'builtin.table@1', targetFile: output, plan: { 清单: { add: { 合计: '=A2*B2' } } } })
      } else if (requests.length === 1 && !['read-only', 'unbound', 'selection'].includes(mode)) {
        yield reply(request, '', mode === 'pair-workbook' ? { ...pairRequest, plan: { 月度: { add: { 合计: '=B2*12', 差额: '=D2-B2', 时刻数: '=COUNT($E$2:$E$3)' }, format: { 比例: '0.00%' } } } }
          : mode === 'pair-plan' ? { ...pairRequest, plan: { 清单: { add: { 合计: '=B2*12' } } } }
          : paired ? pairRequest
          : mode === 'document' ? { method: 'builtin.document@1', targetFile: documentFile }
          : library.length ? { goals: [{ kind: 'xlsx', goal: instruction, targetFile: output, use: 'builtin.table@1' }] }
          : { method: 'builtin.table@1', targetFile: output })
      } else if (paired && requests.length <= 3 && !request.tools?.length) {
        // The native workers may arrive in either order.
        const task = JSON.stringify(request.messages)
        if (task.includes('只负责 Word')) yield reply(request, JSON.stringify(mode === 'pair-workbook'
          ? { blocks: [{ type: 'paragraph', text: '一月合计 204' }] } : mode === 'invalid-word'
          ? { blocks: [{ source: '不存在的表' }] } : documentPlan))
        else if (task.includes('只负责 Excel')) yield reply(request, JSON.stringify({ 清单: { add: { 合计: '=B2*12' } } }))
        else yield reply(request, '未指定分工。')
      } else if (!inline && requests.length === 2 && !request.tools?.length) {
        if (mode === 'replace') await writeFile(original, replacement)
        yield reply(request, JSON.stringify(mode === 'document' ? documentPlan
          : { 清单: { add: { 合计: mode === 'divide' ? '=A2/B2' : '=A2*B2' } } }))
      } else yield reply(request, '没有其他操作。')
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    if (officeDraft) closeOfficeDraft(host.artifacts, original)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  const approvals: string[] = []
  if (ask) engine.subscribe(async event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    if (event.data.toolName === 'office.create') {
      approvals.push(event.itemId)
      if (mode === 'brief-stale') await writeFile(original, briefSource(91))
      if (mode === 'brief-xlsx-stale' && officeDraft) advanceOfficeDraft(host.artifacts, officeDraft, await briefWorkbook(91), true)
    }
    await engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  const opened = mode === 'dirty' || mode === 'direct-json' || mode === 'selection' || mode === 'brief-dirty' ? await host.internalAPI.open(original) : undefined
  if (opened) {
    const edit = await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'human-edit', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace',
        source: brief ? briefSource(17) : replacement } } })
    expect(edit.status).toBe('applied')
  }
  const current = opened && await host.internalAPI.read(opened.documentId)
  const workbookContext = officeDraft && captureFileContext(
    [{ ...officeDraft.binding, format: 'xlsx', active: true, focus: { sheet: '月度', range: 'A2' } }],
    [mode === 'brief-xlsx-range'
      ? { ...officeDraft.binding, scope: 'range', focus: { sheet: '月度', range: 'A2' }, pinned: true }
      : { ...officeDraft.binding, scope: 'file', pinned: true }], new Set())
  const started = await engine.start({
    conversationId: 'ordinary', taskId: 'table', instruction, workspaceRoot, workspaceId: 'local',
    boundReadPaths: current || workbookContext ? [original] : [],
    documents: current ? [{ documentId: current.documentId, epoch: current.epoch, revision: current.revision, pinned: true,
      writable: [{ kind: 'document' }], selection: mode === 'selection' ? [{ kind: 'markdown-range', from: 0, to: 4 }] : [] }] : [],
    permission: mode === 'read-only' ? 'read-only' : ask ? 'ask' : 'workspace', selection,
    selectionSource: { role: 'conversation', reason: 'fixture' },
    fileContext: workbookContext ?? { openFiles: [], references: current || mode === 'unbound' ? [] : [{ path: file, scope: 'file', pinned: true }] },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] },
  })
  const ended = await engine.wait(started.runId)
  return { ended, workspaceRoot, original, requests, runs, reports, approvals, officeDraft, draft: current && await host.internalAPI.read(current.documentId) }
}

it.each(['create', 'library'] as const)('uses one tool-free author and saves a workbook via %s chat', async mode => {
  const { ended, workspaceRoot, original, requests, runs, reports } = await run(mode)
  const tool = requests[0].tools?.find(t => t.name === 'workflow')
  expect(JSON.stringify(tool)).toContain('builtin.table@1')
  if (mode === 'library') {
    expect(requests[0].tools?.filter(t => t.name === 'workflow')).toHaveLength(1)
    expect(Object.keys(tool!.inputSchema.properties as object)).toEqual(expect.arrayContaining(['goals', 'choices', 'method', 'plan']))
    expect(tool?.inputSchema.required).toBeUndefined()
  } else expect(tool?.inputSchema.required).toEqual(['method'])
  expect(ended.status, JSON.stringify({ failure: ended.failure, nodes: ended.workflow?.nodes,
    errors: ended.tools.filter(t => t.result?.kind === 'error').map(t => t.result) })).toBe('completed')
  expect(ended.requests).toHaveLength(1)
  expect(requests).toHaveLength(2)
  expect(reports).toEqual(['已保存 ' + output])
  const worker = ended.workflow?.definition.nodes.find(node => node.kind === 'worker')
  expect(worker).toMatchObject({ singlePass: true })
  const child = await runs.read(ended.workflow!.nodes[worker!.id].childRunId!)
  expect(child?.requests).toHaveLength(1)
  expect(child?.tools).toHaveLength(0)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const author = JSON.stringify(requests[1].messages)
  for (const field of ['清单', '数量', '单价', '备注', '合计']) expect(author).toContain(field)
  expect(author).not.toContain('SAMPLE_VISIBLE_ONLY_IN_WORKBOOK')
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
  expect(await readFile(original, 'utf8')).toBe(source)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('清单')!
  expect(sheet.autoFilter).toBe('A1:D3')
  expect(sheet.getCell('C2').value).toBe('SAMPLE_VISIBLE_ONLY_IN_WORKBOOK')
  expect(sheet.getCell('D1').value).toBe('合计')
  expect(sheet.getCell('D2').formula).toBe('A2*B2')
  expect(sheet.getCell('D3').formula).toBe('A3*B3')
}, 25_000)

it('saves an editable Word title and the intact referenced table from one tool-free plan', async () => {
  const { ended, workspaceRoot, original, requests, reports } = await run('document')
  const tool = requests[0].tools?.find(t => t.name === 'workflow')
  expect(JSON.stringify(tool)).toContain('builtin.document@1')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(ended.requests).toHaveLength(1)
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).toContain('清单')
  expect(ended.workflow?.definition.nodes.find(node => node.kind === 'worker')).toMatchObject({ singlePass: true })
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
  expect(reports).toEqual(['已保存 ' + documentFile])
  expect(await readFile(original, 'utf8')).toBe(documentSource)
  await checkWordFile(workspaceRoot)
}, 25_000)

async function checkWordFile(workspaceRoot: string) {
  const doc = inspectOfficeContent(await readFile(join(workspaceRoot, documentFile)), 'docx')
  if (doc.format !== 'docx') throw new Error('Expected a Word document')
  expect(doc.paragraphs[0]).toMatchObject({ text: '交接', editable: true, style: { heading: 'Title' } })
  expect(doc.tables).toEqual([[['编号', '数量', '备注'], ['0007', '3', 'A&B <西仓> “暂存”'], ['0008', '0', '=B2 & "$1" 📦']]])
}

function promptText(request: ModelRequest) {
  return request.messages.flatMap(m => Array.isArray(m.content)
    ? m.content.map(part => part && typeof part === 'object' && 'text' in part ? part.text : '') : m.content).join('\n')
}

it('retains the companion file when the first call already contains the Excel plan', async () => {
  const { ended, requests, reports, workspaceRoot } = await run('pair-plan')
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const brief = promptText(requests[1])
  expect(brief).toContain('["编号","数量","备注","合计"]')
  expect(brief).toContain('["0007",3,"A&B <西仓> “暂存”",36]')
  expect(brief).toContain('📦",0]')
  expect(brief).not.toMatch(/columnWidths|fileVersion|numberFormat|自行核算/)
  expect(ended.status).toBe('completed')
  expect(reports).toHaveLength(1)
  for (const file of [output, documentFile]) expect(reports[0]).toContain(file)
  await checkWordFile(workspaceRoot)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  expect(book.getWorksheet('清单')!.getCell('D3').formula).toBe('B3*12')
}, 25_000)

it('publishes a restricted interactive page and a formula workbook from the same unsaved Excel revision', async () => {
  const { ended, requests, workspaceRoot, officeDraft, original, reports } = await run('workbook-page')
  expect(ended.workflow?.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  // The Node host has no desktop preview. Saving both files must not certify
  // the interaction tested independently in the offline browser below.
  expect(ended.status).toBe('partial')
  expect(ended.remainingGoal).toEqual([expect.stringMatching(/来访\.html.*结果未验/)])
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(reports.join(' ')).toContain('来访.html')
  expect(reports.join(' ')).toContain(output)
  const book = await new ExcelJS.Workbook().xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('月度')!
  expect(sheet.getCell('B2').value).toBe(17)
  expect(sheet.getCell('B3').numFmt).toBe('#,##0')
  expect(sheet.getCell('G3').formula).toBe('B3*12')
  expect(officeDraft?.dirty).toBe(true)
  const current = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(officeDraft!.bytes!).buffer)
  expect(current.getWorksheet('月度')!.getCell('C2').formula).toBe('SUM(17,0)')
  expect((await new ExcelJS.Workbook().xlsx.readFile(original)).getWorksheet('月度')!.getCell('C2').value).toBe(5)
  const file = join(workspaceRoot, '来访.html')
  expect(await readFile(file, 'utf8')).not.toMatch(/SECRET|99999|二月|比例/)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(file).href)
    expect(await page.evaluate('window.DATA')).toEqual([{ 月: '一月', 人次: 17 }])
    await page.getByRole('button', { name: '一月' }).click({ timeout: 2500 })
    expect(await page.locator('button').textContent()).toBe('17')
  } finally { await browser.close() }
}, 25_000)

it('links a pinned workbook draft to a new calculated workbook and a Word handover', async () => {
  const { ended, requests, workspaceRoot, officeDraft, reports } = await run('pair-workbook')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[0].tools)).toContain('builtin.table@1')
  expect(requests[0].tools?.find(tool => tool.name === 'workflow')?.description).toMatch(/原列公式.*固定值.*联动.*office\.create/)
  const task = promptText(requests[1])
  expect(task).toContain('["月","人次","比例","2025","开始","日期","合计","差额","时刻数"]')
  expect(task).toContain('["一月",17,0.125,22,')
  expect(task).toContain(',45658,204,5,2]')
  expect(task).not.toMatch(/SECRET|99999/)
  const sheet = (await new ExcelJS.Workbook().xlsx.readFile(join(workspaceRoot, output))).getWorksheet('月度')!
  expect(sheet.getCell('B2').value).toBe(17)
  expect(sheet.getCell('B3').value).toBe(1200)
  expect(sheet.getCell('B3').numFmt).toBe('#,##0')
  expect(sheet.getCell('C2').numFmt).toBe('0.00%')
  // ExcelJS materializes numeric dates and times as UTC Dates when reopening.
  expect(sheet.getCell('E2').value).toEqual(new Date('1899-12-30T08:00:00Z'))
  expect(sheet.getCell('F2').value).toEqual(new Date('2025-01-01T00:00:00Z'))
  expect(sheet.getCell('E2').numFmt).toBe('hh:mm')
  expect(sheet.getCell('G3').formula).toBe('B3*12')
  expect(reports.join(' ')).toContain(documentFile)
  expect(officeDraft?.dirty).toBe(true)
}, 25_000)

it('keeps the whole calculated table tool-free even when the generic brief has to be shortened', async () => {
  const { ended, requests } = await run('pair-plan', documentSource.replace('暂存', '字'.repeat(4600) + '原表末尾'))
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).toContain('原表末尾')
}, 25_000)

it('uses separate Excel and Word authors for the same records and reports both saved files once', async () => {
  const { ended, requests, runs, reports, original, workspaceRoot } = await run('pair')
  const tool = requests[0].tools?.find(t => t.name === 'workflow')
  expect(tool?.inputSchema.properties).toHaveProperty('companionFile')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(ended.requests).toHaveLength(1)
  expect(requests).toHaveLength(3)
  const tasks = requests.slice(1).map(request => {
    expect(request.tools ?? []).toHaveLength(0)
    return JSON.stringify(request.messages)
  })
  const excel = tasks.find(text => text.includes('只负责 Excel'))
  const word = tasks.find(text => text.includes('只负责 Word'))
  expect(excel).toContain('数量')
  expect(excel).not.toContain('A&B <西仓>')
  expect(word).toContain('A&B <西仓>')
  const workers = ended.workflow!.definition.nodes.filter(node => node.kind === 'worker')
  expect(workers).toHaveLength(2)
  for (const worker of workers) {
    expect(worker.singlePass).toBe(true)
    const child = await runs.read(ended.workflow!.nodes[worker.id].childRunId!)
    expect(child?.requests).toHaveLength(1)
    expect(child?.tools).toHaveLength(0)
  }
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(saves).toHaveLength(2)
  for (const save of saves) expect(save.result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
  expect(reports).toHaveLength(1)
  for (const file of [output, documentFile]) expect(reports[0]).toContain(file)
  expect(await readFile(original, 'utf8')).toBe(documentSource)
  await checkWordFile(workspaceRoot)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('清单')!
  expect(sheet.getCell('A2').value).toBe('0007')
  expect(sheet.getCell('B3').value).toBe(0)
  expect(sheet.getCell('C3').value).toBe('=B2 & "$1" 📦')
  expect(sheet.getCell('D1').value).toBe('合计')
  expect(sheet.getCell('D2').formula).toBe('B2*12')
  expect(sheet.getCell('D3').formula).toBe('B3*12')
}, 25_000)

it('rejects a second Excel file as a Word companion before dispatch', () => {
  const parse = (companionFile: string) => libraryInputSchema.parse(expandTableRequest({ ...pairRequest, companionFile }, pairInstruction))
  expect(parse(documentFile).goals).toHaveLength(2)
  expect(() => parse('备份.xlsx')).toThrow(/扩展名/)
})

it('never reports a missing Word companion as saved when its author references an unknown table', async () => {
  const { ended, requests, workspaceRoot, original, reports } = await run('invalid-word')
  const tasks = requests.slice(1).map(request => JSON.stringify(request.messages))
  expect(tasks.some(text => text.includes('只负责 Word'))).toBe(true)
  expect(tasks.some(text => text.includes('只负责 Excel'))).toBe(true)
  const files = await readdir(workspaceRoot)
  expect(files).not.toContain(documentFile)
  expect(reports.join('\n')).not.toContain(documentFile)
  const saved = ended.tools.filter(t => t.call.name === 'office.create' && t.result?.kind === 'read')
  expect(saved).toHaveLength(files.includes(output) ? 1 : 0)
  expect(await readFile(original, 'utf8')).toBe(documentSource)
}, 25_000)

it('uses the one whole open JSON draft and leaves the in-memory edit and disk source intact', async () => {
  const { ended, requests, original, workspaceRoot, draft } = await run('dirty')
  expect(JSON.stringify(requests[0].tools)).toContain('builtin.table@1')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).not.toMatch(/另一批|SAMPLE_VISIBLE_ONLY_IN_WORKBOOK/)
  expect(await readFile(original, 'utf8')).toBe(source)
  expect(draft).toMatchObject({ dirty: true, model: { source: replacement } })
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('清单')!
  expect(sheet.getCell('A1').value).toBe('单价')
  expect(sheet.getCell('C2').value).toBe('另一批')
  expect(sheet.getCell('D2').formula).toBe('A2*B2')
  expect(sheet.rowCount).toBe(2)
}, 25_000)

it('saves a useful workbook but surfaces the actual formula error in the delivery receipt', async () => {
  const { ended, requests, reports, workspaceRoot } = await run('divide')
  expect(ended.status).toBe('completed')
  expect(requests).toHaveLength(2)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('清单')!
  expect(sheet.getCell('D3').value).toMatchObject({ formula: 'A3/B3', result: { error: '#DIV/0!' } })
  expect(reports).toHaveLength(1)
  expect(reports[0]).toContain(output)
  expect(reports[0]).toContain('公式')
  expect(reports[0]).toContain('D3')
}, 25_000)

it('does not apply a late formula plan to a replaced source', async () => {
  const { ended, workspaceRoot, original } = await run('replace')
  expect(await readFile(original, 'utf8')).toBe(replacement)
  expect(ended.tools.some(t => t.call.name === 'office.create' && t.result?.kind === 'read')).toBe(false)
  expect(await readdir(workspaceRoot)).not.toContain(output)
}, 25_000)

it('allows direct native creation from a pinned JSON draft after expanding the ordinary tools', async () => {
  const { requests, workspaceRoot, draft } = await run('direct-json')
  expect(requests[1].tools?.map(tool => tool.name)).toContain('office.create')
  const book = await new ExcelJS.Workbook().xlsx.readFile(join(workspaceRoot, output))
  expect(book.getWorksheet('清单')!.getCell('C2').formula).toBe('A2*B2')
  expect(draft).toMatchObject({ dirty: true, model: { source: replacement } })
})

it.each(['read-only', 'unbound', 'selection'] as const)('offers no extra preset in %s chat', async mode => {
  const { ended, requests } = await run(mode)
  expect(ended.status).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools?.some(tool => tool.name === 'workflow')).toBe(false)
  expect(requests[0].tools?.some(tool => tool.name === 'office.create')).toBe(false)
  expect(JSON.stringify(requests[0])).not.toContain('builtin.table@1')
})

it('saves formulas from the first workflow call with column context and no worker', async () => {
  const { ended, requests, reports, original, workspaceRoot } = await run('plan')
  const first = requests[0]
  expect(first.tools?.map(t => t.name).sort()).toEqual(['file.read', 'tools.load', 'workflow'])
  const schema = first.tools?.find(t => t.name === 'workflow')?.inputSchema
  expect(schema?.properties).toHaveProperty('plan')
  expect(schema?.required ?? []).not.toContain('plan')
  const context = JSON.stringify(first)
  for (const field of ['清单', '数量', '单价', '备注']) expect(context).toContain(field)
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(ended.workflow?.definition.nodes.filter(n => n.kind === 'worker') ?? []).toHaveLength(0)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow'])
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
  expect(reports).toEqual(['已保存 ' + output])
  expect(await readFile(original, 'utf8')).toBe(source)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(join(workspaceRoot, output))
  const sheet = book.getWorksheet('清单')!
  expect(sheet.autoFilter).toBe('A1:D3')
  expect(sheet.getCell('C2').value).toBe('SAMPLE_VISIBLE_ONLY_IN_WORKBOOK')
  expect(sheet.getCell('D1').value).toBe('合计')
  expect(sheet.getCell('D2').formula).toBe('A2*B2')
  expect(sheet.getCell('D3').formula).toBe('A3*B3')
}, 25_000)

it('retains the delivered workbook and reports a later revision of its file-only source', async () => {
  const { ended, requests, reports, original, workspaceRoot } = await run('changed-after-save')
  expect(await readFile(original, 'utf8')).toBe(replacement)
  expect(await readdir(workspaceRoot)).toContain(output)
  expect(requests).toHaveLength(1)
  expect(ended.status).toBe('partial')
  expect(reports.join(' ')).toContain('当前稿已变化')
}, 25_000)

it('rejects a first-call formula plan if the referenced JSON changed after dispatch', async () => {
  const { ended, requests, reports, original, workspaceRoot } = await run('stale-plan')
  expect(JSON.stringify(requests[0])).toContain('备注')
  expect(await readFile(original, 'utf8')).toBe(replacement)
  expect(ended.tools.some(t => t.call.name === 'office.create' && t.result?.kind === 'read')).toBe(false)
  expect(reports.join('\n')).not.toContain('已保存 ' + output)
  expect(await readdir(workspaceRoot)).not.toContain(output)
}, 25_000)

it.each(['brief', 'brief-dirty', 'brief-xlsx'] as const)('creates a native chart, editable table and speaker notes from one %s request', async mode => {
  const { ended, requests, workspaceRoot, original, draft, officeDraft, reports, approvals } = await run(mode)
  const visits = mode === 'brief' ? 5 : 17
  expect(requests).toHaveLength(1)
  const schema = requests[0].tools?.find(t => t.name === 'workflow')?.inputSchema
  expect(schema?.properties).toHaveProperty('slides')
  expect(requests[0].tools?.map(tool => tool.name)).toEqual(['workflow', 'tools.load'])
  expect(schema?.required ?? []).not.toContain('method')
  const context = requests[0].messages.map(m => m.content).join('\n')
  if (mode === 'brief-xlsx') {
    expect(context).toContain(JSON.stringify({ 月度: [['月', '人次', '比例'], ['一月', visits, '12.5%'], ['二月', '1,200', '0.0%']], 提示: notesTable }))
    expect(context).not.toMatch(/SECRET_|SUM\(17,0\)|99999/)
    expect(officeDraft?.dirty).toBe(true)
  } else expect(context).toContain(briefSource(visits))
  if (mode === 'brief-dirty') {
    expect(context).not.toContain(briefSource(5))
    expect(draft).toMatchObject({ dirty: true, model: { source: briefSource(17) } })
  } else expect(approvals).toHaveLength(1)
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(ended.workflow?.definition.nodes.filter(n => n.kind === 'worker')).toHaveLength(0)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow'])
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
  expect(reports).toEqual(['已保存 ' + briefFile])
  if (mode === 'brief-xlsx') {
    const disk = await new ExcelJS.Workbook().xlsx.readFile(original)
    expect(disk.getWorksheet('月度')!.getCell('C2').value).toBe(5)
  } else expect(await readFile(original, 'utf8')).toBe(briefSource(5))

  const bytes = await readFile(join(workspaceRoot, briefFile))
  const deck = inspectOfficeContent(bytes, 'pptx')
  if (deck.format !== 'pptx') throw new Error('Expected a PowerPoint presentation')
  expect(deck.slides.map(s => s.notes)).toEqual(['讲解趋势', '讲解明细'])
  const [trend, detail] = deck.slides
  expect(trend.shapes.map(s => s.text)).toEqual(expect.arrayContaining(['到馆', '要点']))
  expect(detail.shapes.map(s => s.text)).toEqual(expect.arrayContaining(['列表', '正文']))
  const chart = trend.shapes.find(s => s.chart)?.chart
  if (!chart) throw new Error('Expected a native chart on slide one')
  expect(descendants(new OfficePackage(bytes).xml(chart.part), 'http://schemas.openxmlformats.org/drawingml/2006/chart', 'lineChart')).toHaveLength(1)
  expect(chart.series).toMatchObject([
    { name: '人次', categories: ['一月', '二月'], values: [{ value: visits }, { value: mode === 'brief-xlsx' ? 1200 : 0 }] },
    ...mode === 'brief-xlsx' ? [{ name: '比例', values: [{ value: 0.125 }, { value: 0 }] }] : [],
  ])
  const table = detail.shapes.find(s => s.kind === 'table')
  expect(table?.editable).toContain('tableCell')
  expect(table?.cells).toEqual(mode === 'brief-xlsx' ? notesTable : [['月', '人次'], ['一月', String(visits)], ['二月', '0']])
}, 25_000)

it('keeps file.read on recalculated draft values and projects each slide including its embedded workbook', async () => {
  const { ended, requests, workspaceRoot, officeDraft } = await run('brief-xlsx-selected')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(3)
  const read = ended.tools.find(t => t.call.name === 'file.read')?.result
  expect(read).toMatchObject({ kind: 'read', data: { inspection: { sheets: expect.arrayContaining([
    expect.objectContaining({ name: '月度', cells: expect.arrayContaining([
      expect.objectContaining({ cell: 'C2', value: 17, formula: 'SUM(17,0)' }),
    ]) }),
  ]) } } })
  expect(JSON.stringify(requests[2].messages)).not.toContain('99999')
  const first = requests[0].messages.map(m => m.content).join('\n')
  const draw = first.match(/"一月",17,"12\.5%",([\d.e-]+)/)?.[1]
  expect(Number(draw)).toBeGreaterThanOrEqual(0)
  expect(read).toMatchObject({ data: { inspection: { sheets: expect.arrayContaining([
    expect.objectContaining({ cells: expect.arrayContaining([expect.objectContaining({ cell: 'E2', value: Number(draw) })]) }),
  ]) } } })
  expect(officeDraft?.dirty).toBe(true)
  const bytes = await readFile(join(workspaceRoot, briefFile))
  const deck = inspectOfficeContent(bytes, 'pptx')
  if (deck.format !== 'pptx') throw new Error('Expected PowerPoint')
  const [overview, detail] = deck.slides
  const series = overview.shapes.find(s => s.chart)?.chart?.series
  expect(series).toMatchObject([{ name: '比例', categories: ['一月'], values: [{ value: 0.125 }] }])
  expect(detail.shapes.find(s => s.kind === 'table')?.cells).toEqual([['人次', '月'], ['17', '一月']])
  const books = Object.entries(new OfficePackage(bytes).parts).filter(([name]) => name.endsWith('.xlsx'))
  expect(books).toHaveLength(1)
  const embedded = inspectOfficeContent(books[0][1], 'xlsx')
  if (embedded.format !== 'xlsx') throw new Error('Expected embedded workbook')
  expect(embedded.sheets.flatMap(sheet => sheet.cells.map(c => c.value))).toEqual(['月', '比例', '一月', 0.125])
}, 25_000)

it('lets a general conversation update the original site and create a native deck and checklist from a workbook', async () => {
  const { requests, ended, approvals, officeDraft, workspaceRoot } = await run('brief-xlsx-mixed')
  expect(requests[0].tools?.map(t => t.name)).toEqual(['workflow', 'tools.load'])
  expect(requests[1].tools?.map(t => t.name)).toContain('office.create')
  expect(requests[2].tools?.map(t => t.name).sort()).toEqual(['file.read', 'tools.load', 'workflow'])
  expect(requests[3].tools?.map(t => t.name).sort()).toEqual([
    'file.patch', 'file.read', 'file.write', 'office.create', 'tools.load', 'workflow',
  ])
  expect(JSON.stringify(requests[0].messages)).not.toContain('SECRET_')
  expect(ended.status, JSON.stringify(ended.failure ?? ended.tools.map(t => t.result))).toBe('completed')
  expect(approvals).toHaveLength(1)
  expect(officeDraft?.dirty).toBe(true)
  expect(await readFile(join(workspaceRoot, 'visits.js'), 'utf8')).toBe('const count = 17')
  expect(await readFile(join(workspaceRoot, '核对.md'), 'utf8')).toContain('17')
  const deck = inspectOfficeContent(await readFile(join(workspaceRoot, briefFile)), 'pptx')
  if (deck.format !== 'pptx') throw new Error('Expected PowerPoint')
  expect(deck.slides[0].shapes.find(s => s.kind === 'table')?.cells).toEqual([['人次'], ['17']])
}, 25_000)

it('keeps a pinned range on the ordinary path without exposing other sheets', async () => {
  const { requests, workspaceRoot } = await run('brief-xlsx-range')
  expect(requests[0].tools?.some(tool => tool.name === 'file.read')).toBe(true)
  expect(requests[0].tools?.some(tool => tool.name === 'workflow')).toBe(false)
  expect(requests[0].messages.map(m => m.content).join('\n')).not.toMatch(/工作簿可见数据|SECRET_|12\.5%|1,200/)
  expect(await readdir(workspaceRoot)).toEqual(['到馆.xlsx'])
})

it.each(['brief-stale', 'brief-xlsx-stale'] as const)('rechecks the referenced data after approval and discards the stale presentation (%s)', async mode => {
  const { ended, approvals, workspaceRoot, original, reports } = await run(mode)
  const save = ended.tools.find(t => t.origin === 'host' && t.call.name === 'office.create')
  expect(approvals).toEqual([save?.callId])
  expect(save?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('原始数据已变更') })
  if (mode === 'brief-stale') expect(await readFile(original, 'utf8')).toBe(briefSource(91))
  expect(await readdir(workspaceRoot)).not.toContain(briefFile)
  expect(reports.join('\n')).not.toContain('已保存 ' + briefFile)
}, 25_000)

it('does not publish a partial presentation when a slide names the prose field as its table', async () => {
  const { ended, requests, workspaceRoot, original, reports } = await run('brief-invalid')
  expect(requests[0].tools?.find(t => t.name === 'workflow')?.inputSchema.properties).toHaveProperty('slides')
  expect(ended.tools.some(t => t.call.name === 'workflow')).toBe(true)
  expect(ended.tools.some(t => t.call.name === 'office.create' && t.result?.kind === 'read')).toBe(false)
  expect(await readdir(workspaceRoot)).toEqual([file])
  expect(await readFile(original, 'utf8')).toBe(briefSource(5))
  expect(reports.join('\n')).not.toContain('已保存 ' + briefFile)
}, 25_000)
