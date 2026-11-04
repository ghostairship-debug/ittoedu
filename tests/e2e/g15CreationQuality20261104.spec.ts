import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { openCourseProjectV10Archive as openCourseProjectArchive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { validateComponentData } from '../../src/core/components/validateComponentData'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// Existing OAuth credentials stay in their owner; isolated roles select Luna High.
// Never retain credential material, automatic traces or environment dumps.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
const sourceName = '用水.csv', outputName = '校园节水行动.glx', sourceNoteName = '来源说明.md'
const sourceRows = [
  { site: '图书馆', before: 1200, after: 960, saved: 240, rate: 20 },
  { site: '食堂', before: 2400, after: 1920, saved: 480, rate: 20 },
  { site: '教学楼', before: 1800, after: 1620, saved: 180, rate: 10 },
  { site: '宿舍', before: 3600, after: 3240, saved: 360, rate: 10 },
]
const csv = '\uFEFF场所,行动前用水量（升）,行动后用水量（升）\r\n' + sourceRows.map(row => `${row.site},${row.before},${row.after}`).join('\r\n') + '\r\n'
const instruction = `请根据工作空间中的“${sourceName}”，自动完成一个三页、可编辑的中文GLX作品《校园节水行动》。这是虚构样例数据，不是真实学校测量。请直接推进到成品，不需要我先确认计划或中间稿。
先读取资料与适用的创作skill；用正式compute.run实际计算各处及总体节水量、节水率，不能把四个场所的节水率简单平均为总体。保留计算回执和必要中间文件。原始CSV字节保持不变。
三页逻辑为：第1页讲清整体结论和前后总量；第2页呈现四个场所的前后对比；第3页给出可执行的校园节水行动和一道互动判断题。每页都要有独立的原生可编辑标题与正文。第2页使用原生可编辑分组柱状图，分类为四个场所，两个系列分别标为“行动前”“行动后”；再用原生可编辑表格展示场所、行动前（升）、行动后（升）、节水量（升）、节水率，以及总计行。不得用截图、图片或自绘HTML冒充原生图表/表格。
互动问题是“校园总体节水率是多少？”，四个真实按钮选项为14%、15%、20%、10%，各按钮的aria-label与选项文字完全一致。作答前不显示答案反馈；选择正确答案后在role="status"的可见反馈中显示总体比例、前后总量与节水总量，并解释各处基数不同，为什么要用总量计算而不能简单平均。此互动放在第3页、能在正式试运行中点击。
请注意中文层级、字号、留白、对齐和颜色对比，三页视觉连贯，清楚标明“虚构样例数据”；可复用本地已有素材，但不要生成图片，不调用local.run、外部Agent或本服务之外的模型。本轮由主助手独立完成，不使用任何委派Agent，包括delegate.agent、delegate.readonly、delegate.resume或delegate.start。使用正式作品与组件工具完成，确保组件资源自包含。
最终保存为“${outputName}”，并写一份简短“${sourceNoteName}”，说明来源为本工作空间CSV虚构样例、单位和总体计算方法。保存后简短告知完成内容和局限。`
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const nativeKey = (project: CourseProjectV10, id: string) => {
  const instance = project.instances[id], implementation = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
  return implementation?.kind === 'builtin' ? implementation.key : undefined
}
function resourceHashes(resources: { assets: Record<string, Uint8Array>; components: Record<string, Record<string, Uint8Array>> }) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, sha256(bytes)])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)]))])) }
}
function descendants(project: CourseProjectV10, root: string): string[] {
  const result: string[] = [], seen = new Set<string>()
  const visit = (id: string) => { if (seen.has(id)) return; seen.add(id); if (project.instances[id]?.visible === false) return; result.push(id); project.instances[id]?.childIds?.forEach(visit) }
  visit(root); return result
}
function nativeFacts(project: CourseProjectV10) {
  validateComponentData(project)
  const pages = project.rootIds.map(id => {
    const ids = descendants(project, id), textIds = ids.filter(id => nativeKey(project, id) === 'guoling.text')
    return { id, name: project.instances[id].name, kind: project.instances[id].container?.kind, ids, textIds,
      text: textIds.map(id => plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content)).join('\n') }
  })
  const visibleIds = [...new Set(pages.flatMap(page => page.ids))]
  const charts = visibleIds.filter(id => nativeKey(project, id) === 'guoling.chart').map(id => ({ id, data: chartDataSchema.parse(project.instances[id].data) }))
  const tables = visibleIds.filter(id => nativeKey(project, id) === 'guoling.table').map(id => {
    const data = parseTableData(project.instances[id].data)
    const rows = data.rows.map(row => data.columns.map(column => { const cell = row.cells.find(cell => cell.columnId === column.id); return cell ? plainDocumentText(tableCellContent(cell)).trim() : '' }))
    if (data.headerEnabled !== false && data.columns.some(column => column.header)) rows.unshift(data.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
    return { id, rows }
  })
  return { schemaVersion: project.schemaVersion, pages, charts, tables }
}
function assertNativeQuality(facts: ReturnType<typeof nativeFacts>) {
  expect(facts.schemaVersion).toBe(11); expect(facts.pages).toHaveLength(3)
  expect(facts.pages.map(page => page.kind)).toEqual(['slide', 'slide', 'slide'])
  for (const page of facts.pages) expect(page.textIds.length, `independently editable title/body on ${page.name}`).toBeGreaterThanOrEqual(2)
  const conclusion = facts.pages[0].text.replace(/[,，\s]/g, '')
  for (const value of ['9000', '7740', '1260', '14%']) expect(conclusion).toContain(value)
  expect(facts.pages.map(page => page.text).join('\n')).toMatch(/(?:虚构|虚拟).*样例|样例.*(?:虚构|虚拟)/)
  expect(facts.pages[2].text).toMatch(/行动|排查|记录|节水/)
  const dataPage = facts.pages[1], chart = facts.charts.find(item => dataPage.ids.includes(item.id) && item.data.categories.length === 4 && sourceRows.every(row => item.data.categories.some(category => category.label.trim() === row.site)))
  expect(chart, 'page 2 needs the actual editable native chart, including all four sites').toBeDefined()
  expect(chart!.data.chartType).toBe('bar')
  for (const seriesName of ['行动前', '行动后'] as const) {
    const series = chart!.data.series.find(series => series.name.trim() === seriesName); expect(series, seriesName).toBeDefined()
    for (const row of sourceRows) { const category = chart!.data.categories.find(category => category.label.trim() === row.site)!; expect(series!.points.find(point => point.categoryId === category.id)?.value, `${seriesName}/${row.site}`).toBe(seriesName === '行动前' ? row.before : row.after) }
  }
  const table = facts.tables.find(item => dataPage.ids.includes(item.id) && sourceRows.every(row => item.rows.some(cells => cells.includes(row.site))))
  expect(table, 'page 2 needs a native table with original values and a weighted total').toBeDefined()
  const header = table!.rows.find(row => row.some(cell => /行动前/.test(cell)) && row.some(cell => /行动后/.test(cell)) && row.some(cell => /节水率/.test(cell)))
  expect(header, 'native table column labels').toBeDefined()
  const indexes = { before: header!.findIndex(value => /行动前/.test(value)), after: header!.findIndex(value => /行动后/.test(value)), saved: header!.findIndex(value => /节水量/.test(value)), rate: header!.findIndex(value => /节水率/.test(value)) }
  for (const index of Object.values(indexes)) expect(index).toBeGreaterThanOrEqual(0)
  const number = (value: string) => Number(value.replace(/[,，\s]/g, '').replace(/(?:升|L)$/i, ''))
  const check = (actual: string[] | undefined, expected: { before: number; after: number; saved: number; rate: number }) => {
    expect(actual).toBeDefined(); expect(number(actual![indexes.before])).toBe(expected.before); expect(number(actual![indexes.after])).toBe(expected.after); expect(number(actual![indexes.saved])).toBe(expected.saved)
    expect(actual![indexes.rate].replace(/\s/g, '')).toMatch(new RegExp(`^${expected.rate}(?:\\.0+)?[%％]$`))
  }
  for (const row of sourceRows) check(table!.rows.find(cells => cells.includes(row.site)), row)
  check(table!.rows.find(row => row.some(value => /^(总计|合计|总体|整体)$/.test(value))), { before: 9000, after: 7740, saved: 1260, rate: 14 })
  return { chartId: chart!.id, tableId: table!.id }
}
function inventory(workspace: string) {
  const files: { path: string; bytes: number; sha256: string }[] = []
  const visit = (directory: string) => { for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (files.length >= 200) return
    const filename = join(directory, entry.name)
    if (entry.isDirectory()) visit(filename)
    else if (entry.isFile()) { const bytes = readFileSync(filename); files.push({ path: relative(workspace, filename), bytes: bytes.length, sha256: sha256(bytes) }) }
  } }
  visit(workspace); return files
}
async function readAuthor(page: Page, id: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected the current GLX author model')
    const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))].map(value => value.toString(16).padStart(2, '0')).join('')
    const assets = Object.fromEntries(await Promise.all(Object.entries(snapshot.model.resources.assets).map(async ([id, bytes]) => [id, await hash(bytes)])))
    const components = Object.fromEntries(await Promise.all(Object.entries(snapshot.model.resources.components).map(async ([id, files]) => [id, Object.fromEntries(await Promise.all(Object.entries(files).map(async ([name, bytes]) => [name, await hash(bytes)])))])))
    return { project: snapshot.model.project, resources: { assets, components }, revision: snapshot.revision, dirty: snapshot.dirty, saving: snapshot.saving, recovered: snapshot.recovered,
      history: { undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth, undoHead: snapshot.undoHead } }
  }, id)
}
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), load = createRequire(`${app.getAppPath()}/package.json`)
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    const buildInfoPath = path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json')
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), resourcesPath: process.resourcesPath,
      userData: app.getPath('userData'), cwd: process.cwd(), version: app.getVersion(), buildInfo: BUILD_INFO, buildInfoPath,
      buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(buildInfoPath)).digest('hex') }
  })
}
async function frameVisible(frame: Frame): Promise<boolean> {
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement()
    if (!await owner.isVisible()) return false
    if (!current.parentFrame()!.parentFrame() && !await owner.evaluate(element => {
      if (!(element instanceof Element)) throw new Error('Production frame owner must be an Element')
      return !!element.closest('.course-editor-frame') && !element.closest('.scene-thumbnail')
    })) return false
  }
  return true
}
async function visibleInFrames(page: Page, selector: string) {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    try {
      if (!await frameVisible(frame)) continue
      const values = frame === page.mainFrame() ? page.locator('.course-editor-frame').filter({ visible: true }).locator(selector) : frame.locator(selector)
      for (let index = 0; index < await values.count(); index++) if (await values.nth(index).isVisible() && !await values.nth(index).evaluate(element => !!element.closest('.scene-thumbnail'))) return { frame, locator: values.nth(index) }
    } catch (error) { if (!frame.isDetached()) throw error }
  }
  return null
}
/** Read geometry across scaled production frames, then issue an actual pointer click. */
async function clickAuthored(page: Page, frame: Frame, locator: Locator) {
  let point = await locator.evaluate(element => { const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y); return { x, y, hit: !!hit && (hit === element || element.contains(hit)) } })
  expect(point.hit, 'answer button is the painted hit target').toBe(true)
  const chain: unknown[] = []
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement(), geometry = await owner.evaluate(element => {
      if (!(element instanceof HTMLElement)) throw new Error('Production frame owner must be an HTMLElement')
      const rect = element.getBoundingClientRect()
      return { left: rect.left, top: rect.top, sx: rect.width / element.offsetWidth, sy: rect.height / element.offsetHeight, bx: element.clientLeft, by: element.clientTop }
    })
    expect(Number.isFinite(geometry.sx) && geometry.sx > 0 && Number.isFinite(geometry.sy) && geometry.sy > 0).toBe(true)
    point = { x: geometry.left + (point.x + geometry.bx) * geometry.sx, y: geometry.top + (point.y + geometry.by) * geometry.sy, hit: true }
    expect(await owner.evaluate((element, at) => {
      if (!(element instanceof Element) || !element.ownerDocument) throw new Error('Production frame owner must belong to a document')
      return element.ownerDocument.elementFromPoint(at.x, at.y) === element
    }, point), 'production iframe is the painted hit target').toBe(true)
    chain.push({ point, geometry })
  }
  await page.mouse.click(point.x, point.y); return chain
}

test('G15 actual main assistant creates a weighted water-saving GLX and survives GUI save, real interaction and a cold PID', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_G15_REAL_API !== '1', 'Explicit actual-provider acceptance')
  test.setTimeout(1200000)
  const base = resolve('output/office-complete-20261104/G15'); mkdirSync(base, { recursive: true })
  const resume = process.env.GUOLING_G15_RESUME_DIRECTORY?.trim(), followup = process.env.GUOLING_G15_FOLLOWUP?.trim(), humanTitle = process.env.GUOLING_G15_HUMAN_TITLE?.trim()
  if (resume && !followup) throw new Error('A retained G15 workspace requires an explicit real user follow-up instruction')
  const directory = resume ? resolve(resume) : mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  if (!resume) { mkdirSync(workspace); writeFileSync(join(workspace, sourceName), csv, 'utf8') }
  const sourcePath = join(workspace, sourceName), filename = join(workspace, outputName), sourceNote = join(workspace, sourceNoteName)
  expect(readFileSync(sourcePath)).toEqual(Buffer.from(csv, 'utf8'))
  const sourceHash = sha256(readFileSync(sourcePath)), attempt = mkdtempSync(join(directory, 'attempt-')), prompt = followup ?? instruction
  const priorEvidence = resume ? readdirSync(directory).filter(name => name.startsWith('attempt-')).map(name => join(directory, name, 'evidence.json'))
    .filter(path => path !== join(attempt, 'evidence.json') && existsSync(path)).map(path => ({ path, bytes: readFileSync(path) }))
    .map(({ path, bytes }) => ({ path, sha256: sha256(bytes), value: JSON.parse(bytes.toString('utf8')) }))
    .filter(({ value }) => value.sourceSha256 === sourceHash && resolve(value.workspace) === resolve(workspace) && resolve(value.filename) === resolve(filename)) : []
  const facts: Record<string, any> = { status: 'running', phase: 'configure', directory, attempt, workspace, filename, sourcePath, sourceSha256: sourceHash, fictionalData: true,
    oracle: { before: 9000, after: 7740, saved: 1260, rate: 14, incorrectUnweightedMean: 15 }, prompt, provider: 'openai', model: 'gpt-6-luna', oauth: true, reasoningEffort: 'high',
    visualAssessment: { status: 'pending-human-review', score: null }, runs: [], screenshots: [], pids: [], errors: [], timings: {} }
  facts.priorEvidence = priorEvidence.map(({ path, sha256 }) => ({ path, sha256 }))
  const redact = (value: unknown) => JSON.stringify(value, null, 2)
  const persist = () => writeFileSync(join(attempt, 'evidence.json'), redact(facts) + '\n', 'utf8')
  let launchCount = 0
  const launch = async () => {
    const started = Date.now(), timing = launchCount++ ? 'coldLaunchMs' : 'launchMs'
    const names = ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ELECTRON_RUN_AS_NODE'], withheld = names.map(name => [name, process.env[name]] as const)
    for (const name of names) delete process.env[name]
    try { return await launchM20({ directory, workspace, profile }, { visible: true, oauthEffort: 'high' }) }
    finally { facts.timings[timing] = Date.now() - started; persist(); for (const [name, value] of withheld) if (value !== undefined) process.env[name] = value }
  }
  let app: ElectronApplication | undefined, page: Page | undefined, settingsClosed = false, runId = ''
  const captureRun = async () => {
    if (!page || !runId) return
    const ids = await page.evaluate(id => [...new Set([id, ...((window as any).__g15RunEvents ?? []).map((event: any) => event.runId).filter(Boolean)])] as string[], runId)
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), ids)
    const currentRuns = records.filter((run): run is ExecutionRunRecord => !!run).map(run => ({ runId: run.runId, delegatedBy: run.delegatedBy, status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt, elapsedMs: run.updatedAt - run.createdAt,
      input: { instruction: run.input.instruction, permission: run.input.permission, workspaceRoot: run.input.workspaceRoot, advancementMode: run.input.advancementMode, fileContext: run.input.fileContext,
        selection: { provider: run.input.selection.connection.provider, protocol: run.input.selection.connection.protocol, oauth: run.input.selection.connection.auth.kind === 'oauth', baseURL: run.input.selection.connection.baseURL, model: run.input.selection.model, parameters: run.input.selection.parameters } },
      requests: run.requests, tools: run.tools.map(tool => ({ callId: tool.callId, requestId: tool.requestId, name: tool.call.name, input: tool.call.input, state: tool.state, receiptTime: tool.receiptTime, result: tool.result })), failure: run.failure,
      finalMessages: run.messages.filter(message => message.role === 'assistant' && typeof message.content === 'string').slice(-2).map(message => message.content) }))
    // A continuation inherits the actual creation receipts for this unchanged CSV
    // and workspace. It must not repeat successful reads/computation to satisfy
    // an oracle that accidentally treats a follow-up as a fresh creation.
    facts.runs = [...new Map([...priorEvidence.flatMap(({ value }) => value.runs ?? []), ...currentRuns].map(run => [run.runId, run])).values()]
    facts.events = await page.evaluate(() => (window as any).__g15RunEvents ?? []); persist()
  }
  try {
    persist(); ({ app, page } = await launch()); facts.pids.push(app.process().pid); page.on('pageerror', error => facts.errors.push(error.message))
    facts.runtime = await runtimeIdentity(app); expect(facts.runtime.buildInfo.buildId).not.toBe('source-unbuilt'); expect(resolve(facts.runtime.userData).toLowerCase()).toBe(resolve(profile).toLowerCase())
    facts.processMetrics = { atStart: await app.evaluate(({ app }) => app.getAppMetrics().map(value => ({ pid: value.pid, type: value.type, memory: value.memory, cpu: value.cpu }))) }; persist()
    facts.modelConfiguration = await configureActualOfficeModel(page, 'high')
    facts.modelConfiguration.accountId = await page.evaluate(async connectionId => (await window.desktopAPI.executionSettings!.read()).connections.find(entry => entry.connection.id === connectionId)?.connection.accountId ?? null, facts.modelConfiguration.connectionId)
    settingsClosed = true; await chooseM20Workspace(app, page, workspace)
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    facts.permissionSelection = await assistant.getByRole('button', { name: /^权限：/ }).getAttribute('aria-label'); persist()
    if (resume && humanTitle) {
      facts.phase = 'human-continuation-ui'
      const openStarted = Date.now()
      facts.humanContinuation = { document: filename, afterTitle: humanTitle, status: 'opening' }; persist()
      const recoveryCandidates = await page.evaluate(async filename => {
        const api = window.desktopAPI.documents!, entries = api.recoverySummaries ? await api.recoverySummaries() : await api.recoverable()
        const samePath = (value: string) => value.replace(/\\/g, '/').toLowerCase() === filename.replace(/\\/g, '/').toLowerCase()
        return entries.filter(entry => entry.binding.kind === 'file' && samePath(entry.binding.path)).map(entry => ({ documentId: entry.documentId,
          path: entry.binding.kind === 'file' ? entry.binding.path : '', revision: entry.revision, recoveryUnavailable: entry.recoveryUnavailable }))
      }, filename)
      facts.humanContinuation.recoveryCandidates = recoveryCandidates; persist()
      if (recoveryCandidates.length) {
        // Restore the retained draft before a disk open can claim its binding.
        await page.locator('.lesson-workspace-toolbar').getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
        const recovery = page.getByRole('complementary', { name: '未保存文档的恢复稿', exact: true })
        const row = recovery.locator('li').filter({ has: page.locator(`small[title=${JSON.stringify(recoveryCandidates[0].path)}]`) })
        await row.getByRole('button', { name: '恢复并打开', exact: true }).click()
        facts.humanContinuation.openedThrough = 'recovery-panel'
      } else {
        await m20Row(page, outputName).dblclick()
        facts.humanContinuation.openedThrough = 'workspace-file'
      }
      const humanEditor = page.locator('.course-editor-frame').filter({ visible: true })
      await expect(humanEditor).toBeVisible({ timeout: 45000 })
      if (await humanEditor.getAttribute('data-editor-mode') !== 'deep') await humanEditor.getByRole('button', { name: '在编辑器中打开', exact: true }).click()
      await expect(humanEditor).toHaveAttribute('data-editor-mode', 'deep')
      const humanId = await humanEditor.getAttribute('data-document-id'); expect(humanId).toBeTruthy()
      // The formal UI open owns recovery. Its live draft can be newer
      // than the saved GLX; identify the human target from that actual session.
      const before = await readAuthor(page, humanId!), firstPage = nativeFacts(before.project).pages[0]
      const titles = firstPage.textIds.map(id => ({ id, name: before.project.instances[id].name,
        data: textComponentDataSchema.parse(before.project.instances[id].data), frame: before.project.instances[id].frame }))
      const title = titles.find(item => /title|标题/i.test(item.name ?? ''))
        ?? titles.find(item => plainDocumentText(item.data.content).trim() === '校园节水行动')
        ?? titles.sort((a, b) => b.data.appearance.fontSize - a.data.appearance.fontSize || (a.frame?.transform[5] ?? 0) - (b.frame?.transform[5] ?? 0))[0]
      expect(title, 'the current UI draft has a native editable first-page title').toBeDefined()
      const beforeTitle = plainDocumentText(title!.data.content), titleId = title!.id
      Object.assign(facts.humanContinuation, { documentId: humanId, pageId: firstPage.id, titleId, beforeTitle, baseline: 'current-ui-document-session', recovered: before.recovered }); persist()
      const firstButton = humanEditor.getByTestId(`scene-item-${firstPage.id}`)
      await firstButton.click(); await expect(firstButton).toHaveAttribute('aria-current', 'page')
      const titleObject = humanEditor.locator(`.canvas-stage--authoring [data-component-instance=${JSON.stringify(titleId)}] [data-text-component-content]`).filter({ visible: true }).first()
      await expect(titleObject).toBeVisible(); facts.timings.humanOpenMs = Date.now() - openStarted
      const titleText = (project: CourseProjectV10) => plainDocumentText(textComponentDataSchema.parse(project.instances[titleId].data).content)
      expect(titleText(before.project)).toBe(beforeTitle); expect(beforeTitle).not.toBe(humanTitle)
      const bounds = await titleObject.boundingBox(); if (!bounds) throw new Error('The retained native title has no real painted bounds')
      facts.humanContinuation.before = { revision: before.revision, dirty: before.dirty, history: before.history, title: beforeTitle, bounds }; persist()
      await page.mouse.dblclick(bounds.x + Math.min(60, bounds.width / 2), bounds.y + bounds.height / 2)
      const textEditor = page.locator('[data-component-professional-editor] [contenteditable="true"]').filter({ visible: true }).first()
      await expect(textEditor).toBeVisible(); await textEditor.click(); await page.keyboard.press('Control+a')
      await page.keyboard.insertText(humanTitle); await page.keyboard.press('Control+Enter')
      await expect.poll(async () => titleText((await readAuthor(page!, humanId!)).project)).toBe(humanTitle)
      await expect(textEditor).toBeHidden()
      const edited = await readAuthor(page, humanId!)
      await page.keyboard.press('Control+z')
      await expect.poll(async () => titleText((await readAuthor(page!, humanId!)).project)).toBe(beforeTitle)
      const undone = await readAuthor(page, humanId!)
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(async () => titleText((await readAuthor(page!, humanId!)).project)).toBe(humanTitle)
      const redone = await readAuthor(page, humanId!)
      facts.humanContinuation.history = { before: before.history, edited: edited.history, undone: undone.history, redone: redone.history }
      facts.humanContinuation.revisions = { before: before.revision, edited: edited.revision, undone: undone.revision, redone: redone.revision }
      facts.humanContinuation.status = 'edited-undone-redone'; persist()
      await app.evaluate(({ app }, id) => {
        const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/package.json`), owner = load('./dist-electron/main/workbench/documentHost.js').documentHost()
        ;(globalThis as any).__g15SaveUnsubscribe?.(); (globalThis as any).__g15SaveFacts = []
        ;(globalThis as any).__g15SaveUnsubscribe = owner.subscribeSaves((fact: any) => { if (fact.documentId === id) (globalThis as any).__g15SaveFacts.push(structuredClone(fact)) })
      }, humanId!)
      const saveStarted = Date.now()
      await humanEditor.getByRole('button', { name: '保存', exact: true }).click()
      await expect.poll(async () => app!.evaluate(() => (globalThis as any).__g15SaveFacts.findLast((fact: any) => fact.status === 'saved' || fact.status === 'failed')?.status ?? null)).not.toBeNull()
      facts.humanContinuation.saveFacts = await app.evaluate(() => (globalThis as any).__g15SaveFacts)
      expect(facts.humanContinuation.saveFacts.map((fact: any) => fact.status)).toEqual(['saving', 'saved'])
      expect(facts.humanContinuation.saveFacts[1].saveId).toBe(facts.humanContinuation.saveFacts[0].saveId)
      await expect.poll(async () => { const state = await readAuthor(page!, humanId!); return !state.dirty && !state.saving }).toBe(true)
      const humanSaved = await readAuthor(page, humanId!), humanDisk = openCourseProjectArchive(new Uint8Array(readFileSync(filename)))
      expect(titleText(humanDisk.project)).toBe(humanTitle); expect(humanDisk.project).toEqual(humanSaved.project)
      facts.timings.humanSaveMs = Date.now() - saveStarted
      const screenshot = join(attempt, 'human-title-saved.png'); await humanEditor.screenshot({ path: screenshot })
      facts.humanContinuation.saved = { title: titleText(humanDisk.project), revision: humanSaved.revision, dirty: humanSaved.dirty, saving: humanSaved.saving, history: humanSaved.history, screenshot }
      facts.humanContinuation.status = 'saved-before-ai-followup'; persist()
      await page.getByRole('button', { name: '返回工作台', exact: true }).click()
      await expect(assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })).toBeVisible()
    }
    await page.evaluate(() => { (window as any).__g15RunUnsubscribe?.(); (window as any).__g15RunEvents = []; (window as any).__g15RunUnsubscribe = window.desktopAPI.execution!.subscribe(event => (window as any).__g15RunEvents.push({ runId: event.runId, conversationId: event.conversationId, type: event.type, time: event.time })) })
    facts.phase = 'main-assistant-real-request'; facts.startedAt = new Date().toISOString(); persist()
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(prompt); await assistant.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(async () => runId = await page!.evaluate(() => (window as any).__g15RunEvents.find((event: any) => event.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
    facts.runId = runId; persist()
    try {
      await expect.poll(async () => { const run = await page!.evaluate(id => window.desktopAPI.execution!.run(id), runId); return run && terminal.has(run.status) ? run.status : null }, { timeout: 900000, intervals: [1000, 2000] }).not.toBeNull()
    } finally { try { await captureRun() } catch (error) { facts.captureFailure = error instanceof Error ? error.message : String(error); persist() } }
    facts.finishedAt = new Date().toISOString(); facts.artifacts = inventory(workspace)
    facts.processMetrics.afterCreation = await app.evaluate(({ app }) => app.getAppMetrics().map(value => ({ pid: value.pid, type: value.type, memory: value.memory, cpu: value.cpu }))); persist()
    const main = facts.runs.find((run: any) => run.runId === runId), tools = facts.runs.flatMap((run: any) => run.tools)
    expect.soft(main?.status, 'main assistant terminal status; retain any partial artifacts for a real follow-up').toBe('completed')
    expect.soft(main?.input.permission).toBe('workspace'); expect.soft(main?.input.fileContext?.officeCard).toBeUndefined()
    expect(facts.runs.every((run: any) => run.input.selection.provider === 'openai' && run.input.selection.protocol === 'chatgpt-responses' && run.input.selection.oauth === true && run.input.selection.model === 'gpt-6-luna')).toBe(true)
    expect(main.input.selection.parameters).toEqual({ reasoning: { effort: 'high' } })
    expect.soft(facts.runs.flatMap((run: any) => run.requests).length).toBeGreaterThan(0)
    expect(facts.runs.flatMap((run: any) => run.requests).every((request: any) => (!request.selection || request.selection.provider === 'openai' && request.selection.model === 'gpt-6-luna') && (!request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel)))).toBe(true)
    expect.soft(tools.some((tool: any) => tool.name === 'skills.read' && tool.result?.kind === 'read')).toBe(true)
    expect.soft(tools.some((tool: any) => tool.name === 'file.read' && JSON.stringify(tool.input).includes(sourceName) && tool.result?.kind === 'read')).toBe(true)
    expect.soft(tools.some((tool: any) => tool.name === 'compute.run' && tool.result?.kind === 'read')).toBe(true)
    const computeJobs = new Set(tools.filter((tool: any) => tool.name === 'compute.run' && tool.result?.kind === 'read').map((tool: any) => tool.result.data.job).filter((job: unknown) => typeof job === 'string'))
    const readyComputations = tools.filter((tool: any) => {
      if (tool.result?.kind !== 'read') return false
      const data = tool.result.data
      if (!data || typeof data !== 'object') return false
      const snapshot = data.snapshot ?? data, job = data.job ?? data.jobId ?? snapshot.job ?? snapshot.jobId
      return computeJobs.has(job) && snapshot.status === 'ready' && snapshot.stopped !== true
    })
    facts.readyComputations = readyComputations; expect.soft(readyComputations.length, 'a real compute receipt must reach ready, not only start').toBeGreaterThan(0)
    expect.soft(tools.filter((tool: any) => ['image.generate', 'image.edit', 'local.run', 'delegate.start', 'delegate.agent', 'delegate.readonly', 'delegate.resume', 'ask_user'].includes(tool.name))).toHaveLength(0)
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(csv, 'utf8')); expect(existsSync(filename), 'the actual model must create the requested GLX; the harness never authors a replacement').toBe(true)
    const archive = openCourseProjectArchive(new Uint8Array(readFileSync(filename))), native = nativeFacts(archive.project)
    writeFileSync(join(attempt, 'generated-original.glx'), readFileSync(filename))
    facts.generated = { bytes: statSync(filename).size, sha256: sha256(readFileSync(filename)), project: archive.project, resources: resourceHashes(archive.resources), native }; persist()
    facts.phase = 'gui-open-and-page-capture'
    const openStarted = Date.now()
    await m20Row(page, outputName).dblclick()
    const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
    await expect(editor()).toBeVisible({ timeout: 45000 })
    const documentId = await editor().getAttribute('data-document-id'); expect(documentId).toBeTruthy()
    facts.timings.openMs = Date.now() - openStarted
    const author = async () => readAuthor(page!, documentId!)
    const goPage = async (id: string) => { const button = editor().getByTestId(`bottom-scene-${id}`).locator('.bottom-scene-card__main'); await button.click(); await expect(button).toHaveAttribute('aria-current', 'page') }
    const photographPages = async (phase: string, project: CourseProjectV10) => {
      for (const [index, id] of project.rootIds.entries()) { await goPage(id); const path = join(attempt, `${phase}-page-${index + 1}.png`); await editor().screenshot({ path }); facts.screenshots.push({ phase, page: index + 1, rootId: id, path, visualPass: null }); persist() }
    }
    await photographPages('hot', archive.project)
    const required = assertNativeQuality(native)
    expect(existsSync(sourceNote), 'the model must provide the short source explanation').toBe(true)
    facts.sourceNote = readFileSync(sourceNote, 'utf8'); expect(facts.sourceNote).toContain(sourceName); expect(facts.sourceNote).toMatch(/虚构|虚拟|样例/); expect(facts.sourceNote).toContain('升'); expect(facts.sourceNote).toMatch(/总量|总用水|加权|节水总/)
    await goPage(archive.project.rootIds[1])
    for (const [kind, id] of [['chart', required.chartId], ['table', required.tableId]]) await expect.poll(async () => !!await visibleInFrames(page!, `svg[data-native-${kind}-id="${id}"]`), { timeout: 15000 }).toBe(true)
    facts.phase = 'gui-save'
    // A clean document is already dirty=false before its explicit Save starts.
    // Observe that real writer's terminal receipt before freezing disk bytes.
    await app.evaluate(({ app }, id) => {
      const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/package.json`)
      const owner = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      ;(globalThis as any).__g15SaveFacts = []
      ;(globalThis as any).__g15SaveUnsubscribe?.()
      ;(globalThis as any).__g15SaveUnsubscribe = owner.subscribeSaves((fact: any) => {
        if (fact.documentId === id) (globalThis as any).__g15SaveFacts.push(structuredClone(fact))
      })
    }, documentId!)
    const saveStarted = Date.now()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => app!.evaluate(() => (globalThis as any).__g15SaveFacts.findLast((fact: any) => fact.status === 'saved' || fact.status === 'failed')?.status ?? null)).not.toBeNull()
    facts.guiSaveFacts = await app.evaluate(() => (globalThis as any).__g15SaveFacts)
    expect(facts.guiSaveFacts.map((fact: any) => fact.status)).toEqual(['saving', 'saved'])
    expect(facts.guiSaveFacts.at(-1)?.status).toBe('saved')
    expect(facts.guiSaveFacts[1].saveId).toBe(facts.guiSaveFacts[0].saveId)
    await expect.poll(async () => { const state = await author(); return !state.dirty && !state.saving }).toBe(true)
    const hot = await author(), savedBytes = readFileSync(filename), saved = openCourseProjectArchive(new Uint8Array(savedBytes))
    facts.timings.saveMs = Date.now() - saveStarted
    writeFileSync(join(attempt, 'explicitly-saved.glx'), savedBytes)
    expect(hot.project).toEqual(saved.project); expect(hot.resources).toEqual(resourceHashes(saved.resources))
    facts.saved = { sha256: sha256(savedBytes), bytes: savedBytes.length, revision: hot.revision, dirty: hot.dirty, native: nativeFacts(saved.project), resources: resourceHashes(saved.resources) }; persist()
    const exercise = async (phase: string) => {
      const interactionStarted = Date.now()
      await goPage(saved.project.rootIds[2]); const chrome = editor().getByTestId('course-try-run-chrome'); await chrome.getByRole('button', { name: '试运行', exact: true }).click()
      await expect.poll(async () => !!await visibleInFrames(page!, 'button[aria-label="14%"]'), { timeout: 15000 }).toBe(true)
      const found = await visibleInFrames(page!, 'button[aria-label="14%"]'); if (!found) throw new Error('The authored answer button disappeared before the real click')
      for (const option of ['14%', '15%', '20%', '10%']) await expect(found.frame.getByRole('button', { name: option, exact: true })).toBeVisible()
      const beforeFeedback = await found.frame.getByRole('status').allTextContents()
      expect(beforeFeedback.join('\n'), 'answers remain undisclosed before a real click').not.toMatch(/14\s*[%％]/)
      const pointerChain = await clickAuthored(page!, found.frame, found.locator)
      const feedback = found.frame.getByRole('status').filter({ hasText: /14\s*[%％]/ }); await expect(feedback).toBeVisible()
      const text = await feedback.innerText(), normalized = text.replace(/[,，\s]/g, '')
      for (const number of ['9000', '7740', '1260']) expect(normalized).toContain(number)
      expect(text).toMatch(/总量|加权|权重/); expect(text).toMatch(/基数|不同|不等|加权|权重/); expect(text).toMatch(/平均/)
      const path = join(attempt, `${phase}-page-3-answer.png`); await editor().screenshot({ path }); facts.screenshots.push({ phase, page: 3, interaction: true, path, visualPass: null })
      facts[`${phase}Interaction`] = { actualPointer: true, pointerChain, beforeFeedback, feedback: text }; persist()
      await chrome.getByRole('button', { name: '编辑', exact: true }).click()
      const after = await author(); expect(after.project).toEqual(hot.project); expect(after.revision).toBe(hot.revision); expect(after.dirty).toBe(false); expect(after.resources).toEqual(hot.resources)
      writeFileSync(join(attempt, `${phase}-after-interaction.glx`), readFileSync(filename))
      expect(await app!.evaluate(() => (globalThis as any).__g15SaveFacts)).toEqual(facts.guiSaveFacts)
      expect(sha256(readFileSync(filename))).toBe(facts.saved.sha256)
      facts.timings[`${phase}InteractionMs`] = Date.now() - interactionStarted; persist()
    }
    facts.phase = 'hot-real-interaction'; await exercise('hot')
    await page.getByRole('button', { name: `关闭 ${outputName}`, exact: true }).click(); await expect(page.locator('.workspace-document-tabs').getByRole('tab', { name: new RegExp('^校园节水行动\\.glx') })).toHaveCount(0)
    await closeM20(app); app = undefined; facts.phase = 'cold-pid'; persist()
    ;({ app, page } = await launch()); facts.pids.push(app.process().pid); expect(facts.pids[1]).not.toBe(facts.pids[0]); page.on('pageerror', error => facts.errors.push(error.message))
    facts.coldRuntime = await runtimeIdentity(app)
    for (const property of ['packaged', 'execPath', 'appPath', 'userData', 'buildInfo', 'buildInfoPath', 'buildInfoSha256']) expect(facts.coldRuntime[property], `same runtime build on cold PID: ${property}`).toEqual(facts.runtime[property])
    persist()
    await chooseM20Workspace(app, page, workspace); const coldOpenStarted = Date.now()
    await m20Row(page, outputName).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    const coldId = await editor().getAttribute('data-document-id'); expect(coldId).toBeTruthy()
    // Document sessions have new IDs in the cold process; the public author
    // comparison resolves the current visible editor for this phase.
    const cold = await readAuthor(page, coldId!)
    facts.timings.coldOpenMs = Date.now() - coldOpenStarted
    expect(cold.project).toEqual(saved.project); expect(cold.dirty).toBe(false); expect(cold.resources).toEqual(resourceHashes(saved.resources))
    facts.cold = { documentId: coldId, revision: cold.revision, dirty: cold.dirty, sha256: sha256(readFileSync(filename)), resources: cold.resources }
    await photographPages('cold', cold.project)
    // Run the same actual interaction with the cold document's owner ID.
    const coldInteractionStarted = Date.now()
    await goPage(saved.project.rootIds[2]); const coldChrome = editor().getByTestId('course-try-run-chrome'); await coldChrome.getByRole('button', { name: '试运行', exact: true }).click()
    await expect.poll(async () => !!await visibleInFrames(page!, 'button[aria-label="14%"]'), { timeout: 15000 }).toBe(true)
    const coldFound = await visibleInFrames(page!, 'button[aria-label="14%"]'); if (!coldFound) throw new Error('The cold authored answer button disappeared before the real click')
    const coldBefore = await coldFound.frame.getByRole('status').allTextContents(); expect(coldBefore.join('\n')).not.toMatch(/14\s*[%％]/)
    const coldPointerChain = await clickAuthored(page, coldFound.frame, coldFound.locator), coldFeedback = coldFound.frame.getByRole('status').filter({ hasText: /14\s*[%％]/ })
    await expect(coldFeedback).toBeVisible(); const coldText = await coldFeedback.innerText()
    for (const number of ['9000', '7740', '1260']) expect(coldText.replace(/[,，\s]/g, '')).toContain(number)
    expect(coldText).toMatch(/总量|加权|权重/); expect(coldText).toMatch(/平均/)
    const coldImage = join(attempt, 'cold-page-3-answer.png'); await editor().screenshot({ path: coldImage }); facts.screenshots.push({ phase: 'cold', page: 3, interaction: true, path: coldImage, visualPass: null }); facts.coldInteraction = { actualPointer: true, pointerChain: coldPointerChain, beforeFeedback: coldBefore, feedback: coldText }
    await coldChrome.getByRole('button', { name: '编辑', exact: true }).click()
    const coldAfter = await readAuthor(page, coldId!)
    expect(coldAfter.dirty).toBe(false); expect(coldAfter.revision).toBe(cold.revision); expect(coldAfter.project).toEqual(cold.project); expect(coldAfter.resources).toEqual(cold.resources)
    expect(sha256(readFileSync(filename))).toBe(facts.saved.sha256); expect(sha256(readFileSync(sourcePath))).toBe(sourceHash); expect(facts.errors).toEqual([])
    facts.timings.coldInteractionMs = Date.now() - coldInteractionStarted
    if (facts.humanContinuation) {
      const titleAfterAi = plainDocumentText(textComponentDataSchema.parse(coldAfter.project.instances[facts.humanContinuation.titleId].data).content)
      expect(titleAfterAi, 'the real AI continuation and cold save preserve the human native title').toBe(humanTitle)
      facts.humanContinuation.afterAiColdOpen = { title: titleAfterAi, revision: coldAfter.revision, dirty: coldAfter.dirty, history: coldAfter.history }
      facts.humanContinuation.status = 'human-title-preserved-after-ai-and-cold-open'
    }
    facts.processMetrics.afterColdInteraction = await app.evaluate(({ app }) => app.getAppMetrics().map(value => ({ pid: value.pid, type: value.type, memory: value.memory, cpu: value.cpu })))
    facts.status = info.errors.length ? 'failed' : 'structural-numeric-interaction-save-cold-passed'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && settingsClosed && !page.isClosed()) { const path = join(attempt, 'failure.png'); await page.screenshot({ path, fullPage: true }).catch(() => undefined); facts.failureScreenshot = path }
    throw error
  } finally {
    facts.artifacts = inventory(workspace); facts.sourceUnchanged = existsSync(sourcePath) && sha256(readFileSync(sourcePath)) === sourceHash; facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    await info.attach('G15 actual provider and artifact evidence', { path: join(attempt, 'evidence.json'), contentType: 'application/json' })
    if (app) await closeM20(app)
  }
})
