// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { artifactDeliverySource, workflowArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { compileSite, siteAssembly, siteRequest, siteSaveCall } from '../../src/main/workbench/execution/dataSiteWorkflow'
import type { PresetRun } from '../../src/main/workbench/execution/presetMaterial'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { expandTableRequest } from '../../src/main/workbench/execution/tableWorkflow'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries } from '../helpers/glxMediaResources'
import { launchTestChromium } from '../helpers/launchTestChromium'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const collection = '把引用的作品按原顺序做成离线静态网站。目录 index.html 列作品和作者，按代号分别生成内页，显示作者和正文，附返回目录和循环下一篇链接。'
const plan = { name: '潮间集', tag: '随笔', intro: '三封海边来信', paper: '#ffffff', ink: '#222222', accent: '#225588',
  grid: false, serif: true, mark: '<circle cx="50" cy="20" r="10"/>', list: { 作者: '作者' }, detail: { 作者: '作者', 正文: '' },
  back: '目录', next: '下一篇', search: ['作品', '正文'], filters: { 作者: '作者' } }
const call = { method: 'builtin.data-site@1', targetFile: 'index.html', titleField: '作品', slugField: '代号', plan }
const rows = [
  { 作品: '风向', 代号: 'wind', 作者: '林汐', 正文: '岸边的风来自北方。' },
  { 作品: '浮标', 代号: 'buoy', 作者: '云舟', 正文: '红与白之间。' },
  { 作品: '灯塔', 代号: 'light', 作者: '江澜', 正文: '手改 & <i id="literal">灯影</i>' },
]
const original = JSON.stringify([...rows.slice(0, 2), { ...rows[2], 正文: '磁盘旧稿' }])
const current = JSON.stringify(rows)
const existing = '<h1>用户已有的内页</h1>'

it('rechecks every page but reads fields linearly and rebuilds the layout on a new source version', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'site-index-'))
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }))
  const request = siteRequest.parse(call), callId = 'design'
  const run = { record: { runId: 'site', input: { workspaceRoot }, tools: [
    { callId, call: { name: 'workflow', input: request }, state: 'returned', result: { kind: 'read' } },
  ] } } as PresetRun
  const gateway: Pick<DocumentToolGateway, 'executeWorkflowAssemblySave'> = {
    async executeWorkflowAssemblySave(_run, _id, _call, assembly) {
      if (typeof assembly === 'function') throw new Error('Expected a site page')
      return { kind: 'read', data: new TextDecoder().decode(await assembly.create()) }
    },
  }
  async function render(size: number, version: string, body: string) {
    let reads = 0, checks = 0, parses = 0
    const records = Array.from({ length: size }, (_, i) => ({
      get 作品() { reads++; return '标题' + i }, get 代号() { reads++; return 'p-' + i },
      get 作者() { reads++; return '作者' }, get 正文() { reads++; return body },
    }))
    const source = { source: 'items.json', version }
    const { definition } = await compileSite(run, request, records, source, callId)
    for (const node of definition.nodes) {
      if (node.kind !== 'tool') throw new Error('Expected a page save')
      const assemble = siteAssembly(node, siteSaveCall(node, node.call)!, run, async pin => {
        expect(pin.version).toBe(version)
        checks++
        return { source, readRows: async () => { parses++; return records } }
      })!
      const result = await assemble(gateway as DocumentToolGateway, node.id)
      if (node.id === 'table:site:0') {
        expect(result).toMatchObject({ kind: 'read', data: expect.stringContaining(body) })
        expect(result.kind === 'read' && String(result.data).includes('class="prose"')).toBe(body.length > 24)
      }
    }
    expect(checks).toBe(size + 1)
    expect(parses).toBe(0)
    return reads
  }
  const small = await render(50, 'first', '旧值')
  const large = await render(100, 'second', '新值')
  expect(large).toBeLessThanOrEqual(small * 2.1)
  await render(100, 'third', '新版本长正文'.repeat(10))
})

it('explains the fixed site address when the model sends a site name as a file', () => {
  expect(() => expandTableRequest({ ...call, targetFile: '线上阅读网站' }, '建立网站')).toThrow('首页固定为 index.html')
})

async function run(mode: 'dirty' | 'stale' | 'exists' | 'publish',
  { instruction, source, request: requestedSite }: { instruction: string; source: string; request: object } =
    { instruction: collection, source: original, request: call }) {
  const root = await mkdtemp(join(tmpdir(), 'data-site-')), workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const file = join(workspaceRoot, 'items.json'), host = new DocumentHostService(join(root, 'documents'))
  await host.files.registerRoot(workspaceRoot)
  await writeFile(file, source)
  if (mode === 'exists') await writeFile(join(workspaceRoot, 'buoy.html'), existing)
  const opened = mode === 'dirty' ? await host.internalAPI.open(file) : undefined
  if (opened) {
    const edit = await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch,
      baseRevision: opened.revision, operationId: 'human-edit', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
    expect(edit.status).toBe('applied')
  }
  const draft = opened && await host.internalAPI.read(opened.documentId)
  const requests: ModelRequest[] = [], saved: string[] = [], reports: string[] = [], approvals: string[] = []
  host.tools.configureHostServices({
    artifacts: { ...mediaDeliveries(host)!, portableHtml: group => preparePortableHtml(group),
      save: async ({ grant, operationId, source, bytes, prepareParent, approvedPaths, assertActive }) => {
        const receipt = await host.artifactDeliveries.deliver({ runId: grant.runId, operationId, workspaceRoot,
          permission: grant.fileAccess!.permission, destination: source.destination, ...artifactDeliverySource(source),
          bytes, prepareParent, assertActive,
          approvedTargetPath: approvedPaths?.find(p => resolve(p) === resolve(workspaceRoot, source.destination)) })
        if (receipt.status === 'written') saved.push(basename(receipt.path))
        return receipt
      } },
  })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { enabled: async () => [], hasEnabled: async () => false },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      const { requestId } = request
      const tools = requests.length === 1 ? [{ id: 'choose', name: 'workflow', argumentsText: JSON.stringify(requestedSite) }] : []
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 1,
        actualModel: selection.model, nativeResponse: {}, finishReason: tools.length ? 'tool_calls' : 'stop', toolCalls: tools,
        assistant: { role: 'assistant', content: tools.length ? '' : '停止制作。',
          ...(tools.length && { tool_calls: tools.map(t => ({ id: t.id, type: 'function' as const,
            function: { name: t.name, arguments: t.argumentsText } })) }) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  engine.subscribe(async event => {
    if (event.data.label === '工作流交付') reports.push(String(event.data.text))
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    if (mode === 'stale' && event.data.toolName === 'file.save') {
      if (!approvals.length) await writeFile(file, current)
      approvals.push(event.itemId)
    }
    await engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'site', instruction, workspaceRoot,
    workspaceId: 'local', permission: mode === 'stale' ? 'ask' : 'workspace', selection,
    selectionSource: { role: 'conversation', reason: 'fixture' }, boundReadPaths: draft ? [file] : [],
    documents: draft ? [{ documentId: draft.documentId, epoch: draft.epoch, revision: draft.revision, pinned: true,
      selection: [], writable: [{ kind: 'document' }] }] : [],
    fileContext: { openFiles: [], references: draft ? [] : [{ path: 'items.json', scope: 'file', pinned: true }] },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const ended = await engine.wait(runId)
  const tool = requests[0].tools?.find(t => t.name === 'workflow')
  expect(JSON.stringify(tool)).toContain(call.method)
  expect(tool?.inputSchema.properties).toHaveProperty('plan')
  expect(ended.workflow?.definition.nodes.filter(n => n.kind === 'worker') ?? []).toHaveLength(0)
  expect(await readFile(file, 'utf8')).toBe(mode === 'stale' ? current : source)
  return { ended, workspaceRoot, requests, saved, reports, approvals, draft: draft && await host.internalAPI.read(draft.documentId) }
}

it('publishes the unsaved collection from one workflow call, with linked detail pages and the index last', async () => {
  const { ended, workspaceRoot, requests, saved, reports, draft } = await run('dirty')
  expect(requests).toHaveLength(1)
  const modelCalls = ended.tools.filter(t => t.origin !== 'host')
  expect(modelCalls.map(t => t.call.name)).toEqual(['workflow'])
  const sourceId = workflowArtifactSource(modelCalls[0].callId)
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'file.save')
  expect(saves).toHaveLength(rows.length + 1)
  for (const save of saves)
    expect(save.result).toMatchObject({ kind: 'read', data: { status: 'written', sourceKind: 'workflow', sourceId } })
  expect(draft).toMatchObject({ dirty: true, model: { source: current } })
  const files = rows.map(row => row.代号 + '.html')
  expect(saved.slice(0, -1).sort()).toEqual([...files].sort())
  expect(saved.at(-1)).toBe('index.html')
  expect(reports).toEqual([expect.stringContaining('已保存 index.html 和 3 个独立内页')])

  const url = (name: string) => pathToFileURL(join(workspaceRoot, name)).href
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false })
    await page.goto(url('index.html'))
    const links = () => page.locator('a[href]').evaluateAll(list => list.map(el => (el as HTMLAnchorElement).href))
    const detailUrls = files.map(url)
    expect([...new Set((await links()).filter(href => detailUrls.includes(href)))]).toEqual(detailUrls)
    const directory = await page.locator('body').innerText()
    for (const [i, row] of rows.entries()) {
      expect(directory).toContain(row.作品)
      expect(directory).toContain(row.作者)
      await page.goto(url(files[i]))
      const text = await page.locator('body').innerText()
      for (const value of [row.作品, row.作者, row.正文]) expect(text).toContain(value)
      expect(await page.locator('#literal').count()).toBe(0)
      expect(await links()).toEqual(expect.arrayContaining([url('index.html'), url(files[(i + 1) % files.length])]))
    }
    const mobile = await browser.newPage({ offline: true, viewport: { width: 375, height: 680 } })
    await mobile.goto(url('index.html'))
    const visible = () => mobile.locator('main a:visible').allTextContents()
    await mobile.getByRole('searchbox').fill('灯影')
    expect(await visible()).toEqual(['灯塔'])
    await mobile.getByRole('combobox').selectOption('云舟')
    expect(await visible()).toEqual([])
    await mobile.getByRole('searchbox').fill('浮标')
    expect(await visible()).toEqual(['浮标'])
    await mobile.getByRole('button', { name: '重置' }).click()
    await mobile.getByText('风向', { exact: true }).waitFor({ timeout: 2000 })
    expect(await visible()).toEqual(rows.map(row => row.作品))
  } finally { await browser.close() }
}, 25_000)

const menu = [
  { 菜名: '烤鱼', 编号: 'fish', 素食: false, 价格: 39, 备注: '内部选料' },
  { 菜名: '香菇', 编号: 'mushroom', 素食: true, 价格: 18, 备注: '内部调价' },
  { 菜名: '青笋', 编号: 'bamboo', 素食: true, 价格: 16, 备注: '内部存量' },
  { 菜名: '烤鸭', 编号: 'duck', 素食: false, 价格: 49, 备注: '内部配方' },
  { 菜名: '豆腐', 编号: 'tofu', 素食: true, 价格: 12, 备注: '内部成本' },
  { 菜名: '羊肉', 编号: 'lamb', 素食: false, 价格: 58, 备注: '内部订单' },
  { 菜名: '藕片', 编号: 'lotus', 素食: true, 价格: 15, 备注: '内部做法' },
]
const menuSite = {
  instruction: '只发布素食菜名、编号和价格，按编号生成内页，按原顺序循环跳转。不要发布荤菜和内部备注。',
  source: JSON.stringify(menu),
  request: { ...call, titleField: '菜名', slugField: '编号',
    embed: { where: { 素食: true }, fields: ['菜名', '编号', '价格'] },
    plan: { name: '午间菜单', paper: '#ffffff', ink: '#222222', accent: '#225588', next: '下一道',
      list: { 价格: '元' }, detail: { 价格: '元' }, search: ['菜名'] } },
}

it.each(['flat', 'named'] as const)('links only the four selected dishes and keeps private records out of all published source (%s)', async shape => {
  const { ended, workspaceRoot, saved, reports } = await run('publish', shape === 'flat' ? menuSite
    : { ...menuSite, source: JSON.stringify({ 菜单: menu }) })
  const dishes = menu.filter(row => row.素食)
  const files = dishes.map(row => row.编号 + '.html')
  expect(saved.slice(0, -1).sort()).toEqual([...files].sort())
  expect(saved.at(-1)).toBe('index.html')
  expect(reports).toEqual([expect.stringContaining('已保存 index.html 和 4 个独立内页')])
  const saves = ended.tools.filter(tool => tool.call.name === 'file.save')
  for (const destination of [files[0], 'index.html']) {
    const save = saves.find(tool => (tool.call.input as { destination: string }).destination === destination)
    expect(save?.result).toMatchObject({ kind: 'read', data: { status: 'written', pageInspection: { status: expect.any(String) },
      pageReview: { status: expect.any(String) } } })
  }
  const index = await readFile(join(workspaceRoot, 'index.html'), 'utf8')
  const details = await Promise.all(files.map(file => readFile(join(workspaceRoot, file), 'utf8')))
  for (const html of [index, ...details]) expect(html).not.toMatch(/烤鱼|烤鸭|羊肉|fish\.html|duck\.html|lamb\.html|内部|备注/)
  expect(Array.from(index.matchAll(/<a href="([^"]+)">/g), match => match[1])).toEqual(files)
  for (const [i, dish] of dishes.entries()) {
    expect(index).toContain(`href="${files[i]}">${dish.菜名}</a>`)
    expect(details[i]).toContain(`<h1>${dish.菜名}</h1>`)
    expect(details[i]).toContain(`<span>元</span>${dish.价格}`)
    expect(details[i]).toContain('href="index.html"')
    expect(details[i]).toContain(`href="${files[(i + 1) % files.length]}"`)
  }
}, 25_000)

it('does not expose an excluded column through the site search index', async () => {
  const { request } = menuSite
  const { saved, workspaceRoot } = await run('publish', { ...menuSite,
    request: { ...request, plan: { ...request.plan, search: ['备注'] } } })
  expect(saved).toEqual([])
  expect(await readdir(workspaceRoot)).toEqual(['items.json'])
}, 25_000)

it('publishes no part of the site if the data changed while the first save awaited approval', async () => {
  const { ended, approvals, workspaceRoot, saved, reports } = await run('stale')
  expect(approvals.length).toBeGreaterThan(0)
  const first = ended.tools.find(t => t.callId === approvals[0])
  expect(first).toMatchObject({ origin: 'host', call: { name: 'file.save' } })
  expect(first?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('原始数据已变更') })
  expect(saved).toEqual([])
  expect(await readdir(workspaceRoot)).toEqual(['items.json'])
  expect(reports.join('\n')).not.toContain('已保存 index.html')
}, 25_000)

it('preserves an existing detail page and never publishes an index pointing at it', async () => {
  const { ended, workspaceRoot, saved, reports } = await run('exists')
  expect(ended.tools.find(t => t.call.name === 'workflow')?.result)
    .toMatchObject({ kind: 'error', message: expect.stringContaining('buoy.html') })
  expect(ended.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(await readFile(join(workspaceRoot, 'buoy.html'), 'utf8')).toBe(existing)
  expect(saved).toEqual([])
  expect(await readdir(workspaceRoot)).not.toContain('index.html')
  expect(reports.join('\n')).not.toContain('已保存 index.html')
}, 25_000)
