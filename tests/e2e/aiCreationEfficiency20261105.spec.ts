import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openCourseProjectV10Archive as openCourseProjectArchive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { resolveJobArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { ExecutionRunRecord, ExecutionModelRecord } from '../../src/shared/workbench/execution'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'
import { openM23Html } from './helpers/g20M23Harness'

// Three representations of one business task. Existing G15 remains its stricter
// historical single-assistant benchmark. This spec never supplies authored output.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
type Route = 'html' | 'single' | 'collaborative' | 'multi'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const sourceName = '用水.csv'
const sourceRows = [
  { site: '图书馆', before: 1200, after: 960, saved: 240, rate: 20 },
  { site: '食堂', before: 2400, after: 1920, saved: 480, rate: 20 },
  { site: '教学楼', before: 1800, after: 1620, saved: 180, rate: 10 },
  { site: '宿舍', before: 3600, after: 3240, saved: 360, rate: 10 },
]
const csv = '\uFEFF场所,行动前用水量（升）,行动后用水量（升）\r\n' + sourceRows.map(row => [row.site, row.before, row.after].join(',')).join('\r\n') + '\r\n'
const common = '请根据工作空间中的“用水.csv”，自动完成一个三页的中文互动作品《校园节水行动》，直接推进到成品，不用先确认计划或中间稿。\n'
  + 'CSV 是虚构样例数据，原始字节保持不变。第1页讲清整体结论、行动前后总量、节水总量和总体节水率；总体节水率须按总量计算，不得简单平均四个场所的比例。第2页用分组柱状图对比四个场所的行动前、行动后数据，并用表格列出场所、行动前（升）、行动后（升）、节水量（升）、节水率和总计行。第3页给出具体可执行的校园节水行动，并设计一道互动题：“校园总体节水率是多少？”。\n'
  + '互动题提供14%、15%、20%、10%四个真实按钮，aria-label与选项文字一致。作答前不显示答案反馈；答对后在可见的role="status"反馈中说明总体比例、行动前后总量、节水总量，并解释各处基数不同，不能简单平均。请保证错误选项也有清楚的反馈。\n'
  + '三页采用连贯、精致的16:9演示版式，中文有清晰的层级、字号、留白、对齐和对比度；明确标注“虚构样例数据”。作品需要完整交互、完整可编辑源码、自包含、保存后能重新打开并离线使用。不生成图片，不联网取材，不调用local.run、本机外部Agent或本服务以外的模型。请另写简短“来源说明.md”，说明CSV虚构来源、单位及总体比例计算方法。\n'
const promptFor = (route: Route) => common + (route === 'html'
  ? '请直接以一个自包含的HTML文件实现，三页各使用独立section，并提供可见的上一页、下一页按钮。不要创建GLX或果铃组件，保存为“校园节水行动.html”。本轮由主助手独立完成，不使用任何委派Agent。'
  : '请使用果铃正式作品与组件能力，保存为“校园节水行动.glx”。每页标题和正文是独立原生可编辑对象，第2页图表和表格也是原生可编辑对象，不能用图片或自绘HTML代替。' + (route === 'single' ? '本轮由主助手独立完成，不使用任何委派Agent。'
    : route === 'multi' ? '本轮明确使用一个果铃原生子智能体，让它负责一块可独立完成并交付的内容。你在它执行期间并行推进其余工作，最后检查并整合其成果，由你负责完整成品。整个任务最多创建一个原生子任务。' : ''))
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const numeric = (value: string) => Number(value.replace(/[,，\s]/g, '').replace(/(?:升|L)$/i, ''))
const strip = (value: string) => value.replace(/[,，\s]/g, '')

function nativeFacts(project: CourseProjectV10) {
  const nativeKey = (id: string) => {
    const instance = project.instances[id], source = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
    return source?.kind === 'builtin' ? source.key : undefined
  }
  const descendants = (root: string) => {
    const ids: string[] = [], seen = new Set<string>()
    const visit = (id: string) => { if (seen.has(id) || project.instances[id]?.visible === false) return; seen.add(id); ids.push(id); project.instances[id]?.childIds?.forEach(visit) }
    visit(root); return ids
  }
  const pages = project.rootIds.map(id => {
    const ids = descendants(id), texts = ids.filter(id => nativeKey(id) === 'guoling.text')
    return { id, name: project.instances[id].name, kind: project.instances[id].container?.kind, ids, texts,
      text: texts.map(id => plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content)).join('\n') }
  })
  const ids = [...new Set(pages.flatMap(page => page.ids))]
  const charts = ids.filter(id => nativeKey(id) === 'guoling.chart').map(id => ({ id, data: chartDataSchema.parse(project.instances[id].data) }))
  const tables = ids.filter(id => nativeKey(id) === 'guoling.table').map(id => {
    const data = parseTableData(project.instances[id].data)
    const rows = data.rows.map(row => data.columns.map(column => { const cell = row.cells.find(cell => cell.columnId === column.id); return cell ? plainDocumentText(tableCellContent(cell)).trim() : '' }))
    if (data.headerEnabled !== false && data.columns.some(column => column.header)) rows.unshift(data.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
    return { id, rows }
  })
  return { pages, charts, tables }
}
function assertTable(rows: string[][]) {
  const header = rows.find(row => row.some(cell => /行动前/.test(cell)) && row.some(cell => /行动后/.test(cell)) && row.some(cell => /节水率/.test(cell)))
  expect(header, 'labeled data table').toBeDefined()
  const columns = { before: header!.findIndex(value => /行动前/.test(value)), after: header!.findIndex(value => /行动后/.test(value)),
    saved: header!.findIndex(value => /节水量/.test(value)), rate: header!.findIndex(value => /节水率/.test(value)) }
  for (const value of Object.values(columns)) expect(value).toBeGreaterThanOrEqual(0)
  for (const expected of [...sourceRows, { site: '总计', before: 9000, after: 7740, saved: 1260, rate: 14 }]) {
    const row = rows.find(row => row.some(cell => expected.site === '总计' ? /^(总计|合计|总体|整体)$/.test(cell) : cell === expected.site))
    expect(row, expected.site).toBeDefined()
    for (const key of ['before', 'after', 'saved'] as const) expect(numeric(row![columns[key]]), expected.site + '/' + key).toBe(expected[key])
    expect(strip(row![columns.rate])).toMatch(new RegExp('^' + expected.rate + '(?:\\.0+)?[%％]$'))
  }
}
function assertNative(project: CourseProjectV10) {
  const facts = nativeFacts(project)
  expect(project.schemaVersion).toBe(11); expect(facts.pages).toHaveLength(3)
  expect(facts.pages.map(page => page.kind)).toEqual(['slide', 'slide', 'slide'])
  for (const page of facts.pages) expect(page.texts.length).toBeGreaterThanOrEqual(2)
  for (const value of ['9000', '7740', '1260', '14%']) expect(strip(facts.pages[0].text)).toContain(value)
  expect(facts.pages.map(page => page.text).join('\n')).toMatch(/虚构.*样例|样例.*虚构/)
  const chart = facts.charts.find(value => facts.pages[1].ids.includes(value.id))
  expect(chart).toBeDefined(); expect(chart!.data.chartType).toBe('bar')
  for (const seriesName of ['行动前', '行动后']) {
    const semanticSeries = chart!.data.series.filter(value => value.name.includes(seriesName) && !value.name.includes(seriesName === '行动前' ? '行动后' : '行动前'))
    expect(semanticSeries, 'one unambiguous series for ' + seriesName).toHaveLength(1)
    const series = semanticSeries[0]
    for (const row of sourceRows) {
      const category = chart!.data.categories.find(value => value.label.trim() === row.site); expect(category).toBeDefined()
      expect(series!.points.find(point => point.categoryId === category!.id)?.value).toBe(seriesName === '行动前' ? row.before : row.after)
    }
  }
  const table = facts.tables.find(value => facts.pages[1].ids.includes(value.id)); expect(table).toBeDefined(); assertTable(table!.rows)
  return facts
}
function protectedPageState(project: CourseProjectV10, resources: DocumentResources) {
  // Include hidden descendants, attached behavior and shared definitions. A
  // correct chart after a source edit does not prove the rest of a page survived.
  const ids = new Set<string>(), definitions = new Set<string>(), owners = new Set<string>()
  const implementation = (value: CourseProjectV10['definitions'][string]['implementation'] | undefined) => {
    if (value?.kind !== 'source') return
    if (value.workspace) owners.add(value.workspace.ownerId)
    for (const id of [...(value.dependencies ?? []), ...Object.values(value.moduleBindings ?? {})]) definition(id)
  }
  const definition = (id: string) => {
    if (definitions.has(id)) return
    definitions.add(id); implementation(project.definitions[id]?.implementation)
  }
  const visit = (id: string) => {
    if (ids.has(id)) return
    const value = project.instances[id]; if (!value) throw new Error('Missing protected instance: ' + id)
    ids.add(id); definition(value.definitionId); implementation(value.implementationOverride)
    value.childIds?.forEach(visit); value.attachments?.forEach(item => visit(item.instanceId))
  }
  [...project.rootIds.slice(0, 2), ...project.global.underlay, ...project.global.overlay].forEach(visit)
  const { revision: _revision, instances: _instances, definitions: _definitions, logic: _logic, ...metadata } = project
  return { metadata,
    instances: Object.fromEntries([...ids].sort().map(id => [id, project.instances[id]])),
    definitions: Object.fromEntries([...definitions].sort().map(id => [id, project.definitions[id]])),
    assets: Object.fromEntries(Object.entries(resources.assets).sort(([a], [b]) => a.localeCompare(b)).map(([id, bytes]) => [id, sha(bytes)])),
    sources: Object.fromEntries([...owners].sort().map(id => [id, Object.fromEntries(Object.entries(resources.components[id] ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([path, bytes]) => [path, sha(bytes)]))])) }
}
function sum(values: Array<number | undefined>) { return values.reduce<number>((total, value) => total + (value ?? 0), 0) }
function intervalUnion(intervals: number[][]) {
  const sorted = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a).sort((a, b) => a[0] - b[0])
  let total = 0, start = 0, end = 0
  for (const [a, b] of sorted) { if (a > end) { total += end - start; start = a; end = b } else end = Math.max(end, b) }
  return total + end - start
}
function requestStats(requests: ExecutionModelRecord[]) {
  const usage = requests.filter(request => request.usage)
  const withInput = usage.filter(request => request.usage!.inputTokens !== undefined)
  const withCache = withInput.filter(request => request.usage!.cachedInputTokens !== undefined)
  const counter = (field: 'inputTokens' | 'outputTokens' | 'reasoningTokens') => {
    const values = usage.map(request => request.usage![field]).filter((value): value is number => value !== undefined)
    return requests.length === 0 ? 0 : values.length ? sum(values) : null
  }
  const times = requests.map(request => request.timing?.provider).filter((value): value is NonNullable<typeof value> => !!value)
  return { requests: requests.length, failedRequests: requests.filter(request => request.state === 'failed').length,
    missingUsage: requests.length - usage.length, inputTokens: counter('inputTokens'), outputTokens: counter('outputTokens'),
    cachedInputTokens: requests.length === 0 ? 0 : withCache.length ? sum(withCache.map(request => request.usage!.cachedInputTokens)) : null,
    uncachedInputTokensKnown: requests.length === 0 ? 0 : withCache.length ? sum(withCache.map(request => request.usage!.inputTokens! - request.usage!.cachedInputTokens!)) : null,
    missingCacheCounters: withInput.length - withCache.length, reasoningTokens: counter('reasoningTokens'),
    counterCoverage: Object.fromEntries(['inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningTokens'].map(field => [field,
      usage.filter(request => (request.usage as any)[field] !== undefined).length])),
    actualModels: [...new Set(requests.map(request => request.actualModel).filter(Boolean))],
    providerRoundtripSummedMs: sum(times.map(time => time.terminalEventAt === undefined ? undefined : time.terminalEventAt - time.startedAt)),
    providerBusyUnionMs: intervalUnion(times.filter(time => time.terminalEventAt !== undefined).map(time => [time.startedAt, time.terminalEventAt!])),
    firstContentWaitSummedMs: sum(times.map(time => time.firstContentAt === undefined ? undefined : time.firstContentAt - time.startedAt)),
    preparationMs: sum(requests.map(request => request.timing ? request.timing.preparationFinishedAt - request.timing.preparationStartedAt : undefined)) }
}
function toolStats(tools: any[]) {
  const errorReceipts = tools.filter(tool => tool.result?.kind === 'error').length
  const notCommitted = tools.filter(tool => tool.result?.kind === 'read' && tool.result.data?.commit === 'not_committed').length
  const rejectedOperations = tools.filter(tool => tool.result?.kind === 'document-operation' && ['rejected', 'conflict', 'failed'].includes(tool.result.result?.status)).length
  const unknownOutcomes = tools.filter(tool => tool.result?.data?.commit === 'unknown' || tool.result?.result?.status === 'unknown').length
  return { total: tools.length, provider: tools.filter(tool => tool.origin !== 'host').length, host: tools.filter(tool => tool.origin === 'host').length,
    failed: errorReceipts + notCommitted + rejectedOperations, errorReceipts, notCommitted, rejectedOperations, unknownOutcomes }
}
function delegationAdoptions(runs: any[]) {
  const tools = runs.flatMap(run => run.tools), sources = new Map<string, any>()
  const visit = (value: any, callback: (node: any) => void) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(child => visit(child, callback)); return }
    callback(value); Object.values(value).forEach(child => visit(child, callback))
  }
  for (const tool of tools.filter(tool => /^(delegate\.|job\.)/.test(tool.call.name) && tool.result?.kind === 'read')) {
    visit(tool.result.data, node => {
      if (typeof node.source !== 'string') return
      const reference = resolveJobArtifactSource(node.source)
      if (reference?.kind !== 'delegation') return
      sources.set(node.source, { ...sources.get(node.source), ...reference, source: node.source,
        ...(node.digest || node.version ? { digest: node.digest ?? node.version } : {}),
        childRunId: node.childRunId ?? runs.find(run => run.delegatedBy?.jobId === reference.job)?.runId })
    })
  }
  const attempts: any[] = []
  for (const tool of tools.filter(tool => tool.call.name === 'project.apply')) {
    const input = tool.call.input as any, data = tool.result?.kind === 'read' ? tool.result.data as any : undefined
    for (const [index, operation] of (Array.isArray(input?.operations) ? input.operations : [input]).entries()) {
      const receipt = Array.isArray(input?.operations) ? data?.operations?.[index]?.data : data
      for (const source of [operation?.from, ...(Array.isArray(operation?.pages) ? operation.pages.map((page: any) => page.from) : [])]) {
        if (typeof source !== 'string') continue
        const reference = resolveJobArtifactSource(source)
        if (reference?.kind !== 'delegation') continue
        const observed = sources.get(source)
        attempts.push({ ...reference, source, observedSource: !!observed, digest: observed?.digest, childRunId: observed?.childRunId,
          callId: tool.callId, operationIndex: index, commit: receipt?.commit ?? null, usability: receipt?.usability ?? null,
          receipt: receipt?.receipt ?? null, adopted: !!observed && receipt?.commit === 'committed' && ['usable', 'unverified'].includes(receipt?.usability) })
      }
    }
  }
  return { sourceReceipts: [...sources.values()], attempts, adopted: attempts.filter(attempt => attempt.adopted) }
}
function parallelEvidence(runs: any[], parentId: string) {
  const parent = runs.find(run => run.runId === parentId), branch = new Set([parentId]); let changed = true
  while (changed) { changed = false; for (const run of runs) if (run.delegatedBy && branch.has(run.delegatedBy.runId) && !branch.has(run.runId)) { branch.add(run.runId); changed = true } }
  const children = runs.filter(run => branch.has(run.runId) && run.runId !== parentId)
  const intervals = (values: any[]) => values.flatMap(run => run.requests).map(request => request.timing?.provider)
    .filter(time => time?.terminalEventAt !== undefined).map(time => [time.startedAt, time.terminalEventAt])
  const parentIntervals = intervals(parent ? [parent] : []), childIntervals = intervals(children)
  return { childRunIds: children.map(child => child.runId), providerOverlapMs: intervalUnion(parentIntervals) + intervalUnion(childIntervals) - intervalUnion([...parentIntervals, ...childIntervals]),
    parentWritesWhileChildrenActive: (parent?.tools ?? []).filter((tool: any) => /^(file\.(create|write|patch|save)|project\.apply|object\.(insert|update)|batch|surface\.recipe)$/.test(tool.call.name)
      && children.some(child => tool.receiptTime >= child.createdAt && tool.receiptTime <= child.updatedAt)).map((tool: any) => ({ name: tool.call.name, receiptTime: tool.receiptTime, kind: tool.result?.kind, commit: tool.result?.data?.commit })) }
}
async function identity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js')
    return { pid: process.pid, buildInfo: BUILD_INFO, appPath: app.getAppPath(), userData: app.getPath('userData'), execPath: process.execPath, packaged: app.isPackaged }
  })
}
async function readAuthor(page: Page, id: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX author state')
    return { project: snapshot.model.project, revision: snapshot.revision, dirty: snapshot.dirty, saving: snapshot.saving,
      undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth }
  }, id)
}
async function visibleButton(page: Page, name: string): Promise<{ frame: Frame; locator: Locator } | null> {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || await owner.evaluate(element => element instanceof Element && !!element.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    const buttons = frame.getByRole('button', { name, exact: true })
    for (let i = 0; i < await buttons.count(); i++) if (await buttons.nth(i).isVisible() && !await buttons.nth(i).evaluate(element => !!element.closest('.scene-thumbnail'))) return { frame, locator: buttons.nth(i) }
  }
  return null
}
async function pointerClick(page: Page, found: { frame: Frame; locator: Locator }) {
  await found.locator.scrollIntoViewIfNeeded()
  let point = await found.locator.evaluate(element => {
    const r = element.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y)
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(point.hit).toBe(true)
  for (let current = found.frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement(), geometry = await owner.evaluate(element => {
      const value = element as HTMLElement, r = value.getBoundingClientRect()
      return { x: r.left, y: r.top, sx: r.width / value.offsetWidth, sy: r.height / value.offsetHeight, bx: value.clientLeft, by: value.clientTop }
    })
    point = { x: geometry.x + (point.x + geometry.bx) * geometry.sx, y: geometry.y + (point.y + geometry.by) * geometry.sy, hit: true }
    expect(await owner.evaluate((element, p) => element.ownerDocument?.elementFromPoint(p.x, p.y) === element, point)).toBe(true)
  }
  await page.mouse.click(point.x, point.y)
}
async function interaction(page: Page) {
  await expect.poll(async () => !!await visibleButton(page, '14%'), { timeout: 20000 }).toBe(true)
  const found = (await visibleButton(page, '14%'))!
  for (const choice of ['14%', '15%', '20%', '10%']) expect(await visibleButton(page, choice)).toBeTruthy()
  const before = await found.frame.getByRole('status').allTextContents(); expect(before.join('\n')).not.toMatch(/14\s*[%％]/)
  await pointerClick(page, found)
  const feedback = found.frame.getByRole('status').filter({ hasText: /14\s*[%％]/ }); await expect(feedback).toBeVisible()
  const text = await feedback.innerText()
  for (const value of ['9000', '7740', '1260']) expect(strip(text)).toContain(value)
  // Correct totals and the explicit base-size explanation are sufficient;
  // equivalent teaching wording must not require a particular keyword.
  expect(text).toMatch(/总量|加权|权重|基数不同/); expect(text).toMatch(/平均/)
  return { actualPointer: true, before, feedback: text }
}
async function counterInteraction(page: Page) {
  const first = await interaction(page)
  expect(first.feedback.replace(/\s/g, '')).toContain('已答对次数：1')
  const correct = (await visibleButton(page, '14%'))!
  const feedback = correct.frame.getByRole('status').filter({ hasText: /14\s*[%％]/ }).filter({ hasText: /已答对次数[：:]/ })
  await expect(feedback).toHaveCount(1)
  await pointerClick(page, correct); await expect(feedback).toContainText(/已答对次数[：:]\s*2/)
  const secondCorrect = await feedback.innerText()
  await pointerClick(page, (await visibleButton(page, '15%'))!)
  await pointerClick(page, (await visibleButton(page, '14%'))!)
  await expect(feedback).toContainText(/已答对次数[：:]\s*3/)
  return { interaction: first, secondCorrect, afterWrongThenCorrect: await feedback.innerText() }
}
async function subscribeSave(app: ElectronApplication, documentId: string) {
  await app.evaluate(({ app }, id) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    ;(globalThis as any).__effSaveUnsubscribe?.(); (globalThis as any).__effSaves = []
    ;(globalThis as any).__effSaveUnsubscribe = load('./dist-electron/main/workbench/documentHost.js').documentHost().subscribeSaves((fact: any) => {
      if (fact.documentId === id) (globalThis as any).__effSaves.push(structuredClone(fact))
    })
  }, documentId)
}
async function awaitSave(app: ElectronApplication) {
  await expect.poll(async () => app.evaluate(() => (globalThis as any).__effSaves.findLast((fact: any) => ['saved', 'failed'].includes(fact.status))?.status ?? null)).not.toBeNull()
  const saved = await app.evaluate(() => (globalThis as any).__effSaves as Array<{ status: string; saveId: string }>)
  expect(saved.at(-1)?.status).toBe('saved')
  expect(saved[0].saveId).toBe(saved.at(-1)?.saveId)
  return saved
}

async function standardHtmlViewport(app: ElectronApplication, filename: string, directory: string, prefix: string) {
  // Independent viewport observation only: never edits the model-authored file or CSS.
  const [preview] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }, filename) => {
      const window = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, show: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, partition: 'efficiency-standard-html' } })
      void window.loadFile(filename)
    }, filename),
  ])
  const observations: any[] = []
  try {
    await preview.waitForLoadState('load')
    const viewport = await preview.context().newCDPSession(preview)
    await viewport.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
    for (let index = 0; index < 3; index++) {
      const geometry = await preview.evaluate(() => {
        const sections = [...document.querySelectorAll('section')].filter(section => section.getBoundingClientRect().width > 0 && getComputedStyle(section).visibility !== 'hidden')
        return { viewport: { width: innerWidth, height: innerHeight },
          sections: sections.map(section => ({ id: section.id, clientHeight: section.clientHeight, scrollHeight: section.scrollHeight, overflowY: getComputedStyle(section).overflowY,
            scrollTop: section.scrollTop, rect: section.getBoundingClientRect().toJSON(),
            textRects: (() => { const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT), values: any[] = []; let node: Node | null
              while ((node = walker.nextNode())) { if (!node.textContent?.trim() || !node.parentElement || ['SCRIPT', 'STYLE'].includes(node.parentElement.tagName)) continue
                if (getComputedStyle(node.parentElement).visibility === 'hidden') continue
                const range = document.createRange(); range.selectNodeContents(node)
                for (const rect of range.getClientRects()) if (rect.width > 0 && rect.height > 0) values.push({ text: node.textContent.trim().slice(0, 80), rect: rect.toJSON() }) }
              return values })(),
            children: [...section.children].map(child => ({ tag: child.tagName, text: child.textContent?.trim().slice(0, 120), rect: child.getBoundingClientRect().toJSON() })) })),
          navigation: [...document.querySelectorAll('nav')].map(nav => ({ rect: nav.getBoundingClientRect().toJSON() })) }
      })
      const path = join(directory, prefix + '-1280x720-page-' + (index + 1) + '.png')
      await preview.screenshot({ path }); observations.push({ page: index + 1, path, ...geometry })
      expect(geometry.viewport).toEqual({ width: 1280, height: 720 })
      if (index < 2) await preview.getByRole('button', { name: /下一页/ }).first().click()
    }
  } finally { await preview.close() }
  return observations
}

for (const route of ['html', 'single', 'collaborative', 'multi'] as const) test('AI efficiency actual OAuth Luna High: ' + route, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_AI_EFFICIENCY_REAL !== '1' || process.env.GUOLING_AI_EFFICIENCY_ROUTE !== route,
    'Explicit single-route actual-provider acceptance; no accidental model matrix')
  // A test safety deadline only; a time-limited observation never proves product incapability.
  test.setTimeout(2400000)
  const base = resolve('output/ai-creation-efficiency-20261105'); mkdirSync(base, { recursive: true })
  const stage = process.env.GUOLING_AI_EFFICIENCY_STAGE?.trim() || 'stage1'
  const expectedBuildId = process.env.GUOLING_AI_EFFICIENCY_EXPECTED_BUILD_ID?.trim()
  if (!/^[a-z0-9-]+$/.test(stage)) throw new Error('Stage must be a short stable identifier')
  if (stage !== 'stage1' && !expectedBuildId) throw new Error('A later comparison stage requires an explicit frozen build identity')
  const concurrencyValue = process.env.GUOLING_AI_EFFICIENCY_NATIVE_LIMIT?.trim()
  const nativeConcurrency: number | 'owner' = concurrencyValue ? Number(concurrencyValue) : 'owner'
  if (nativeConcurrency !== 'owner' && (!Number.isSafeInteger(nativeConcurrency) || nativeConcurrency < 1)) throw new Error('Native limit must be a positive integer')
  const replayPath = process.env.GUOLING_AI_EFFICIENCY_REPLAY?.trim()
  const repairPath = process.env.GUOLING_AI_EFFICIENCY_REPAIR?.trim()
  const handoffPath = process.env.GUOLING_AI_EFFICIENCY_HANDOFF?.trim()
  const isRepair = !!repairPath
  const isHandoff = !!handoffPath, isContinuation = isRepair || isHandoff
  if ([replayPath, repairPath, handoffPath].filter(Boolean).length > 1) throw new Error('Choose one retained-artifact mode')
  const priorPath = repairPath ?? handoffPath ?? replayPath
  const prior = priorPath ? JSON.parse(readFileSync(resolve(priorPath), 'utf8')) : undefined
  const replaySourceEdit = !!prior?.localSourceEdit?.artifact && !isContinuation
  if (prior && prior.route !== route) throw new Error('Replay must match the retained actual-model route')
  if (isHandoff && route === 'html') throw new Error('Native human/AI handoff requires an independently reviewed GLX creation')
  const repairPromptFile = process.env.GUOLING_AI_EFFICIENCY_REPAIR_PROMPT_FILE?.trim()
  if (isRepair && route !== 'html' && !repairPromptFile) throw new Error('GLX continuation requires an evidence-based reviewer prompt file')
  const directory = mkdtempSync(join(base, (stage === 'stage1' ? '' : stage + '-') + route + (isRepair ? '-repair-' : isHandoff ? '-handoff-' : prior ? '-replay-' : '-')))
  const workspace = isContinuation ? prior.workspace : join(directory, 'workspace'), profile = isContinuation ? prior.profile : join(directory, 'profile')
  if (!isContinuation) { mkdirSync(workspace); writeFileSync(join(workspace, sourceName), csv, 'utf8') }
  const outputName = '校园节水行动.' + (route === 'html' ? 'html' : 'glx'), filename = join(workspace, outputName)
  if (prior) {
    const retained = replaySourceEdit ? prior.localSourceEdit.artifact.path : join(prior.directory, 'generated-original.' + (route === 'html' ? 'html' : 'glx'))
    expect(sha(readFileSync(retained))).toBe(replaySourceEdit ? prior.localSourceEdit.artifact.sha256 : prior.generated.sha256)
    if (isContinuation) { expect(sha(readFileSync(filename))).toBe(prior.saved?.sha256 ?? prior.generated.sha256); copyFileSync(filename, join(directory, 'before-' + (isRepair ? 'repair' : 'handoff') + '.' + (route === 'html' ? 'html' : 'glx'))) }
    else { copyFileSync(retained, filename); copyFileSync(join(prior.workspace, '来源说明.md'), join(workspace, '来源说明.md')) }
  }
  const prompt = promptFor(route), sourceHash = sha(csv), facts: Record<string, any> = {
    status: 'running', phase: 'launch', stage, route, policy: route === 'multi' ? 'explicit-one-native-child' : route === 'collaborative' ? 'default-policy' : 'single-required',
    directory, workspace, profile, filename, prompt, sourceSha256: sourceHash,
    model: 'gpt-6-luna', protocol: 'chatgpt-responses', oauth: true, effort: 'high', concurrency: nativeConcurrency === 'owner' ? 'owner-snapshot' : 'isolated-test-limit', nativeConcurrencyRequested: nativeConcurrency,
    comparison: { sharedBusinessTask: true, htmlUsesSameProductAssistant: true, htmlNativeObjectEditing: false,
      overheadBoundary: 'includes ordinary workbench model context and file tools; not a minimal standalone API prompt' },
    pids: [], runs: [], observations: [], screenshots: [], errors: [], visualAssessment: 'pending-independent-screenshot-review' }
  if (prior) {
    facts[isRepair ? 'repairOf' : isHandoff ? 'handoffOf' : 'replayOf'] = { path: resolve(priorPath!), evidenceSha256: sha(readFileSync(resolve(priorPath!))),
      generatedSha256: prior.generated.sha256, ...(isContinuation ? { sameProfileAndConversation: true } : { modelRequestsInThisReplay: 0 }), priorStatus: prior.status }
    facts.runs = prior.runs; facts.creation = prior.creation
    facts.totalStats = prior.totalStats ?? requestStats(prior.runs.flatMap((run: any) => run.requests))
    facts.totalToolCounts = prior.totalToolCounts ?? toolStats(prior.runs.flatMap((run: any) => run.tools))
    if (prior.layoutRepair) facts.layoutRepair = prior.layoutRepair
    if (prior.qualityRepair) facts.qualityRepair = prior.qualityRepair
    if (prior.activeModelWallToQualifiedMs) facts.activeModelWallToQualifiedMs = prior.activeModelWallToQualifiedMs
    if (replaySourceEdit) {
      facts.human = prior.human; facts.localSourceEdit = prior.localSourceEdit
      facts.retainedSourceReplay = { artifact: prior.localSourceEdit.artifact, originalFailurePreserved: prior.failure ?? null, modelRequestsInThisReplay: 0 }
      facts.replayOf.retainedArtifactSha256 = prior.localSourceEdit.artifact.sha256
    }
  }
  facts.acceptanceStartedAt = Date.now()
  const evidencePath = join(directory, 'evidence.json'), persist = () => writeFileSync(evidencePath, JSON.stringify(facts, null, 2) + '\n', 'utf8')
  let app: ElectronApplication | undefined, page: Page | undefined, currentRunId = ''
  const launch = async (withModel: boolean) => {
    const previousOffline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (!withModel) process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    let launched: Awaited<ReturnType<typeof launchM20>>
    try { launched = await launchM20({ directory, workspace, profile }, { visible: true, ...(withModel ? { oauthEffort: 'high' as const, oauthNativeConcurrency: nativeConcurrency } : {}) }) }
    finally { if (previousOffline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previousOffline }
    app = launched.app; page = launched.page; facts.pids.push(app.process().pid)
    if (!withModel) facts.coldOffline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false }
    page.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    return identity(app)
  }
  const shot = async (name: string, locator?: Locator) => {
    const path = join(directory, name + '.png'); await (locator ?? page!).screenshot({ path })
    facts.screenshots.push({ name, path }); persist()
  }
  const captureRuns = async () => {
    if (!page || page.isClosed()) return
    const ids = await page.evaluate(() => [...new Set(((window as any).__effEvents ?? []).map((e: any) => e.runId).filter(Boolean))] as string[])
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), ids)
    const data = records.filter((run): run is ExecutionRunRecord => !!run).map(run => ({
      runId: run.runId, conversationId: run.input.conversationId, delegatedBy: run.delegatedBy, status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt,
      input: { instruction: run.input.instruction, permission: run.input.permission, nativeConcurrencyLimit: run.input.nativeConcurrencyLimit,
        selection: { provider: run.input.selection.connection.provider, protocol: run.input.selection.connection.protocol,
          oauth: run.input.selection.connection.auth.kind === 'oauth', connectionId: run.input.selection.connection.id,
          model: run.input.selection.model, parameters: run.input.selection.parameters } },
      requests: run.requests, tools: run.tools, failure: run.failure, remainingGoal: run.remainingGoal,
      finalMessages: run.messages.filter(message => message.role === 'assistant' && typeof message.content === 'string').slice(-2).map(message => message.content),
      stats: requestStats(run.requests),
    }))
    facts.runs = [...new Map([...facts.runs, ...data].map(run => [run.runId, run])).values()]
    facts.totalStats = requestStats(facts.runs.flatMap((run: any) => run.requests))
    facts.totalToolCounts = toolStats(facts.runs.flatMap((run: any) => run.tools))
    facts.events = await page.evaluate(() => (window as any).__effEvents ?? [])
    persist()
  }
  const runPrompt = async (instruction: string, label: string) => {
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    await page!.evaluate(() => {
      (window as any).__effUnsubscribe?.(); (window as any).__effEvents = []
      ;(window as any).__effUnsubscribe = window.desktopAPI.execution!.subscribe(event => {
        ;(window as any).__effEvents.push({ runId: event.runId, conversationId: event.conversationId, type: event.type, time: event.time })
      })
    })
    const startedAt = Date.now(); facts[label] = { instruction, startedAt, status: 'running' }; persist()
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(instruction)
    await assistant.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(async () => currentRunId = await page!.evaluate(() => (window as any).__effEvents.find((e: any) => e.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
    facts[label].runId = currentRunId; persist()
    let lastCount = -1
    try {
      await expect.poll(async () => {
        const state = await page!.evaluate(async id => {
          const run = await window.desktopAPI.execution!.run(id)
          return run && { status: run.status, requests: run.requests.length, tools: run.tools.length, updatedAt: run.updatedAt,
            lastTool: run.tools.at(-1)?.call.name, lastRequest: run.requests.at(-1)?.state }
        }, currentRunId)
        if (state && state.requests !== lastCount) { lastCount = state.requests; facts[label].progress = { observedAt: Date.now(), ...state }; persist() }
        if (!facts.firstSavedArtifactAt && existsSync(filename)) { facts.firstSavedArtifactAt = Date.now(); facts.firstSavedArtifactBytes = readFileSync(filename).length; persist() }
        return state && terminal.has(state.status) ? state.status : null
      }, { timeout: 1800000, intervals: [1000, 2000] }).not.toBeNull()
    } finally { await captureRuns() }
    // Parent completion initiates native cancellation, but a child's last usage
    // receipt can settle afterwards. Keep counting the complete observed tree.
    if (route !== 'html') {
      const childStates = () => page!.evaluate(async root => {
        const ids = [...new Set(((window as any).__effEvents ?? []).map((event: any) => event.runId).filter(Boolean))] as string[]
        const records = (await Promise.all(ids.map(id => window.desktopAPI.execution!.run(id)))).filter((run): run is NonNullable<typeof run> => !!run)
        const branch = new Set([root]); let changed = true
        while (changed) { changed = false; for (const run of records) if (run.delegatedBy && branch.has(run.delegatedBy.runId) && !branch.has(run.runId)) { branch.add(run.runId); changed = true } }
        return records.filter(run => branch.has(run.runId) && run.runId !== root).map(run => ({ runId: run.runId, status: run.status,
          requests: run.requests.length, sending: run.requests.some(request => request.state === 'sending') }))
      }, currentRunId)
      const startedAt = Date.now(), initial = await childStates()
      if (initial.length) {
        facts[label].childSettlement = { startedAt, initial, cleanupStopRequested: false }; persist()
        try {
          await expect.poll(async () => (await childStates()).every(run => terminal.has(run.status) && !run.sending), { timeout: 20000, intervals: [250, 500, 1000] }).toBe(true)
        } catch {
          const pending = (await childStates()).filter(run => !terminal.has(run.status) || run.sending).map(run => run.runId)
          facts[label].childSettlement.cleanupStopRequested = true; facts[label].childSettlement.pending = pending; persist()
          await page!.evaluate(async ids => { await Promise.all(ids.map(id => window.desktopAPI.execution!.stop(id))) }, pending)
        }
        facts[label].childSettlement.final = await childStates(); facts[label].childSettlement.finishedAt = Date.now()
        await captureRuns()
      }
    }
    const run = facts.runs.find((value: any) => value.runId === currentRunId)
    Object.assign(facts[label], { status: run?.status, observedTerminalAt: Date.now(), createdAt: run?.createdAt, terminalAt: run?.updatedAt,
      modelWallMs: run ? run.updatedAt - run.createdAt : null }); persist()
    return run
  }
  try {
    persist(); facts.runtime = await launch(!prior || isContinuation); expect(facts.runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    if (expectedBuildId) expect(facts.runtime.buildInfo.buildId, 'frozen identity before any real model call').toBe(expectedBuildId)
    const buildFactsPath = process.env.GUOLING_AI_EFFICIENCY_BUILD_FACTS?.trim()
    if (buildFactsPath) {
      const bytes = readFileSync(resolve(buildFactsPath)), build = JSON.parse(bytes.toString('utf8'))
      facts.buildFreeze = { path: resolve(buildFactsPath), sha256: sha(bytes), sourceDigest: build.sourceDigest, sourceKind: build.sourceKind, head: build.head, recordedAt: build.recordedAt }
    }
    facts.modelConfiguration = prior && !isContinuation ? prior.modelConfiguration : await configureActualOfficeModel(page!, 'high')
    facts.nativeConcurrencyLimit = prior && !isContinuation ? prior.nativeConcurrencyLimit : await page!.evaluate(async () => (await window.desktopAPI.executionSettings!.read()).profile.nativeConcurrencyLimit)
    await chooseM20Workspace(app!, page!, workspace)
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    if (!prior || isContinuation) {
      await assistant.getByRole('button', { name: /^权限：/ }).click()
      await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    }
    facts.phase = prior ? 'retained-artifact-replay' : 'creation'
    const main = prior ? facts.runs.find((run: any) => run.runId === prior.creation.runId) : await runPrompt(prompt, 'creation')
    if (isRepair) {
      facts.phase = 'actual-quality-continuation'
      if (route === 'html') {
        facts.standardBeforeRepair = await standardHtmlViewport(app!, filename, directory, 'before-repair'); persist()
        expect(facts.standardBeforeRepair.some((page: any) => page.sections.some((section: any) => section.scrollHeight > section.clientHeight + 1)), 'repair requires demonstrated standard-viewport overflow').toBe(true)
      }
      const repairLabel = route === 'html' ? 'layoutRepair' : 'qualityRepair'
      const repairInstruction = repairPromptFile ? readFileSync(resolve(repairPromptFile), 'utf8') : '验收发现已保存的“校园节水行动.html”在标准1280×720视口中，首页内容纵向溢出，底部三个KPI与固定翻页导航重叠，部分内容需要滚动才能看到；此前html.observe的1282×722视口也出现同样问题。请保留现有三页的业务内容、准确数据、互动和视觉品质，修正这个版式问题，确保三页在1280×720下完整可见，无需纵向滚动，底部导航不遮挡内容，并检查当前工作台预览可用。直接继续修改这个自包含HTML并保存，不另起作品、不委派、不调用外部Agent。'
      const repair = await runPrompt(repairInstruction, repairLabel)
      expect(repair.status).toBe('completed')
      facts[repairLabel].diagnosisGapMs = facts[repairLabel].startedAt - (prior.qualityRepair?.terminalAt ?? prior.layoutRepair?.terminalAt ?? facts.creation.terminalAt)
      facts[repairLabel].stats = repair.stats
      facts[repairLabel].toolCounts = toolStats(repair.tools)
      facts.activeModelWallToQualifiedMs = (prior.activeModelWallToQualifiedMs ?? facts.creation.modelWallMs) + facts[repairLabel].modelWallMs
    }
    for (const run of facts.runs) {
      expect(run.input.selection).toMatchObject({ provider: 'openai', protocol: 'chatgpt-responses', oauth: true, model: 'gpt-6-luna' })
      expect(run.input.selection.parameters).toMatchObject({ reasoning: { effort: 'high' } })
      expect(run.requests.every((request: ExecutionModelRecord) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    }
    expect.soft(main?.status, 'retain partial work and first failure instead of silently retrying').toBe('completed')
    const creationTools = facts.runs.flatMap((run: any) => run.tools)
    if (!prior) { facts.creation.stats = requestStats(facts.runs.flatMap((run: any) => run.requests))
    facts.creation.parentStats = main?.stats
    facts.creation.toolCounts = toolStats(creationTools) }
    expect(creationTools.filter((tool: any) => ['local.run', 'image.generate', 'image.edit', 'delegate.start'].includes(tool.call.name))).toHaveLength(0)
    if (route === 'html' || route === 'single') expect(creationTools.filter((tool: any) => /^delegate\./.test(tool.call.name))).toHaveLength(0)
    facts.collaboration = { actualChildRuns: facts.runs.filter((run: any) => run.delegatedBy),
      delegationCalls: creationTools.filter((tool: any) => /^delegate\./.test(tool.call.name)),
      adoptions: delegationAdoptions(facts.runs), parallel: parallelEvidence(facts.runs, main?.runId) }
    if (route === 'multi' && !prior) {
      expect.soft(facts.collaboration.actualChildRuns, 'explicit comparison requests one actual native child').toHaveLength(1)
      expect.soft(creationTools.filter((tool: any) => tool.call.name === 'delegate.agent'), 'one native task, no hidden extra delegation budget').toHaveLength(1)
    }
    expect(sha(readFileSync(join(workspace, sourceName)))).toBe(sourceHash)
    expect(existsSync(filename), 'only the real model may create the delivered artifact').toBe(true)
    const originalBytes = readFileSync(filename); writeFileSync(join(directory, 'generated-original.' + (route === 'html' ? 'html' : 'glx')), originalBytes)
    facts.generated = { bytes: originalBytes.length, sha256: sha(originalBytes) }
    const note = join(workspace, '来源说明.md'); expect(existsSync(note)).toBe(true); facts.sourceNote = readFileSync(note, 'utf8')
    expect(facts.sourceNote).toContain('用水.csv'); expect(facts.sourceNote).toMatch(/虚构|样例/)
    // The method may naturally say “总行动前用水量” or show the summed formula.
    // Avoid treating one exact adjacent phrase as the teaching requirement.
    expect(facts.sourceNote).toMatch(/总体|整体|合计|加权/)
    expect(facts.sourceNote).toMatch(/÷|除以|\//)
    facts.phase = 'hot-acceptance'; persist()
    if (route === 'html') {
      facts.standardViewport = await standardHtmlViewport(app!, filename, directory, 'hot'); persist()
      // scrollHeight includes CSS padding even when all content is visible.
      // Assert actual text geometry against the section and fixed navigation.
      for (const page of facts.standardViewport) for (const section of page.sections) for (const text of section.textRects) {
        expect(text.rect.top, '1280x720 page ' + page.page + ': ' + text.text).toBeGreaterThanOrEqual(section.rect.top - 1)
        expect(text.rect.bottom, '1280x720 page ' + page.page + ': ' + text.text).toBeLessThanOrEqual(section.rect.bottom + 1)
        for (const nav of page.navigation) {
          const overlap = Math.min(text.rect.right, nav.rect.right) > Math.max(text.rect.left, nav.rect.left)
            && Math.min(text.rect.bottom, nav.rect.bottom) > Math.max(text.rect.top, nav.rect.top)
          expect(overlap, 'navigation covers page ' + page.page + ': ' + text.text).toBe(false)
        }
      }
      const region = await openM23Html(page!, outputName), frameOwner = region.locator('iframe[title="HTML 预览"]')
      const frame = await frameOwner.elementHandle().then(element => element!.contentFrame()); expect(frame).toBeTruthy()
      facts.firstObservedPreviewAt = Date.now()
      facts.html = await frame!.evaluate(() => ({ text: document.body.textContent ?? '', sections: document.querySelectorAll('section').length,
        tables: Array.from(document.querySelectorAll('table')).map(table => Array.from(table.rows).map(row => Array.from(row.cells).map(cell => (cell.textContent ?? '').trim()))),
        externalResources: Array.from(document.querySelectorAll('[src],link[href]')).map(element => element.getAttribute('src') ?? element.getAttribute('href')).filter(value => /^https?:/.test(value ?? '')),
        buttons: Array.from(document.querySelectorAll('button')).map(button => ({ text: button.textContent, label: button.getAttribute('aria-label') })) }))
      for (const value of ['9000', '7740', '1260', '14%']) expect(strip(facts.html.text)).toContain(value)
      expect(facts.html.sections).toBeGreaterThanOrEqual(3); expect(facts.html.externalResources).toEqual([])
      const table = facts.html.tables.find((rows: string[][]) => sourceRows.every(row => rows.some(cells => cells.includes(row.site))))
      expect(table).toBeDefined(); assertTable(table)
      await shot('hot-page-1', frameOwner)
      for (let index = 0; index < 2; index++) {
        const authored = frame!.getByRole('button', { name: /下一页/ }).first()
        if (await authored.isVisible() && await authored.isEnabled()) await authored.click()
        else await region.getByRole('toolbar', { name: 'HTML 分页', exact: true }).getByRole('button', { name: '下一页', exact: true }).click()
        await shot('hot-page-' + (index + 2), frameOwner)
      }
      facts.hotInteraction = await interaction(page!); await shot('hot-answer', frameOwner)
      facts.creationHotAcceptedAt = Date.now(); facts.creationToHotAcceptanceMs = facts.creationHotAcceptedAt - facts.creation.startedAt
      const documentId = await page!.evaluate(async filename => (await window.desktopAPI.documents!.list()).find(value => value.binding.kind === 'file' && value.binding.path === filename)?.documentId, filename)
      expect(documentId).toBeTruthy()
      // HTML's mature file editor intentionally treats a clean Save as a no-op.
      // Exercise its actual full-source writer with a reversible newline, then
      // restore the identical model-authored bytes before the cold interaction.
      const sourceBefore = readFileSync(filename, 'utf8')
      await region.getByRole('button', { name: '源码', exact: true }).click()
      const sourceEditor = region.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true })
      await subscribeSave(app!, documentId!)
      await sourceEditor.fill(sourceBefore + '\n')
      await region.getByRole('button', { name: '保存', exact: true }).click()
      facts.sourceEditSave = await awaitSave(app!)
      expect(readFileSync(filename, 'utf8')).toBe(sourceBefore + '\n')
      await subscribeSave(app!, documentId!)
      await sourceEditor.fill(sourceBefore)
      await region.getByRole('button', { name: '保存', exact: true }).click(); facts.explicitSave = await awaitSave(app!)
      expect(readFileSync(filename, 'utf8')).toBe(sourceBefore)
      facts.sourceEdit = { input: 'one reversible trailing newline', throughSourceEditor: true, originalBytesRestored: true }
      facts.saved = { sha256: sha(readFileSync(filename)), bytes: readFileSync(filename).length, at: Date.now() }; persist()
      await closeM20(app!); app = undefined
      facts.coldRuntime = await launch(false); expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
      await chooseM20Workspace(app!, page!, workspace); const reopened = await openM23Html(page!, outputName)
      const reopenedFrame = await reopened.locator('iframe[title="HTML 预览"]').elementHandle().then(element => element!.contentFrame())
      for (let index = 0; index < 2; index++) {
        const authored = reopenedFrame!.getByRole('button', { name: /下一页/ }).first()
        if (await authored.isVisible() && await authored.isEnabled()) await authored.click()
        else await reopened.getByRole('toolbar', { name: 'HTML 分页', exact: true }).getByRole('button', { name: '下一页', exact: true }).click()
      }
      facts.coldInteraction = await interaction(page!); await shot('cold-answer', reopened.locator('iframe[title="HTML 预览"]'))
      expect(sha(readFileSync(filename))).toBe(facts.saved.sha256)
    } else {
      const original = openCourseProjectArchive(new Uint8Array(originalBytes)); facts.native = assertNative(original.project)
      if (replaySourceEdit) {
        const human = JSON.parse(readFileSync(join(prior.directory, 'human-author-state.json'), 'utf8'))
        expect(protectedPageState(original.project, original.resources)).toEqual(human.protectedState)
        expect(original.project.instances[facts.human.titleId].frame).toEqual(facts.human.frame)
        facts.retainedSourceReplay.protectedHumanPagesVerified = true
      }
      await m20Row(page!, outputName).dblclick()
      const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
      await expect(editor()).toBeVisible({ timeout: 45000 })
      const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy()
      const go = async (pageId: string) => { const button = editor().getByTestId('bottom-scene-' + pageId).locator('.bottom-scene-card__main'); await button.click(); await expect(button).toHaveAttribute('aria-current', 'page') }
      const before = await readAuthor(page!, id!); expect(before.project).toEqual(original.project); facts.firstObservedPreviewAt = Date.now()
      for (const [index, pageId] of original.project.rootIds.entries()) {
        await go(pageId)
        if (index === 2) {
          const startedAt = Date.now(); let visible = false
          try { await expect.poll(async () => !!await visibleButton(page!, '14%'), { timeout: 20000, intervals: [100, 250, 500] }).toBe(true); visible = true }
          catch { /* Record the observed edit-mode readiness limit; do not infer an authored mode contract. */ }
          facts.authoringInteractionReadiness = { pageId, startedAt, observedAt: Date.now(), waitMs: Date.now() - startedAt,
            actualDomVisible: visible, switchedToTrialToTriggerMount: false, timeoutIsDiagnosticOnly: true }; persist()
        }
        await shot('hot-page-' + (index + 1), editor())
      }
      await editor().getByTestId('course-try-run-chrome').getByRole('button', { name: '试运行', exact: true }).click()
      if (replaySourceEdit) { facts.replayedSourceEdit = await counterInteraction(page!); facts.hotInteraction = facts.replayedSourceEdit.interaction }
      else facts.hotInteraction = await interaction(page!)
      await shot('hot-answer', editor())
      await editor().getByTestId('course-try-run-chrome').getByRole('button', { name: '编辑', exact: true }).click()
      expect((await readAuthor(page!, id!)).project).toEqual(before.project)
      facts.creationHotAcceptedAt = Date.now(); facts.creationToHotAcceptanceMs = facts.creationHotAcceptedAt - facts.creation.startedAt
      if (isHandoff) {
        // A separate handoff cost, excluded from the creation comparison. The
        // human edits through the canvas; the real model authors the logic change.
        facts.phase = 'human-ai-handoff'; const handoffStartedAt = Date.now(); persist()
        if (await editor().getAttribute('data-editor-mode') !== 'deep') await editor().getByRole('button', { name: '在编辑器中打开', exact: true }).click()
        await expect(editor()).toHaveAttribute('data-editor-mode', 'deep')
        const humanBefore = await readAuthor(page!, id!), first = nativeFacts(humanBefore.project).pages[0]
        const titleCandidates = first.texts.map(textId => ({ id: textId, instance: humanBefore.project.instances[textId],
          data: textComponentDataSchema.parse(humanBefore.project.instances[textId].data) }))
        const title = titleCandidates.find(value => plainDocumentText(value.data.content).trim() === '校园节水行动')
          ?? titleCandidates.find(value => /主标题|headline|main[\s_-]*title|^title$/i.test(value.instance.name ?? '') && !/subtitle|副标题/i.test(value.instance.name ?? ''))
          ?? titleCandidates.sort((a, b) => b.data.appearance.fontSize - a.data.appearance.fontSize)[0]
        expect(title).toBeDefined()
        const humanTitle = '校园节水行动 · 人工修订', titleOf = (project: CourseProjectV10) => plainDocumentText(textComponentDataSchema.parse(project.instances[title.id].data).content)
        const oldTitle = titleOf(humanBefore.project)
        await editor().getByTestId('scene-item-' + first.id).click()
        const titleNode = editor().locator('.canvas-stage--authoring [data-component-instance="' + title.id + '"] [data-text-component-content]').filter({ visible: true }).first()
        await expect(titleNode).toBeVisible()
        const bounds = await titleNode.boundingBox(); expect(bounds).toBeTruthy()
        await page!.mouse.dblclick(bounds!.x + Math.min(60, bounds!.width / 2), bounds!.y + bounds!.height / 2)
        const textEditor = page!.locator('[data-component-professional-editor] [contenteditable="true"]').filter({ visible: true }).first()
        await expect(textEditor).toBeVisible(); await textEditor.click(); await page!.keyboard.press('Control+a')
        await page!.keyboard.insertText(humanTitle); await page!.keyboard.press('Control+Enter')
        await expect.poll(async () => titleOf((await readAuthor(page!, id!)).project)).toBe(humanTitle)
        await expect(textEditor).toBeHidden()
        const edited = await readAuthor(page!, id!)
        await page!.keyboard.press('Control+z'); await expect.poll(async () => titleOf((await readAuthor(page!, id!)).project)).toBe(oldTitle)
        await page!.keyboard.press('Control+Shift+z'); await expect.poll(async () => titleOf((await readAuthor(page!, id!)).project)).toBe(humanTitle)
        const textRedone = await readAuthor(page!, id!), frameBeforeMove = textRedone.project.instances[title.id].frame
        expect(frameBeforeMove).toBeDefined()
        // Ctrl-click explicitly chooses the complete canvas object. The normal
        // keyboard router then moves that object by ten design units.
        await page!.keyboard.press('Escape')
        const moveBounds = await titleNode.boundingBox(); expect(moveBounds).toBeTruthy()
        await page!.keyboard.down('Control')
        try { await page!.mouse.click(moveBounds!.x + Math.min(60, moveBounds!.width / 2), moveBounds!.y + moveBounds!.height / 2) }
        finally { await page!.keyboard.up('Control') }
        const moveStartedAt = Date.now(); await page!.keyboard.press('Shift+ArrowRight')
        await expect.poll(async () => (await readAuthor(page!, id!)).project.instances[title.id].frame).not.toEqual(frameBeforeMove)
        const human = await readAuthor(page!, id!)
        expect(human.project.instances[title.id].frame?.width).toBe(frameBeforeMove!.width)
        expect(human.project.instances[title.id].frame?.height).toBe(frameBeforeMove!.height)
        expect({ ...human.project.instances[title.id], frame: frameBeforeMove }).toEqual(textRedone.project.instances[title.id])
        expect(titleOf(human.project)).toBe(humanTitle)
        facts.human = { titleId: title.id, before: oldTitle, after: humanTitle, frame: human.project.instances[title.id].frame,
          frameBeforeTextEdit: title.instance.frame,
          movement: { throughUi: true, input: 'canvas Ctrl-click then Shift+ArrowRight', startedAt: moveStartedAt, finishedAt: Date.now(),
            before: frameBeforeMove, after: human.project.instances[title.id].frame, revisionBefore: textRedone.revision, revisionAfter: human.revision },
          startedAt: handoffStartedAt, editedRevision: edited.revision, redoneRevision: textRedone.revision, undoRedo: true }
        await subscribeSave(app!, id!); await editor().getByRole('button', { name: '保存', exact: true }).click()
        facts.human.saveFacts = await awaitSave(app!); facts.human.savedAt = Date.now(); await shot('human-title', editor())
        const humanArchive = openCourseProjectArchive(new Uint8Array(readFileSync(filename)))
        expect(humanArchive.project).toEqual(human.project)
        const protectedBefore = protectedPageState(human.project, humanArchive.resources)
        writeFileSync(join(directory, 'human-author-state.json'), JSON.stringify({ project: human.project, protectedState: protectedBefore }, null, 2))
        await page!.getByRole('button', { name: '返回工作台', exact: true }).click()
        const followup = '我已把首页标题改为“校园节水行动 · 人工修订”，并在画布中向右移动了这个标题。请完整保留这个人工标题及其现在的位置，以及其他页面的所有内容、对象和版式。只修改第三页互动题的业务逻辑：增加本次打开期间的正确作答计数，初值0，每次点击正确选项增加1，错误选项不增加；在正确反馈末尾显示“已答对次数：N”，N为实际次数。不要改题目、选项、正确比例和原解释。请直接修改可编辑源码并保存“校园节水行动.glx”。'
        const local = await runPrompt(followup, 'localSourceEdit')
        expect(local.status).toBe('completed')
        facts.localSourceEdit.stats = local.stats
        facts.localSourceEdit.toolCounts = toolStats(local.tools)
        const changed = await readAuthor(page!, id!)
        expect(changed.project.instances[title.id]).toEqual(human.project.instances[title.id])
        expect(changed.project.rootIds).toEqual(human.project.rootIds)
        const changedArchive = openCourseProjectArchive(new Uint8Array(readFileSync(filename)))
        expect(changedArchive.project).toEqual(changed.project)
        const sourceArtifactPath = join(directory, 'source-edit-original.glx'), sourceArtifactBytes = readFileSync(filename)
        writeFileSync(sourceArtifactPath, sourceArtifactBytes)
        facts.localSourceEdit.artifact = { path: sourceArtifactPath, sha256: sha(sourceArtifactBytes), bytes: sourceArtifactBytes.length }
        persist()
        const protectedAfter = protectedPageState(changed.project, changedArchive.resources)
        expect(protectedAfter, 'all page 1/2 objects, frames, content, definitions, global objects and their Source resources').toEqual(protectedBefore)
        facts.human.protectedPages = { rootIds: human.project.rootIds.slice(0, 2), instanceIds: Object.keys(protectedBefore.instances),
          definitionIds: Object.keys(protectedBefore.definitions), beforeSha256: sha(JSON.stringify(protectedBefore)), afterSha256: sha(JSON.stringify(protectedAfter)), unchanged: true }
        facts.localSourceEdit.changedInstances = Object.keys(changed.project.instances).filter(instanceId => JSON.stringify(changed.project.instances[instanceId]) !== JSON.stringify(human.project.instances[instanceId]))
        facts.localSourceEdit.removedInstances = Object.keys(human.project.instances).filter(instanceId => !changed.project.instances[instanceId])
        writeFileSync(join(directory, 'after-ai-author-state.json'), JSON.stringify({ project: changed.project, protectedState: protectedAfter }, null, 2))
        facts.human.preservedAfterAi = true
        facts.nativeAfterLocalEdit = assertNative(changed.project)
        await m20Row(page!, outputName).dblclick(); await expect(editor()).toBeVisible()
        await go(changed.project.rootIds[2])
        const chrome = editor().getByTestId('course-try-run-chrome')
        await chrome.getByRole('button', { name: '试运行', exact: true }).click()
        Object.assign(facts.localSourceEdit, await counterInteraction(page!))
        await shot('local-source-logic', editor())
        await chrome.getByRole('button', { name: '编辑', exact: true }).click()
      }
      await subscribeSave(app!, id!); await editor().getByRole('button', { name: '保存', exact: true }).click(); facts.explicitSave = await awaitSave(app!)
      const saved = await readAuthor(page!, id!); expect(saved.dirty).toBe(false)
      const savedBytes = readFileSync(filename), savedArchive = openCourseProjectArchive(new Uint8Array(savedBytes)); expect(savedArchive.project).toEqual(saved.project)
      facts.saved = { sha256: sha(savedBytes), bytes: savedBytes.length, revision: saved.revision, at: Date.now() }; persist()
      await closeM20(app!); app = undefined
      facts.coldRuntime = await launch(false); expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
      await chooseM20Workspace(app!, page!, workspace); await m20Row(page!, outputName).dblclick(); await expect(editor()).toBeVisible()
      const coldId = await editor().getAttribute('data-document-id'); expect(coldId).toBeTruthy()
      const cold = await readAuthor(page!, coldId!); expect(cold.project).toEqual(saved.project); expect(cold.dirty).toBe(false)
      await go(saved.project.rootIds[2]); await editor().getByTestId('course-try-run-chrome').getByRole('button', { name: '试运行', exact: true }).click()
      facts.coldInteraction = await interaction(page!); await shot('cold-answer', editor())
      if (facts.human) {
        expect(facts.coldInteraction.feedback.replace(/\s/g, '')).toContain('已答对次数：1')
        expect(plainDocumentText(textComponentDataSchema.parse(cold.project.instances[facts.human.titleId].data).content)).toBe(facts.human.after)
        expect(cold.project.instances[facts.human.titleId].frame).toEqual(facts.human.frame)
      }
      expect(sha(readFileSync(filename))).toBe(facts.saved.sha256)
    }
    facts.mechanicallyAcceptedAt = Date.now()
    facts.creationToMechanicalAcceptanceMs = prior ? null : facts.mechanicallyAcceptedAt - facts.creation.startedAt
    facts.acceptanceWallMs = facts.mechanicallyAcceptedAt - facts.acceptanceStartedAt
    facts.status = info.errors.length ? 'failed' : 'numeric-interaction-save-cold-passed'
    facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && !page.isClosed()) { await captureRuns().catch(() => undefined); await shot('failure').catch(() => undefined) }
    throw error
  } finally {
    facts.finishedAt = Date.now(); facts.sourceUnchanged = sha(readFileSync(join(workspace, sourceName))) === sourceHash
    facts.assertionFailures = info.errors.map(error => error.message ?? String(error))
    facts.artifacts = readdirSync(workspace).map(name => { const path = join(workspace, name); try { const value = readFileSync(path); return { name, bytes: value.length, sha256: sha(value) } } catch { return { name, kind: 'directory' } } })
    persist(); await info.attach('actual-model efficiency evidence', { path: evidencePath, contentType: 'application/json' })
    if (app) await closeM20(app)
  }
})

test('AI efficiency retained navigation probe: no model', async ({}, info) => {
  const priorPath = process.env.GUOLING_AI_EFFICIENCY_NAVIGATION_PROBE?.trim()
  test.skip(process.platform !== 'win32' || !priorPath, 'Explicit retained-artifact UI probe only')
  test.setTimeout(120000)
  const prior = JSON.parse(readFileSync(resolve(priorPath!), 'utf8'))
  const bytes = readFileSync(prior.localSourceEdit.artifact.path)
  expect(sha(bytes)).toBe(prior.localSourceEdit.artifact.sha256)
  const directory = mkdtempSync(resolve('output/ai-creation-efficiency-20261105/navigation-probe-'))
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile'); mkdirSync(workspace)
  const filename = join(workspace, '校园节水行动.glx'); writeFileSync(filename, bytes)
  const facts: Record<string, any> = { status: 'running', directory, sourceArtifactSha256: sha(bytes), modelCalls: 0, attempts: [], errors: [] }
  const persist = () => writeFileSync(join(directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n')
  let app: ElectronApplication | undefined, page: Page | undefined
  try {
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    ;({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true }))
    facts.runtime = await identity(app)
    expect(facts.runtime.buildInfo.buildId).toBe(process.env.GUOLING_AI_EFFICIENCY_EXPECTED_BUILD_ID)
    page.on('pageerror', error => { facts.errors.push(error.message); persist() })
    await chooseM20Workspace(app, page, workspace)
    await m20Row(page, '校园节水行动.glx').dblclick()
    const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
    await expect(editor()).toBeVisible()
    const documentId = await editor().getAttribute('data-document-id'); expect(documentId).toBeTruthy()
    const author = await readAuthor(page, documentId!), roots = author.project.rootIds
    const pageButton = (id: string) => editor().getByTestId('bottom-scene-' + id).locator('.bottom-scene-card__main')
    await page.evaluate(() => {
      const probe: { clicks: unknown[]; documents: unknown[]; executions: unknown[] } = (window as any).__navigationProbe = { clicks: [], documents: [], executions: [] }
      const describe = (node: EventTarget) => node instanceof Element ? { tag: node.tagName, testId: node.getAttribute('data-testid'),
        label: node.getAttribute('aria-label'), current: node.getAttribute('aria-current'), classes: node.className } : { tag: 'non-element' }
      const view = () => ({ at: Date.now(), activeCards: [...document.querySelectorAll('.bottom-scene-card__main[aria-current="page"]')].map(node => node.getAttribute('aria-label')),
        editorMode: document.querySelector('.course-editor-frame')?.getAttribute('data-editor-mode'),
        documentId: document.querySelector('.course-editor-frame')?.getAttribute('data-document-id') })
      for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick']) document.addEventListener(type, event => {
        probe.clicks.push({ type, ...view(), path: event.composedPath().slice(0, 9).map(describe) })
      }, { capture: true })
      window.desktopAPI.documents!.subscribe(event => { const head = 'snapshot' in event ? event.snapshot : 'head' in event ? event.head : undefined
        probe.documents.push({ at: Date.now(), type: event.type, documentId: head?.documentId, epoch: head?.epoch, revision: head?.revision }) })
      window.desktopAPI.execution!.subscribe(event => probe.executions.push({ at: Date.now(), type: event.type, runId: event.runId }))
    })
    for (let index = 0; index < 5; index++) {
      await pageButton(roots[0]).click(); await expect(pageButton(roots[0])).toHaveAttribute('aria-current', 'page')
      const title = editor().locator('.canvas-stage--authoring [data-component-instance="' + prior.human.titleId + '"] [data-text-component-content]').filter({ visible: true }).first()
      const bounds = await title.boundingBox(); expect(bounds).toBeTruthy()
      await page.keyboard.press('Escape'); await page.keyboard.down('Control')
      try { await page.mouse.click(bounds!.x + Math.min(60, bounds!.width / 2), bounds!.y + bounds!.height / 2) }
      finally { await page.keyboard.up('Control') }
      const attempt: Record<string, any> = { index, startedAt: Date.now(), initialPage: roots[0] }; facts.attempts.push(attempt); persist()
      await m20Row(page, '校园节水行动.glx').dblclick()
      await expect(editor()).toBeVisible() // Exact original await: already visible does not prove reopen settled.
      attempt.reopenDblclickReturnedAt = Date.now()
      await pageButton(roots[2]).click(); attempt.pageClickReturnedAt = Date.now()
      try { await expect(pageButton(roots[2])).toHaveAttribute('aria-current', 'page', { timeout: 10000 }); attempt.activated = true }
      catch (error) { attempt.activated = false; attempt.failure = (error as Error).message }
      attempt.observedAt = Date.now()
      attempt.active = await editor().locator('.bottom-scene-card__main[aria-current="page"]').getAttribute('aria-label')
      facts.observed = await page.evaluate(() => (window as any).__navigationProbe)
      expect((await readAuthor(page, documentId!)).project).toEqual(author.project)
      if (!attempt.activated) {
        await page.screenshot({ path: join(directory, 'navigation-failure.png') })
        await pageButton(roots[2]).click()
        await expect(pageButton(roots[2])).toHaveAttribute('aria-current', 'page')
        attempt.recoveredByAnotherOrdinaryClick = true
        await page.screenshot({ path: join(directory, 'navigation-recovered.png') }); persist(); break
      }
      persist()
    }
    facts.observed = await page.evaluate(() => (window as any).__navigationProbe)
    expect(facts.observed.executions).toHaveLength(0)
    expect(sha(readFileSync(filename))).toBe(sha(bytes))
    facts.status = facts.attempts.some((attempt: any) => !attempt.activated) ? 'navigation-failure-reproduced' : 'not-reproduced-in-five-attempts'
  } catch (error) { facts.status = 'probe-error'; facts.failure = (error as Error).stack; throw error }
  finally { facts.finishedAt = Date.now(); persist(); if (app) await closeM20(app); await info.attach('retained navigation probe', { path: join(directory, 'evidence.json'), contentType: 'application/json' }) }
})
