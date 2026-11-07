import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// One explicit paid local-edit run, with no creation task or inherited chat.
// The same retained formal fixture is copied into a fresh workspace/profile for
// each build. Never retry a failed/unknown model run inside this spec.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const title = '校园节电观察 · 人工修订'
const appended = '先查漏，再节电。'
const filenameOnly = '校园节电观察.glx'
const prompt = '我已在画布中把首页标题改为“' + title + '”，并向右移动了标题，这些人工修改尚未保存。请保留当前人工标题、位置和其他所有内容、对象、数据、版式与互动行为。只在第2页答对反馈的原解释末尾追加一句“先查漏，再节电。”，原解释保留。'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
function resourcesJSON(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, [...bytes]]))])) }
}
async function readAuthor(page: Page, id: string) {
  return page.evaluate(async documentId => {
    const state = await window.desktopAPI.documents!.read(documentId)
    if (state.model.kind !== 'course-v10') throw new Error('Expected a formal GLX author document')
    return { documentId, epoch: state.epoch, revision: state.revision, dirty: state.dirty, saving: state.saving,
      project: state.model.project, resources: state.model.resources }
  }, id)
}
function fixtureTargets(project: CourseProjectV10) {
  const titleIds = Object.keys(project.instances).filter(id => {
    const instance = project.instances[id], definition = project.definitions[instance.definitionId]
    const implementation = instance.implementationOverride ?? definition.implementation
    return implementation.kind === 'builtin' && implementation.key === 'guoling.text'
      && plainDocumentText(textComponentDataSchema.parse(instance.data).content) === title
  })
  const quizIds = Object.keys(project.instances).filter(id => {
    const data = project.instances[id].data as any
    return data?.mode === 'choice' && typeof data.success === 'string' && Array.isArray(data.options)
  })
  expect(titleIds, 'retained real human title').toHaveLength(1)
  expect(quizIds, 'one retained choice interaction').toHaveLength(1)
  const quiz = project.instances[quizIds[0]].data as any
  expect(quiz.success).not.toContain(appended)
  expect(project.rootIds).toHaveLength(2)
  return { titleId: titleIds[0], quizId: quizIds[0], titleFrame: project.instances[titleIds[0]].frame, quiz }
}
async function identity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, appPath: app.getAppPath(), userData: app.getPath('userData') }
  })
}
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
async function visibleChoice(page: Page, text: string, optionId: string): Promise<{ frame: Frame; locator: Locator } | null> {
  // The existing choice recipe renders A. / B. labels. Those labels are authored
  // UI, not a failure to expose a button whose entire name is only "15%".
  const name = new RegExp('^(?:[A-Z][.、．]\\s*)?' + escaped(text) + '$')
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || await owner.evaluate(node => node instanceof Element && !!node.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    const choices = [frame.getByRole('button', { name }), frame.locator('[data-option-id="' + optionId + '"]')]
    for (const choicesOfKind of choices) for (let i = 0; i < await choicesOfKind.count(); i++) {
      const locator = choicesOfKind.nth(i)
      if (await locator.isVisible() && !await locator.evaluate(node => !!node.closest('.scene-thumbnail'))) return { frame, locator }
    }
  }
  return null
}
async function pointerClick(page: Page, found: { frame: Frame; locator: Locator }) {
  await found.locator.scrollIntoViewIfNeeded()
  let point = await found.locator.evaluate(element => {
    const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y)
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(point.hit, 'actual answer pointer hit').toBe(true)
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

test('Local edit efficiency 20261108: independent OAuth Luna High', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_LOCAL_EDIT_REAL !== '1', 'Explicit real local-edit acceptance only')
  test.setTimeout(1500000)
  const expectedBuild = process.env.GUOLING_LOCAL_EDIT_EXPECTED_BUILD_ID?.trim()
  const fixtureValue = process.env.GUOLING_LOCAL_EDIT_FIXTURE?.trim()
  const label = process.env.GUOLING_LOCAL_EDIT_LABEL?.trim()
  if (!expectedBuild || !fixtureValue || !label || !/^[a-z0-9-]+$/.test(label)) throw new Error('Set EXPECTED_BUILD_ID, FIXTURE and a short lowercase LABEL before a real run')
  const fixture = resolve(fixtureValue)
  if (!existsSync(fixture)) throw new Error('Retained human fixture does not exist: ' + fixture)
  const sourceBytes = readFileSync(fixture), source = openCourseProjectV10Archive(new Uint8Array(sourceBytes)), targets = fixtureTargets(source.project)
  const base = resolve('output/local-edit-efficiency-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, label + '-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace); const filename = join(workspace, filenameOnly); copyFileSync(fixture, filename); copyFileSync(fixture, join(directory, 'fixture-input.glx'))
  const facts: Record<string, any> = { status: 'running', phase: 'launch', label, directory, workspace, profile, filename, fixture,
    prompt, startedAt: Date.now(), expectedBuildId: expectedBuild, errors: [], runs: [], events: [], screenshots: [],
    fixtureReplay: { source: 'retained real human author snapshot', freshWorkspace: true, freshProfile: true, freshConversation: true,
      startsAsCleanCopy: true, originalLocalPromptUnchanged: true, newCreationModelCalls: 0,
      limitation: 'The retained human snapshot starts clean in this independent replay; this is not a repeated live-unsaved-human-edit acceptance.' },
    human: { titleId: targets.titleId, title, frame: targets.titleFrame, quizId: targets.quizId, successBefore: targets.quiz.success },
    saveAcceptance: { separatelyAfterModel: true, modelSaveIsNotAcceptance: true }, independentVisual: 'pending root screenshot review' }
  const evidence = join(directory, 'evidence.json'), persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, documentId = '', runId = '', captureEnabled = true
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (name: string) => { const path = join(directory, name + '.png'); await editor().screenshot({ path }); facts.screenshots.push({ name, path, at: Date.now() }); persist() }
  const launch = async (model: boolean) => {
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (model) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, ...(model ? { oauthEffort: 'high', oauthNativeConcurrency: 'owner' } : {}) })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    const result = await identity(app!); expect(result.buildInfo.buildId, 'frozen requested build before model submission').toBe(expectedBuild)
    return result
  }
  const open = async () => {
    await m20Row(page!, filenameOnly).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  const go = async (id: string) => {
    const button = editor().getByTestId('bottom-scene-' + id).locator('.bottom-scene-card__main')
    await button.click(); await expect(button).toHaveAttribute('aria-current', 'page')
  }
  const capture = async () => {
    if (!captureEnabled || !page || page.isClosed()) return
    facts.events = await page.evaluate(() => (window as any).__localEfficiencyEvents ?? [])
    const ids = [...new Set<string>([runId, ...facts.events.map((event: any) => event.runId)].filter(Boolean))]
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), ids)
    facts.runs = records.filter(Boolean).map(record => {
      const { selection, ...input } = record!.input
      return { ...record, input: { ...input, selection: { model: selection.model, parameters: selection.parameters,
        connection: { id: selection.connection.id, provider: selection.connection.provider, protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } } } }
    })
    facts.requests = facts.runs.flatMap((run: any) => run.requests.map((request: any) => ({ runId: run.runId, ...request })))
    facts.requestTiming = facts.requests.map((request: any) => ({ runId: request.runId, requestId: request.requestId, state: request.state, actualModel: request.actualModel ?? null,
      inputBytes: request.payload?.serializedBytes ?? null, timing: request.timing ?? null, failure: request.failure ?? null,
      firstContentWaitMs: request.firstContentWaitMs ?? null, usage: request.usage ?? null }))
    facts.tools = facts.runs.flatMap((run: any) => run.tools.map((tool: any) => ({ runId: run.runId, ...tool })))
    facts.requestFailures = facts.requestTiming.filter((request: any) => request.state === 'failed' || request.failure)
    facts.toolFailures = facts.tools.filter((tool: any) => tool.result?.kind === 'error' || ['failed', 'conflict', 'rejected', 'denied'].includes(tool.result?.result?.status))
    facts.saveFacts = await app!.evaluate(() => (globalThis as any).__localEfficiencySaves ?? [])
    json(join(directory, 'raw-runs.json'), facts.runs); json(join(directory, 'raw-events.json'), facts.events); persist()
  }
  const interact = async (label: string) => {
    await go(source.project.rootIds[1]); const chrome = editor().getByTestId('course-try-run-chrome')
    await chrome.getByRole('button', { name: '试运行', exact: true }).click()
    const options = targets.quiz.options as Array<{ id: string; text: string }>, correctId = targets.quiz.correctOptionIds[0] as string
    const correct = options.find(option => option.id === correctId)!, wrong = options.find(option => option.id !== correctId)!
    await expect.poll(async () => !!await visibleChoice(page!, correct.text, correct.id), { timeout: 20000 }).toBe(true)
    for (const option of options) expect(await visibleChoice(page!, option.text, option.id), option.text).toBeTruthy()
    const found = (await visibleChoice(page!, correct.text, correct.id))!, expected = targets.quiz.success + appended
    const statuses = found.frame.getByRole('status').filter({ visible: true })
    const before = await statuses.allTextContents(); expect(before.join('\n')).not.toContain(appended)
    await pointerClick(page!, found)
    const feedback = statuses.filter({ hasText: appended }); await expect(feedback).toHaveText(expected)
    const correctText = await feedback.innerText(); await shot(label + '-correct')
    await pointerClick(page!, (await visibleChoice(page!, wrong.text, wrong.id))!)
    const wrongStatus = statuses.filter({ hasText: targets.quiz.failure }); await expect(wrongStatus).toHaveText(targets.quiz.failure)
    const wrongText = await wrongStatus.innerText()
    await chrome.getByRole('button', { name: '编辑', exact: true }).click()
    facts[label + 'Interaction'] = { actualPointer: true, before, correct: correctText, wrong: wrongText, at: Date.now() }; persist()
  }
  try {
    persist(); facts.runtime = await launch(true); facts.modelConfiguration = await configureActualOfficeModel(page!, 'high')
    await chooseM20Workspace(app!, page!, workspace); documentId = await open()
    const before = await readAuthor(page!, documentId)
    expect(before.project).toEqual(source.project); expect(resourcesJSON(before.resources)).toEqual(resourcesJSON(source.resources)); expect(before.dirty).toBe(false)
    facts.before = { documentId, revision: before.revision, dirty: before.dirty, title: title, frame: before.project.instances[targets.titleId].frame }
    await go(source.project.rootIds[0]); await shot('before-human-title')
    await app!.evaluate(({ app }, directory) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'), host = load('./dist-electron/main/workbench/documentHost.js').documentHost(), fs = load('node:fs'), path = load('node:path')
      ;(globalThis as any).__localEfficiencySaves = []
      ;(globalThis as any).__localEfficiencySaveOff = host.subscribeSaves((fact: any) => {
        ;(globalThis as any).__localEfficiencySaves.push(fact); fs.appendFileSync(path.join(directory, 'raw-save-events.ndjson'), JSON.stringify(fact) + '\n')
      })
    }, directory)
    await page!.evaluate(() => {
      ;(window as any).__localEfficiencyEvents = []
      ;(window as any).__localEfficiencyOff = window.desktopAPI.execution!.subscribe(event => (window as any).__localEfficiencyEvents.push({ observedAt: Date.now(), ...event }))
    })
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(prompt)
    facts.phase = 'model-local-edit'; facts.submissionAttemptedAt = Date.now(); persist()
    await assistant.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(async () => runId = await page!.evaluate(() => (window as any).__localEfficiencyEvents.find((event: any) => event.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
    facts.runId = runId; persist()
    await expect.poll(async () => {
      await capture(); const run = facts.runs.find((run: any) => run.runId === runId)
      facts.progress = { at: Date.now(), status: run?.status, requests: run?.requests.length, tools: run?.tools.length, lastTool: run?.tools.at(-1)?.call.name }; persist()
      return run && terminal.has(run.status) ? run.status : null
    }, { timeout: 1200000, intervals: [1000, 2000] }).not.toBeNull()
    await capture(); const run = facts.runs.find((run: any) => run.runId === runId)
    facts.modelResult = { status: run.status, createdAt: run.createdAt, terminalAt: run.updatedAt, terminalObservedAt: Date.now(), modelWallMs: run.updatedAt - run.createdAt,
      requests: facts.requests.length, tools: facts.tools.length, failedRequests: facts.requestFailures.length, failedTools: facts.toolFailures.length,
      inputBytesKnown: facts.requestTiming.reduce((sum: number, request: any) => sum + (request.inputBytes ?? 0), 0),
      requestsMissingInputBytes: facts.requestTiming.filter((request: any) => request.inputBytes == null).length }
    const after = await readAuthor(page!, documentId)
    writeFileSync(join(directory, 'after-model.glx'), createCourseProjectV10Archive({ project: after.project, resources: after.resources }))
    facts.afterModel = { revision: after.revision, dirty: after.dirty, at: Date.now(), artifact: join(directory, 'after-model.glx'),
      title: plainDocumentText(textComponentDataSchema.parse(after.project.instances[targets.titleId].data).content), frame: after.project.instances[targets.titleId].frame }
    persist(); expect(run.status, 'retain failed actual model run, never silently resubmit').toBe('completed')
    for (const actual of facts.runs) {
      expect(actual.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
      expect(actual.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    }
    const expected = structuredClone(before.project)
    ;(expected.instances[targets.quizId].data as any).success = targets.quiz.success + appended
    expected.revision = after.project.revision
    expect(after.project, 'the only semantic author change is choice.data.success').toEqual(expected)
    expect(resourcesJSON(after.resources), 'Source/assets retained').toEqual(resourcesJSON(before.resources))
    expect(after.project.instances[targets.titleId]).toEqual(before.project.instances[targets.titleId])
    facts.onlySuccessChanged = true
    expect(facts.tools.filter((tool: any) => tool.call.name === 'file.save'), 'local edit did not authorize a model save').toEqual([])
    expect(facts.saveFacts.filter((fact: any) => fact.documentId === documentId && fact.status === 'saved'), 'model did not save before the separate UI save').toEqual([])
    const diskBeforeSave = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(diskBeforeSave.project).toEqual(before.project); expect(after.dirty).toBe(true)
    facts.phase = 'hot-verification'; await m20Row(page!, filenameOnly).dblclick(); await expect(editor()).toBeVisible()
    await go(source.project.rootIds[0]); await shot('after-human-title'); await interact('hot')
    expect((await readAuthor(page!, documentId)).project).toEqual(after.project)
    facts.localMechanicalAcceptedAt = Date.now(); facts.submissionToLocalMechanicalAcceptanceMs = facts.localMechanicalAcceptedAt - facts.submissionAttemptedAt
    facts.phase = 'separate-human-save'; facts.saveAcceptance.clickedAt = Date.now(); persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await readAuthor(page!, documentId)).dirty).toBe(false); await capture()
    const savedFacts = facts.saveFacts.filter((fact: any) => fact.documentId === documentId && fact.status === 'saved' && fact.time >= facts.saveAcceptance.clickedAt)
    expect(savedFacts, 'real separate save receipt').toHaveLength(1)
    const saved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(saved.project).toEqual(after.project); expect(resourcesJSON(saved.resources)).toEqual(resourcesJSON(after.resources))
    facts.saveAcceptance = { ...facts.saveAcceptance, passed: true, receipt: savedFacts[0], savedAt: Date.now() }; persist()
    captureEnabled = false; await closeM20(app!); app = undefined
    facts.phase = 'independent-offline-cold-open'; facts.coldRuntime = await launch(false)
    expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
    await chooseM20Workspace(app!, page!, workspace); const coldId = await open(), cold = await readAuthor(page!, coldId)
    expect(cold.project).toEqual(after.project); expect(resourcesJSON(cold.resources)).toEqual(resourcesJSON(after.resources)); expect(cold.dirty).toBe(false)
    await go(source.project.rootIds[0]); await shot('cold-human-title'); await interact('cold')
    facts.coldOffline = { newPid: true, privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false, noModelCalls: true }
    facts.status = 'local-edit-save-cold-mechanical-pass'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined)
    if (page && !page.isClosed()) {
      await shot('failure').catch(() => undefined)
      if (documentId) {
        const retained = await readAuthor(page, documentId).catch(() => undefined)
        if (retained) writeFileSync(join(directory, 'failure-author.glx'), createCourseProjectV10Archive({ project: retained.project, resources: retained.resources }))
      }
      const active = facts.runs.find((run: any) => run.runId === runId)
      if (active && !terminal.has(active.status)) {
        facts.cleanupStop = { runId, requestedAt: Date.now(), reason: 'test failure; preserve original outcome, no replay' }; persist()
        await page.evaluate(id => window.desktopAPI.execution!.stop(id), runId).catch(() => undefined); await capture().catch(() => undefined)
      }
    }
    throw error
  } finally {
    await capture().catch(() => undefined); facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (app) await closeM20(app)
    await info.attach('independent local-edit evidence', { path: evidence, contentType: 'application/json' })
  }
})
