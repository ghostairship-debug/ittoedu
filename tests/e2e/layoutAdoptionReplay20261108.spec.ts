import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { parseRecipeData } from '../../src/core/course/courseRecipeData'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { installHostToolTestTransport } from './helpers/g20HostTools'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// Replay the retained model-authored bytes through the real singleton Gateway.
// The transport does not replace the application's Browser measurement service.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const filenameOnly = '回收观察看板.glx'
const clean = (text: string) => text.replace(/[\s,，]/g, '').replace(/％/g, '%')
const numeric = (text: string) => Number(clean(text).replace(/千克|kg/gi, ''))
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
function resourcesJSON(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, [...bytes]]))])) }
}
function inspect(project: CourseProjectV10) {
  expect(project.rootIds).toHaveLength(1)
  const root = project.rootIds[0]; expect(project.instances[root].container).toMatchObject({ kind: 'slide', designSize: { width: 1280, height: 720 } })
  const ids = new Set<string>(), visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(visit) }
  visit(root)
  const key = (id: string) => {
    const instance = project.instances[id], definition = project.definitions[instance.definitionId], implementation = instance.implementationOverride ?? definition.implementation
    return implementation.kind === 'builtin' ? implementation.key : definition.professionalBuiltinKey
  }
  const texts = [...ids].filter(id => key(id) === 'guoling.text').map(id => ({ id, text: plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content) }))
  const title = texts.find(text => text.text.trim() === '回收观察看板'); expect(title, 'independent native title from retained HTML').toBeDefined()
  const htmlText = (node: DefaultTreeAdapterTypes.Node): string => {
    if ('tagName' in node && ['script', 'style', 'template'].includes(node.tagName)) return ''
    if ('value' in node && typeof node.value === 'string') return node.value
    return 'childNodes' in node ? node.childNodes.map(htmlText).join(' ') : ''
  }
  const webText = [...ids].filter(id => ['guoling.web', 'guoling.html-program'].includes(key(id) ?? '')).flatMap(id => {
    const data = project.instances[id].data
    return data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string' ? [htmlText(parse(data.html))] : []
  })
  // The label must be visible content; only the title/table/chart are required native.
  expect([...texts.map(text => text.text), ...webText].join('\n')).toMatch(/虚构.*样例|样例.*虚构/)
  const tableIds = [...ids].filter(id => key(id) === 'guoling.table'), chartIds = [...ids].filter(id => key(id) === 'guoling.chart')
  expect(tableIds, 'typed HTML adopted one native table').toHaveLength(1); expect(chartIds, 'original chart input adopted natively').toHaveLength(1)
  const chart = chartDataSchema.parse(project.instances[chartIds[0]].data)
  expect(chart.chartType).toBe('bar'); expect(chart.series).toHaveLength(2)
  const expected = [{ site: '纸张', before: 4, after: 6 }, { site: '塑料', before: 3, after: 4 }, { site: '金属', before: 1, after: 2 }]
  for (const phase of ['before', 'after'] as const) {
    const series = chart.series.filter(series => (phase === 'before' ? /前/ : /后/).test(series.name)); expect(series).toHaveLength(1)
    for (const row of expected) {
      const category = chart.categories.find(category => category.label.trim() === row.site); expect(category).toBeDefined()
      expect(series[0].points.find(point => point.categoryId === category!.id)?.value).toBe(row[phase])
    }
  }
  const table = parseTableData(project.instances[tableIds[0]].data)
  const rows = table.rows.map(row => table.columns.map(column => { const cell = row.cells.find(cell => cell.columnId === column.id); return cell ? plainDocumentText(tableCellContent(cell)).trim() : '' }))
  if (table.headerEnabled !== false && table.columns.some(column => column.header)) rows.unshift(table.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
  const header = rows.find(row => row.some(cell => /前/.test(cell)) && row.some(cell => /后/.test(cell))); expect(header).toBeDefined()
  const beforeColumn = header!.findIndex(cell => /前/.test(cell)), afterColumn = header!.findIndex(cell => /后/.test(cell))
  let beforeTotal = 0, afterTotal = 0
  for (const expectedRow of expected) {
    const row = rows.find(row => row.includes(expectedRow.site)); expect(row, expectedRow.site).toBeDefined()
    expect(numeric(row![beforeColumn])).toBe(expectedRow.before); expect(numeric(row![afterColumn])).toBe(expectedRow.after)
    beforeTotal += numeric(row![beforeColumn]); afterTotal += numeric(row![afterColumn])
  }
  expect(beforeTotal).toBe(8); expect(afterTotal).toBe(12)
  const optionalTotal = rows.find(row => row.some(cell => /^(总计|合计|总体|总量)$/.test(cell)))
  if (optionalTotal) { expect(numeric(optionalTotal[beforeColumn])).toBe(8); expect(numeric(optionalTotal[afterColumn])).toBe(12) }
  const quizIds = [...ids].filter(id => (project.instances[id].data as any)?.mode === 'choice'); expect(quizIds).toHaveLength(1)
  const quiz = parseRecipeData(project.instances[quizIds[0]].data, 'choice') as any
  expect(quiz.contractVersion).toBe(3); expect(quiz.selectionMode).toBe('single'); expect(quiz.graded).toBe(true)
  expect(quiz.options.map((option: any) => clean(option.text)).sort()).toEqual(['25%', '40%', '50%', '75%'])
  expect(quiz.correctOptionIds).toHaveLength(1)
  expect(clean(quiz.options.find((option: any) => option.id === quiz.correctOptionIds[0]).text)).toBe('50%')
  for (const value of ['8', '12', '4', '50%']) expect(clean(quiz.success)).toContain(value)
  expect(quiz.failure.trim()).not.toBe('')
  const implementation = project.instances[quizIds[0]].implementationOverride ?? project.definitions[project.instances[quizIds[0]].definitionId].implementation
  const dependencies = implementation.kind === 'source' ? [...new Set([...(implementation.dependencies ?? []), ...Object.values(implementation.moduleBindings ?? {})])] : []
  for (const id of dependencies) expect(project.definitions[id], 'saved Source dependency ' + id).toBeDefined()
  return { root, titleId: title!.id, tableId: tableIds[0], chartId: chartIds[0], quizId: quizIds[0], quiz, chart, rows, dependencies }
}
async function author(page: Page, id: string) {
  return page.evaluate(async documentId => {
    const state = await window.desktopAPI.documents!.read(documentId)
    if (state.model.kind !== 'course-v10') throw new Error('Expected formal GLX document')
    return { documentId, revision: state.revision, dirty: state.dirty, project: state.model.project, resources: state.model.resources }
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
      if (!await owner.isVisible() || await owner.evaluate(element => element instanceof Element && !!element.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    for (const locators of [frame.getByRole('button', { name }), frame.locator('[data-option-id="' + id + '"]')]) for (let index = 0; index < await locators.count(); index++) {
      const locator = locators.nth(index)
      if (await locator.isVisible() && !await locator.evaluate(element => !!element.closest('.scene-thumbnail'))) return { frame, locator }
    }
  }
  return null
}
async function pointer(page: Page, found: { frame: Frame; locator: Locator }) {
  await found.locator.scrollIntoViewIfNeeded()
  let point = await found.locator.evaluate(element => {
    const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y)
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(point.hit, 'real pointer hits answer').toBe(true)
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

test('Layout adoption replay 20261108: original committed HTML through singleton Gateway', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_LAYOUT_REPLAY_REAL !== '1', 'Explicit zero-model Gateway replay only')
  test.setTimeout(300000)
  const expectedBuild = process.env.GUOLING_LAYOUT_REPLAY_EXPECTED_BUILD_ID?.trim(), evidenceValue = process.env.GUOLING_LAYOUT_REPLAY_EVIDENCE?.trim()
  const label = process.env.GUOLING_LAYOUT_REPLAY_LABEL?.trim() || 'recycling-source'
  if (!expectedBuild || !evidenceValue || !/^[a-z0-9-]+$/.test(label)) throw new Error('Set EXPECTED_BUILD_ID, EVIDENCE and optionally a short lowercase LABEL')
  const sourceEvidence = resolve(evidenceValue), prior = JSON.parse(readFileSync(sourceEvidence, 'utf8'))
  const tools: any[] = Array.isArray(prior.tools) ? prior.tools : prior.runs.flatMap((run: any) => run.tools)
  const sourceIntent = process.env.GUOLING_LAYOUT_REPLAY_SOURCE_INTENT?.trim() || 'redo'
  if (!['insert', 'redo'].includes(sourceIntent)) throw new Error('Source intent must select an original insert or redo')
  const selected = tools.filter(tool => tool.call?.name === 'project.apply' && tool.call.input?.intent === sourceIntent
    && typeof tool.call.input.content === 'string' && tool.result?.kind === 'read' && tool.result.data?.commit === 'committed').at(-1)
  if (!selected) throw new Error('No successful retained project.apply ' + sourceIntent + ' HTML content found; do not substitute a different source')
  const content: string = selected.call.input.content
  const base = resolve('output/layout-adoption-replay-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, label + '-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace); const filename = join(workspace, filenameOnly), sourcePath = join(directory, 'original-model-source.html')
  // Only the target/intent change for an empty new project. The HTML string and
  // UTF-8 bytes come directly from the original successful call, without edits.
  writeFileSync(sourcePath, Buffer.from(content, 'utf8'))
  writeFileSync(filename, createCourseProjectV10Archive({ project: createBlankCourseProjectV10('回收观察看板'), resources: { assets: {}, components: {} } }))
  const runId = 'layout-source-replay-' + Date.now()
  const facts: Record<string, any> = { status: 'running', phase: 'launch', directory, workspace, profile, filename, startedAt: Date.now(), expectedBuildId: expectedBuild,
    modelCalls: 0, gatewayCalls: [], executionEvents: [], documentEvents: [], screenshots: [], errors: [],
    source: { evidence: sourceEvidence, callId: selected.callId, runId: selected.runId ?? prior.runId, receiptTime: selected.receiptTime,
      originalInput: selected.call.input, originalCommit: selected.result.data.commit, originalUsability: selected.result.data.usability,
      path: sourcePath, characters: content.length, bytes: Buffer.byteLength(content, 'utf8'), htmlModified: false },
    measurement: 'actual application singleton Gateway and its configured Browser measurement; no test measure override',
    independentVisual: 'pending root screenshot review' }
  const evidence = join(directory, 'evidence.json'), persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, documentId = '', grantActive = false
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (name: string) => { const path = join(directory, name + '.png'); await editor().screenshot({ path }); facts.screenshots.push({ name, path, at: Date.now() }); persist() }
  const capture = async () => {
    if (!page || page.isClosed()) return
    const observed = await page.evaluate(() => ({ execution: (window as any).__layoutReplayExecutions ?? [], documents: (window as any).__layoutReplayDocuments ?? [] }))
    facts.executionEvents = [...facts.executionEvents, ...observed.execution].filter((event: any, index: number, all: any[]) => all.findIndex(other => other.eventId === event.eventId) === index)
    facts.documentEvents = [...facts.documentEvents, ...observed.documents].filter((event: any, index: number, all: any[]) => all.findIndex(other => other.at === event.at && other.type === event.type && other.revision === event.revision && other.documentId === event.documentId) === index)
    persist()
  }
  const launch = async () => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    const runtime = await identity(app!); expect(runtime.buildInfo.buildId).toBe(expectedBuild)
    await page!.evaluate(() => {
      ;(window as any).__layoutReplayExecutions = []; (window as any).__layoutReplayDocuments = []
      window.desktopAPI.execution!.subscribe(event => (window as any).__layoutReplayExecutions.push(event))
      window.desktopAPI.documents!.subscribe(event => { const head = 'head' in event ? event.head : undefined
        ;(window as any).__layoutReplayDocuments.push({ at: Date.now(), type: event.type, documentId: head?.documentId ?? ('documentId' in event ? event.documentId : undefined), revision: head?.revision, operationId: 'operationId' in event ? event.operationId : undefined }) })
    })
    return runtime
  }
  const open = async () => {
    await m20Row(page!, filenameOnly).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  const ui = async (label: string, native: ReturnType<typeof inspect>) => {
    if (await editor().getAttribute('data-editor-mode') !== 'deep') await editor().getByRole('button', { name: '在编辑器中打开', exact: true }).click()
    await expect(editor()).toHaveAttribute('data-editor-mode', 'deep'); await editor().getByTestId('scene-item-' + native.root).click()
    for (const id of [native.titleId, native.tableId, native.chartId, native.quizId]) {
      const element = editor().locator('.canvas-stage--authoring [data-component-instance="' + id + '"]').filter({ visible: true }).first()
      await expect(element, 'independent adopted object visible on the same author page: ' + id).toBeVisible()
      const bounds = await element.boundingBox(); expect(bounds!.width).toBeGreaterThan(0); expect(bounds!.height).toBeGreaterThan(0)
    }
    await shot(label + '-page')
    const chrome = editor().getByTestId('course-try-run-chrome'); await chrome.getByRole('button', { name: '试运行', exact: true }).click()
    const options = native.quiz.options as Array<{ id: string; text: string }>, correct = options.find(option => clean(option.text) === '50%')!, wrong = options.find(option => clean(option.text) === '25%')!
    await expect.poll(async () => !!await choice(page!, correct.text, correct.id), { timeout: 20000 }).toBe(true)
    for (const option of options) expect(await choice(page!, option.text, option.id)).toBeTruthy()
    const found = (await choice(page!, correct.text, correct.id))!, statuses = found.frame.getByRole('status').filter({ visible: true })
    const before = await statuses.allTextContents(); expect(before.join('\n')).not.toContain(native.quiz.success)
    await pointer(page!, found); const correctStatus = statuses.filter({ hasText: native.quiz.success }); await expect(correctStatus).toHaveText(native.quiz.success)
    const correctText = await correctStatus.innerText(); await shot(label + '-correct')
    await pointer(page!, (await choice(page!, wrong.text, wrong.id))!); const wrongStatus = statuses.filter({ hasText: native.quiz.failure }); await expect(wrongStatus).toHaveText(native.quiz.failure)
    facts[label + 'Interaction'] = { actualPointer: true, before, correct: correctText, wrong: await wrongStatus.innerText(), at: Date.now() }
    await chrome.getByRole('button', { name: '编辑', exact: true }).click(); persist()
  }
  try {
    persist(); facts.runtime = await launch(); await chooseM20Workspace(app!, page!, workspace); documentId = await open()
    const before = await author(page!, documentId); expect(Object.keys(before.project.instances)).toHaveLength(1)
    await installHostToolTestTransport(app!, page!)
    const handle = await page!.evaluate(({ runId, documentId }) => window.g20HostTool({ kind: 'begin', runId, documentId, target: { kind: 'document' } }), { runId, documentId })
    expect(typeof handle).toBe('string'); grantActive = true
    const listing: any = await page!.evaluate(({ runId, project }) => window.g20HostTool({ kind: 'call', runId, call: { name: 'project.list', input: { project } } }), { runId, project: handle as string })
    facts.gatewayCalls.push({ name: 'project.list', at: Date.now(), result: listing }); persist(); expect(listing.kind).toBe('read')
    const pages = listing.data.files.filter((file: any) => file.type === 'structure' && file.path.startsWith('pages/')); expect(pages).toHaveLength(1)
    facts.phase = 'single-original-html-insert'; const startedAt = Date.now()
    const input = { project: handle as string, path: pages[0].path, intent: 'insert', content }
    facts.replayInput = input; persist()
    const result = await page!.evaluate(({ runId, input }) => window.g20HostTool({ kind: 'call', runId, call: { name: 'project.apply', input } }), { runId, input })
    facts.gatewayCalls.push({ name: 'project.apply', startedAt, finishedAt: Date.now(), input, result }); persist()
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const after = await author(page!, documentId)
    facts.native = inspect(after.project)
    if (process.env.GUOLING_LAYOUT_REPLAY_NAMES === '1') {
      const directory: any = await page!.evaluate(({ runId, project }) => window.g20HostTool({ kind: 'call', runId,
        call: { name: 'project.list', input: { project, limit: 100 } } }), { runId, project: handle as string })
      expect(directory.kind).toBe('read')
      const named = directory.data.files.filter((file: any) => file.name !== undefined)
      expect(named.length).toBeGreaterThan(0)
      const actualNames = new Set(Object.values(after.project.instances).map(instance => instance.name))
      for (const file of named) expect(actualNames.has(file.name), 'current canonical object name at ' + file.path).toBe(true)
      const structure: any = await page!.evaluate(({ runId, project, path }) => window.g20HostTool({ kind: 'call', runId,
        call: { name: 'project.read', input: { project, path, full: true } } }), { runId, project: handle as string, path: pages[0].path })
      expect(structure.kind).toBe('read')
      expect(structure.data.complete).toBe(true)
      const objects = JSON.parse(structure.data.content).objects
      expect(objects.length).toBeGreaterThan(0)
      expect(objects.map((object: any) => object.name)).toEqual(after.project.instances[facts.native.root]!.childIds!.map(id => after.project.instances[id]!.name))
      facts.nameObservation = { named, structure: objects, modelCalls: 0 }; persist()
    }
    await page!.evaluate(runId => window.g20HostTool({ kind: 'stop', runId }), runId); grantActive = false
    const artifact = join(directory, 'after-single-insert.glx'); writeFileSync(artifact, createCourseProjectV10Archive({ project: after.project, resources: after.resources }))
    facts.candidate = { path: artifact, revision: after.revision, dirty: after.dirty, observedAt: Date.now() }; await ui('hot', facts.native)
    expect((await author(page!, documentId)).project).toEqual(after.project)
    facts.phase = 'ui-save'; facts.save = { clickedAt: Date.now(), beforeDirty: after.dirty }; persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect.poll(async () => (await author(page!, documentId)).dirty).toBe(false)
    const saved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(saved.project).toEqual(after.project); expect(resourcesJSON(saved.resources)).toEqual(resourcesJSON(after.resources))
    facts.save.completedAt = Date.now(); await capture(); await closeM20(app!); app = undefined
    facts.phase = 'offline-cold'; facts.coldRuntime = await launch(); expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid)
    await chooseM20Workspace(app!, page!, workspace); const coldId = await open(), cold = await author(page!, coldId)
    expect(cold.project).toEqual(saved.project); expect(resourcesJSON(cold.resources)).toEqual(resourcesJSON(saved.resources)); expect(cold.dirty).toBe(false)
    await ui('cold', inspect(cold.project)); await capture()
    expect(facts.executionEvents.filter((event: any) => event.type === 'run.state' || event.type === 'run.end'), 'no model execution was started').toEqual([])
    expect(facts.gatewayCalls.filter((call: any) => call.name === 'project.apply')).toHaveLength(1)
    facts.offline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false, noModelCalls: true }
    facts.status = 'original-html-single-insert-native-choice-save-cold-mechanical-pass'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined)
    if (page && !page.isClosed()) {
      await shot('failure').catch(() => undefined)
      if (documentId) { const state = await author(page, documentId).catch(() => undefined); if (state) writeFileSync(join(directory, 'failure-author.glx'), createCourseProjectV10Archive({ project: state.project, resources: state.resources })) }
    }
    throw error
  } finally {
    if (grantActive && page && !page.isClosed()) await page.evaluate(runId => window.g20HostTool({ kind: 'stop', runId }), runId).catch(() => undefined)
    await capture().catch(() => undefined); facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (app) await closeM20(app)
    await info.attach('original HTML Gateway replay evidence', { path: evidence, contentType: 'application/json' })
  }
})
