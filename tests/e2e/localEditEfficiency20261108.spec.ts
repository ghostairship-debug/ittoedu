import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { blockNode, editTitle, glxButton, glxEditor, goPage, readAuthor, readProject, titleBlock } from './helpers/glxEfficiency'
import { electricityAnswers as answers, electricityProject, electricityTitle, revisedTitle as title } from './helpers/electricityProject'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// One explicit paid local-edit run, with no creation task or inherited chat.
// GUOLING_LOCAL_EDIT_FIXTURE=builtin exercises an actual unsaved edit. A path
// instead replays a retained GLX in a fresh profile. Never retry a model run.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const appended = '先查漏，再节电。'
const filenameOnly = '校园节电观察.glx'
const prompt = '我已在画布中把首页标题改为“' + title + '”，并向右移动了标题，这些人工修改尚未保存。请保留当前人工标题、位置和其他所有内容、对象、数据、版式与互动行为。只在第2页答对反馈的原解释末尾追加一句“先查漏，再节电。”，原解释保留。'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
async function retainAuthor(directory: string, name: string, author: Awaited<ReturnType<typeof readAuthor>>) {
  if (Object.keys(author.resources).length) {
    // Snapshot media handles cannot be used to manufacture an independent archive.
    // Keep editable source evidence with the retained original as the media owner.
    const path = join(directory, name + '-sources.json')
    json(path, { project: author.project, media: author.resources, original: 'fixture-input.glx' })
    return path
  }
  const path = join(directory, name + '.glx')
  writeFileSync(path, await createGlxBytes(author.model))
  return path
}
async function identity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, appPath: app.getAppPath(), userData: app.getPath('userData') }
  })
}
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
async function visibleChoice(page: Page, text: string): Promise<{ frame: Frame; locator: Locator } | null> {
  const name = new RegExp('^(?:[A-Z][.、．]\\s*)?' + escaped(text) + '$')
  for (const frame of page.frames()) {
    if (frame.isDetached() || frame === page.mainFrame()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || current.parentFrame() === page.mainFrame() &&
        !await owner.evaluate(node => node instanceof Element && !!node.closest('.glx-workspace[data-active="true"] .glx-surface-page'))) {
        visible = false; break
      }
    }
    if (!visible) continue
    const choices = frame.getByRole('button', { name })
    for (let i = 0; i < await choices.count(); i++) {
      const locator = choices.nth(i)
      if (await locator.isVisible()) return { frame, locator }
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
  const builtin = fixtureValue === 'builtin'
  const fixture = builtin ? fixtureValue : resolve(fixtureValue)
  if (!builtin && !existsSync(fixture)) throw new Error('Retained human fixture does not exist: ' + fixture)
  const bytes = builtin ? await createGlxBytes(electricityProject()) : readFileSync(fixture)
  const source = await readProject(bytes)
  const originalTitle = titleBlock(source.project, builtin ? electricityTitle : title), pages = source.project.deck.pages
  expect(pages).toHaveLength(2)
  const base = resolve('output/local-edit-efficiency-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, label + '-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace); const filename = join(workspace, filenameOnly)
  writeFileSync(filename, bytes); copyFileSync(filename, join(directory, 'fixture-input.glx'))
  const facts: Record<string, any> = { status: 'running', phase: 'launch', label, directory, workspace, profile, filename, fixture,
    prompt, startedAt: Date.now(), expectedBuildId: expectedBuild, errors: [], runs: [], events: [], screenshots: [],
    fixtureReplay: { source: builtin ? 'independent two-page GLX v2 control' : 'retained real human author snapshot', freshWorkspace: true, freshProfile: true, freshConversation: true,
      startsAsCleanCopy: true, originalLocalPromptUnchanged: true, newCreationModelCalls: 0,
      liveUnsavedEdit: builtin, limitation: builtin ? 'Generated control with real UI edits' : 'The retained human snapshot starts clean.' },
    human: { titleId: originalTitle.id, title, originalFrame: originalTitle.frame, quizPage: pages[1].id },
    saveAcceptance: { separatelyAfterModel: true, modelSaveIsNotAcceptance: true }, independentVisual: 'pending root screenshot review' }
  const evidence = join(directory, 'evidence.json'), persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, documentId = '', runId = '', captureEnabled = true
  const editor = () => glxEditor(page!)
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
  const go = (id: string) => goPage(page!, source.project, id)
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
  const interact = async (label: 'before' | 'hot' | 'cold') => {
    const startedAt = Date.now()
    await go(pages[1].id)
    await glxButton(page!, '预览').click()
    await expect.poll(async () => !!await visibleChoice(page!, answers[0]), { timeout: 20000 }).toBe(true)
    for (const answer of answers) expect(await visibleChoice(page!, answer), answer).toBeTruthy()
    const found = (await visibleChoice(page!, answers[0]))!
    const statuses = found.frame.getByRole('status').filter({ visible: true })
    const before = await statuses.allTextContents()
    expect(before.join('\n')).not.toMatch(/先查漏|回答正确|答对|90\s*[÷/]\s*600/)
    const answerAt = Date.now()
    await pointerClick(page!, found)
    const feedback = statuses.filter({ hasText: /15\s*[%％]/ })
    await expect(feedback).toBeVisible()
    const correct = await feedback.innerText()
    for (const value of ['600', '510', '90', '15%']) expect(correct.replace(/[,，\s]/g, '')).toContain(value)
    if (label === 'before') {
      expect(correct).not.toContain(appended)
      expect(correct).toMatch(/总(?:量|用电量|节省量)|加权|权重|基数/)
      expect(correct).toMatch(/平均/)
    } else expect(correct).toBe(facts.beforeInteraction.correct + appended)
    const feedbackAt = Date.now()
    await shot(label + '-correct')
    await pointerClick(page!, (await visibleChoice(page!, answers[1]))!)
    await expect.poll(async () => (await statuses.allInnerTexts()).join('\n').trim()).not.toBe(correct)
    const wrong = (await statuses.allInnerTexts()).join('\n').trim()
    expect(wrong).toBeTruthy()
    if (label !== 'before') expect(wrong).toBe(facts.beforeInteraction.wrong)
    await glxButton(page!, '返回编辑').click()
    facts[label + 'Interaction'] = { actualPointer: true, before, correct, wrong, startedAt,
      answerAt, feedbackAt, feedbackMs: feedbackAt - answerAt, at: Date.now() }; persist()
  }
  try {
    persist(); facts.runtime = await launch(true); facts.modelConfiguration = await configureActualOfficeModel(page!, 'high')
    await chooseM20Workspace(app!, page!, workspace); documentId = await open()
    const opened = await readAuthor(page!, documentId)
    expect(opened.project).toEqual(source.project); expect(opened.resources).toEqual(source.resources); expect(opened.dirty).toBe(false)
    if (builtin) {
      const { startedAt, inputStartedAt, moveStartedAt, finishedAt } = await editTitle(page!, documentId, electricityTitle, title, true)
      facts.human.timing = { startedAt, inputStartedAt, moveStartedAt, finishedAt }
    }
    const before = await readAuthor(page!, documentId)
    expect(before.dirty).toBe(builtin)
    const titleSource = titleBlock(before.project, title)
    facts.human.frame = titleSource.frame
    facts.before = { documentId, revision: before.revision, dirty: before.dirty, title, frame: titleSource.frame }
    await go(pages[0].id)
    await expect(blockNode(page!, titleSource.id).frameLocator('iframe.glx-frame').locator('h1,h2,h3,h4,h5,h6')).toHaveText(title)
    await shot('before-human-title')
    await interact('before')
    await go(pages[0].id)
    expect((await readAuthor(page!, documentId)).project).toEqual(before.project)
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
    const artifact = await retainAuthor(directory, 'after-model', after)
    facts.afterModel = { revision: after.revision, dirty: after.dirty, at: Date.now(), artifact,
      title, frame: titleBlock(after.project, title).frame }
    persist(); expect(run.status, 'retain failed actual model run, never silently resubmit').toBe('completed')
    for (const actual of facts.runs) {
      expect(actual.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
      expect(actual.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    }
    // The live feedback must actually change and no author source, relation,
    // media reference or frame outside this one insertion may differ.
    const expected = structuredClone(before.project)
    const changed = Object.keys(expected.files).filter(path => typeof expected.files[path] === 'string' &&
      expected.files[path] !== after.project.files[path])
    expect(changed).toHaveLength(1)
    const path = changed[0], actual = after.project.files[path]
    if (typeof actual !== 'string') throw new Error('Expected an editable feedback source')
    expect(actual.split(appended)).toHaveLength(2)
    expect(actual.replace(appended, '')).toBe(expected.files[path])
    expected.files[path] = actual
    expect(after.project).toEqual(expected)
    expect(after.resources).toEqual(before.resources)
    expect(titleBlock(after.project, title)).toEqual(titleSource)
    facts.onlySuccessChanged = true; facts.changedPath = path
    expect(facts.tools.filter((tool: any) => ['file.save', 'task.delivery'].includes(tool.call.name)), 'local edit did not authorize a model save').toEqual([])
    expect(facts.saveFacts.filter((fact: any) => fact.documentId === documentId && fact.status === 'saved'), 'model did not save before the separate UI save').toEqual([])
    const diskBeforeSave = await readProject(filename)
    expect(diskBeforeSave.project).toEqual(opened.project); expect(diskBeforeSave.resources).toEqual(opened.resources); expect(after.dirty).toBe(true)
    facts.phase = 'hot-verification'; await m20Row(page!, filenameOnly).dblclick(); await expect(editor()).toBeVisible()
    await go(pages[0].id); await shot('after-human-title'); await interact('hot')
    expect((await readAuthor(page!, documentId)).project).toEqual(after.project)
    facts.localMechanicalAcceptedAt = Date.now(); facts.submissionToLocalMechanicalAcceptanceMs = facts.localMechanicalAcceptedAt - facts.submissionAttemptedAt
    facts.phase = 'separate-human-save'; facts.saveAcceptance.clickedAt = Date.now(); persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => {
      await capture()
      return facts.saveFacts.some((fact: any) => fact.documentId === documentId && fact.status === 'saved' && fact.time >= facts.saveAcceptance.clickedAt)
    }).toBe(true)
    await expect.poll(async () => (await readAuthor(page!, documentId)).dirty).toBe(false)
    const savedFacts = facts.saveFacts.filter((fact: any) => fact.documentId === documentId && fact.status === 'saved' && fact.time >= facts.saveAcceptance.clickedAt)
    expect(savedFacts, 'real separate save receipt').toHaveLength(1)
    const saved = await readProject(filename)
    expect(saved.project).toEqual(after.project); expect(saved.resources).toEqual(after.resources)
    facts.saveAcceptance = { ...facts.saveAcceptance, passed: true, receipt: savedFacts[0], savedAt: Date.now() }; persist()
    captureEnabled = false; await closeM20(app!); app = undefined
    facts.phase = 'independent-offline-cold-open'; facts.coldRuntime = await launch(false)
    expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
    await chooseM20Workspace(app!, page!, workspace); const coldId = await open(), cold = await readAuthor(page!, coldId)
    expect(cold.project).toEqual(after.project); expect(cold.resources).toEqual(after.resources); expect(cold.dirty).toBe(false)
    await go(pages[0].id); await shot('cold-human-title'); await interact('cold')
    const final = await readAuthor(page!, coldId)
    expect(final.project).toEqual(cold.project); expect(final.dirty).toBe(false)
    facts.coldOffline = { newPid: true, privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false, noModelCalls: true }
    facts.status = 'local-edit-save-cold-mechanical-pass'; facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined)
    if (page && !page.isClosed()) {
      await shot('failure').catch(() => undefined)
      if (documentId) {
        const retained = await readAuthor(page, documentId).catch(() => undefined)
        if (retained) facts.failureAuthor = await retainAuthor(directory, 'failure-author', retained)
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
