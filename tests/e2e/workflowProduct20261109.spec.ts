import { test, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import type { WorkflowDefinition, WorkflowState } from '../../src/shared/workbench/workflow'
import type { OfficeContentInspection } from '../../src/shared/workbench/officeFiles'
import { assertActualOfficeRunModel, configureActualOfficeModel } from './helpers/actualOfficeModel'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { expectXlsxPreservedParts } from './helpers/xlsxPreservation'

// Opt-in product observations. Fixtures are prepared by software; only the real
// product assistant authors the requested changes and result file. No fallback,
// automatic re-submission, external agent or test-authored repair is available.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const root = resolve(__dirname, '../..')
const selection = { model: 'gpt-6-luna' as const, effort: 'high' as const }
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
const safeSelection = (value: any) => value && ({ model: value.model, parameters: value.parameters,
  connection: { id: value.connection.id, revision: value.connection.revision, provider: value.connection.provider,
    protocol: value.connection.protocol, auth: { kind: value.connection.auth.kind } } })

function accounting(runs: any[], events: any[]) {
  const requests = runs.flatMap(run => run.requests), tools = runs.flatMap(run => run.tools)
  const usage = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'].map(field => {
    const known = requests.filter(request => Number.isFinite(request.usage?.[field]))
    return [field, { knownSubtotal: requests.length === 0 ? 0 : known.length ? known.reduce((sum, request) => sum + request.usage[field], 0) : null,
      knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]
  }))
  const intervals = runs.map(run => ({ runId: run.runId, createdAt: run.createdAt,
    endedAt: events.findLast(event => event.runId === run.runId && event.type === 'run.end')?.time ?? null }))
  return { runCount: runs.length, requests: requests.length, tools: tools.length, usage, intervals,
    failedRequests: requests.filter(request => request.state === 'failed').length,
    missingUsageRequests: requests.filter(request => !request.usage).length,
    unfinishedRequests: requests.filter(request => request.state === 'sending').length,
    toolErrors: tools.filter(tool => tool.result?.kind === 'error').length,
    rejectedOperations: tools.filter(tool => ['rejected', 'conflict', 'failed'].includes(tool.result?.result?.status)).length,
    unknownOutcomes: tools.filter(tool => tool.result?.data?.commit === 'unknown' || tool.result?.result?.status === 'unknown').length,
    actualModels: [...new Set(requests.map(request => request.actualModel).filter(Boolean))],
    purposes: Object.fromEntries([...new Set(requests.map(request => request.kind ?? 'conversation'))]
      .map(kind => [kind, requests.filter(request => (request.kind ?? 'conversation') === kind).length])),
    wallMs: intervals.length && intervals.every(interval => interval.endedAt !== null)
      ? Math.max(...intervals.map(interval => interval.endedAt!)) - Math.min(...intervals.map(interval => interval.createdAt)) : null,
    boundary: 'Original run.end events, not updatedAt. All observed parent/child requests and internal retries remain counted. Cache/reasoning are subsets; missing usage is unknown; monetary cost is not inferred.' }
}

function experiment(caseName: 'office' | 'analysis', info: TestInfo) {
  const base = resolve(process.env.GUOLING_WORKFLOW_OUTPUT_BASE || 'output/workflow-product-20261109')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, caseName + '-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const runtimeRoot = resolve(process.env.GUOLING_WORKFLOW_RUNTIME_ROOT || root)
  const evidence = join(directory, 'evidence.json'), fixture = { directory, workspace, profile }
  const modelTimeoutMs = Number(process.env.GUOLING_WORKFLOW_MODEL_TIMEOUT_MS || 900000)
  if (!Number.isSafeInteger(modelTimeoutMs) || modelTimeoutMs < 1000) throw new Error('Invalid workflow model timeout')
  const facts: any = { caseName, directory, workspace, profile, runtimeRoot, status: 'preparing', startedAt: Date.now(),
    configuration: { ...selection, nativeConcurrency: 1, oauth: true, compression: { model: 'gpt-6-luna', effort: 'low' } },
    submittedPrompts: 0, automaticResubmission: false, runs: [], jobs: [], events: [], screenshots: [], pageErrors: [],
    firstQualifiedAt: null, qualificationBoundary: 'Final candidate is checked after natural completion. No continuously observed T1 is claimed.',
    acceptanceBoundary: 'Workflow progression, real tool effects, save/cold reopen and business correctness are separate observations.' }
  let app: ElectronApplication | undefined, page: Page | undefined, collecting = false
  const persist = () => json(evidence, facts)
  const capture = async () => {
    if (!collecting || !app || !page || page.isClosed()) return
    facts.events = await page.evaluate(() => (window as any).__workflowProductEvents ?? [])
    const ids = new Set<string>([facts.rootRunId, ...facts.events.map((event: any) => event.runId), ...facts.runs.map((run: any) => run.runId)].filter(Boolean))
    let added = true
    while (added) {
      const jobs = await app.evaluate(async ({ app }, ids) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        return load('./dist-electron/main/workbench/workbenchToolServices.js').workbenchDelegationService().listNative(ids)
      }, [...ids])
      facts.jobs = [...new Map([...facts.jobs, ...jobs].map((job: any) => [job.jobId, job])).values()]
      added = false
      for (const job of jobs) if (job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); added = true }
    }
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), [...ids])
    facts.runs = records.filter(Boolean).map((run: any) => ({ ...run, input: { ...run.input,
      selection: safeSelection(run.input.selection), compressionSelection: safeSelection(run.input.compressionSelection),
      visionSelection: safeSelection(run.input.visionSelection) } }))
    for (const run of facts.runs) json(join(directory, 'run-' + run.runId + '.json'), run)
    facts.accounting = { tree: accounting(facts.runs, facts.events),
      parent: accounting(facts.runs.filter((run: any) => run.runId === facts.rootRunId), facts.events),
      children: accounting(facts.runs.filter((run: any) => run.runId !== facts.rootRunId), facts.events) }
    json(join(directory, 'execution-events.json'), facts.events); persist()
  }
  const launch = async (withModel: boolean) => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (withModel) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20(fixture, { visible: true, runtimeRoot, windowTimeoutMs: 90000,
      ...(withModel ? { oauthModel: selection.model, oauthEffort: selection.effort, oauthNativeConcurrency: 1 } : {}) })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.pageErrors.push({ at: Date.now(), message: error.message }); persist() })
    const runtime = await app!.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, appPath: app.getAppPath(), userData: app.getPath('userData'),
        buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO }
    })
    expect(resolve(runtime.appPath).toLowerCase()).toBe(runtimeRoot.toLowerCase())
    const expectedBuild = process.env.GUOLING_WORKFLOW_EXPECTED_BUILD_ID
    if (!expectedBuild) throw new Error('Freeze the expected built application before real workflow acceptance')
    expect(runtime.buildInfo.buildId).toBe(expectedBuild)
    facts.launches ??= []; facts.launches.push({ ...runtime, withModel, at: Date.now() }); persist()
    await chooseM20Workspace(app!, page!, workspace)
    if (withModel) {
      facts.modelConfiguration = await configureActualOfficeModel(page!, selection.effort, selection.model)
      const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
      await assistant.getByRole('button', { name: /^权限：/ }).click()
      await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
      await page!.evaluate(() => {
        ;(window as any).__workflowProductEvents = []
        window.desktopAPI.execution!.subscribe(event => (window as any).__workflowProductEvents.push({ observedAt: Date.now(), ...event }))
      })
      collecting = true
    }
    return runtime
  }
  const submitted = (prompt: string) => {
    if (facts.submittedPrompts) throw new Error('Only one model submission is allowed in each independent workflow case')
    facts.prompt = prompt; facts.promptSha256 = sha(prompt); facts.submissionAttemptedAt = Date.now()
    facts.submittedPrompts = 1; facts.status = 'model-running'; persist()
  }
  const settle = async () => {
    await expect.poll(async () => {
      await capture()
      facts.rootRunId ??= facts.runs.find((run: any) => !run.delegatedBy)?.runId
      const run = facts.runs.find((run: any) => run.runId === facts.rootRunId)
      return run && terminal.has(run.status) ? run.status : null
    }, { timeout: modelTimeoutMs, intervals: [1000, 2000] }).not.toBeNull()
    await expect.poll(async () => { await capture(); return facts.runs.every((run: any) => terminal.has(run.status)
      && run.requests.every((request: any) => request.state !== 'sending') && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state)))
      && facts.jobs.every((job: any) => job.terminal)
    }, { timeout: 45000, intervals: [500, 1000] }).toBe(true)
    const run = facts.runs.find((run: any) => run.runId === facts.rootRunId)
    facts.modelResult = { status: run.status, rootRunId: run.runId, createdAt: run.createdAt,
      endedAt: facts.events.findLast((event: any) => event.runId === run.runId && event.type === 'run.end')?.time ?? null,
      observedSettledAt: Date.now() }
    facts.workflow = run.workflow ?? null; persist()
    expect(facts.modelResult.endedAt, 'The original terminal event is required for model elapsed time').not.toBeNull()
    expect(run.status, 'Retain the first model outcome; do not re-submit a failed workflow').toBe('completed')
    for (const record of facts.runs) assertActualOfficeRunModel(record, selection)
    collecting = false; persist(); return run
  }
  const screenshot = async (label: string) => {
    const path = join(directory, label + '.png'); await page!.screenshot({ path, fullPage: true })
    facts.screenshots.push({ label, path, at: Date.now() }); persist()
  }
  const close = async () => {
    if (app) await closeM20(app)
    app = undefined; page = undefined
    facts.oauthIsolation = readdirSync(directory).filter(name => name.startsWith('oauth-bootstrap-')).flatMap(name => {
      const path = join(directory, name, 'evidence.json')
      return existsSync(path) ? [{ path, ...JSON.parse(readFileSync(path, 'utf8')) }] : []
    })
    persist()
  }
  const failed = async (error: unknown) => {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(error => { facts.observerFailure = String(error) })
    if (page && !page.isClosed()) await screenshot('failure').catch(() => undefined)
    const pending = facts.runs.filter((run: any) => !terminal.has(run.status)).map((run: any) => run.runId)
    if (pending.length && page) {
      facts.cleanupStop = { runIds: pending, at: Date.now(), reason: 'Stop owned unfinished runs after observer failure; preserve original evidence and do not replay.' }
      await page.evaluate(async ids => { for (const id of ids) await window.desktopAPI.execution!.stop(id) }, pending).catch(() => undefined)
      await capture().catch(() => undefined)
    }
    persist()
  }
  const finish = async () => {
    try { await close() }
    catch (error) { facts.status = 'failed'; facts.closeFailure = String(error); throw error }
    finally { facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
      await info.attach('workflow product evidence', { path: evidence, contentType: 'application/json' }) }
  }
  persist()
  return { directory, workspace, profile, modelTimeoutMs, facts, persist, launch, submitted, settle, screenshot, close, failed, finish,
    get page() { if (!page) throw new Error('Application is not launched'); return page } }
}

const cell = (inspection: OfficeContentInspection, sheet: string, address: string) => {
  if (inspection.format !== 'xlsx') throw new Error('Expected XLSX inspection')
  return inspection.sheets.find(value => value.name === sheet)?.cells.find(value => value.cell === address)
}
async function officeState(page: Page, path: string) {
  return page.evaluate(async path => {
    const value = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!value?.inspection || !value.history) throw new Error('Missing real Office draft or History')
    return { inspection: value.inspection, history: value.history, draftDirty: value.draftDirty }
  }, path)
}
function assertWorkbook(inspection: OfficeContentInspection) {
  expect(cell(inspection, 'Data', 'B2')?.value).toBe(6)
  expect(cell(inspection, 'Data', 'C2')?.value).toBe(28)
  expect(cell(inspection, 'Data', 'B3')?.value).toBe(2)
  expect(cell(inspection, 'Data', 'E2')?.value).toBe('已按新批次调整')
  expect(cell(inspection, 'Data', 'C4')?.value, 'Unsaved human contribution survives AI editing').toBe(137)
  expect(cell(inspection, 'Data', 'D2')).toMatchObject({ value: 168, formula: 'B2*C2' })
  expect(cell(inspection, 'Data', 'D3')).toMatchObject({ value: 80, formula: 'B3*C3' })
  expect(cell(inspection, 'Data', 'D4')).toMatchObject({ value: 137, formula: 'B4*C4' })
  expect(cell(inspection, 'Data', 'D5')).toMatchObject({ value: 385, formula: 'SUM(D2:D4)' })
  expect(cell(inspection, 'Notes', 'B2')).toMatchObject({ value: 385, formula: 'Data!D5' })
  expect(cell(inspection, 'Notes', 'B1')?.value).toBe('人工确认，保留此说明')
}

test('Workflow product 20261109: office', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_WORKFLOW_REAL_API !== '1' || process.env.GUOLING_WORKFLOW_CASE !== 'office', 'Explicit one-case Luna High OAuth opt-in')
  const e = experiment('office', info), name = '维修物资.xlsx', file = join(e.workspace, name)
  test.setTimeout(e.modelTimeoutMs + 300000)
  const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', header: true, rows: [['项目', '数量', '单价', '小计', '备注'],
      ['传感器', 4, 25, { formula: 'B2*C2' }, '原批次'], ['工具包', 3, 40, { formula: 'B3*C3' }, '保留此行说明'],
      ['人工预留', 1, 120, { formula: 'B4*C4' }, '人工确认'], ['合计', null, null, { formula: 'SUM(D2:D4)' }]] },
    { name: 'Notes', rows: [['说明', '人工确认，保留此说明'], ['总额', { formula: 'Data!D5' }]] },
  ] })
  writeFileSync(file, original.bytes); writeFileSync(join(e.directory, 'original.xlsx'), original.bytes)
  e.facts.fixture = { file, originalSha256: sha(original.bytes), dataOrigin: 'Synthetic software fixture; no real user workbook is modified.' }; e.persist()
  try {
    const warm = await e.launch(true)
    await m20Row(e.page, name).dblclick()
    const editor = e.page.locator('.office-sheet-editor').filter({ visible: true })
    await expect(editor.getByRole('switch', { name: '自动保存', exact: true })).not.toBeChecked()
    await editor.getByRole('button', { name: 'Data', exact: true }).click()
    const human = e.page.getByRole('textbox', { name: 'Data!C4', exact: true })
    await expect(human).toBeEditable({ timeout: 45000 }); await human.fill('137'); await human.press('Enter')
    await expect(editor).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => cell((await officeState(e.page, file)).inspection, 'Data', 'C4')?.value).toBe(137)
    const before = await officeState(e.page, file); e.facts.humanDraft = before; e.persist()
    expect(before.draftDirty).toBe(true); expect(readFileSync(file)).toEqual(Buffer.from(original.bytes))
    await human.click()
    await e.page.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = e.page.getByRole('dialog', { name: /^AI 修改：/ })
    await expect(card.getByRole('checkbox', { name: '仅修改此选区', exact: true })).not.toBeChecked()
    const prompt = '请使用版本 2 的自定义工作流，依次连接 office.inspect、office.edit、office.inspect 三个工具节点，完成这份已有维修物资预算表的修改：先理解当前人工草稿与保留边界，再修改，最后核对真实结果。Data 中传感器数量改为6、单价改为28；工具包数量改为2、单价保持；传感器行备注改为“已按新批次调整”。保留人工预留金额、所有既有小计/合计公式、跨表总额公式和无关说明，核对公式随数据重算。直接在当前打开的工作簿草稿中修改，用正式 Office 读取和编辑能力；本轮不要保存或另存，留给我检查后手动保存。不要联网，不调用外部Agent或其他模型，不改其他文件。'
    await card.getByRole('textbox', { name: 'AI 修改要求', exact: true }).fill(prompt)
    e.submitted(prompt); await card.getByRole('button', { name: '发送', exact: true }).click()
    const run = await e.settle(), workflow = run.workflow as WorkflowState | undefined
    expect(run.tools.some((tool: any) => tool.call.name === 'workflow' && tool.call.input.action === 'start'
      && tool.call.input.definition?.schemaVersion === 2 && tool.result?.kind !== 'error')).toBe(true)
    expect(workflow?.status).toBe('completed'); expect(workflow?.definition.nodes).toHaveLength(3)
    const definition = workflow!.definition
    const edit = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'office.edit')!
    const inspections = definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'office.inspect')
    expect(inspections).toHaveLength(2)
    expect(inspections.some(node => dependsOn(definition, edit.id, node.id))).toBe(true)
    expect(inspections.some(node => dependsOn(definition, node.id, edit.id))).toBe(true)
    expect(definition.nodes.every(node => workflow!.nodes[node.id]?.status === 'succeeded')).toBe(true)
    for (const name of ['office.inspect', 'office.edit']) expect(run.tools.some((tool: any) => tool.call.name === name && tool.result?.kind === 'read')).toBe(true)
    expect(run.input.fileContext.officeCard.restrictToSelection).toBe(false)
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    const after = await officeState(e.page, file); assertWorkbook(after.inspection)
    expect(after.draftDirty).toBe(true); expect(readFileSync(file)).toEqual(Buffer.from(original.bytes))
    expect(after.history.undoDepth).toBeGreaterThan(before.history.undoDepth)
    expect(after.history.entries.some(entry => entry.actor === 'human')).toBe(true)
    expect(after.history.entries.some(entry => entry.actor === 'ai')).toBe(true)
    e.facts.afterModel = after; await e.screenshot('office-model-draft')
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect.poll(async () => (await officeState(e.page, file)).history.redoDepth).toBeGreaterThan(0)
    const undone = await officeState(e.page, file)
    expect(undone.inspection).not.toEqual(after.inspection); expect(cell(undone.inspection, 'Data', 'C4')?.value).toBe(137)
    await editor.getByRole('button', { name: '重做', exact: true }).click()
    await expect.poll(async () => (await officeState(e.page, file)).inspection).toEqual(after.inspection)
    e.facts.history = { before: before.history, after: after.history, undone: undone.history, redoRestoredExactInspection: true }
    const saveStartedAt = Date.now()
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    await expect.poll(async () => (await officeState(e.page, file)).draftDirty).toBe(false)
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'xlsx'); assertWorkbook(saved)
    const dataPart = saved.format === 'xlsx' ? saved.sheets.find(sheet => sheet.name === 'Data')!.part! : ''
    expectXlsxPreservedParts(unzipSync(original.bytes), unzipSync(savedBytes), [dataPart])
    e.facts.saved = { path: file, sha256: sha(savedBytes), startedAt: saveStartedAt, observedCompletedAt: Date.now(),
      completionBasis: 'Explicit UI Save, user-visible saved state, settled draft and independently inspected disk bytes.', inspection: saved }
    await e.screenshot('office-saved'); e.persist(); await e.close()
    const cold = await e.launch(false); expect(cold.pid).not.toBe(warm.pid)
    await m20Row(e.page, name).dblclick()
    const reopened = await officeState(e.page, file)
    expect(reopened.inspection).toEqual(saved); expect(reopened.draftDirty).toBe(false)
    expect(reopened.history.undoDepth).toBeGreaterThan(0)
    expect(sha(readFileSync(file))).toBe(e.facts.saved.sha256)
    e.facts.cold = { pid: cold.pid, ordinaryOpen: true, privateSessionOffline: true, inspection: reopened.inspection, history: reopened.history }
    await e.screenshot('office-cold'); expect(e.facts.pageErrors).toEqual([])
    e.facts.status = 'passed'; e.facts.qualifiedAt = Date.now(); e.persist()
  } catch (error) { await e.failed(error); throw error }
  finally { await e.finish() }
})

function dependsOn(definition: WorkflowDefinition, nodeId: string, dependency: string, seen = new Set<string>()): boolean {
  if (seen.has(nodeId)) return false
  seen.add(nodeId)
  return (definition.nodes.find(node => node.id === nodeId)?.needs ?? []).some(id => id === dependency || dependsOn(definition, id, dependency, seen))
}
function hasOutputReference(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (Object.hasOwn(value, '$ref')) return true
  return Object.values(value).some(hasOutputReference)
}

test('Workflow product 20261109: analysis', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_WORKFLOW_REAL_API !== '1' || process.env.GUOLING_WORKFLOW_CASE !== 'analysis', 'Explicit one-case Luna High OAuth opt-in')
  const e = experiment('analysis', info)
  test.setTimeout(e.modelTimeoutMs + 300000)
  const inputs = { 'baseline.csv': 'station,liters\n东区,90\n西区,60\n', 'current.csv': 'station,liters\n东区,72\n西区,54\n南区,10\n' }
  for (const [name, content] of Object.entries(inputs)) writeFileSync(join(e.workspace, name), content, 'utf8')
  e.facts.fixtures = Object.entries(inputs).map(([name, content]) => ({ name, sha256: sha(content), synthetic: true })); e.persist()
  try {
    await e.launch(true)
    const assistant = e.page.getByRole('region', { name: '创作助手', exact: true })
    const prompt = '请用自定义、可按资料调整的 workflow 处理工作空间的 baseline.csv 和 current.csv；这是两份虚构站点用量资料，不需要创作课件或联网。先把两份读取放成没有彼此依赖的工具节点，让软件并行读取；下游独立 worker 节点使用同一模型消费两份结果，按站点匹配比较。若只在一份资料出现某站点，应据此调整比较范围并单列未匹配站点，不能把缺失值当0。\n请由你定义阶段与依赖：计算共同站点数、共同站点行动前/后总用量、减少量以及相对于行动前的减少比例；将分析形成的完整JSON正文作为阶段输出，后续 file.write 工具节点直接引用该输出写入 result.json，不重新手抄正文。JSON包含 scope（matched-stations）、matchedStations、beforeTotal、afterTotal、reduction、reductionRate（0到1的小数）、unmatchedStations（站点名称数组）、note（简短解释比较范围）。读回并核对写入结果即可交付。不要修改两份来源，不使用外部Agent或其他模型，不新增无关文件。'
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(prompt)
    e.submitted(prompt); await assistant.getByRole('button', { name: '发送', exact: true }).click()
    const run = await e.settle(), workflow = run.workflow as WorkflowState | undefined
    expect(run.tools.some((tool: any) => tool.call.name === 'workflow' && tool.call.input.action === 'start'
      && tool.call.input.definition && tool.result?.kind !== 'error')).toBe(true)
    expect(workflow?.status).toBe('completed')
    const definition = workflow!.definition
    const readNodes = definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'file.read'
      && run.tools.some((tool: any) => tool.callId === workflow!.nodes[node.id]?.callId
        && Object.hasOwn(inputs, basename(String(tool.call.input?.path ?? ''))) && tool.result?.kind === 'read'))
    expect(readNodes).toHaveLength(2)
    expect(dependsOn(definition, readNodes[0].id, readNodes[1].id)).toBe(false)
    expect(dependsOn(definition, readNodes[1].id, readNodes[0].id)).toBe(false)
    const analysisNodes = definition.nodes.filter(node => node.kind === 'worker' && readNodes.every(read => dependsOn(definition, node.id, read.id)))
    expect(analysisNodes.length).toBeGreaterThan(0)
    const writer = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'file.write'
      && hasOutputReference(node.call.input) && analysisNodes.some(worker => dependsOn(definition, node.id, worker.id)))
    expect(writer, 'The result is written by the dependent workflow tool node using stage output').toBeTruthy()
    const write = run.tools.find((tool: any) => tool.callId === workflow!.nodes[writer!.id]?.callId)
    expect(write?.result).toMatchObject({ kind: 'read', data: { saved: true } })
    const intervals = readNodes.map(node => ({ id: node.id, ...workflow!.nodes[node.id] }))
    expect(intervals.every(value => Number.isFinite(value.startedAt) && Number.isFinite(value.finishedAt))).toBe(true)
    const overlapMs = Math.min(...intervals.map(value => value.finishedAt!)) - Math.max(...intervals.map(value => value.startedAt!))
    expect(overlapMs, 'Both ready read nodes are dispatched before their receipts settle').toBeGreaterThanOrEqual(0)
    const file = join(e.workspace, 'result.json'); expect(existsSync(file)).toBe(true)
    const bytes = readFileSync(file), result = JSON.parse(bytes.toString('utf8'))
    // The business prompt asks for a count but does not prescribe this field's
    // type. An exact list also establishes the count; reject wrong/duplicate sites.
    if (Array.isArray(result.matchedStations)) expect([...result.matchedStations].sort()).toEqual(['东区', '西区'].sort())
    else expect(result.matchedStations).toBe(2)
    expect(result).toMatchObject({ scope: 'matched-stations', beforeTotal: 150,
      afterTotal: 126, reduction: 24, unmatchedStations: ['南区'] })
    expect(result.reductionRate).toBeCloseTo(0.16, 8)
    expect(typeof result.note).toBe('string'); expect(result.note.trim()).not.toBe('')
    expect(JSON.parse(write.call.input.content)).toEqual(result)
    expect(run.tools.some((tool: any) => tool.call.name === 'file.read' && basename(String(tool.call.input?.path ?? '')) === 'result.json'
      && tool.result?.kind === 'read')).toBe(true)
    for (const [name, original] of Object.entries(inputs)) expect(readFileSync(join(e.workspace, name), 'utf8')).toBe(original)
    e.facts.businessResult = { path: file, sha256: sha(bytes), result }
    e.facts.graphConsumption = { readNodes: readNodes.map(node => node.id), analysisNodes: analysisNodes.map(node => node.id),
      writerNode: writer!.id, writeCallId: write.callId, independentReadIntervals: intervals, overlapMs,
      overlapBoundary: 'Millisecond node intervals show dispatch/settlement; zero overlap does not claim measured speedup. The worker consumes declared dependencies.' }
    await e.screenshot('analysis-delivered'); expect(e.facts.pageErrors).toEqual([])
    e.facts.status = 'passed'; e.facts.qualifiedAt = Date.now(); e.persist()
  } catch (error) { await e.failed(error); throw error }
  finally { await e.finish() }
})
