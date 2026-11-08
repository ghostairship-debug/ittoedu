import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { parseRecipeData } from '../../src/core/course/courseRecipeData'
import { frameCorners, IDENTITY_MATRIX, multiplyMatrices, type AffineMatrix } from '../../src/core/components/geometry'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// One different business/layout sample. Input supplies no authored output,
// tool route, coordinates, HTML expression or measurement requirement.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const filenameOnly = '回收观察看板.glx'
const prompt = '请制作一页16:9中文互动作品《回收观察看板》，采用GLX格式，文件名为“回收观察看板.glx”。\n'
  + '这是虚构样例数据，回收量单位为千克：行动前→行动后，纸张4→6、塑料3→4、金属1→2。总回收量从8千克增加到12千克，增加4千克，总体增长率为50%。\n'
  + '请用独立原生可编辑标题、原生可编辑表格和分组柱状图清楚展示三类回收量前后变化与总量结论；页面明确标注“虚构样例数据”。\n'
  + '同一页设置一道可点击的单选题：“总回收量增长了百分之多少？”，提供50%、25%、40%、75%四个选项。作答前不显示答案解释；答对后说明原来8千克、现在12千克、增加4千克，并解释总体增长率为什么是50%；答错给出清楚反馈。\n'
  + '整体采用蓝绿配色，排版清晰易读，有合适的字号层级、留白、对齐和对比度。'
const expectedRows = [{ name: '纸张', before: 4, after: 6 }, { name: '塑料', before: 3, after: 4 }, { name: '金属', before: 1, after: 2 }]
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const clean = (text: string) => text.replace(/[\s,，]/g, '').replace(/％/g, '%')
const number = (text: string) => Number(clean(text).replace(/千克|kg/gi, ''))
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function resourcesJSON(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, [...bytes]]))])) }
}
function inspect(project: CourseProjectV10) {
  expect(project.rootIds).toHaveLength(1)
  const root = project.rootIds[0]; expect(project.instances[root].container?.kind).toBe('slide')
  const designSize = project.instances[root].container?.designSize
  expect(designSize, 'one 16:9 slide retains the business format').toBeDefined()
  expect(designSize!.width / designSize!.height, '16:9, without requiring a particular resolution').toBeCloseTo(16 / 9, 6)
  const ids = new Set<string>()
  const visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(visit) }
  visit(root)
  const key = (id: string) => {
    const instance = project.instances[id], definition = project.definitions[instance.definitionId], implementation = instance.implementationOverride ?? definition.implementation
    return implementation.kind === 'builtin' ? implementation.key : definition.professionalBuiltinKey
  }
  const texts = [...ids].filter(id => key(id) === 'guoling.text').map(id => ({ id, text: plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content) }))
  expect(texts.some(text => text.text.includes('回收观察看板')), 'independent native title').toBe(true)
  const charts = [...ids].filter(id => key(id) === 'guoling.chart').map(id => ({ id, data: chartDataSchema.parse(project.instances[id].data) }))
  expect(charts, 'native grouped bar chart').toHaveLength(1)
  const chart = charts[0]; expect(chart.data.chartType).toBe('bar'); expect(chart.data.series).toHaveLength(2)
  for (const phase of ['before', 'after'] as const) {
    const phaseName = phase === 'before' ? /前/ : /后/
    const series = chart.data.series.filter(series => phaseName.test(series.name)); expect(series).toHaveLength(1)
    for (const row of expectedRows) {
      const category = chart.data.categories.find(category => category.label.trim() === row.name); expect(category).toBeDefined()
      expect(series[0].points.find(point => point.categoryId === category!.id)?.value).toBe(row[phase])
    }
  }
  const tables = [...ids].filter(id => key(id) === 'guoling.table').map(id => {
    const data = parseTableData(project.instances[id].data)
    const rows = data.rows.map(row => data.columns.map(column => { const cell = row.cells.find(cell => cell.columnId === column.id); return cell ? plainDocumentText(tableCellContent(cell)).trim() : '' }))
    if (data.headerEnabled !== false && data.columns.some(column => column.header)) rows.unshift(data.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
    return { id, rows }
  })
  expect(tables, 'native data table').toHaveLength(1)
  const header = tables[0].rows.find(row => row.some(cell => /前/.test(cell)) && row.some(cell => /后/.test(cell))); expect(header).toBeDefined()
  const beforeColumn = header!.findIndex(cell => /前/.test(cell)), afterColumn = header!.findIndex(cell => /后/.test(cell))
  let beforeTotal = 0, afterTotal = 0
  for (const expected of expectedRows) {
    const row = tables[0].rows.find(row => row.some(cell => cell === expected.name))
    expect(row, expected.name).toBeDefined(); expect(number(row![beforeColumn])).toBe(expected.before); expect(number(row![afterColumn])).toBe(expected.after)
    beforeTotal += number(row![beforeColumn]); afterTotal += number(row![afterColumn])
  }
  expect(beforeTotal).toBe(8); expect(afterTotal).toBe(12)
  // The brief permits the total conclusion in a KPI, rather than requiring an
  // extra table row. If a total row is authored, its values must still be right.
  const totalRow = tables[0].rows.find(row => row.some(cell => /^(总计|合计|总体|总量)$/.test(cell)))
  if (totalRow) { expect(number(totalRow[beforeColumn])).toBe(8); expect(number(totalRow[afterColumn])).toBe(12) }
  const quizzes = [...ids].filter(id => (project.instances[id].data as any)?.mode === 'choice')
  expect(quizzes, 'one choice interaction').toHaveLength(1)
  const quiz = parseRecipeData(project.instances[quizzes[0]].data, 'choice') as any
  expect(quiz.contractVersion).toBe(3); expect(quiz.selectionMode).toBe('single'); expect(quiz.graded).toBe(true)
  expect(quiz.options.map((option: any) => clean(option.text)).sort()).toEqual(['25%', '40%', '50%', '75%'])
  expect(quiz.correctOptionIds).toHaveLength(1)
  expect(clean(quiz.options.find((option: any) => option.id === quiz.correctOptionIds[0]).text)).toBe('50%')
  for (const value of ['8', '12', '4', '50%']) expect(clean(quiz.success)).toContain(value)
  expect(quiz.failure.trim()).not.toBe('')
  const allData = JSON.stringify([...ids].map(id => project.instances[id].data))
  expect(allData, 'visible sample provenance in author content').toMatch(/虚构.*样例|样例.*虚构/)
  return { root, texts, chart, table: tables[0], quizId: quizzes[0], quiz }
}
function objectBounds(project: CourseProjectV10, root: string, id: string) {
  const visit = (currentId: string, parent: AffineMatrix): { left: number; top: number; right: number; bottom: number } | undefined => {
    const instance = project.instances[currentId], frame = instance.frame
    if (currentId === id && frame) {
      const points = frameCorners(frame, parent)
      return { left: Math.min(...points.map(point => point.x)), top: Math.min(...points.map(point => point.y)),
        right: Math.max(...points.map(point => point.x)), bottom: Math.max(...points.map(point => point.y)) }
    }
    const matrix = frame ? multiplyMatrices(parent, frame.transform) : parent
    for (const child of instance.childIds ?? []) { const found = visit(child, matrix); if (found) return found }
    return undefined
  }
  const bounds = visit(root, IDENTITY_MATRIX)
  expect(bounds, 'formal frame remains in the current page: ' + id).toBeDefined()
  return bounds!
}
async function author(page: Page, id: string) {
  return page.evaluate(async documentId => {
    const state = await window.desktopAPI.documents!.read(documentId)
    if (state.model.kind !== 'course-v10') throw new Error('Expected formal GLX author state')
    return { documentId, epoch: state.epoch, revision: state.revision, dirty: state.dirty, project: state.model.project, resources: state.model.resources }
  }, id)
}
async function identity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, userData: app.getPath('userData') }
  })
}
async function choice(page: Page, text: string, id: string): Promise<{ frame: Frame; locator: Locator } | null> {
  const name = new RegExp('^(?:[A-Z][.、．]\\s*)?' + escaped(text) + '$')
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || await owner.evaluate(node => node instanceof Element && !!node.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    for (const locators of [frame.getByRole('button', { name }), frame.locator('[data-option-id="' + id + '"]')]) for (let index = 0; index < await locators.count(); index++) {
      const locator = locators.nth(index)
      if (await locator.isVisible() && !await locator.evaluate(node => !!node.closest('.scene-thumbnail'))) return { frame, locator }
    }
  }
  return null
}
async function viewportPoint(frame: Frame, point: { x: number; y: number }) {
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement(), geometry = await owner.evaluate(element => {
      const node = element as HTMLElement, rect = node.getBoundingClientRect()
      return { x: rect.left, y: rect.top, sx: rect.width / node.offsetWidth, sy: rect.height / node.offsetHeight, bx: node.clientLeft, by: node.clientTop }
    })
    point = { x: geometry.x + (point.x + geometry.bx) * geometry.sx, y: geometry.y + (point.y + geometry.by) * geometry.sy }
    expect(await owner.evaluate((element, point) => element.ownerDocument?.elementFromPoint(point.x, point.y) === element, point)).toBe(true)
  }
  return point
}
async function pointer(page: Page, found: { frame: Frame; locator: Locator }) {
  await found.locator.scrollIntoViewIfNeeded()
  const local = await found.locator.evaluate(element => {
    const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y)
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(local.hit, 'actual visible answer pointer').toBe(true)
  const point = await viewportPoint(found.frame, local)
  await page.mouse.click(point.x, point.y)
  return point
}

test('Layout adoption 20261108: recycling dashboard', async ({}, info) => {
  const retained = process.env.GUOLING_LAYOUT_ADOPTION_RETAINED?.trim()
  const repairFrom = process.env.GUOLING_LAYOUT_ADOPTION_REPAIR_FROM?.trim()
  const sourceHtml = process.env.GUOLING_LAYOUT_ADOPTION_SOURCE_HTML?.trim()
  const businessReflow = process.env.GUOLING_LAYOUT_ADOPTION_BUSINESS_REFLOW === '1'
  const chartFirst = process.env.GUOLING_LAYOUT_ADOPTION_CHART_FIRST === '1'
  const timedHandoff = process.env.GUOLING_LAYOUT_ADOPTION_TIMED_HANDOFF === '1'
  if (timedHandoff && !businessReflow) throw new Error('Timed handoff uses an existing named business fixture')
  if (businessReflow && !repairFrom) throw new Error('Business reflow needs its retained named author fixture')
  if (retained && repairFrom) throw new Error('Select either zero-model posterior or an actual model repair')
  if (sourceHtml && (retained || repairFrom)) throw new Error('Source adoption is a separate actual model task')
  const repairPrompt = process.env.GUOLING_LAYOUT_ADOPTION_REPAIR_PROMPT?.trim()
  const modelPrompt = repairFrom ? (repairPrompt || '请修复工作空间中已有的“回收观察看板.glx”，不要另建作品。当前主标题仍是Web内容，未满足独立原生可编辑文字的要求；请改为独立原生可编辑标题，避免重复叠印。概览卡片底部说明、测验选项和完整作答反馈有裁切，请调整本页版式，使三类数据、总量、四个选项与作答后的完整解释都清楚可读、可操作，不互相遮挡。保留所有原始数据、虚构标注、题目、正确答案和完整解释内容，表格、图表和测验继续可独立编辑。')
    + '\n原始任务格式仍是一页16:9；请保留这个比例，不能通过改成长画布掩盖遮挡。可选择适合的16:9分辨率，所有内容与完整反馈仍须清楚易读。' : sourceHtml
      ? '工作空间“参考设计.html”是已经完成的真实模型设计，请保留该设计，导入为“回收观察看板.glx”的可用首版，不另行重新设计。保持一页16:9，标题、数据表、分组柱状图和测验均为独立可编辑对象，反馈与全部原始内容保留。答对50%后应完整解释8千克到12千克、增加4千克及总体增长率；四个选项可操作。请采用、保存，确认可用后直接交棒。' : prompt
  test.skip(process.platform !== 'win32' || (!retained && process.env.GUOLING_LAYOUT_ADOPTION_REAL !== '1'), 'Explicit real creation or zero-model retained posterior only')
  test.setTimeout(1500000)
  const expectedBuild = process.env.GUOLING_LAYOUT_ADOPTION_EXPECTED_BUILD_ID?.trim(), label = process.env.GUOLING_LAYOUT_ADOPTION_LABEL?.trim()
  if (!expectedBuild || !label || !/^[a-z0-9-]+$/.test(label)) throw new Error('Set EXPECTED_BUILD_ID and a short lowercase LABEL')
  const base = resolve('output/layout-adoption-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, label + '-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace); const filename = join(workspace, filenameOnly)
  if (retained) copyFileSync(resolve(retained), filename)
  if (repairFrom) copyFileSync(resolve(repairFrom), filename)
  if (sourceHtml) copyFileSync(resolve(sourceHtml), join(workspace, '参考设计.html'))
  const posterior = !!retained || process.env.GUOLING_LAYOUT_ADOPTION_COLD === '1'
  const facts: Record<string, any> = { status: 'running', phase: 'launch', directory, workspace, profile, filename, label, prompt: modelPrompt,
    expectedBuildId: expectedBuild, startedAt: Date.now(), runs: [], events: [], screenshots: [], errors: [],
    freshProfile: true, freshConversation: true, independentVisual: 'pending root screenshot review',
    modelPromptRequestsSaveReopenOrExport: false, posteriorSaveCold: posterior,
    ...(retained ? { retained: resolve(retained), modelCallsThisRun: 0 } : {}) }
  if (repairFrom) facts.repairFrom = resolve(repairFrom)
  if (repairFrom && repairPrompt) facts.explicitRepairGuidance = true
  if (businessReflow) facts.taskKind = 'requested-business-layout-change'
  if (sourceHtml) facts.sourceAdoption = { path: resolve(sourceHtml), copiedTo: join(workspace, '参考设计.html'), independentlyCreatedThisRun: false }
  const evidence = join(directory, 'evidence.json'), persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, documentId = '', runId = '', capturing = true
  let reflowBefore: ReturnType<typeof inspect> | undefined
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (name: string) => { const path = join(directory, name + '.png'); await editor().screenshot({ path }); facts.screenshots.push({ name, path, at: Date.now() }); persist() }
  const launch = async (model: boolean) => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (model) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    const launchStartedAt = Date.now()
    try { ({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, ...(timedHandoff ? { windowTimeoutMs: 90000 } : {}), ...(model ? { oauthEffort: 'high', oauthNativeConcurrency: 'owner' } : {}) })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    const runtime = await identity(app!); expect(runtime.buildInfo.buildId, 'frozen expected build before model call').toBe(expectedBuild)
    ;(facts.launches ??= []).push({ model, startedAt: launchStartedAt, readyAt: Date.now(), pid: runtime.pid }); persist(); return runtime
  }
  const open = async () => {
    await m20Row(page!, filenameOnly).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  const capture = async () => {
    if (!capturing || !page || page.isClosed()) return
    facts.events = await page.evaluate(() => (window as any).__layoutAdoptionEvents ?? [])
    const ids = [...new Set<string>([runId, ...facts.events.map((event: any) => event.runId)].filter(Boolean))]
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), ids)
    facts.runs = records.filter(Boolean).map(record => {
      const { selection, ...input } = record!.input
      return { ...record, input: { ...input, selection: { model: selection.model, parameters: selection.parameters,
        connection: { provider: selection.connection.provider, protocol: selection.connection.protocol, id: selection.connection.id, auth: { kind: selection.connection.auth.kind } } } } }
    })
    facts.requests = facts.runs.flatMap((run: any) => run.requests.map((request: any) => ({ runId: run.runId, ...request })))
    facts.tools = facts.runs.flatMap((run: any) => run.tools.map((tool: any) => ({ runId: run.runId, ...tool })))
    json(join(directory, 'raw-runs.json'), facts.runs); json(join(directory, 'raw-events.json'), facts.events); persist()
  }
  const layoutBoxes = (project: CourseProjectV10, native: ReturnType<typeof inspect>) => {
    const table = objectBounds(project, native.root, native.table.id), chart = objectBounds(project, native.root, native.chart.id),
      quiz = objectBounds(project, native.root, native.quizId), size = project.instances[native.root].container!.designSize!
    for (const box of [table, chart, quiz]) {
      expect(box.left).toBeGreaterThanOrEqual(-0.5); expect(box.top).toBeGreaterThanOrEqual(-0.5)
      expect(box.right).toBeLessThanOrEqual(size.width + 0.5); expect(box.bottom).toBeLessThanOrEqual(size.height + 0.5)
    }
    expect(chartFirst ? chart.right : table.right, 'requested data object order without overlap').toBeLessThanOrEqual((chartFirst ? table.left : chart.left) + 0.5)
    expect(Math.min(table.bottom, chart.bottom) - Math.max(table.top, chart.top), 'data region shares a middle row').toBeGreaterThan(0)
    expect(quiz.top, 'quiz below both data objects').toBeGreaterThanOrEqual(Math.max(table.bottom, chart.bottom) - 0.5)
    return { table, chart, quiz, size }
  }
  const observeCandidate = async () => {
    if (!timedHandoff || !documentId) return
    const state = await author(page!, documentId)
    const observations = facts.candidateObservations ??= []
    if (observations.at(-1)?.revision === state.revision) return
    const observation: Record<string, any> = { revision: state.revision, authorObservedAt: Date.now(), dirty: state.dirty }
    observations.push(observation)
    try {
      const native = inspect(state.project)
      observation.layout = layoutBoxes(state.project, native)
      await editor().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      observation.renderOpportunityAt = Date.now()
      const name = 'candidate-r' + state.revision
      await shot(name)
      const current = await author(page!, documentId)
      observation.sameRevisionAfterScreenshot = current.revision === state.revision
      observation.path = join(directory, name + '.glx')
      writeFileSync(observation.path, createCourseProjectV10Archive({ project: state.project, resources: state.resources }))
      observation.geometryAndBusinessPassed = true
      observation.visualQualification = 'pending independent review'
    } catch (error) { observation.geometryAndBusinessPassed = false; observation.reason = error instanceof Error ? error.message : String(error) }
    observation.finishedAt = Date.now(); persist()
  }
  const interact = async (label: string, native: ReturnType<typeof inspect>) => {
    const chrome = editor().getByTestId('course-try-run-chrome'); await chrome.getByRole('button', { name: '试运行', exact: true }).click()
    const options = native.quiz.options as Array<{ id: string; text: string }>, correct = options.find(option => clean(option.text) === '50%')!, wrong = options.find(option => clean(option.text) === '25%')!
    await expect.poll(async () => !!await choice(page!, correct.text, correct.id), { timeout: 20000 }).toBe(true)
    for (const option of options) expect(await choice(page!, option.text, option.id), option.text).toBeTruthy()
    const found = (await choice(page!, correct.text, correct.id))!, statuses = found.frame.getByRole('status').filter({ visible: true })
    const before = await statuses.allTextContents(); expect(before.join('\n')).not.toContain(native.quiz.success)
    await pointer(page!, found); const correctStatus = statuses.filter({ hasText: native.quiz.success }); await expect(correctStatus).toHaveText(native.quiz.success)
    const correctText = await correctStatus.innerText(); await shot(label + '-correct')
    if (process.env.GUOLING_LAYOUT_ADOPTION_READABILITY === '1') {
      const scrollState = () => correctStatus.evaluate(element => {
        let owner: HTMLElement | null = element as HTMLElement
        while (owner && !(owner.scrollHeight > owner.clientHeight && /auto|scroll/.test(getComputedStyle(owner).overflowY))) owner = owner.parentElement
        if (!owner) return { scrollable: false }
        const range = document.createRange(); range.selectNodeContents(element)
        const lines = Array.from(range.getClientRects()), last = lines.at(-1), clip = owner.getBoundingClientRect()
        const x = (Math.max(0, clip.left) + Math.min(innerWidth, clip.right)) / 2,
          y = (Math.max(0, clip.top) + Math.min(innerHeight, clip.bottom)) / 2, hit = document.elementFromPoint(x, y)
        return { scrollable: true, overflowY: getComputedStyle(owner).overflowY, scrollTop: owner.scrollTop, clientHeight: owner.clientHeight,
          scrollHeight: owner.scrollHeight, lastLineVisible: !!last && last.top >= clip.top - 0.5 && last.bottom <= clip.bottom + 0.5,
          wheelPoint: { x, y }, hit: !!hit && owner.contains(hit), text: (element as HTMLElement).innerText }
      })
      const before = await scrollState()
      const wheelNeeded = before.scrollable && !before.lastLineVisible
      if (wheelNeeded) {
        expect(before.hit, 'actual feedback scroll owner visible').toBe(true)
        const point = await viewportPoint(found.frame, before.wheelPoint!)
        await page!.mouse.move(point.x, point.y); await page!.mouse.wheel(0, 1200)
        await expect.poll(async () => (await scrollState() as any).scrollTop).toBeGreaterThan((before as any).scrollTop)
      }
      const after = await scrollState()
      if (before.scrollable) expect(after.scrollable && after.lastLineVisible, 'full explanation end readable after actual wheel').toBe(true)
      facts[label + 'Readability'] = { actualWheel: wheelNeeded, before, after, unscrolledVisualReview: !before.scrollable }
      if (wheelNeeded) await shot(label + '-scrolled-correct')
      persist()
    }
    await pointer(page!, (await choice(page!, wrong.text, wrong.id))!); const wrongStatus = statuses.filter({ hasText: native.quiz.failure }); await expect(wrongStatus).toHaveText(native.quiz.failure)
    facts[label + 'Interaction'] = { actualPointer: true, before, correct: correctText, wrong: await wrongStatus.innerText(), at: Date.now() }
    await chrome.getByRole('button', { name: '编辑', exact: true }).click(); persist()
  }
  try {
    persist(); facts.runtime = await launch(!retained); await chooseM20Workspace(app!, page!, workspace)
    await page!.evaluate(() => {
      ;(window as any).__layoutAdoptionEvents = []
      ;(window as any).__layoutAdoptionOff = window.desktopAPI.execution!.subscribe(event => (window as any).__layoutAdoptionEvents.push({ observedAt: Date.now(), ...event }))
    })
    if (repairFrom) {
      documentId = await open(); facts.repairOpenedInUiBeforePrompt = true
      if (businessReflow) {
        const before = await author(page!, documentId); reflowBefore = inspect(before.project)
        const path = join(directory, 'before-layout-change.glx')
        writeFileSync(path, createCourseProjectV10Archive({ project: before.project, resources: before.resources }))
        facts.beforeLayoutChange = { path, revision: before.revision, dirty: before.dirty,
          names: Object.values(before.project.instances).map(instance => ({ id: instance.id, name: instance.name })),
          tableId: reflowBefore.table.id, chartId: reflowBefore.chart.id, quizId: reflowBefore.quizId }
      }
      persist()
    }
    if (!retained) {
      facts.modelConfiguration = await configureActualOfficeModel(page!, 'high')
      const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
      await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
      await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(modelPrompt)
      facts.phase = repairFrom ? 'real-necessary-repair' : 'real-creation'; facts.submissionAttemptedAt = Date.now(); persist(); await assistant.getByRole('button', { name: '发送', exact: true }).click()
      await expect.poll(async () => runId = await page!.evaluate(() => (window as any).__layoutAdoptionEvents.find((event: any) => event.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
      facts.runId = runId; persist()
      await expect.poll(async () => {
        await capture(); const run = facts.runs.find((run: any) => run.runId === runId)
        await observeCandidate()
        facts.progress = { at: Date.now(), status: run?.status, requests: run?.requests.length, tools: run?.tools.length, lastTool: run?.tools.at(-1)?.call.name }; persist()
        return run && terminal.has(run.status) ? run.status : null
      }, { timeout: 1200000, intervals: [1000, 2000] }).not.toBeNull()
      await capture(); const run = facts.runs.find((run: any) => run.runId === runId)
      facts.modelResult = { status: run.status, createdAt: run.createdAt, terminalAt: run.updatedAt, terminalObservedAt: Date.now(), modelWallMs: run.updatedAt - run.createdAt,
        requests: facts.requests.length, tools: facts.tools.length, failedRequests: facts.requests.filter((request: any) => request.state === 'failed').length,
        toolErrors: facts.tools.filter((tool: any) => tool.result?.kind === 'error').length,
        inputBytesKnown: facts.requests.reduce((sum: number, request: any) => sum + (request.payload?.serializedBytes ?? 0), 0) }; persist()
      for (const actual of facts.runs) {
        expect(actual.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
        expect(actual.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
      }
      expect(run.status, 'retain first failure, no automatic paid replay').toBe('completed')
    }
    expect(existsSync(filename), 'actual model/retained GLX file').toBe(true); facts.phase = 'hot-posterior'; documentId = await open()
    let state = await author(page!, documentId)
    const artifact = join(directory, 'after-model.glx')
    writeFileSync(artifact, createCourseProjectV10Archive({ project: state.project, resources: state.resources }))
    facts.candidate = { path: artifact, revision: state.revision, dirty: state.dirty, observedAt: Date.now(), independentVisual: 'pending', T1: null }
    facts.native = inspect(state.project)
    if (businessReflow) {
      const after = facts.native as ReturnType<typeof inspect>
      expect(after.table.id).toBe(reflowBefore!.table.id); expect(after.chart.id).toBe(reflowBefore!.chart.id); expect(after.quizId).toBe(reflowBefore!.quizId)
      for (const title of reflowBefore!.texts.filter(text => text.text.includes('回收观察看板'))) expect(after.texts).toContainEqual(title)
      expect(after.quiz.options).toEqual(reflowBefore!.quiz.options); expect(after.quiz.correctOptionIds).toEqual(reflowBefore!.quiz.correctOptionIds)
      expect(after.quiz.prompt).toBe(reflowBefore!.quiz.prompt)
      expect(after.quiz.success).toBe(reflowBefore!.quiz.success); expect(after.quiz.failure).toBe(reflowBefore!.quiz.failure)
      facts.layoutChange = { ...layoutBoxes(state.project, after), nativeIdentitiesPreserved: true, businessFeedbackPreserved: true }
    }
    await shot('hot-page'); await interact('hot', facts.native)
    expect((await author(page!, documentId)).project, 'runtime observation does not edit author state').toEqual(state.project)
    facts.hotMechanicalAcceptedAt = Date.now(); persist()
    if (timedHandoff) {
      facts.phase = 'real-ui-handoff'; facts.human = { startedAt: Date.now() }; persist()
      const before = state, native = facts.native as ReturnType<typeof inspect>, title = native.texts.find(text => text.text.includes('回收观察看板'))!
      const humanTitle = '回收观察看板 · 人工校订', appended = '按总量计算，不能把各类百分比直接相加。'
      const diskBefore = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
      if (await editor().getAttribute('data-editor-mode') !== 'deep') await editor().getByRole('button', { name: '在编辑器中打开', exact: true }).click()
      await expect(editor()).toHaveAttribute('data-editor-mode', 'deep')
      await editor().getByTestId('scene-item-' + native.root).click()
      const node = editor().locator('.canvas-stage--authoring [data-component-instance="' + title.id + '"] [data-text-component-content]').filter({ visible: true }).first()
      const box = await node.boundingBox(); expect(box).toBeTruthy()
      await page!.mouse.dblclick(box!.x + Math.min(60, box!.width / 2), box!.y + box!.height / 2)
      const input = page!.locator('[data-component-professional-editor] [contenteditable="true"]').filter({ visible: true }).first()
      await expect(input).toBeVisible(); await input.click(); await page!.keyboard.press('Control+a'); await page!.keyboard.insertText(humanTitle); await page!.keyboard.press('Control+Enter')
      await expect.poll(async () => plainDocumentText(textComponentDataSchema.parse((await author(page!, documentId)).project.instances[title.id].data).content)).toBe(humanTitle)
      await expect(input).toBeHidden()
      const edited = await author(page!, documentId), oldFrame = edited.project.instances[title.id].frame!
      facts.human.textCommittedAt = Date.now()
      await page!.keyboard.press('Escape'); const moveBox = await node.boundingBox(); expect(moveBox).toBeTruthy()
      await page!.keyboard.down('Control')
      try { await page!.mouse.click(moveBox!.x + Math.min(60, moveBox!.width / 2), moveBox!.y + moveBox!.height / 2) } finally { await page!.keyboard.up('Control') }
      await page!.keyboard.press('Shift+ArrowRight')
      await expect.poll(async () => (await author(page!, documentId)).project.instances[title.id].frame?.transform[4]).toBe(oldFrame.transform[4] + 10)
      const human = await author(page!, documentId)
      expect(human.dirty).toBe(true)
      expect(openCourseProjectV10Archive(new Uint8Array(readFileSync(filename))).project).toEqual(diskBefore.project)
      expect(human.project.instances[title.id].frame).toEqual({ ...oldFrame, transform: oldFrame.transform.map((value, index) => index === 4 ? value + 10 : value) })
      facts.human.completedAt = Date.now(); facts.human.titleId = title.id; facts.human.unsaved = true
      facts.human.path = join(directory, 'human-unsaved.glx')
      writeFileSync(facts.human.path, createCourseProjectV10Archive({ project: human.project, resources: human.resources }))
      await shot('human-unsaved-title')
      await page!.getByRole('button', { name: '返回工作台', exact: true }).click()
      const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
      const localPrompt = '我已在画布把标题改为“' + humanTitle + '”并向右移动，这些人工修改尚未保存。请保留当前标题、位置和其他全部内容、数据、对象与版式。只在这页小测答对反馈原解释末尾追加一句“' + appended + '”，原解释保留。完成这处修改即可交棒。'
      const oldRunIds = facts.runs.map((run: any) => run.runId)
      await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(localPrompt)
      facts.phase = 'real-precise-local-edit'; facts.local = { prompt: localPrompt, submittedAt: Date.now() }; persist()
      await assistant.getByRole('button', { name: '发送', exact: true }).click()
      let localRunId = ''
      await expect.poll(async () => localRunId = await page!.evaluate(old => (window as any).__layoutAdoptionEvents.find((event: any) => event.runId && !old.includes(event.runId))?.runId ?? '', oldRunIds), { timeout: 45000 }).not.toBe('')
      facts.local.runId = localRunId; persist()
      await expect.poll(async () => { await capture(); const run = facts.runs.find((run: any) => run.runId === localRunId); return run && terminal.has(run.status) ? run.status : null }, { timeout: 300000, intervals: [1000, 2000] }).not.toBeNull()
      await capture()
      const local = facts.runs.find((run: any) => run.runId === localRunId)
      expect(local.status).toBe('completed')
      expect(local.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } } })
      state = await author(page!, documentId)
      const expected = structuredClone(human.project)
      expect((state.project.instances[native.quizId].data as any).success).toMatch(new RegExp(escaped(native.quiz.success) + '\\s*' + escaped(appended) + '$'))
      ;(expected.instances[native.quizId].data as any).success = (state.project.instances[native.quizId].data as any).success
      expect(state.project.revision, 'one successful local apply advances the formal author revision').toBe(human.project.revision + 1)
      expected.revision = state.project.revision
      expect(state.project, 'only feedback append, preserving unsaved human title and geometry').toEqual(expected)
      expect(resourcesJSON(state.resources)).toEqual(resourcesJSON(human.resources))
      facts.local = { ...facts.local, completedAt: Date.now(), modelWallMs: local.updatedAt - local.createdAt, requests: local.requests.length, tools: local.tools.length,
        failedTools: local.tools.filter((tool: any) => tool.result?.kind === 'error').length, allNonTargetPreserved: true }
      facts.native = inspect(state.project)
      writeFileSync(join(directory, 'after-local-edit.glx'), createCourseProjectV10Archive({ project: state.project, resources: state.resources }))
      documentId = await open(); await interact('local', facts.native); persist()
      expect(before.project.instances[title.id].data).not.toEqual(state.project.instances[title.id].data)
    }
    if (posterior) {
      facts.phase = 'separate-ui-save'; facts.save = { clickedAt: Date.now(), beforeDirty: state.dirty, explicitlyPosterior: true }; persist()
      await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect.poll(async () => (await author(page!, documentId)).dirty).toBe(false)
      const saved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
      expect(saved.project).toEqual(state.project); expect(resourcesJSON(saved.resources)).toEqual(resourcesJSON(state.resources))
      facts.save.completedAt = Date.now(); await capture(); capturing = false; await closeM20(app!); app = undefined
      facts.phase = 'cold-posterior'; facts.coldRuntime = await launch(false); expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid)
      await chooseM20Workspace(app!, page!, workspace); const coldId = await open(), cold = await author(page!, coldId)
      expect(cold.project).toEqual(saved.project); expect(resourcesJSON(cold.resources)).toEqual(resourcesJSON(saved.resources)); expect(cold.dirty).toBe(false)
      await shot('cold-page'); await interact('cold', inspect(cold.project))
      facts.coldOffline = { newPid: true, privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false, noModelCalls: true }
    }
    if (retained) expect(facts.runs).toHaveLength(0)
    facts.status = posterior ? 'native-choice-hot-save-cold-mechanical-pass' : 'native-choice-hot-mechanical-pass'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error); await capture().catch(() => undefined)
    if (page && !page.isClosed()) {
      await shot('failure').catch(() => undefined)
      if (documentId) { const state = await author(page, documentId).catch(() => undefined); if (state) writeFileSync(join(directory, 'failure-author.glx'), createCourseProjectV10Archive({ project: state.project, resources: state.resources })) }
      const run = facts.runs.find((run: any) => run.runId === runId)
      if (run && !terminal.has(run.status)) { facts.cleanupStop = { runId, at: Date.now(), reason: 'test failure, preserve outcome without replay' }; persist(); await page.evaluate(id => window.desktopAPI.execution!.stop(id), runId).catch(() => undefined); await capture().catch(() => undefined) }
      if (facts.local?.runId) {
        const local = facts.runs.find((run: any) => run.runId === facts.local.runId)
        if (local && !terminal.has(local.status)) {
          facts.local.cleanupStop = { at: Date.now(), reason: 'local acceptance failure; preserve outcome, no paid replay' }; persist()
          await page.evaluate(id => window.desktopAPI.execution!.stop(id), facts.local.runId).catch(() => undefined)
          await capture().catch(() => undefined)
        }
      }
    }
    throw error
  } finally {
    await capture().catch(() => undefined); facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (app) await closeM20(app)
    await info.attach('layout adoption evidence', { path: evidence, contentType: 'application/json' })
  }
})
