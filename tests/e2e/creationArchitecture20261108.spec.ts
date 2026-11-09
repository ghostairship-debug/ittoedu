import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// Opt-in, one scenario at a time. This spec supplies inputs, never authored output.
// A retained run observes an exact archived candidate without another model call.
// Independent visual review owns T1/T3; run.end is only a transport/run fact.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
type Scenario = 'ordinary' | 'final' | 'retained'
type StopAfter = 'creation' | 'human' | 'local'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const outputName = '校园节电观察.glx'
const htmlName = '校园节电观察.html'
const sourceName = '节电.csv'
const rows = [
  { site: '图书馆', before: 100, after: 80, saved: 20, rate: 20 },
  { site: '食堂', before: 200, after: 160, saved: 40, rate: 20 },
  { site: '教学楼', before: 300, after: 270, saved: 30, rate: 10 },
]
const csv = '\uFEFF场所,行动前用电量（千瓦时）,行动后用电量（千瓦时）\r\n'
  + rows.map(row => [row.site, row.before, row.after].join(',')).join('\r\n') + '\r\n'
const business = '请根据工作空间里的“节电.csv”，制作两页中文互动作品《校园节电观察》。这些是虚构样例数据，单位为千瓦时。\n'
  + '第1页讲清行动前后总用电量、节省总量和总体节电率；用原生可编辑表格列出三个场所的行动前、行动后、节省量、节电率及总计，用原生可编辑分组柱状图比较各场所前后用电量。标题也应是独立原生可编辑对象。\n'
  + '第2页给出具体可执行的校园节电建议，并设置一道互动题：“校园总体节电率是多少？”，提供15%、20%、10%、25%四个可点击选项。作答前不显示答案解释；答对后说明前后总量、节省总量、正确比例，并解释应按总量计算，不能简单平均各场所比例；答错也应有清楚的反馈。\n'
  + '请采用蓝绿配色、清晰易读的两页16:9版式，明确标注“虚构样例数据”。作品采用GLX格式，文件名为“校园节电观察.glx”。'
export const ordinaryCreationPrompt = business
export const finalCreationPrompt = business + '\n请直接完成可交付的精修终版：认真处理字号层级、留白、对齐、图表可读性和两页的一致性；所有内容完整可见，互动可用。请保存GLX，确认保存后重新打开仍完整且互动正常，并交付同一版本的自包含离线HTML“校园节电观察.html”。'
const humanTitle = '校园节电观察 · 人工修订'
const localPrompt = '我已在画布中把首页标题改为“' + humanTitle + '”，并向右移动了标题，这些人工修改尚未保存。请保留当前人工标题、位置和其他所有内容、对象、数据、版式与互动行为。只在第2页答对反馈的原解释末尾追加一句“先查漏，再节电。”，原解释保留。'
const clean = (value: string) => value.replace(/[,，\s]/g, '')
const equivalent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
const revive = (_key: string, value: any) => value?.__bytes ? new Uint8Array(Buffer.from(value.__bytes, 'base64')) : value
const readJson = (filename: string) => JSON.parse(readFileSync(filename, 'utf8'), revive)

function nativeFacts(project: CourseProjectV10) {
  const htmlText = (html: string) => {
    const visit = (node: DefaultTreeAdapterTypes.Node): string => {
      if ('tagName' in node && ['script', 'style', 'template'].includes(node.tagName)) return ''
      if ('value' in node && typeof node.value === 'string') return node.value
      return 'childNodes' in node ? node.childNodes.map(visit).join(' ') : ''
    }
    return visit(parse(html))
  }
  const key = (id: string) => {
    const instance = project.instances[id], definition = project.definitions[instance.definitionId]
    const implementation = instance.implementationOverride ?? definition?.implementation
    return implementation?.kind === 'builtin' ? implementation.key : definition?.professionalBuiltinKey
  }
  const descend = (root: string) => {
    const ids = new Set<string>()
    const visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(visit) }
    visit(root); return [...ids]
  }
  const pages = project.rootIds.map(id => {
    const ids = descend(id), texts = ids.filter(id => key(id) === 'guoling.text')
    const text = texts.map(id => plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content)).join('\n')
    const html = ids.filter(id => ['guoling.web', 'guoling.html-program'].includes(key(id) ?? '')).flatMap(id => {
      const data = project.instances[id].data
      return data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string' ? [htmlText(data.html)] : []
    })
    return { id, ids, texts, kind: project.instances[id].container?.kind,
      text, authoredText: [text, ...html].join('\n') }
  })
  const charts = Object.keys(project.instances).filter(id => key(id) === 'guoling.chart').map(id => ({ id, data: chartDataSchema.parse(project.instances[id].data) }))
  const tables = Object.keys(project.instances).filter(id => key(id) === 'guoling.table').map(id => {
    const data = parseTableData(project.instances[id].data)
    const tableRows = data.rows.map(row => data.columns.map(column => {
      const cell = row.cells.find(cell => cell.columnId === column.id)
      return cell ? plainDocumentText(tableCellContent(cell)).trim() : ''
    }))
    if (data.headerEnabled !== false && data.columns.some(column => column.header)) tableRows.unshift(data.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
    return { id, rows: tableRows }
  })
  return { pages, charts, tables }
}
function assertNative(project: CourseProjectV10) {
  const facts = nativeFacts(project)
  expect(facts.pages).toHaveLength(2)
  expect(facts.pages.map(page => page.kind)).toEqual(['slide', 'slide'])
  for (const page of facts.pages) expect(page.texts.length, 'independent native title on ' + page.id).toBeGreaterThan(0)
  // The brief requires native titles/table/chart, not native rendering of every
  // KPI or badge. Static Web content stays valid; visual fit is reviewed apart.
  for (const number of ['600', '510', '90', '15%']) expect(clean(facts.pages[0].authoredText)).toContain(number)
  expect(facts.pages.map(page => page.authoredText).join('\n')).toMatch(/虚构.*样例|样例.*虚构/)
  const chart = facts.charts.find(chart => facts.pages[0].ids.includes(chart.id))
  expect(chart, 'page 1 native chart').toBeDefined(); expect(chart!.data.chartType).toBe('bar')
  for (const phase of ['前', '后'] as const) {
    const series = chart!.data.series.filter(series => series.name.includes(phase) && !series.name.includes(phase === '前' ? '后' : '前'))
    expect(series, 'unambiguous before/after series').toHaveLength(1)
    for (const row of rows) {
      const category = chart!.data.categories.find(category => category.label.trim() === row.site)
      expect(category).toBeDefined()
      expect(series[0].points.find(point => point.categoryId === category!.id)?.value).toBe(phase === '前' ? row.before : row.after)
    }
  }
  const table = facts.tables.find(table => facts.pages[0].ids.includes(table.id)); expect(table, 'page 1 native table').toBeDefined()
  const header = table!.rows.find(row => row.some(cell => /行动前|改造前|节电前/.test(cell)) && row.some(cell => /行动后|改造后|节电后/.test(cell)))
  expect(header, 'labeled data columns').toBeDefined()
  const columns = { before: header!.findIndex(cell => /行动前|改造前|节电前/.test(cell)), after: header!.findIndex(cell => /行动后|改造后|节电后/.test(cell)),
    saved: header!.findIndex(cell => /节省|节电量/.test(cell)), rate: header!.findIndex(cell => /率|比例/.test(cell)) }
  for (const column of Object.values(columns)) expect(column).toBeGreaterThanOrEqual(0)
  for (const expected of [...rows, { site: '总计', before: 600, after: 510, saved: 90, rate: 15 }]) {
    const row = table!.rows.find(row => row.some(cell => expected.site === '总计' ? /^(总计|合计|总体|整体)$/.test(cell) : cell === expected.site))
    expect(row, expected.site).toBeDefined()
    for (const field of ['before', 'after', 'saved'] as const) expect(Number(clean(row![columns[field]]).replace(/千瓦时|kWh/gi, ''))).toBe(expected[field])
    expect(clean(row![columns.rate])).toMatch(new RegExp('^' + expected.rate + '(?:\\.0+)?[%％]$'))
  }
  return facts
}
async function author(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected formal GLX document')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, sequence: snapshot.sequence,
      project: snapshot.model.project, resources: snapshot.model.resources, dirty: snapshot.dirty, saving: snapshot.saving, undoDepth: snapshot.undoDepth }
  }, documentId)
}
type Author = Awaited<ReturnType<typeof author>>
function resourceJSON(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [...bytes]]))])) }
}
function changedEntries(before: Record<string, unknown>, after: Record<string, unknown>) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => !equivalent(before[id], after[id]))
}
function protectedFirstPage(state: Author) {
  const instances = new Set<string>(), definitions = new Set<string>(), owners = new Set<string>()
  const source = (implementation: CourseProjectV10['definitions'][string]['implementation'] | undefined) => {
    if (implementation?.kind !== 'source') return
    if (implementation.workspace) owners.add(implementation.workspace.ownerId)
    for (const id of [...(implementation.dependencies ?? []), ...Object.values(implementation.moduleBindings ?? {})]) definition(id)
  }
  const definition = (id: string) => { if (definitions.has(id)) return; definitions.add(id); source(state.project.definitions[id]?.implementation) }
  const visit = (id: string) => {
    if (instances.has(id)) return; instances.add(id)
    const instance = state.project.instances[id]; definition(instance.definitionId); source(instance.implementationOverride)
    instance.childIds?.forEach(visit); instance.attachments?.forEach(item => visit(item.instanceId))
  }
  ;[state.project.rootIds[0], ...state.project.global.underlay, ...state.project.global.overlay].forEach(visit)
  const resources = resourceJSON(state.resources)
  return { instances: Object.fromEntries([...instances].map(id => [id, state.project.instances[id]])),
    definitions: Object.fromEntries([...definitions].map(id => [id, state.project.definitions[id]])),
    resources: Object.fromEntries([...owners].map(id => [id, resources.components[id]])) }
}
function diff(before: Author, after: Author) {
  return { instances: changedEntries(before.project.instances, after.project.instances), definitions: changedEntries(before.project.definitions, after.project.definitions),
    projectFields: changedEntries(before.project as unknown as Record<string, unknown>, after.project as unknown as Record<string, unknown>).filter(key => !['revision', 'instances', 'definitions'].includes(key)),
    resourceOwners: changedEntries(resourceJSON(before.resources).components, resourceJSON(after.resources).components),
    assets: changedEntries(resourceJSON(before.resources).assets, resourceJSON(after.resources).assets) }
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
    // Letter prefixes are authored presentation, not a different business answer.
    const buttons = frame.getByRole('button', /^\d+%$/.test(name)
      ? { name: new RegExp('^(?:[A-DＡ-Ｄ][.．、:：]\\s*)?' + name + '$') } : { name, exact: true })
    for (let i = 0; i < await buttons.count(); i++) if (await buttons.nth(i).isVisible() && !await buttons.nth(i).evaluate(element => !!element.closest('.scene-thumbnail'))) return { frame, locator: buttons.nth(i) }
  }
  return null
}
async function pointerClick(page: Page, found: { frame: Frame; locator: Locator }) {
  await found.locator.scrollIntoViewIfNeeded()
  let point = await found.locator.evaluate(element => {
    const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    let hit = document.elementFromPoint(x, y)
    // Exported Source uses shadow DOM. Document hit testing returns the host;
    // follow the actual composed hit before testing the authored control.
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === hit) break
      hit = inner
    }
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(point.hit, 'visible answer receives actual pointer').toBe(true)
  for (let current = found.frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement(), geometry = await owner.evaluate(element => {
      const node = element as HTMLElement, rect = node.getBoundingClientRect()
      return { x: rect.left, y: rect.top, sx: rect.width / node.offsetWidth, sy: rect.height / node.offsetHeight, bx: node.clientLeft, by: node.clientTop }
    })
    point = { x: geometry.x + (point.x + geometry.bx) * geometry.sx, y: geometry.y + (point.y + geometry.by) * geometry.sy, hit: true }
    expect(await owner.evaluate((element, point) => element.ownerDocument?.elementFromPoint(point.x, point.y) === element, point)).toBe(true)
  }
  await page.mouse.click(point.x, point.y)
}
async function feedbackText(frame: Frame) {
  const status = frame.getByRole('status').filter({ visible: true })
  const texts = await status.allTextContents()
  // Component feedback has its own status region. Exported Source can contain
  // a shadow-document body, so querying all body elements crosses that boundary.
  return texts.join('\n').trim()
}
async function interaction(page: Page, appended = false) {
  await expect.poll(async () => !!await visibleButton(page, '15%'), { timeout: 20000 }).toBe(true)
  for (const choice of ['15%', '20%', '10%', '25%']) expect(await visibleButton(page, choice), choice).toBeTruthy()
  const correct = (await visibleButton(page, '15%'))!, retainedFeedback = await feedbackText(correct.frame)
  // A feedback-only author update keeps an existing answer. Reset through the
  // actual control before checking the separate unanswered-state behavior.
  if (appended && /答对了|回答正确|90\s*[÷/]\s*600/.test(retainedFeedback)) {
    const reset = await visibleButton(page, '重置')
    expect(reset, 'authored answer reset').toBeTruthy(); await pointerClick(page, reset!)
  }
  const before = await feedbackText(correct.frame)
  expect(before, 'no answer explanation before answering').not.toMatch(/答对了|回答正确|90\s*[÷/]\s*600/)
  await pointerClick(page, correct)
  await expect.poll(async () => clean(await feedbackText(correct.frame))).toContain('600')
  const feedback = await feedbackText(correct.frame)
  for (const number of ['600', '510', '90', '15%']) expect(clean(feedback)).toContain(number)
  expect(feedback).toMatch(/总(?:量|用电量|节省量)|加权|权重|基数/); expect(feedback).toMatch(/平均/)
  if (appended) expect(feedback).toContain('先查漏，再节电。')
  await pointerClick(page, (await visibleButton(page, '20%'))!)
  await expect.poll(async () => await feedbackText(correct.frame)).not.toBe(feedback)
  const wrongFeedback = await feedbackText(correct.frame)
  await pointerClick(page, (await visibleButton(page, '15%'))!)
  await expect.poll(async () => await feedbackText(correct.frame)).toBe(feedback)
  const feedbackScroll = appended ? await correct.locator.evaluate(button => {
    for (let element = button.parentElement; element; element = element.parentElement) {
      if (element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)) {
        element.scrollTop = element.scrollHeight
        return { scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }
      }
    }
    return null
  }) : null
  return { before, retainedFeedback, feedback, wrongFeedback, feedbackScroll, actualPointer: true, observedAt: Date.now() }
}
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, appPath: app.getAppPath(), userData: app.getPath('userData'), execPath: process.execPath }
  })
}

for (const scenario of ['ordinary', 'final', 'retained'] as const) test('Creation architecture 20261108: ' + scenario, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_CREATION_ARCH_SCENARIO !== scenario
    || (scenario !== 'retained' && process.env.GUOLING_CREATION_ARCH_REAL !== '1'), 'Explicit one-scenario real-model or zero-model retained acceptance')
  test.setTimeout(2400000)
  const base = resolve('output/creation-architecture-20261108'); mkdirSync(base, { recursive: true })
  const resumePath = process.env.GUOLING_CREATION_ARCH_RESUME?.trim()
  const prior = resumePath ? readJson(resolve(resumePath)) : undefined
  if (prior && scenario !== 'retained' && prior.scenario !== scenario) throw new Error('A resume must stay in its original scenario')
  const stopAfter = (process.env.GUOLING_CREATION_ARCH_STOP_AFTER?.trim() || 'local') as StopAfter
  if (!['creation', 'human', 'local'].includes(stopAfter)) throw new Error('STOP_AFTER must be creation, human or local')
  const directory = mkdtempSync(join(base, scenario + (prior ? '-resume-' : '-')))
  const workspace = prior && scenario !== 'retained' ? prior.workspace : join(directory, 'workspace')
  const profile = prior && scenario !== 'retained' ? prior.profile : join(directory, 'profile')
  mkdirSync(workspace, { recursive: true })
  if (!prior || scenario === 'retained') writeFileSync(join(workspace, sourceName), csv, 'utf8')
  const filename = join(workspace, outputName)
  const candidateInput = process.env.GUOLING_CREATION_ARCH_CANDIDATE?.trim()
  if (scenario === 'retained') {
    if (!candidateInput) throw new Error('Retained mode requires an explicit candidate .glx or snapshot .json path')
    const selected = resolve(candidateInput)
    if (selected.endsWith('.json')) {
      const snapshot = readJson(selected), model = snapshot.snapshot?.model ?? snapshot.model
      if (model?.kind === 'course-v10') writeFileSync(filename, createCourseProjectV10Archive(model))
      else if (snapshot.project && snapshot.resources) writeFileSync(filename, createCourseProjectV10Archive(snapshot))
      else throw new Error('Candidate JSON has no exact formal project/resources')
    } else copyFileSync(selected, filename)
  }
  const facts: Record<string, any> = {
    scenario, status: 'running', phase: 'launch', directory, workspace, profile, filename, startedAt: Date.now(),
    prompts: { creation: scenario === 'final' ? finalCreationPrompt : ordinaryCreationPrompt, local: localPrompt },
    phases: prior && scenario !== 'retained' ? structuredClone(prior.phases) : {},
    runs: prior && scenario !== 'retained' ? structuredClone(prior.runs ?? []) : [], screenshots: [], errors: [], candidates: [],
    acceptanceScope: { checks: ['native-content', 'human-edit', 'local-interaction', 'save', 'cold-reopen'],
      authorNavigation: { status: 'not-verified', reason: 'Page changes use editor tabs and offline interaction may use the host fallback; the authored journey is not exercised.' },
      fullDelivery: 'not-established' },
    independentAcceptance: { T1: null, T3: null, visual: 'pending independent screenshot review',
      rule: 'Only an independently accepted exact candidate may supply its own observed appearance time; rejected earlier candidates stay rejected. run.end is never T1 or T3.' },
    ...(prior ? { resumedFrom: { path: resolve(resumePath!), status: prior.status, failure: prior.failure ?? null, originalEvidencePreserved: true } } : {}),
    ...(scenario === 'retained' ? { retainedCandidate: resolve(candidateInput!), modelRequestsInThisRun: 0 } : {}),
  }
  if (prior && scenario !== 'retained') for (const key of ['human', 'creationCandidate', 'localCandidate', 'repairCandidate', 'finalCandidate', 'hotInteraction', 'localInteraction', 'creationMechanicalPassedAt']) if (prior[key]) facts[key] = prior[key]
  const evidence = join(directory, 'evidence.json'), persist = () => json(evidence, facts)
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  let app: ElectronApplication | undefined, page: Page | undefined, offlineWindow: Page | undefined
  let currentRunId = '', observerDirectory = directory, collecting = true
  const shot = async (name: string, target?: Locator | Page) => {
    const path = join(directory, name + '.png'); await (target ?? editor()).screenshot({ path })
    facts.screenshots.push({ name, path, at: Date.now() }); persist(); return path
  }
  const launch = async (model: boolean, offline = false) => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (offline) process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    else delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    try { ({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, ...(model ? { oauthEffort: 'high', oauthNativeConcurrency: 'owner' } : {}) })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    const identity = await runtimeIdentity(app!)
    const expected = process.env.GUOLING_CREATION_ARCH_EXPECTED_BUILD_ID?.trim()
    expect(identity.buildInfo.buildId).not.toBe('source-unbuilt')
    if (expected) expect(identity.buildInfo.buildId).toBe(expected)
    return identity
  }
  const observe = async () => {
    const candidateDirectory = join(directory, 'candidates'); mkdirSync(candidateDirectory)
    observerDirectory = candidateDirectory
    // Read-only subscriber: snapshot getter freezes the exact accepted revision.
    // Keep raw events/candidates immediately, even if polling or UI later fails.
    await app!.evaluate(({ app }, directory) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'), fs = load('node:fs'), path = load('node:path')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost(), state: any = globalThis
      state.__creationArchOff?.(); state.__creationArchCandidates = []; state.__creationArchObservationErrors = []
      const encode = (_key: string, value: unknown) => value instanceof Uint8Array ? { __bytes: Buffer.from(value).toString('base64') } : value
      state.__creationArchOff = host.subscribeEvents((event: any) => {
        try {
          const at = Date.now(), snapshot = event.type === 'changed' ? event.snapshot : undefined
          fs.appendFileSync(path.join(directory, 'document-events.ndjson'), JSON.stringify({ observedAt: at, ...event }, encode) + '\n')
          if (snapshot?.model.kind !== 'course-v10') return
          const candidatePath = path.join(directory, snapshot.documentId + '-r' + snapshot.revision + '-s' + snapshot.sequence + '.json')
          fs.writeFileSync(candidatePath, JSON.stringify({ observedAt: at, operationId: event.operationId, snapshot }, encode))
          state.__creationArchCandidates.push({ path: candidatePath, documentId: snapshot.documentId, epoch: snapshot.epoch,
            revision: snapshot.revision, sequence: snapshot.sequence, observedAt: at, operationId: event.operationId })
        } catch (error) { state.__creationArchObservationErrors.push({ at: Date.now(), message: String(error) }) }
      })
      state.__creationArchSaveOff?.(); state.__creationArchSaves = []
      state.__creationArchSaveOff = host.subscribeSaves((fact: any) => {
        state.__creationArchSaves.push(fact); fs.appendFileSync(path.join(directory, 'save-events.ndjson'), JSON.stringify(fact) + '\n')
      })
    }, candidateDirectory)
    await page!.evaluate(() => {
      const state = window as any
      state.__creationArchExecutionOff?.(); state.__creationArchEvents = []
      state.__creationArchExecutionOff = window.desktopAPI.execution!.subscribe(event => state.__creationArchEvents.push({ observedAt: Date.now(), ...event }))
    })
  }
  const capture = async () => {
    if (!collecting || !app || !page || page.isClosed()) return
    const events = await page.evaluate(() => (window as any).__creationArchEvents ?? [])
    const ids: string[] = [...new Set<string>([...facts.runs.map((run: any) => run.runId), ...Object.values(facts.phases).map((phase: any) => phase.runId), ...events.map((event: any) => event.runId)].filter(Boolean))]
    const runs = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), ids)
    for (const run of runs.filter((run): run is ExecutionRunRecord => !!run)) {
      const { selection, ...input } = run.input
      const safe = { ...run, input: { ...input, selection: { model: selection.model, parameters: selection.parameters,
        connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider, protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } } } }
      facts.runs = [...facts.runs.filter((item: any) => item.runId !== run.runId), safe]
      json(join(directory, 'run-' + run.runId + '.json'), safe)
    }
    facts.events = events; json(join(directory, 'execution-events.json'), events)
    const observed = await app.evaluate(() => ({ candidates: (globalThis as any).__creationArchCandidates ?? [], saves: (globalThis as any).__creationArchSaves ?? [], errors: (globalThis as any).__creationArchObservationErrors ?? [] }))
    facts.candidates = observed.candidates; facts.saveEvents = observed.saves; facts.observerErrors = observed.errors
    facts.modelTotals = { requests: facts.runs.reduce((n: number, run: any) => n + run.requests.length, 0),
      tools: facts.runs.reduce((n: number, run: any) => n + run.tools.length, 0), actualModels: [...new Set(facts.runs.flatMap((run: any) => run.requests.map((request: any) => request.actualModel).filter(Boolean)))] }
    persist()
  }
  const settledRun = async (label: string) => {
    const phase = facts.phases[label]; currentRunId = phase.runId
    await expect.poll(async () => {
      await capture()
      const run = facts.runs.find((run: any) => run.runId === phase.runId)
      phase.progress = { at: Date.now(), status: run?.status, requests: run?.requests.length, tools: run?.tools.length, lastTool: run?.tools.at(-1)?.call.name }; persist()
      return run && terminal.has(run.status) ? run.status : null
    }, { timeout: 1800000, intervals: [1000, 2000] }).not.toBeNull()
    // A root terminal label alone does not prove child writing has settled.
    await expect.poll(async () => {
      await capture()
      const branch = new Set<string>([phase.runId]); let changed = true
      while (changed) { changed = false; for (const run of facts.runs) if (run.delegatedBy && branch.has(run.delegatedBy.runId) && !branch.has(run.runId)) { branch.add(run.runId); changed = true } }
      return facts.runs.filter((run: any) => branch.has(run.runId)).every((run: any) => terminal.has(run.status)
        && run.requests.every((request: any) => request.state !== 'sending') && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state)))
    }, { timeout: 60000, intervals: [500, 1000] }).toBe(true)
    const run = facts.runs.find((run: any) => run.runId === phase.runId)
    const commits = facts.events.filter((event: any) => event.runId === phase.runId && event.type === 'document.commit' && event.data.applicationStatus === 'applied')
    const writeTools = run.tools.filter((tool: any) => /^(file\.(create|write|patch|save)|project\.apply|object\.(insert|update)|batch|surface\.recipe|document\.export)$/.test(tool.call.name))
    Object.assign(phase, { status: run.status, terminalAt: run.updatedAt, terminalObservedAt: Date.now(), activeWritingSettledObservedAt: Date.now(),
      lastCommitAt: commits.at(-1)?.time ?? null, lastWriteReceiptAt: writeTools.at(-1)?.receiptTime ?? null, modelWallMs: run.updatedAt - run.createdAt })
    for (const record of facts.runs) {
      expect(record.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
      expect(record.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    }
    persist(); expect(run.status, 'first failure is retained; no automatic model replay').toBe('completed'); return run
  }
  const runPrompt = async (instruction: string, label: string) => {
    if (facts.phases[label]?.runId) return settledRun(label) // Read/settle the old run; never resubmit it.
    if (facts.phases[label]?.submissionAttemptedAt) throw new Error('Previous submission outcome is unknown. Inspect its conversation before choosing a new action; automatic replay is disabled.')
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    facts.phase = label; facts.phases[label] = { instruction, startedAt: Date.now() }; persist()
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(instruction)
    facts.phases[label].submissionAttemptedAt = Date.now(); persist()
    const known = new Set(facts.runs.map((run: any) => run.runId))
    await assistant.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(async () => currentRunId = await page!.evaluate(known => ((window as any).__creationArchEvents ?? []).find((event: any) => !known.includes(event.runId))?.runId ?? '', [...known] as string[]), { timeout: 45000 }).not.toBe('')
    facts.phases[label].runId = currentRunId; persist(); return settledRun(label)
  }
  const go = async (id: string) => {
    // Locate content for its behavior checks; editor tabs do not verify an authored navigation path.
    const button = editor().getByTestId('bottom-scene-' + id).locator('.bottom-scene-card__main')
    await button.click(); await expect(button).toHaveAttribute('aria-current', 'page')
  }
  const open = async (restoreDirty = false) => {
    if (restoreDirty) {
      const recoveries = await page!.evaluate(() => window.desktopAPI.documents!.recoverySummaries!())
      const recovery = recoveries.find(item => item.binding.kind === 'file' && item.binding.path === filename)
      if (recovery) {
        await page!.locator('.lesson-workspace-toolbar').getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
        const item = page!.getByLabel('未保存文档的恢复稿').locator('li').filter({ has: page!.locator('small').filter({ hasText: filename }) })
        await expect(item).toHaveCount(1); await item.getByRole('button', { name: '恢复并打开', exact: true }).click()
      } else await m20Row(page!, outputName).dblclick()
    } else await m20Row(page!, outputName).dblclick()
    await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  const checkpoint = async (label: string, state: Author) => {
    const path = join(directory, label + '.glx'), at = Date.now()
    writeFileSync(path, createCourseProjectV10Archive({ project: state.project, resources: state.resources }))
    const candidate = facts.candidates.findLast((candidate: any) => candidate.documentId === state.documentId && candidate.epoch === state.epoch && candidate.revision === state.revision)
    const result = { path, revision: state.revision, epoch: state.epoch, documentId: state.documentId, observedAt: candidate?.observedAt ?? at,
      appearanceEvidence: candidate?.path ?? null, capturedAt: at, dirty: state.dirty, independentVisual: 'pending', T1: null, T3: null }
    facts[label] = result; persist(); return result
  }
  const hot = async (id: string, label: string, appended = false) => {
    const state = await author(page!, id); facts[label + 'Native'] = assertNative(state.project)
    for (const [index, pageId] of state.project.rootIds.entries()) { await go(pageId); await shot(label + '-page-' + (index + 1)) }
    const chrome = editor().getByTestId('course-try-run-chrome')
    await chrome.getByRole('button', { name: '试运行', exact: true }).click()
    const result = await interaction(page!, appended); await shot(label + '-answer')
    await chrome.getByRole('button', { name: '编辑', exact: true }).click()
    expect((await author(page!, id)).project, 'observation/runtime never edits author state').toEqual(state.project)
    facts[label + 'Interaction'] = result; persist(); return result
  }
  try {
    persist(); facts.runtime = await launch(scenario !== 'retained', scenario === 'retained'); await observe()
    if (scenario !== 'retained') facts.modelConfiguration = await configureActualOfficeModel(page!, 'high')
    await chooseM20Workspace(app!, page!, workspace)
    if (scenario === 'retained') {
      const id = await open(); await hot(id, 'retained', !!process.env.GUOLING_CREATION_ARCH_EXPECT_APPENDED)
      const candidate = await author(page!, id); await checkpoint('retainedCandidateCopy', candidate); await capture()
      expect(facts.runs).toHaveLength(0)
      facts.status = 'retained-mechanical-pass-visual-review-pending'; facts.phase = 'complete'; persist(); return
    }
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click()
    await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    if (!facts.creationCandidate) {
      await runPrompt(facts.prompts.creation, 'creation')
      expect(existsSync(filename), 'real model output').toBe(true)
      const id = await open(!!prior), state = await author(page!, id)
      await checkpoint('creationCandidate', state); await hot(id, 'hot')
      facts.creationMechanicalPassedAt = Date.now(); facts.phases.creation.handoffReadyObservedAt = Date.now(); persist()
    } else if (!facts.creationMechanicalPassedAt) {
      const id = await open(!!prior); await hot(id, 'hot'); facts.creationMechanicalPassedAt = Date.now(); persist()
    }
    if (scenario === 'ordinary') {
      const repairPrompt = process.env.GUOLING_CREATION_ARCH_REPAIR_PROMPT?.trim()
      if (repairPrompt) {
        const id = await open(!!prior), before = await author(page!, id)
        facts.repairProtectedFirstPage = protectedFirstPage(before)
        await runPrompt(repairPrompt, 'repair')
        const after = await author(page!, id)
        expect(protectedFirstPage(after), 'layout repair keeps the first page and its source/resources').toEqual(facts.repairProtectedFirstPage)
        await checkpoint('repairCandidate', after); await hot(id, 'repair')
        facts.repairMechanicalPassedAt = Date.now()
        if (process.env.GUOLING_CREATION_ARCH_REPAIR_SAVE_COLD === '1') {
          const startedAt = Date.now()
          await editor().getByRole('button', { name: '保存', exact: true }).click()
          await expect.poll(async () => (await author(page!, id)).dirty).toBe(false)
          const archive = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
          expect(archive.project).toEqual(after.project); expect(resourceJSON(archive.resources)).toEqual(resourceJSON(after.resources))
          facts.repairSeparateUiSave = { startedAt, savedAt: Date.now(), filename, revision: after.revision }; await capture()
          collecting = false; await closeM20(app!); app = undefined
          facts.repairColdRuntime = await launch(false, true)
          expect(facts.repairColdRuntime.pid).not.toBe(facts.runtime.pid)
          await chooseM20Workspace(app!, page!, workspace)
          const coldId = await open(), cold = await author(page!, coldId)
          expect(cold.project).toEqual(after.project); expect(resourceJSON(cold.resources)).toEqual(resourceJSON(after.resources))
          await hot(coldId, 'repair-cold'); facts.repairSaveColdPassedAt = Date.now()
        }
        facts.status = 'repair-observed-visual-review-pending'; facts.phase = 'repair-checkpoint'; persist(); return
      }
      if (stopAfter === 'creation') { facts.status = 'creation-observed-visual-review-pending'; facts.phase = 'creation-checkpoint'; persist(); return }
      const id = await open(!!prior), current = await author(page!, id)
      if (facts.human?.completedAt) {
        const expected = openCourseProjectV10Archive(new Uint8Array(readFileSync(facts.localCandidate?.path ?? facts.human.checkpoint.path)))
        expect(current.project, 'resume retains the last actual author checkpoint').toEqual(expected.project)
        expect(resourceJSON(current.resources)).toEqual(resourceJSON(expected.resources))
        if (!facts.localCandidate) expect(current.dirty, 'human edits remain unsaved at AI handoff').toBe(true)
      } else {
        // Once a human sequence has started, a failure is inspected, not replayed.
        if (facts.human?.startedAt) throw new Error('Human UI sequence stopped mid-edit; inspect the retained profile before an explicit continuation.')
        facts.phase = 'human'; facts.human = { startedAt: Date.now(), savedBefore: existsSync(filename) ? readFileSync(filename, 'base64') : null }; persist()
        if (await editor().getAttribute('data-editor-mode') !== 'deep') await editor().getByRole('button', { name: '在编辑器中打开', exact: true }).click()
        await expect(editor()).toHaveAttribute('data-editor-mode', 'deep')
        const before = await author(page!, id), first = nativeFacts(before.project).pages[0]
        const titles = first.texts.map(id => ({ id, data: textComponentDataSchema.parse(before.project.instances[id].data) }))
        const title = titles.find(title => plainDocumentText(title.data.content).trim() === '校园节电观察')
          ?? titles.sort((a, b) => b.data.appearance.fontSize - a.data.appearance.fontSize)[0]
        expect(title).toBeDefined(); await editor().getByTestId('scene-item-' + first.id).click()
        const node = editor().locator('.canvas-stage--authoring [data-component-instance="' + title.id + '"] [data-text-component-content]').filter({ visible: true }).first()
        const box = await node.boundingBox(); expect(box).toBeTruthy()
        await page!.mouse.dblclick(box!.x + Math.min(60, box!.width / 2), box!.y + box!.height / 2)
        const input = page!.locator('[data-component-professional-editor] [contenteditable="true"]').filter({ visible: true }).first()
        await expect(input).toBeVisible(); await input.click(); await page!.keyboard.press('Control+a'); await page!.keyboard.insertText(humanTitle); await page!.keyboard.press('Control+Enter')
        await expect.poll(async () => plainDocumentText(textComponentDataSchema.parse((await author(page!, id)).project.instances[title.id].data).content)).toBe(humanTitle)
        await expect(input).toBeHidden(); const textEdited = await author(page!, id), frame = textEdited.project.instances[title.id].frame; expect(frame).toBeDefined()
        await page!.keyboard.press('Escape'); const moveBox = await node.boundingBox(); expect(moveBox).toBeTruthy()
        await page!.keyboard.down('Control')
        try { await page!.mouse.click(moveBox!.x + Math.min(60, moveBox!.width / 2), moveBox!.y + moveBox!.height / 2) } finally { await page!.keyboard.up('Control') }
        await page!.keyboard.press('Shift+ArrowRight')
        await expect.poll(async () => (await author(page!, id)).project.instances[title.id].frame?.transform[4]).toBe(frame!.transform[4] + 10)
        const human = await author(page!, id); expect(human.dirty).toBe(true)
        expect(human.project.instances[title.id].frame).toEqual({ ...frame, transform: frame!.transform.map((value, index) => index === 4 ? value + 10 : value) })
        expect(readFileSync(filename, 'base64'), 'human change stays unsaved before AI').toBe(facts.human.savedBefore)
        await capture(); const saved = await checkpoint('humanCandidate', human)
        Object.assign(facts.human, { completedAt: Date.now(), titleId: title.id, text: humanTitle, frame: human.project.instances[title.id].frame,
          dirty: true, noSaveBeforeAi: true, input: 'canvas text editor; canvas Ctrl-click; Shift+ArrowRight', checkpoint: saved, changes: diff(before, human) })
        await shot('human-unsaved-title'); persist()
      }
      if (stopAfter === 'human') { facts.status = 'unsaved-human-checkpoint'; facts.phase = 'human-checkpoint'; persist(); return }
      const baseline = openCourseProjectV10Archive(new Uint8Array(readFileSync(facts.human.checkpoint.path)))
      const human = { ...await author(page!, id), project: baseline.project, resources: baseline.resources }
      if (!facts.localCandidate) {
        await page!.getByRole('button', { name: '返回工作台', exact: true }).click()
        expect((await author(page!, id)).dirty, 'AI starts from the unsaved human author state').toBe(true)
        expect(readFileSync(filename, 'base64'), 'returning to assistant does not save human changes').toBe(facts.human.savedBefore)
        await runPrompt(localPrompt, 'local')
        const after = await author(page!, id); await capture(); await checkpoint('localCandidate', after)
      }
      const after = await author(page!, id), change = diff(human, after)
      facts.localChanges = change; persist()
      expect(after.project.instances[facts.human.titleId], 'human text, frame and identity survive').toEqual(human.project.instances[facts.human.titleId])
      expect(after.project.rootIds).toEqual(human.project.rootIds)
      expect(protectedFirstPage(after), 'page 1/global instances, definitions and Source resources are retained').toEqual(protectedFirstPage(human))
      expect(Object.keys(after.project.instances).sort(), 'no unrelated insertion/removal').toEqual(Object.keys(human.project.instances).sort())
      for (const [instanceId, before] of Object.entries(human.project.instances)) {
        const next = after.project.instances[instanceId]
        expect({ ...next, data: before.data, definitionId: before.definitionId, implementationOverride: before.implementationOverride }, 'instance layout/identity/attachments retained: ' + instanceId)
          .toEqual({ ...before, implementationOverride: before.implementationOverride })
      }
      for (const page of nativeFacts(human.project).pages) for (const textId of page.texts) {
        const before = plainDocumentText(textComponentDataSchema.parse(human.project.instances[textId].data).content)
        const next = plainDocumentText(textComponentDataSchema.parse(after.project.instances[textId].data).content)
        expect(next === before || next === before + '先查漏，再节电。', 'native text preserved except requested feedback append: ' + textId).toBe(true)
      }
      expect(change.projectFields, 'project metadata/global/layout retained').toEqual([])
      expect(change.assets, 'unrelated assets retained').toEqual([])
      expect(change.instances.length + change.definitions.length + change.resourceOwners.length).toBeGreaterThan(0)
      await m20Row(page!, outputName).dblclick(); await expect(editor()).toBeVisible()
      const result = await hot(id, 'local', true)
      expect(clean(result.feedback)).toBe(clean(facts.hotInteraction.feedback + '先查漏，再节电。'))
      facts.human.preservedAfterAi = true
      facts.phases.local.handoffReadyObservedAt = Date.now(); persist()
      facts.status = 'ordinary-human-local-mechanical-pass-visual-review-pending'; facts.phase = 'complete'; persist(); return
    }
    // Explicit final task is its own fresh scenario/conversation. Acceptance does
    // the real save/cold-open/export observations; it never adds repair prompts.
    const id = await open(!!prior), final = await author(page!, id)
    // The creation check already exercised this exact formal candidate. Reusing
    // it avoids replaying an answered component as though it were untouched.
    facts.finalHotReused = { from: 'hotInteraction', revision: final.revision, verifiedAt: facts.creationMechanicalPassedAt }
    await checkpoint('finalCandidate', final)
    facts.phase = 'final-save'
    const saveStart = Date.now(); await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await author(page!, id)).dirty).toBe(false)
    const saved = await author(page!, id), archive = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(archive.project).toEqual(saved.project); expect(resourceJSON(archive.resources)).toEqual(resourceJSON(saved.resources))
    facts.saved = { at: Date.now(), startedAt: saveStart, revision: saved.revision, filename }; await capture()
    const html = join(workspace, htmlName)
    // The model was asked to deliver HTML. Do not replace a missing output with
    // a test-authored export or silently count acceptance work as model delivery.
    expect(existsSync(html), 'model delivered requested offline HTML').toBe(true)
    facts.exportedHtml = { path: html, bytes: readFileSync(html).length, observedAt: Date.now() }; persist()
    collecting = false; await closeM20(app!); app = undefined
    facts.phase = 'final-cold'; facts.coldRuntime = await launch(false, true)
    expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
    facts.coldOffline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false }
    await chooseM20Workspace(app!, page!, workspace)
    const coldId = await open(), cold = await author(page!, coldId)
    expect(cold.project).toEqual(saved.project); expect(resourceJSON(cold.resources)).toEqual(resourceJSON(saved.resources)); expect(cold.dirty).toBe(false)
    await hot(coldId, 'cold')
    // Use the installed Electron runtime, not an optional Playwright download.
    const opened = app!.waitForEvent('window')
    await app!.evaluate(async ({ BrowserWindow }, filename) => {
      const window = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, show: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'creation-architecture-offline-' + Date.now() } })
      window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
      await window.loadFile(filename)
    }, html)
    const offline = offlineWindow = await opened
    const external: string[] = [], errors: string[] = []
    offline.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()) })
    offline.on('pageerror', error => errors.push(error.message))
    await offline.context().setOffline(true); await offline.waitForLoadState('load'); await expect(offline.locator('#course-root')).not.toBeEmpty()
    await shot('offline-page-1', offline)
    // Reach the offline interaction, allowing the host fallback. This does not verify the authored journey.
    let next = await visibleButton(offline, '下一页') ?? await visibleButton(offline, '下一步')
    if (!next) {
      await expect.poll(async () => !!await visibleButton(offline, '展开全局控制台'), { timeout: 15000 }).toBe(true)
      await pointerClick(offline, (await visibleButton(offline, '展开全局控制台'))!)
      next = await visibleButton(offline, '下一步') ?? await visibleButton(offline, '下一页')
    }
    expect(next, 'offline next control available (author or fallback); authored journey not assessed').toBeTruthy(); await pointerClick(offline, next!)
    facts.offlineInteraction = await interaction(offline); await shot('offline-answer', offline)
    facts.offline = { externalRequests: external, pageErrors: errors, observedAt: Date.now() }
    expect(errors).toEqual([])
    facts.finalMechanicalAcceptedAt = Date.now()
    facts.finalWallToMechanicalAcceptanceMs = facts.finalMechanicalAcceptedAt - facts.phases.creation.startedAt
    facts.status = 'final-save-cold-offline-mechanical-pass-author-navigation-and-visual-review-pending'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && !page.isClosed()) {
      await capture().catch(() => undefined); await shot('failure', page).catch(() => undefined)
      if (currentRunId) {
        const active = facts.runs.find((run: any) => run.runId === currentRunId)
        if (active && !terminal.has(active.status)) {
          facts.cleanupStop = { runId: currentRunId, requestedAt: Date.now(), reason: 'test failure; preserve outcome, do not replay' }; persist()
          await page.evaluate(id => window.desktopAPI.execution!.stop(id), currentRunId).catch(() => undefined); await capture().catch(() => undefined)
        }
      }
    }
    throw error
  } finally {
    await capture().catch(() => undefined)
    facts.finishedAt = Date.now(); facts.sourceUnchanged = readFileSync(join(workspace, sourceName), 'utf8') === csv
    for (const [label, phase] of Object.entries(facts.phases) as Array<[string, any]>) {
      const candidate = label === 'creation' ? facts.creationCandidate : label === 'repair' ? facts.repairCandidate : facts.localCandidate
      if (candidate) phase.handoffToWritingStop = { candidateObservedAt: candidate.observedAt, candidateRevision: candidate.revision,
        lastAppliedCommitAt: phase.lastCommitAt, lastWriteReceiptAt: phase.lastWriteReceiptAt,
        settledObservedAt: phase.activeWritingSettledObservedAt,
        laterWriteReceiptMs: phase.lastWriteReceiptAt == null ? null : Math.max(0, phase.lastWriteReceiptAt - candidate.observedAt),
        independentT1: null, note: 'candidate appearance and writing stop only; independent qualification remains pending' }
    }
    facts.candidateDirectory = observerDirectory; facts.assertionFailures = info.errors.map(error => error.message ?? String(error))
    facts.files = readdirSync(workspace); persist()
    if (offlineWindow) await offlineWindow.close().catch(() => undefined)
    if (app) await closeM20(app)
    await info.attach('creation architecture evidence', { path: evidence, contentType: 'application/json' })
  }
})
