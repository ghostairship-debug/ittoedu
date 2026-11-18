import { test, expect, type ElectronApplication, type ElementHandle, type Frame, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { unzipFlatArchive } from '../../src/core/drivers/codecs/flatArchive'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { assertActualOfficeRunModel, configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'
import { resolveOAuthAcceptanceConcurrency, resolveOAuthAcceptanceSelection } from './helpers/oauthLunaLaunch'
import { navigationPosteriorRequirements, readNavigationPosteriorPlan, type NavigationPosteriorMatch as Match } from './helpers/navigationPosteriorPlan'
import { installLimitedCreationObservation, captureLimitedCreationObservation } from './helpers/limitedCreationObservation20261110'
import { observeRemediationModelPolicy, observeRemediationPlanning, observeRemediationQuality,
  readCreationRemediationExpectations, type CreationRemediationExpectations } from './helpers/creationRemediationPolicy20261111'
import { observeRemediationAuthoring } from './helpers/creationRemediationAuthoring20261111'

// Explicitly selected real creation/repair, then zero-model observation.
// Only the product assistant authors the work. A posterior plan contains real
// pointer/input actions selected from its observed UI; no navigation API or
// project mutation is available to the plan.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const outputName = '雨水去哪儿.glx'
const htmlName = '雨水去哪儿.html'
export const navigationCreationBusinessBrief = '请完成三页中文互动课件《雨水去哪儿》，用于教师在桌面投屏上带领初中生比较校园地面改造方案。采用精致清晰的16:9设计，标题、重点数字和操作区在1280×720内可读、可用，各页标题为独立原生可编辑对象，互动程序保留可编辑完整源码。\n'
  + '第1页“一场雨之后”：介绍相同100平方米地面经历10毫米降雨的情境，总降水1000升；现状硬地有900升形成地表径流。说明径流与下渗的区别，提出校园应当如何改造地面的问题。\n'
  + '第2页“方案比较”：让学生选择“保留硬地”“改成草地”“铺透水砖”三种方案，并立即比较一次改造成本和这场雨的地表径流。三方案成本分别为0、6000、9000元；径流分别为900、200、400升。提供一个清楚的可编辑预算输入，默认8000元。选择方案或修改预算后，显示该方案成本、径流、比现状减少的径流，以及预算内或超预算的清楚反馈。不要把超预算方案悄悄替换成别的方案。给简短的单位与计算说明。\n'
  + '第3页“我的建议”：帮助学生结合径流、预算、校园实际用途做出建议，说明草地在本例中径流更少但不能代替所有通行路面，透水砖成本更高但适合步行通行；给一个可输入的“我的建议”文本区供课堂记录，不把某个方案宣称为普遍最优。\n'
  + '所有数据均为虚构教学样例，明确标注，不能包装成真实工程测算。只完成这三页，不生成图片、不联网取材，不调用本机外部Agent或本服务之外的模型。完成可交付版本，保存为“雨水去哪儿.glx”，并交付同版自包含离线HTML“雨水去哪儿.html”。'

type CreationCase = { prompt: string; outputName: string; htmlName: string; expectedRootCount: number; requireHtml?: boolean; acceptance?: CreationRemediationExpectations }
const defaultCreationCase: CreationCase = { prompt: navigationCreationBusinessBrief, outputName, htmlName, expectedRootCount: 3 }
function readCreationCase(value: unknown): CreationCase {
  const input = value as Partial<CreationCase> | null
  if (!input || typeof input.prompt !== 'string' || !input.prompt.trim()
    || typeof input.outputName !== 'string' || basename(input.outputName) !== input.outputName || !input.outputName.endsWith('.glx')
    || typeof input.htmlName !== 'string' || basename(input.htmlName) !== input.htmlName || !input.htmlName.endsWith('.html')
    || !Number.isSafeInteger(input.expectedRootCount) || input.expectedRootCount! < 1) {
    throw new Error('Creation case requires a business prompt, simple .glx/.html filenames and a positive expectedRootCount')
  }
  if (input.requireHtml !== undefined && typeof input.requireHtml !== 'boolean') throw new Error('requireHtml must be a boolean')
  const acceptance = readCreationRemediationExpectations(input.acceptance, input.expectedRootCount!)
  return { prompt: input.prompt, outputName: input.outputName, htmlName: input.htmlName, expectedRootCount: input.expectedRootCount!,
    ...(input.requireHtml !== undefined ? { requireHtml: input.requireHtml } : {}), ...(acceptance ? { acceptance } : {}) }
}
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
function archiveMembers(bytes: Uint8Array) {
  return Object.entries(unzipFlatArchive(bytes)).sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => ({ path, bytes: content.byteLength, sha256: sha(content) }))
}
function resources(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [...bytes]]))])) }
}
async function author(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const state = await window.desktopAPI.documents!.read(id)
    if (state.model.kind !== 'course-v10') throw new Error('Expected formal GLX')
    return { documentId: state.documentId, epoch: state.epoch, revision: state.revision, dirty: state.dirty,
      saving: state.saving, saveError: state.saveError ?? null,
      project: state.model.project, resources: state.model.resources }
  }, documentId)
}

/** Prove the software's original delivery without issuing a save or rebuilding its bytes. */
async function originalGlxSave(app: ElectronApplication, before: Awaited<ReturnType<typeof author>>,
  filename: string, records: any, sameSession: boolean) {
  const bytes = readFileSync(filename), fileVersion = sha(bytes), disk = openCourseProjectV10Archive(new Uint8Array(bytes))
  expect({ dirty: before.dirty, saving: before.saving, saveError: before.saveError })
    .toEqual({ dirty: false, saving: false, saveError: null })
  expect(disk.project, 'The original file already contains the current formal model').toEqual(before.project)
  expect(resources(disk.resources)).toEqual(resources(before.resources))
  const owner = await app.evaluate(async ({ app }, documentId) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost(), session = host.registry.get(documentId)
    await session.drain()
    const head = (value: any) => ({ documentId: value.documentId, epoch: value.epoch, revision: value.revision,
      sequence: value.sequence, binding: value.binding, dirty: value.dirty, saving: value.saving,
      humanEditingBlocked: value.humanEditingBlocked, saveError: value.saveError ?? null })
    const first = head(session.read()), savedModel = session.readSavedModel(), durable = await host.journal.inspect(documentId)
    return { first, last: head(session.read()), savedModel, durable: durable && {
      documentId: durable.documentId, epoch: durable.epoch, revision: durable.revision,
      sequence: durable.sequence, savedRevision: durable.savedRevision, binding: durable.binding },
      durableSavedModelMatches: !!durable && process.getBuiltinModule('node:util').isDeepStrictEqual(
        durable.savedModel ?? (durable.savedRevision === durable.revision ? durable.model : undefined), savedModel) }
  }, before.documentId)
  expect(owner.last, 'The owner identity stayed stable while its durable state was read').toEqual(owner.first)
  expect(owner.first).toMatchObject({ documentId: before.documentId, epoch: before.epoch, revision: before.revision,
    dirty: false, saving: false, humanEditingBlocked: false, saveError: null })
  expect(owner.durable).toMatchObject({ documentId: before.documentId, epoch: before.epoch, revision: before.revision,
    sequence: owner.first.sequence, savedRevision: before.revision, binding: owner.first.binding })
  expect(owner.durableSavedModelMatches).toBe(true)
  expect(owner.savedModel?.kind).toBe('course-v10')
  expect(owner.savedModel.project).toEqual(before.project)
  expect(resources(owner.savedModel.resources)).toEqual(resources(before.resources))
  const canonical = (value: string) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)
  expect(owner.first.binding.kind).toBe('file')
  expect(canonical(owner.first.binding.path)).toBe(canonical(filename))
  expect(owner.first.binding.version, 'The original owner binding identifies these actual file bytes').toBe(fileVersion)
  const saves = (records.runs ?? []).flatMap((run: any) => (run.tools ?? []).flatMap((tool: any) => {
    const data = tool.result?.kind === 'read' ? tool.result.data : undefined
    const node = run.workflow?.definition.nodes.find((value: any) => value.kind === 'tool' && value.call.name === 'file.save'
      && run.workflow.nodes[value.id]?.runId === run.runId && run.workflow.nodes[value.id]?.callId === tool.callId)
    const state = node && run.workflow.nodes[node.id]
    if (tool.origin !== 'host' || tool.state !== 'returned' || state?.status !== 'succeeded' || data?.status !== 'saved'
      || typeof data.path !== 'string' || canonical(data.path) !== canonical(filename)
      || data.savedRevision !== before.revision || data.fileVersion !== fileVersion) return []
    return [{ runId: run.runId, callId: tool.callId, nodeId: node.id, startedAt: state.startedAt,
      receiptTime: tool.receiptTime, expectedDocument: tool.hostExpectedDocument, result: tool.result }]
  })).sort((a: any, b: any) => a.receiptTime - b.receiptTime)
  const operation = saves.at(-1)
  expect(operation, 'A successful original workflow save must already exist; observer never substitutes a save').toBeTruthy()
  const result = operation.result.data
  expect(operation.expectedDocument).toEqual({ documentId: result.documentId, epoch: result.epoch, revision: before.revision })
  expect(result).toMatchObject({ savedRevision: before.revision, currentRevision: before.revision, dirty: false })
  if (sameSession) expect({ documentId: result.documentId, epoch: result.epoch })
    .toEqual({ documentId: before.documentId, epoch: before.epoch })
  expect(Number.isFinite(operation.startedAt) && Number.isFinite(operation.receiptTime)).toBe(true)
  const events = (records.saves ?? []).filter((event: any) => event.documentId === result.documentId && event.epoch === result.epoch)
  const receipt = events.find((event: any) => event.status === 'saved' && event.savedRevision === result.savedRevision
    && event.currentRevision === result.currentRevision && event.savedBinding?.fileVersion === fileVersion
    && typeof event.savedBinding?.path === 'string' && canonical(event.savedBinding.path) === canonical(filename)
    && event.time >= operation.startedAt && event.time <= operation.receiptTime)
  expect(receipt, 'The original owner saved event must match this workflow operation and disk version').toBeTruthy()
  expect(receipt.savedBinding).toMatchObject({ kind: 'course-v10', projectId: before.project.id,
    epoch: result.epoch, savedRevision: before.revision, fileVersion })
  const started = events.find((event: any) => event.status === 'saving' && event.saveId === receipt.saveId
    && event.revision === before.revision && event.time >= operation.startedAt && event.time <= receipt.time)
  expect(started, 'Retain the original saving/saved pair; never synthesize persistence events').toBeTruthy()
  expect(sha(readFileSync(filename)), 'The file remained unchanged during read-only verification').toBe(fileVersion)
  return { bytes, fileVersion, started, receipt, operation,
    owner: { head: owner.first, durable: owner.durable, savedModelMatches: true } }
}

function stringLeaves(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  return Object.values(value).flatMap(stringLeaves)
}
function safeSelection(selection: any) {
  return selection && { model: selection.model, parameters: selection.parameters,
    connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider,
      protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } }
}
function authoredNode(element: Node) {
    for (let node: Element | null = element instanceof Element ? element : null; node;) {
      if (node.matches('[data-playback-chrome],.scene-thumbnail,[data-testid^="bottom-scene-"],.bottom-scene-card,.workspace-document-tabs')) return false
      node = node.parentElement ?? ((node.getRootNode() as ShadowRoot).host || null)
    }
    return true
}
async function authored(element: Locator | ElementHandle<Node>) {
  return 'all' in element ? element.evaluate(authoredNode) : element.evaluate(authoredNode)
}
async function visibleFrame(frame: Frame) {
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement()
    if (!await owner.isVisible() || !await authored(owner)) return false
  }
  return !frame.isDetached()
}
const previewPages = new WeakSet<Page>()
async function observedFrame(page: Page, frame: Frame) {
  if (!await visibleFrame(frame)) return false
  if (!previewPages.has(page) || frame === page.mainFrame()) return true
  let outer = frame
  while (outer.parentFrame() && outer.parentFrame() !== page.mainFrame()) outer = outer.parentFrame()!
  return (await outer.frameElement()).evaluate(element => element instanceof Element && !!element.closest('[data-testid="course-preview-host"]'))
}
async function find(page: Page, match: Match): Promise<Locator | null> {
  for (const frame of page.frames()) {
    if (!await observedFrame(page, frame)) continue
    const scope = previewPages.has(page) && frame === page.mainFrame() ? page.getByTestId('course-preview-host') : frame
    const list = match.selector ? scope.locator(match.selector)
      : match.label ? scope.getByLabel(match.label, { exact: true })
      : match.role ? scope.getByRole(match.role, { name: match.name, exact: true })
      : match.text ? scope.getByText(match.text, { exact: true }) : null
    if (!list) throw new Error('Plan target requires an observed selector, role/name, label or text')
    for (let index = 0; index < await list.count(); index++) {
      const candidate = list.nth(index)
      if (await candidate.isVisible() && await authored(candidate)) return candidate
    }
  }
  return null
}
async function need(page: Page, match: Match) {
  let found: Locator | null = null
  await expect.poll(async () => !!(found = await find(page, match)), { timeout: 15000,
    message: 'Actual authored target: ' + JSON.stringify(match) }).toBe(true)
  return found!
}
async function visibleRoots(page: Page, rootIds: string[]) {
  if (previewPages.has(page)) return page.getByTestId('course-preview-host').locator('[data-component-surface],[data-component-program-root]').evaluateAll((elements, ids) => elements
    .filter(element => ids.includes(element.getAttribute('data-component-surface') ?? element.getAttribute('data-component-program-root') ?? '') && element.getClientRects().length
      && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden')
    .map(element => (element.getAttribute('data-component-surface') ?? element.getAttribute('data-component-program-root'))!), rootIds)
  return page.locator('[data-compiled-surface],[data-compiled-program-root]').evaluateAll((elements, ids) => elements
    .filter(element => ids.includes(element.getAttribute('data-compiled-surface') ?? element.getAttribute('data-compiled-program-root') ?? '') && element.getClientRects().length
      && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden')
    .map(element => (element.getAttribute('data-compiled-surface') ?? element.getAttribute('data-compiled-program-root'))!), rootIds)
}
async function inventory(page: Page) {
  const result: any[] = []
  for (const frame of page.frames()) {
    if (!await observedFrame(page, frame)) continue
    const scope = previewPages.has(page) && frame === page.mainFrame() ? page.getByTestId('course-preview-host') : frame
    const candidates = scope.locator('button,a,input,select,textarea,[role="button"],[role="link"],[tabindex],[data-navigation]')
    for (let index = 0; index < await candidates.count(); index++) {
      const item = candidates.nth(index)
      if (!await item.isVisible() || !await authored(item)) continue
      result.push(await item.evaluate(element => ({ tag: element.tagName, id: element.id, role: element.getAttribute('role'),
        text: (element.textContent ?? '').trim().slice(0, 220), label: element.getAttribute('aria-label'),
        title: element.getAttribute('title'), type: element.getAttribute('type'), name: element.getAttribute('name'),
        testId: element.getAttribute('data-testid'), value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? element.value : null,
        pressed: element.getAttribute('aria-pressed'), selected: element.getAttribute('aria-selected'), checked: element.getAttribute('aria-checked') })))
    }
  }
  return result
}

test('Creation navigation 20261109: actual work and authored export path', async ({}, info) => {
  const mode = process.env.GUOLING_NAVIGATION_MODE?.trim()
  test.skip(process.platform !== 'win32' || !mode, 'Explicit creation, repair or posterior mode is required')
  if (!['creation', 'repair', 'posterior'].includes(mode!)) throw new Error('Unknown GUOLING_NAVIGATION_MODE')
  const model = mode !== 'posterior', priorPath = process.env.GUOLING_NAVIGATION_PRIOR?.trim()
  if (model && process.env.GUOLING_NAVIGATION_ALLOW_MODEL !== '1') throw new Error('Real model opt-in is required')
  if (mode !== 'creation' && !priorPath) throw new Error('Repair/posterior requires the exact prior evidence path')
  if (mode === 'creation' && priorPath) throw new Error('Fresh creation must use a new workspace and cannot reuse prior evidence')
  const prior = priorPath ? JSON.parse(readFileSync(resolve(priorPath), 'utf8')) : undefined
  const selectedModel = process.env.GUOLING_NAVIGATION_MODEL?.trim() || prior?.modelConfiguration?.model || 'gpt-6-luna'
  const selection = resolveOAuthAcceptanceSelection(selectedModel, process.env.GUOLING_NAVIGATION_EFFORT?.trim()
    || prior?.modelConfiguration?.effort || (selectedModel === 'gpt-6.1-sol' ? 'xhigh' : 'high'))
  const capacity = process.env.GUOLING_NAVIGATION_NATIVE_CONCURRENCY?.trim() || 'owner'
  const nativeConcurrency = resolveOAuthAcceptanceConcurrency(capacity === 'owner' ? capacity : Number(capacity))
  const runtimeRoot = resolve(process.env.GUOLING_NAVIGATION_BUILT_ROOT?.trim()
    || prior?.runtimeRoot || prior?.runtime?.appPath || resolve(__dirname, '../..'))
  const casePath = mode === 'creation' ? process.env.GUOLING_NAVIGATION_CASE?.trim() : undefined
  const creationCase = readCreationCase(prior?.creationCase
    ?? (casePath ? JSON.parse(readFileSync(resolve(casePath), 'utf8')) : defaultCreationCase))
  const acceptance = creationCase.acceptance
  if (acceptance) {
    if (mode === 'repair') throw new Error('New remediation cases retain one root; no root repair/retry mode')
    expect(selection).toEqual(acceptance.root)
    if (model) {
      expect(process.env.GUOLING_LIMITED_CREATION_OBSERVER).toBe('1')
      expect(process.env.GUOLING_LIMITED_CREATION_CASE).toBe(acceptance.policy)
    }
  }
  const originalParent = prior?.runs?.find((run: any) => run.runId === prior.rootRunId)
  const priorRunIds: string[] = prior?.runs?.map((run: any) => run.runId) ?? []
  const repair = process.env.GUOLING_NAVIGATION_REPAIR_PROMPT?.trim()
  if (mode === 'repair' && !repair) throw new Error('Repair requires its separately chosen business correction')
  const planPath = process.env.GUOLING_NAVIGATION_PLAN?.trim()
  const plan = planPath ? readNavigationPosteriorPlan(JSON.parse(readFileSync(resolve(planPath), 'utf8')), creationCase.expectedRootCount) : undefined
  if (model && plan) throw new Error('Observe the finished work first; a navigation plan is only used in zero-model posterior mode')
  if (acceptance && plan) {
    const visited = plan.terminal?.requiredVisited
    if (!visited || visited.length > acceptance.posterior.maxRequiredRoots
      || acceptance.posterior.representativeRootIndices.some(index => !visited.includes(index)))
      throw new Error('Remediation posterior must declare bounded representative actual roots')
    if (plan.requireFallbackAbsent === undefined) throw new Error('Remediation posterior must explicitly state the observed navigation ownership/fallback requirement')
    for (const evidence of acceptance.posterior.requiredEvidence) {
      const step = plan.steps.find(step => step.evidence === evidence)
      if (!step || !(step.expectText?.length || step.expectValues?.length || step.expectAttributes?.length || step.expectRootIndex !== undefined))
        throw new Error('Missing actual outcome assertion for remediation posterior evidence: ' + evidence)
      if (evidence === 'suggestion-input' && (step.action !== 'fill' || !step.expectValues?.length))
        throw new Error('Suggestion posterior requires real fill and retained input value')
    }
  }
  const modelTimeoutMs = Number(process.env.GUOLING_NAVIGATION_MODEL_TIMEOUT_MS?.trim() || 1800000)
  if (!Number.isSafeInteger(modelTimeoutMs) || modelTimeoutMs < 1000) throw new Error('Model timeout must be a positive integer of at least 1000ms')
  test.setTimeout(model ? modelTimeoutMs + 600000 : 300000)
  const base = resolve(process.env.GUOLING_NAVIGATION_OUTPUT_BASE || 'output/navigation-repair-20261109')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, mode + '-')), workspace = prior?.workspace ?? join(directory, 'workspace'),
    profile = prior?.profile ?? join(directory, 'profile'), evidence = join(directory, 'evidence.json')
  mkdirSync(workspace, { recursive: true })
  const filename = prior?.filename ?? join(workspace, creationCase.outputName), html = prior?.html ?? join(workspace, creationCase.htmlName)
  const entryPath = join(runtimeRoot, '.agents/skills/orchestrate-courseware/SKILL.md')
  const entry = readFileSync(entryPath, 'utf8')
  const prompt = model ? (mode === 'repair' ? repair : creationCase.prompt) : null
  const facts: any = { mode, status: 'preparing', directory, workspace, profile, filename, html, runtimeRoot,
    priorEvidence: priorPath ? resolve(priorPath) : null, previousStatus: prior?.status ?? null, previousFailure: prior?.failure ?? null,
    creationCase, caseFile: casePath ? { path: resolve(casePath), sha256: sha(readFileSync(resolve(casePath))) } : null,
    prompt, promptSha256: prompt ? sha(prompt) : null, businessPromptSha256: sha(creationCase.prompt), modelTimeoutMs: model ? modelTimeoutMs : null,
    acceptanceConfiguration: { ...selection, nativeConcurrency, delegationPolicy: acceptance ? 'root-fixed-children-own-frozen-selection' : 'same-model-and-effort',
      compression: { model: 'gpt-6-luna', effort: 'low' } },
    startedAt: Date.now(), submittedPrompts: 0, automaticModelRetry: false, runs: [], jobs: [], events: [], screenshots: [],
    skillEntry: { path: '.agents/skills/orchestrate-courseware/SKILL.md', absolutePath: entryPath, sha256: sha(entry), source: entry },
    phases: {}, independentVisualAcceptance: 'pending actual screenshot review',
    acceptanceBoundary: 'Model terminal state, saved files, authored path and independent visual quality are distinct facts.' }
  const persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, exported: Page | undefined, rootRunId = '', collecting = model
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (target: Page | Locator, label: string) => {
    const path = join(directory, label + '.png')
    await target.screenshot({ path }); facts.screenshots.push({ label, path, at: Date.now() }); persist()
  }
  const launch = async (useModel: boolean) => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (useModel) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20({ directory, workspace, profile },
      { visible: true, runtimeRoot, windowTimeoutMs: 90000,
        ...(useModel ? { oauthModel: selection.model, oauthEffort: selection.effort, oauthNativeConcurrency: nativeConcurrency } : {}) })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    return app!.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, userData: app.getPath('userData'), appPath: app.getAppPath() }
    })
  }
  const capture = async () => {
    if (!collecting || !app || !page || page.isClosed()) return
    facts.events = (await page.evaluate(() => (window as any).__navigationEvents ?? []))
      .filter((event: any) => !priorRunIds.includes(event.runId))
    const ids = new Set<string>([rootRunId, ...facts.runs.map((run: any) => run.runId), ...facts.events.map((event: any) => event.runId)].filter(Boolean))
    let changed = true
    while (changed) {
      const jobs = await app.evaluate(async ({ app }, ids) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        return load('./dist-electron/main/workbench/workbenchToolServices.js').workbenchDelegationService().listNative(ids)
      }, [...ids])
      facts.jobs = [...new Map([...facts.jobs, ...jobs].map((job: any) => [job.jobId, job])).values()]
      changed = false
      for (const job of jobs) if (job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); changed = true }
    }
    const runs = await page.evaluate(async ids => Promise.all(ids.map(runId => window.desktopAPI.execution!.run(runId))), [...ids])
    facts.runs = runs.filter(Boolean).map((run: any) => ({ ...run, input: { ...run.input,
      selection: safeSelection(run.input.selection), visionSelection: safeSelection(run.input.visionSelection),
      compressionSelection: safeSelection(run.input.compressionSelection) } }))
    for (const run of facts.runs) json(join(directory, 'run-' + run.runId + '.json'), run)
    const reads = facts.runs.flatMap((run: any) => run.tools.filter((tool: any) => tool.call.name === 'skills.read')
      .map((tool: any) => ({ runId: run.runId, callId: tool.callId, receiptTime: tool.receiptTime, input: tool.call.input, result: tool.result })))
    facts.skillConsumption = { reads, exactCurrentEntryReturned: reads.some((read: any) =>
      stringLeaves(read.result).some(value => value.replace(/\r\n/g, '\n').includes(entry.trim().replace(/\r\n/g, '\n')))) }
    facts.modelTotals = { requests: facts.runs.reduce((sum: number, run: any) => sum + run.requests.length, 0),
      tools: facts.runs.reduce((sum: number, run: any) => sum + run.tools.length, 0),
      actualModels: [...new Set(facts.runs.flatMap((run: any) => run.requests.map((request: any) => request.actualModel).filter(Boolean)))] }
    await captureLimitedCreationObservation(app, facts, directory)
    persist()
  }
  const open = async () => {
    const preview = page!.getByTestId('course-preview-overlay')
    if (await preview.isVisible()) {
      await preview.getByRole('button', { name: '关闭预览', exact: true }).click()
      await expect(preview).toHaveCount(0)
    }
    await m20Row(page!, basename(filename)).dblclick()
    await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  try {
    persist()
    if (prior) {
      expect(existsSync(filename), 'Prior real model work is preserved').toBe(true)
      facts.priorBytes = { glxSha256: sha(readFileSync(filename)), htmlSha256: existsSync(html) ? sha(readFileSync(html)) : null }
      if (mode === 'posterior' || mode === 'repair') {
        expect(prior.candidate?.path, 'Posterior requires the retained exact author candidate').toBeTruthy()
        const expectedBytes = readFileSync(prior.candidate.path), actualBytes = readFileSync(filename)
        const expected = openCourseProjectV10Archive(new Uint8Array(expectedBytes)), actual = openCourseProjectV10Archive(new Uint8Array(actualBytes))
        facts.priorIntegrity = { recordedSaveSha256: prior.saved?.sha256 ?? null, currentSha256: sha(actualBytes),
          recordedSaveByteIdentity: prior.saved ? prior.saved.sha256 === sha(actualBytes) : null,
          expectedMembers: prior.saved?.archiveMembers ?? archiveMembers(expectedBytes), actualMembers: archiveMembers(actualBytes),
          boundary: 'Exact author data, resources and uncompressed ZIP members; ZIP timestamps are recorded separately.' }
        persist()
        expect(actual.project, 'Retained author project is unchanged').toEqual(expected.project)
        expect(resources(actual.resources), 'Retained complete resources are unchanged').toEqual(resources(expected.resources))
        expect(facts.priorIntegrity.actualMembers, 'Every retained ZIP member is unchanged').toEqual(facts.priorIntegrity.expectedMembers)
      }
      if (mode === 'repair') {
        const snapshotDirectory = join(directory, 'before-repair')
        mkdirSync(snapshotDirectory)
        facts.beforeRepair = { preservedAt: Date.now(), originalEvidence: resolve(priorPath!), files: [] }
        for (const sourcePath of [filename, html]) {
          expect(existsSync(sourcePath), 'Preserve each original model deliverable before repair').toBe(true)
          const bytes = readFileSync(sourcePath), snapshotPath = join(snapshotDirectory, basename(sourcePath))
          writeFileSync(snapshotPath, bytes, { flag: 'wx' })
          const digest = sha(bytes)
          expect(sha(readFileSync(snapshotPath)), 'Original bytes preserved in immutable repair snapshot').toBe(digest)
          expect(sha(readFileSync(sourcePath)), 'Backing up does not modify the original work').toBe(digest)
          facts.beforeRepair.files.push({ sourcePath, snapshotPath, bytes: bytes.length, sha256: digest })
        }
        persist()
      }
    }
    facts.runtime = await launch(model)
    const canonical = (value: string) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)
    expect(canonical(facts.runtime.appPath), 'The selected frozen application supplies the running code and resources').toBe(canonical(runtimeRoot))
    expect(facts.runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    const expectedBuild = process.env.GUOLING_NAVIGATION_EXPECTED_BUILD_ID?.trim()
    if (expectedBuild) expect(facts.runtime.buildInfo.buildId).toBe(expectedBuild)
    await chooseM20Workspace(app!, page!, workspace)
    if (model) {
      await installLimitedCreationObservation(app!)
      facts.modelConfiguration = await configureActualOfficeModel(page!, selection.effort, selection.model)
      if (nativeConcurrency !== 'owner') expect(facts.modelConfiguration.nativeConcurrencyLimit).toBe(nativeConcurrency)
      await page!.evaluate(() => { (window as any).__navigationEvents = []
        window.desktopAPI.execution!.subscribe(event => (window as any).__navigationEvents.push({ observedAt: Date.now(), ...event })) })
      const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
      await assistant.getByRole('button', { name: /^权限：/ }).click()
      await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
      if (mode === 'repair') {
        expect(originalParent?.input.conversationId, 'Repair must identify the original conversation before sending').toBeTruthy()
        await open()
        const back = page!.getByRole('button', { name: '返回工作台', exact: true })
        if (await back.isVisible()) await back.click()
        const space = await page!.evaluate(root => window.desktopAPI.execution!.workspace(root), workspace)
        const original = await page!.evaluate(({ workspaceId, conversationId }) =>
          window.desktopAPI.execution!.conversation(workspaceId, conversationId),
        { workspaceId: space.workspace.workspaceId, conversationId: originalParent.input.conversationId })
        expect(original, 'The original persisted conversation is recoverable; no fresh conversation fallback').toBeTruthy()
        expect(original!.runIndex.builtinRunIds, 'The recovered conversation owns the original creation').toContain(prior.rootRunId)
        const conversationButton = page!.getByRole('navigation', { name: '工作空间会话', exact: true })
          .getByRole('button', { name: original!.title || '新会话', exact: true })
        await expect(conversationButton, 'Unambiguous original conversation UI').toHaveCount(1)
        await conversationButton.click()
        await expect(conversationButton).toHaveAttribute('aria-current', 'page')
        facts.repairConversation = { workspaceId: original!.workspaceId, conversationId: original!.conversationId,
          title: original!.title, originalRunId: prior.rootRunId, selectedAt: Date.now() }
        persist()
      }
      await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(facts.prompt)
      if (mode === 'repair') {
        await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).blur()
        await expect.poll(async () => {
          const owner = await page!.evaluate(({ workspaceId, conversationId }) =>
            window.desktopAPI.execution!.conversation(workspaceId, conversationId), facts.repairConversation)
          return owner?.inputDraft
        }, { message: 'The repair draft belongs to the exact original conversation before any model call' }).toBe(facts.prompt)
      }
      facts.submissionAttemptedAt = Date.now(); facts.submittedPrompts = 1; facts.status = 'model-running'; persist()
      await assistant.getByRole('button', { name: '发送', exact: true }).click()
      await expect.poll(async () => rootRunId = await page!.evaluate(excluded =>
        (window as any).__navigationEvents.find((event: any) => event.runId && !excluded.includes(event.runId))?.runId ?? '', priorRunIds),
        { timeout: 45000 }).not.toBe('')
      facts.rootRunId = rootRunId; persist()
      await expect.poll(async () => { await capture(); const run = facts.runs.find((run: any) => run.runId === rootRunId)
        return run && terminal.has(run.status) ? run.status : null }, { timeout: modelTimeoutMs, intervals: [1000, 2000] }).not.toBeNull()
      await expect.poll(async () => { await capture()
        return facts.runs.every((run: any) => terminal.has(run.status) && run.requests.every((request: any) => request.state !== 'sending')
          && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state))) && facts.jobs.every((job: any) => job.terminal)
      }, { timeout: 60000, intervals: [500, 1000] }).toBe(true)
      const run = facts.runs.find((run: any) => run.runId === rootRunId)
      if (mode === 'repair') expect(run.input.conversationId, 'Necessary repair remains in its original conversation').toBe(facts.repairConversation.conversationId)
      facts.phases[mode!] = { runId: rootRunId, createdAt: run.createdAt, endedAt: run.updatedAt, observedSettledAt: Date.now(),
        modelWallMs: run.updatedAt - run.createdAt, treeWallMs: Math.max(...facts.runs.map((run: any) => run.updatedAt)) - run.createdAt }
      if (acceptance) {
        const originals = JSON.parse(readFileSync(facts.limitedObservation.originals, 'utf8'))
        facts.remediationModelPolicy = observeRemediationModelPolicy(originals, acceptance, creationCase.prompt, facts.modelConfiguration)
        facts.remediationQuality = observeRemediationQuality(originals, acceptance)
        facts.remediationPlanning = observeRemediationPlanning(workspace, acceptance)
        persist()
        expect(facts.remediationModelPolicy.violations, 'Root/child frozen choices, slash and one-root original facts').toEqual([])
        expect(facts.remediationQuality.violations, 'Actual necessary quality contract and consumed independent judgments').toEqual([])
        expect(facts.remediationPlanning.violations, 'Actual saved planning Markdown').toEqual([])
      } else for (const record of facts.runs) {
          assertActualOfficeRunModel(record, selection)
          expect(record.input.nativeConcurrencyLimit).toBe(facts.modelConfiguration.nativeConcurrencyLimit)
        }
      persist(); expect(run.status, 'Original outcome retained; no automatic model retry').toBe('completed')
    } else facts.phases.posterior = { startedAt: Date.now(), modelCalls: 0 }
    expect(existsSync(filename), 'Actual model delivered GLX').toBe(true)
    const id = await open(), before = await author(page!, id)
    expect(before.project.rootIds).toHaveLength(creationCase.expectedRootCount)
    facts.author = { id: before.project.id, revision: before.revision, rootIds: before.project.rootIds, entry: before.project.entry,
      global: before.project.global, playback: before.project.playback }
    const candidatePath = join(directory, 'candidate.glx')
    let original: Awaited<ReturnType<typeof originalGlxSave>> | undefined
    if (creationCase.requireHtml === false) {
      const recordsPath = facts.limitedObservation?.originals ?? prior?.limitedObservation?.originals
      expect(recordsPath, 'GLX-only delivery requires retained original workflow and owner save facts').toBeTruthy()
      const recordBytes = readFileSync(recordsPath), records = JSON.parse(recordBytes.toString('utf8'))
      original = await originalGlxSave(app!, before, filename, records, model)
      const recordSnapshotPath = join(directory, 'original-glx-save-records.json')
      writeFileSync(recordSnapshotPath, recordBytes, { flag: 'wx' })
      writeFileSync(candidatePath, original.bytes, { flag: 'wx' })
      facts.originalSave = { records: { path: recordSnapshotPath, observedSource: recordsPath, sha256: sha(recordBytes) },
        started: original.started, receipt: original.receipt, operation: original.operation, owner: original.owner }
      json(join(directory, 'original-glx-save-facts.json'), facts.originalSave)
      facts.observerActions = { documentSaveRequests: 0, documentEditsRequested: 0, exportsRequested: 0 }
    } else {
      writeFileSync(candidatePath, createCourseProjectV10Archive({ project: before.project, resources: before.resources }))
    }
    facts.candidate = { path: candidatePath, sha256: sha(readFileSync(candidatePath)), revision: before.revision,
      archiveMembers: archiveMembers(readFileSync(candidatePath)),
      documentId: before.documentId, capturedAt: Date.now(), qualityAccepted: false,
      ...(original ? { source: 'original-formal-saved-bytes', originalSaveId: original.receipt.saveId } : {}) }; persist()
    await shot(editor(), 'hot-editor-entry')
    let saved = before
    if (original) {
      facts.saved = { path: filename, revision: before.revision, startedAt: original.started.time, finishedAt: original.receipt.time,
        observedCompletedAt: Date.now(), wallMs: original.receipt.time - original.started.time,
        persistenceWallMs: original.receipt.time - original.started.time,
        completionBasis: 'original workflow receipt, original owner saving/saved facts, settled unlocked owner and exact original file bytes',
        source: 'original-workflow-save', observerSaveRequests: 0, saveId: original.receipt.saveId,
        receipt: original.receipt, sha256: original.fileVersion, archiveMembers: archiveMembers(original.bytes) }
    } else {
      // A clean document may already report dirty=false while a newly clicked UI
      // save is still pending. Observe this save's owner-issued identity and terminal
      // receipt instead of treating the pre-existing clean state as completion.
      await app!.evaluate(({ app }, identity) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        const state: any = globalThis
        state.__navigationSaveOff?.(); state.__navigationSaveFacts = []
        state.__navigationSaveOff = load('./dist-electron/main/workbench/documentHost.js').documentHost().subscribeSaves((fact: any) => {
          if (fact.documentId === identity.documentId && fact.epoch === identity.epoch) state.__navigationSaveFacts.push(fact)
        })
      }, { documentId: id, epoch: before.epoch })
      const saveStartedAt = Date.now()
      await editor().getByRole('button', { name: '保存', exact: true }).click()
      let saveStart: any, saveReceipt: any
      await expect.poll(async () => {
        facts.explicitSaveEvents = await app!.evaluate(() => (globalThis as any).__navigationSaveFacts ?? [])
        const fresh = facts.explicitSaveEvents.filter((fact: any) => fact.time >= saveStartedAt)
        saveStart = fresh.find((fact: any) => fact.status === 'saving')
        const failure = fresh.find((fact: any) => fact.status === 'failed' && (!saveStart || fact.saveId === saveStart.saveId))
        persist()
        if (failure) throw new Error('Explicit UI save failed: ' + failure.error)
        saveReceipt = saveStart && fresh.find((fact: any) => fact.saveId === saveStart.saveId && fact.status === 'saved')
        return saveReceipt ?? null
      }, { timeout: 30000, message: 'This explicit UI save produces its own completed persistence receipt' }).not.toBeNull()
      await expect.poll(async () => { const state = await author(page!, id)
        return { dirty: state.dirty, saving: state.saving, saveError: state.saveError }
      }).toEqual({ dirty: false, saving: false, saveError: null })
      await app!.evaluate(() => { (globalThis as any).__navigationSaveOff?.(); (globalThis as any).__navigationSaveOff = undefined })
      saved = await author(page!, id)
      const savedBytes = readFileSync(filename), disk = openCourseProjectV10Archive(new Uint8Array(savedBytes))
      expect(saveReceipt.savedRevision).toBe(before.revision)
      expect(saveReceipt.savedBinding?.fileVersion, 'Completed save receipt identifies actual published bytes').toBe(sha(savedBytes))
      expect(saved.project).toEqual(before.project); expect(disk.project).toEqual(saved.project)
      expect(resources(disk.resources)).toEqual(resources(saved.resources))
      expect(archiveMembers(savedBytes), 'Explicit save preserves every author candidate ZIP member').toEqual(facts.candidate.archiveMembers)
      facts.saved = { path: filename, revision: saved.revision, startedAt: saveStartedAt, finishedAt: saveReceipt.time,
        observedCompletedAt: Date.now(), wallMs: saveReceipt.time - saveStartedAt, persistenceWallMs: saveReceipt.time - saveStart.time,
        completionBasis: 'matching owner-issued saving/saved receipt, settled session and actual published fileVersion',
        saveId: saveReceipt.saveId, receipt: saveReceipt, sha256: sha(savedBytes), archiveMembers: archiveMembers(savedBytes) }
    }
    if (creationCase.requireHtml !== false) {
      expect(existsSync(html), 'Actual model delivered requested HTML; observer never exports or rewrites it').toBe(true)
      facts.exportedHtml = { path: html, bytes: readFileSync(html).length, sha256: sha(readFileSync(html)) }
    }
    await capture(); collecting = false
    facts.phases.save = facts.saved; persist()
    await closeM20(app!); app = undefined
    const posteriorStartedAt = Date.now()
    facts.coldRuntime = await launch(false)
    expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid)
    expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
    await chooseM20Workspace(app!, page!, workspace)
    const coldId = await open(), cold = await author(page!, coldId)
    expect(cold.project).toEqual(saved.project); expect(resources(cold.resources)).toEqual(resources(saved.resources))
    expect(cold.dirty).toBe(false); await shot(editor(), 'cold-editor-entry')
    facts.cold = { documentId: coldId, revision: cold.revision, privateSessionOffline: true, checkedAt: Date.now() }
    if (acceptance) {
      const originals = JSON.parse(readFileSync(facts.limitedObservation?.originals ?? prior?.limitedObservation?.originals, 'utf8'))
      if (!model) {
        facts.remediationModelPolicy = observeRemediationModelPolicy(originals, acceptance, creationCase.prompt, prior.modelConfiguration)
        facts.remediationQuality = observeRemediationQuality(originals, acceptance)
        expect(facts.remediationModelPolicy.violations).toEqual([]); expect(facts.remediationQuality.violations).toEqual([])
      }
      const planning = observeRemediationPlanning(workspace, acceptance)
      facts.coldPlanning = planning; persist(); expect(planning.violations).toEqual([])
      const priorPlanning = facts.remediationPlanning ?? prior?.remediationPlanning
      if (priorPlanning) expect(planning.files.map(file => ({ path: file.path, sha256: file.sha256 })))
        .toEqual(priorPlanning.files.map((file: any) => ({ path: file.path, sha256: file.sha256 })))
      facts.posteriorRunBaseline = originals.runs.map((run: any) => ({ runId: run.runId, requestIds: run.requests.map((request: any) => request.requestId) }))
      await observeRemediationAuthoring(page!, editor(), saved.project, acceptance, facts, persist, shot)
      expect((await author(page!, coldId)).project, 'Page/layout observation is read-only').toEqual(saved.project)
    }
    if (creationCase.requireHtml === false) {
      const coldHead = await page!.evaluate(async documentId => {
        const state = await window.desktopAPI.documents!.read(documentId)
        return { revision: state.revision, dirty: state.dirty, saving: state.saving,
          humanEditingBlocked: state.humanEditingBlocked, binding: state.binding }
      }, coldId)
      expect(coldHead).toMatchObject({ revision: facts.saved.revision, dirty: false, saving: false, humanEditingBlocked: false })
      expect(coldHead.binding).toMatchObject({ kind: 'file', version: facts.saved.sha256 })
      facts.cold = { ...facts.cold, ...coldHead }
      const finalBytes = readFileSync(filename)
      facts.finalDiskIntegrity = { savedSha256: facts.saved.sha256, currentSha256: sha(finalBytes),
        archiveByteIdentical: facts.saved.sha256 === sha(finalBytes),
        savedMembers: facts.saved.archiveMembers, currentMembers: archiveMembers(finalBytes) }
      expect(facts.finalDiskIntegrity.archiveByteIdentical, 'Read-only observation leaves the original GLX bytes unchanged').toBe(true)
      expect(facts.finalDiskIntegrity.currentMembers).toEqual(facts.saved.archiveMembers)
      if (!acceptance) {
        facts.status = 'saved-cold-observed-manual-review-pending'
        facts.phases.posterior = { coldStartedAt: posteriorStartedAt, finishedAt: Date.now(), modelCalls: 0,
          boundary: 'This case requests GLX only; no export was authored by the observer.' }
        persist(); return
      }
    }
    const pageErrors: string[] = []
    if (acceptance && creationCase.requireHtml === false) {
      exported = page!; previewPages.add(exported)
      exported.on('pageerror', error => pageErrors.push(error.message))
      const previewButton = editor().getByRole('button', { name: '整课预览', exact: true }).filter({ visible: true })
      if (await previewButton.count()) await previewButton.click()
      else {
        await editor().getByRole('button', { name: '更多工具', exact: true }).click()
        await editor().getByRole('menuitem', { name: '整课预览', exact: true }).click()
      }
      await expect(exported.getByRole('dialog', { name: '整课预览', exact: true })).toBeVisible()
      await expect(exported.getByTestId('course-preview-host')).toBeVisible()
      facts.posteriorEntry = { kind: 'actual-formal-whole-course-preview', openedBy: 'actual 整课预览 button',
        observerExports: 0, observerAuthorEdits: 0 }
    } else {
    const opened = app!.waitForEvent('window').then(window => {
      window.on('pageerror', error => pageErrors.push(error.message))
      return window
    })
    await app!.evaluate(async ({ BrowserWindow }, filename) => {
      const window = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, show: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'navigation-offline-' + Date.now() } })
      window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
      await window.loadFile(filename)
    }, html)
    exported = await opened
    await exported.context().setOffline(true)
    await exported.waitForLoadState('load')
    // A program root may render entirely inside an iframe; parent text is not
    // a readiness signal. The exact visible authored root is checked below.
    await expect(exported.locator('#course-root')).toBeVisible()
    }
    const entryRootId = saved.project.entry?.rootInstanceId ?? saved.project.rootIds[0]
    expect(saved.project.rootIds, 'The formal playback entry belongs to this work').toContain(entryRootId)
    await expect.poll(() => visibleRoots(exported!, saved.project.rootIds)).toEqual([entryRootId])
    facts.entry = { at: Date.now(), roots: await visibleRoots(exported, saved.project.rootIds), controls: await inventory(exported) }
    await shot(exported, 'offline-entry')
    if (plan) {
      const requirements = navigationPosteriorRequirements(plan, saved.project.rootIds)
      facts.plan = { path: resolve(planPath!), sha256: sha(readFileSync(resolve(planPath!))), description: plan.description,
        terminal: plan.terminal ?? null, requirements }
      if (requirements.hostNavigation !== undefined) {
        expect(saved.project.playback?.hostNavigation, 'The declared author host-navigation choice is saved explicitly').toBe(requirements.hostNavigation)
      }
      facts.path = { startedAt: Date.now(), steps: [], visited: [entryRootId], returnedToVisitedPage: false,
        fallbackObservations: [], fallbackObservationReuses: [] }
      const fallbackNodes = () => previewPages.has(exported!) ? exported!.getByTestId('course-preview-host').locator('[data-playback-chrome="navigation"]')
        : exported!.locator('[data-playback-chrome="navigation"]')
      const observeFallback = async (label: string) => {
        const roots = await visibleRoots(exported!, saved.project.rootIds)
        expect(roots, 'One actual authored root owns the fallback observation').toHaveLength(1)
        const rootId = roots[0]
        const previous = facts.path.fallbackObservations.find((item: any) => item.rootId === rootId)
        if (previous) {
          const count = await fallbackNodes().count()
          facts.path.fallbackObservationReuses.push({ label, rootId, originalLabel: previous.label, observedAt: Date.now(), currentCount: count })
          persist()
          if (requirements.requireFallbackAbsent) expect(count, 'The declared absence requirement still holds on this observed root').toBe(0)
          return
        }
        const observation = await exported!.evaluate(({ rootIds, rootId, durationMs, preview }) => new Promise<any>(resolve => {
          const startedAt = Date.now(), start = performance.now(), samples: Array<{ elapsedMs: number; kind: string; count: number }> = []
          const scope = preview ? document.querySelector('[data-testid="course-preview-host"]')! : document
          const surfaceSelector = preview ? '[data-component-surface],[data-component-program-root]' : '[data-compiled-surface],[data-compiled-program-root]'
          const surfaceId = (element: Element) => preview ? element.getAttribute('data-component-surface') ?? element.getAttribute('data-component-program-root')
            : element.getAttribute('data-compiled-surface') ?? element.getAttribute('data-compiled-program-root')
          let frames = 0, maxCount = 0, addedFallbackNodes = 0, rootChanged = false
          const sample = (kind: string) => {
            const count = scope.querySelectorAll('[data-playback-chrome="navigation"]').length
            maxCount = Math.max(maxCount, count)
            const visible = [...scope.querySelectorAll(surfaceSelector)].filter(element =>
              rootIds.includes(surfaceId(element) ?? '') && element.getClientRects().length
              && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden')
              .map(surfaceId)
            if (visible.length !== 1 || visible[0] !== rootId) rootChanged = true
            samples.push({ elapsedMs: performance.now() - start, kind, count })
          }
          const observer = new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) if (node instanceof Element) {
              addedFallbackNodes += Number(node.matches('[data-playback-chrome="navigation"]')) + node.querySelectorAll('[data-playback-chrome="navigation"]').length
            }
            sample('mutation')
          })
          observer.observe(scope, { childList: true, subtree: true })
          sample('start')
          const frame = () => {
            frames++; sample('animation-frame')
            if (performance.now() - start < durationMs) { requestAnimationFrame(frame); return }
            observer.disconnect()
            resolve({ startedAt, finishedAt: Date.now(), requiredMs: durationMs, elapsedMs: performance.now() - start,
              frames, sampleCount: samples.length, maxCount, addedFallbackNodes, everSawFallback: maxCount > 0 || addedFallbackNodes > 0,
              rootChanged, samples })
          }
          requestAnimationFrame(frame)
        }), { rootIds: saved.project.rootIds, rootId, durationMs: 2200, preview: previewPages.has(exported!) })
        facts.path.fallbackObservations.push({ label, rootId, ...observation })
        persist() // Preserve the full observation before any absence assertion can fail.
        expect(observation.elapsedMs, 'Observe beyond the default two-second registration grace').toBeGreaterThanOrEqual(2200)
        expect(observation.frames, 'Continuous browser frame observation').toBeGreaterThan(1)
        expect(observation.rootChanged, 'Observation remains attributed to the same authored root').toBe(false)
        if (requirements.requireFallbackAbsent) {
          expect(observation.everSawFallback, 'The declared absence requirement holds throughout the observation').toBe(false)
          expect(observation.maxCount).toBe(0)
        }
      }
      await observeFallback('entry-before-actions')
      for (const [index, step] of plan.steps.entries()) {
        const beforeRoots = await visibleRoots(exported, saved.project.rootIds), startedAt = Date.now()
        if (step.action) {
          if (!step.target) throw new Error('Action requires an observed authored target')
          const target = await need(exported, step.target)
          if (step.action === 'click') await target.click()
          else if (step.action === 'fill') await target.fill(step.value ?? '')
          else if (step.action === 'select') await target.selectOption(step.value ?? '')
          else if (step.action === 'check') await target.check()
          else await target.uncheck()
        }
        if (step.expectRootIndex !== undefined) {
          const expected = saved.project.rootIds[step.expectRootIndex]
          expect(expected, 'Expected actual root index').toBeTruthy()
          await expect.poll(() => visibleRoots(exported!, saved.project.rootIds)).toEqual([expected])
        }
        for (const text of step.expectText ?? []) await need(exported, { text })
        if (step.expectTarget) await need(exported, step.expectTarget)
        for (const item of step.expectValues ?? []) await expect(await need(exported, item.target)).toHaveValue(item.value)
        for (const item of step.expectAttributes ?? []) await expect(await need(exported, item.target)).toHaveAttribute(item.name, item.value)
        await observeFallback('step-' + (index + 1) + ': ' + step.label)
        const afterRoots = await visibleRoots(exported, saved.project.rootIds)
        if (afterRoots[0] !== beforeRoots[0] && facts.path.visited.includes(afterRoots[0])) facts.path.returnedToVisitedPage = true
        for (const root of afterRoots) if (!facts.path.visited.includes(root)) facts.path.visited.push(root)
        const controls = await inventory(exported)
        facts.path.steps.push({ ...step, startedAt, finishedAt: Date.now(), beforeRoots, afterRoots, controls })
        await shot(exported, 'offline-step-' + String(index + 1).padStart(2, '0')); persist()
      }
      for (const rootId of requirements.requiredVisited) expect(facts.path.visited, 'Each explicitly required authored root was visited').toContain(rootId)
      if (requirements.requireReturn) expect(facts.path.returnedToVisitedPage, 'The declared authored return path was exercised').toBe(true)
      facts.path.finishedAt = Date.now(); facts.path.wallMs = facts.path.finishedAt - facts.path.startedAt
      facts.status = 'authored-path-save-cold-offline-passed-visual-review-pending'
    } else facts.status = acceptance && creationCase.requireHtml === false
      ? 'saved-cold-actual-preview-entry-observed-posterior-plan-pending' : 'saved-cold-export-entry-observed-authored-path-pending'
    facts.offline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false, pageErrors }
    expect(pageErrors).toEqual([])
    const finalBytes = readFileSync(filename), finalArchive = openCourseProjectV10Archive(new Uint8Array(finalBytes))
    facts.finalDiskIntegrity = { savedSha256: facts.saved.sha256, currentSha256: sha(finalBytes),
      archiveByteIdentical: facts.saved.sha256 === sha(finalBytes), savedMembers: facts.saved.archiveMembers,
      currentMembers: archiveMembers(finalBytes), boundary: 'Complete project/resources and every uncompressed ZIP member must remain identical; archive envelope identity is a separate recorded fact.' }
    persist()
    expect(finalArchive.project, 'Posterior leaves the complete author project unchanged').toEqual(saved.project)
    expect(resources(finalArchive.resources), 'Posterior leaves every author resource unchanged').toEqual(resources(saved.resources))
    expect(facts.finalDiskIntegrity.currentMembers, 'Posterior leaves every ZIP member unchanged').toEqual(facts.saved.archiveMembers)
    if (creationCase.requireHtml !== false) expect(sha(readFileSync(html)), 'Posterior leaves delivered HTML unchanged').toBe(facts.exportedHtml.sha256)
    if (acceptance) {
      const after = await app!.evaluate(async ({ app }) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
        return (await service.runs.list()).map((run: any) => ({ runId: run.runId, requestIds: run.requests.map((request: any) => request.requestId) }))
      })
      const ordered = (values: Array<{ runId: string; requestIds: string[] }>) => [...values].sort((a, b) => a.runId.localeCompare(b.runId))
      facts.posteriorRunFinal = after; persist()
      expect(ordered(after), 'Cold author audit and actual playback do not start a run or model request').toEqual(ordered(facts.posteriorRunBaseline))
      expect((await author(page!, coldId)).project, 'Actual playback does not author the work').toEqual(saved.project)
      expect(facts.finalDiskIntegrity.archiveByteIdentical, 'New remediation posterior preserves original saved bytes').toBe(true)
    }
    facts.phases.posterior = { ...(facts.phases.posterior ?? {}), coldExportStartedAt: posteriorStartedAt,
      finishedAt: Date.now(), coldExportWallMs: Date.now() - posteriorStartedAt, modelCalls: 0 }
    persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined)
    if (page && !page.isClosed()) await shot(page, 'failure-editor').catch(() => undefined)
    if (exported && !exported.isClosed()) {
      facts.failedControls = await inventory(exported).catch(() => [])
      await shot(exported, 'failure-offline').catch(() => undefined)
    }
    if (rootRunId && facts.runs.some((run: any) => run.runId === rootRunId && !terminal.has(run.status))) {
      facts.cleanupStop = { runId: rootRunId, requestedAt: Date.now(), reason: 'Observer failed; stop owned run, retain outcome, never replay' }
      await page?.evaluate(id => window.desktopAPI.execution!.stop(id), rootRunId).catch(() => undefined)
      await capture().catch(() => undefined)
    }
    throw error
  } finally {
    await capture().catch(() => undefined)
    facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (exported && exported !== page) await exported.close().catch(() => undefined)
    if (app) await closeM20(app)
    await info.attach('navigation creation evidence', { path: evidence, contentType: 'application/json' })
  }
})
