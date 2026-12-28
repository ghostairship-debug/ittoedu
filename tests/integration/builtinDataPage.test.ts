// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DOMParser } from '@xmldom/xmldom'
import ExcelJS from 'exceljs'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { advanceOfficeDraft, closeOfficeDraft, openOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { captureFileContext } from '../../src/renderer/workbench/composerFileReferences'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries } from '../helpers/glxMediaResources'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { dataPageAuthor } from '../../src/main/workbench/delegation/dataPage'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const rows = [{ name: '首条样本', count: 0 }, { name: '次条样本', count: 1 },
  { name: '末条原文</script><i id="escaped">不是标记</i>', count: 2 }]
const changed = JSON.stringify([...rows.slice(0, 2), { name: '只修改未抽样的记录', count: 2 }])
const instruction = '把引用的记录做成 index.html，点击按钮后查看最后一条的名称。'
const call = { method: 'builtin.data-page@1', targetFile: 'index.html', embed: 'all' as const }
const fragment = `<button id="last">查看末条</button><output id="value"></output>
<script>document.querySelector('#last').onclick=()=>{document.querySelector('#value').textContent=window.DATA.at(-1).name}</script>`

const pageTask = { rows, call, instruction, fragment, changed }
const workbookTask = { ...pageTask, workbook: true,
  instruction: '请按站点表做离线网页，只发布已公开的名称和数量，点击按钮查看最后一条名称。',
  call: { ...call, embed: { where: { publish: '公开' }, fields: ['name', 'count'] } } }
async function workbook(count: number, multiple: boolean) {
  const book = new ExcelJS.Workbook()
  if (multiple) book.addWorksheet('备选').addRows([['name', 'count', 'publish'], ['另一张表', 42, '公开']])
  const stations = book.addWorksheet('站点')
  stations.addRows([
    ['name', 'SECRET_COLUMN', 'count', 'publish', 'memo'],
    ['江湾', 'SECRET_PHONE', { formula: 'SUM(' + count + ',0)', result: 99999 }, '公开', '内部备注'],
    ['SECRET_ROW', null, 88, '公开'],
    ['松影', null, 0, '公开'],
  ])
  stations.getColumn(2).hidden = true
  stations.getRow(3).hidden = true
  // The visible sheet exceeds the 2,400-character inline brief even without hidden cells.
  for (let i = 0; i < 250; i++) stations.addRow(['未公开站点编号' + i, null, i, '内部'])
  stations.addRow(['末站', null, 23, '公开'])
  book.addWorksheet('SECRET_SHEET', { state: 'veryHidden' }).addRows([['name'], ['SECRET_VALUE']])
  return new Uint8Array(await book.xlsx.writeBuffer())
}
const svgRows = [{ name: '松影站', count: 127 }, { name: '江湾&<桥>', count: 436 }, { name: '沿江公共自行车服务站', count: 152 }]
const svgTask = {
  rows: svgRows,
  call: { method: 'builtin.data-svg@1', targetFile: 'result.svg' },
  instruction: '请把引用的站点名称按原顺序排成单列，做成一张可编辑的 result.svg。',
  fragment: '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400"><g data-repeat="1 0 60"><text y="30">{{name}}</text></g></svg>',
  changed: JSON.stringify([svgRows[0], { ...svgRows[1], name: '江湾&<河>' }, svgRows[2]]),
}

async function run(spec: (Omit<typeof svgTask, 'call'> & { call: typeof svgTask.call & { embed?: object } }) | (Omit<typeof pageTask, 'call'> & {
  workbook?: boolean
  csv?: string
  call: { method: string; targetFile: string; embed: 'all' | object; sheet?: string; plan?: Record<string, string> }
}) = pageTask, editDuringAuthoring = false) {
  const { rows, call, instruction, fragment, changed } = spec
  const xlsx = 'workbook' in spec && spec.workbook
  const csv = 'csv' in spec ? spec.csv : undefined
  const library = !xlsx && 'embed' in call && call.embed !== 'all' ? [{ ...libraryDraft({ name: '公开名录', brief: '', nodes: [
    { id: 'n1', kind: 'html', label: '公开名录', task: '发布公开的名称', needs: [] },
  ] }), id: 'list', enabled: true, updatedAt: 1, revision: 1 }] : []
  const root = await mkdtemp(join(tmpdir(), 'data-page-')), workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const multiple = 'sheet' in call && !!call.sheet
  const host = new DocumentHostService(join(root, 'documents')), file = join(workspaceRoot, xlsx ? 'items.xlsx' : csv ? 'items.csv' : 'items.json')
  await writeFile(file, xlsx ? await workbook(5, multiple) : csv ?? JSON.stringify(rows))
  const officeDraft = xlsx ? openOfficeDraft(host.artifacts, await host.artifacts.bind(file)) : undefined
  if (officeDraft) advanceOfficeDraft(host.artifacts, officeDraft, await workbook(17, multiple), true)
  let opened = !xlsx && (editDuringAuthoring || csv) ? await host.internalAPI.open(file) : undefined
  if (opened && csv) {
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'before-start', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
    opened = await host.internalAPI.read(opened.documentId)
    expect(opened).toMatchObject({ dirty: true, model: { source: changed } })
  }
  const requests: ModelRequest[] = []
  let engine!: ExecutionEngine
  const jobs = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation: jobs, images: {} as ImageGenerationService }),
    artifacts: { ...mediaDeliveries(host)!, portableHtml: group => preparePortableHtml(group) },
    delegation: { availability: () => ({ ready: false, reason: 'offline' }), nativeAvailable: () => jobs.nativeAvailable(),
      startManaged: input => jobs.startManaged(input), startNative: input => jobs.startNative(input),
      readArtifact: (...args) => jobs.readArtifact(...args), cancel: (...args) => jobs.cancel(...args),
      cancelPending: (...args) => jobs.cancelPending(...args), cancelRun: id => jobs.cancelRun(id) },
  })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { enabled: async () => library, hasEnabled: async () => library.length > 0 },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      const { requestId } = request
      const tools = requests.length === 1 ? [{ id: 'choose', name: 'workflow', argumentsText: JSON.stringify(call) }] : []
      if (requests.length === 2 && editDuringAuthoring && officeDraft)
        advanceOfficeDraft(host.artifacts, officeDraft, await workbook(91, multiple), true)
      if (requests.length === 2 && opened && editDuringAuthoring) await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch,
        baseRevision: opened.revision, operationId: 'edit', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 1,
        actualModel: selection.model, nativeResponse: {}, finishReason: tools.length ? 'tool_calls' : 'stop', toolCalls: tools,
        assistant: { role: 'assistant', content: requests.length === 2 ? fragment : '', ...(tools.length && { tool_calls:
          tools.map(t => ({ id: t.id, type: 'function' as const, function: { name: t.name, arguments: t.argumentsText } })) }) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    if (officeDraft) closeOfficeDraft(host.artifacts, file)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  const workbookContext = officeDraft && captureFileContext(
    [{ ...officeDraft.binding, format: 'xlsx', active: true, focus: { sheet: '站点', range: 'A2' } }],
    [{ ...officeDraft.binding, scope: 'file', pinned: true }], new Set())
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'page', instruction, workspaceRoot,
    workspaceId: 'local', permission: 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    boundReadPaths: opened || workbookContext ? [file] : [],
    documents: opened ? [{ documentId: opened.documentId, epoch: opened.epoch, revision: opened.revision, pinned: true,
      selection: [], writable: [{ kind: 'document' }] }] : [],
    fileContext: workbookContext ?? { openFiles: [], references: opened ? [] : [{ path: 'items.json', scope: 'file', pinned: true }] },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const ended = await engine.wait(runId)
  expect(JSON.stringify(requests[0].tools?.find(t => t.name === 'workflow'))).toContain(call.method)
  expect(requests[1]?.tools ?? []).toHaveLength(0)
  const task = JSON.stringify(requests[1]?.messages)
  if (call.method === svgTask.call.method && !('embed' in call)) {
    expect(task).toContain(rows[0].name)
    expect(task).toContain(rows[2].name)
    expect(task).not.toContain('江湾')
    expect(task).toContain(String(Math.max(...rows.map(row => row.count))))
    expect(task).toContain(String(rows.reduce((sum, row) => sum + row.count, 0)))
  } else if ('embed' in call && call.embed === 'all') {
    for (const row of rows.slice(0, 2)) expect(task).toContain(row.name)
    expect(task).not.toContain('末条原文')
  }
  if (officeDraft) {
    expect(officeDraft.dirty).toBe(true)
    const disk = await new ExcelJS.Workbook().xlsx.readFile(file)
    const current = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(officeDraft.bytes!).buffer)
    expect(disk.getWorksheet('站点')!.getCell('C2').formula).toBe('SUM(5,0)')
    expect(current.getWorksheet('站点')!.getCell('C2').formula).toBe(editDuringAuthoring ? 'SUM(91,0)' : 'SUM(17,0)')
  } else expect(await readFile(file, 'utf8')).toBe(csv ?? JSON.stringify(rows))
  return { ended, requests, workspaceRoot, draft: opened && await host.internalAPI.read(opened.documentId) }
}

it('keeps the row associations of short records and shows later spellings in a long column', () => {
  const cards = ['x + 1', '−x²', '|x − 2|', '−|x + 2|'].map((式, i) => ({ 号: i + 1, 式 }))
  expect(dataPageAuthor('', cards).instruction).toContain(JSON.stringify(cards))
  const stops = Array.from({ length: 16 }, (_, i) => ({ time: '8:30', station: '渡口', order: i, code: '001' }))
  const { instruction: table } = dataPageAuthor('', stops)
  expect(table).toContain('["time","station","order","code"]')
  expect(table).toContain('["8:30","渡口",15,"001"]')
  expect(dataPageAuthor('', [...stops, { time: '8:50' }]).instruction).not.toContain('全部记录')
  const observations = Array.from({ length: 300 }, (_, i) => ({ 读数: String(i), 种类: '春' }))
  observations.push({ 读数: 'Trace', 种类: '秋' }, { 读数: '−2.1', 种类: '秋' })
  const { instruction } = dataPageAuthor('', observations)
  for (const value of ['Trace', '−2.1', '秋']) expect(instruction).toContain(value)
  expect(instruction).not.toContain('"299"')
})

it('embeds long text safely without sending the whole column to the author', async () => {
  const { ended, requests, workspaceRoot } = await run()
  expect(requests).toHaveLength(2)
  expect(ended.workflow?.definition.nodes.find(n => n.kind === 'worker')).toMatchObject({ singlePass: true })
  const target = join(workspaceRoot, call.targetFile)
  const save = ended.tools.find(t => t.origin === 'host' && t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'read', data: { status: 'written', path: target } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(target).href)
    expect(await page.locator('#escaped').count()).toBe(0)
    expect(await page.evaluate('window.DATA')).toEqual(rows)
    await page.getByRole('button', { name: '查看末条' }).click({ timeout: 2500 })
    expect(await page.locator('#value').textContent()).toBe(rows[2].name)
  } finally { await browser.close() }
}, 25_000)

it('removes excluded records and fields before sampling or embedding the data', async () => {
  const { requests, workspaceRoot } = await run({ ...pageTask, instruction: '只发布标记为公开的名称，源码不要附上数量。',
    rows: rows.map((r, i) => ({ ...r, ['__proto__']: i === 1 })),
    call: { ...call, embed: { where: { ['__proto__']: true }, fields: ['name'] }, plan: { instructions: '只发布名称' } } })
  expect(requests).toHaveLength(2)
  const entry = requests[0].tools?.filter(t => t.name === 'workflow')
  expect(JSON.stringify(requests[0].messages)).toContain('公开名录')
  expect(entry).toHaveLength(1)
  expect(Object.keys(entry![0].inputSchema.properties as object)).toEqual(expect.arrayContaining(['goals', 'embed', 'method']))
  const page = await readFile(join(workspaceRoot, call.targetFile), 'utf8')
  for (const text of [page, JSON.stringify(requests[1].messages)]) {
    expect(text).toContain(rows[1].name)
    expect(text).not.toContain(rows[0].name)
    expect(text).not.toContain('末条原文')
    expect(text).not.toContain('count')
  }
}, 25_000)

it('keeps a newer unsaved edit and does not publish a page based on the previous draft', async () => {
  const { draft, ended, workspaceRoot } = await run(pageTask, true)
  expect(draft).toMatchObject({ dirty: true, model: { source: changed } })
  const save = ended.tools.find(t => t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'error', code: 'workflow-source-unavailable', message: expect.stringContaining('原始数据已变更') })
  expect(await readdir(workspaceRoot)).not.toContain(call.targetFile)
}, 25_000)

it('publishes selected fields from a pinned CSV draft offline without saving the edits or losing leading zeros', async () => {
  const csv = 'name,code,publish,memo\n磁盘旧站,999,公开,旧备注'
  const changed = 'name,code,publish,memo\n"江湾,新站",001,公开,内部电话\n未发布站,002,待定,内部电话'
  const { requests, workspaceRoot, draft } = await run({ ...pageTask, csv, changed,
    instruction: '请按当前 CSV 做离线网页，只发布公开站点的站名和编号，点击查看末条站名。',
    call: { ...call, embed: { where: { publish: '公开' }, fields: ['name', 'code'] } } })
  expect(draft).toMatchObject({ dirty: true, model: { source: changed } })
  expect(requests).toHaveLength(2)
  const target = join(workspaceRoot, call.targetFile)
  expect(JSON.stringify(requests[1].messages)).toContain('window.DATA 就是交付的全部 1 条')
  for (const text of [JSON.stringify(requests[1].messages), await readFile(target, 'utf8')])
    expect(text).not.toMatch(/磁盘旧站|未发布站|内部电话|publish|memo/)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(target).href)
    expect(await page.evaluate('window.DATA')).toEqual([{ name: '江湾,新站', code: '001' }])
    await page.getByRole('button', { name: '查看末条' }).click({ timeout: 2500 })
    expect(await page.locator('#value').textContent()).toBe('江湾,新站')
  } finally { await browser.close() }
}, 25_000)

it('publishes only selected, recalculated rows from a large pinned XLSX draft', async () => {
  const { requests, workspaceRoot } = await run({ ...workbookTask, call: { ...workbookTask.call, sheet: '站点' } })
  expect(requests).toHaveLength(2)
  expect(requests[0].tools?.find(t => t.name === 'workflow')?.inputSchema.properties).toHaveProperty('sheet')
  const first = JSON.stringify(requests[0].messages)
  expect(first).toContain('publish')
  expect(first).toContain('253')
  expect(first).not.toMatch(/SECRET_|未公开站点|江湾|松影|末站|另一张表|内部备注|99999/)
  const author = JSON.stringify(requests[1].messages)
  const records = [{ name: '江湾', count: 17 }, { name: '松影', count: 0 }, { name: '末站', count: 23 }]
  // The 253-row workbook stays private. The selected three-row table fits in
  // the short example, including the association between the final name and count.
  for (const row of records) expect(author).toContain(row.name)
  expect(author).toContain('window.DATA 就是交付的全部 3 条')
  const target = join(workspaceRoot, call.targetFile)
  for (const text of [author, await readFile(target, 'utf8')])
    expect(text).not.toMatch(/SECRET_|未公开站点|另一张表|内部备注|publish|memo|SUM\(|99999/)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(target).href)
    expect(await page.evaluate('window.DATA')).toEqual(records)
  } finally { await browser.close() }
}, 25_000)

it('uses the sole visible XLSX sheet and refuses to publish after its draft changes', async () => {
  const { ended, workspaceRoot } = await run(workbookTask, true)
  const save = ended.tools.find(t => t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'error', code: 'workflow-source-unavailable' })
  expect(await readdir(workspaceRoot)).not.toContain(call.targetFile)
}, 25_000)

it('uses one tool-free SVG author and restores every station name as editable XML text', async () => {
  const { requests, workspaceRoot } = await run(svgTask)
  expect(requests).toHaveLength(2)
  const xml = await readFile(join(workspaceRoot, svgTask.call.targetFile), 'utf8')
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml')
  const ns = 'http://www.w3.org/2000/svg'
  expect(doc.documentElement.namespaceURI).toBe(ns)
  expect(doc.documentElement.localName).toBe('svg')
  expect(Array.from(doc.getElementsByTagNameNS(ns, 'text'), t => t.textContent)).toEqual(svgRows.map(r => r.name))
  expect(xml).toMatch(/&(?:amp|#38|#x26);/)
  expect(xml).not.toContain('<桥>')
}, 25_000)

it('filters rows and columns before computing SVG author samples and expanding the artwork', async () => {
  const { requests, workspaceRoot } = await run({ ...svgTask,
    instruction: '只发布公开站点的名称，不附内部数量。',
    rows: svgRows.map((row, i) => ({ ...row, publish: i !== 1 })),
    call: { ...svgTask.call, embed: { where: { publish: true }, fields: ['name'] } },
  })
  expect(requests).toHaveLength(2)
  const xml = await readFile(join(workspaceRoot, svgTask.call.targetFile), 'utf8')
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml')
  expect(Array.from(doc.getElementsByTagName('text'), t => t.textContent)).toEqual([svgRows[0].name, svgRows[2].name])
  for (const source of [xml, JSON.stringify(requests[1].messages)]) {
    expect(source).not.toMatch(/江湾|436|715|“count”|"count"|publish/)
  }
}, 25_000)

it('does not publish the SVG after an unsampled name changes in the open draft', async () => {
  const { draft, workspaceRoot } = await run(svgTask, true)
  expect(draft).toMatchObject({ dirty: true, model: { source: svgTask.changed } })
  expect(await readdir(workspaceRoot)).not.toContain(svgTask.call.targetFile)
}, 25_000)
