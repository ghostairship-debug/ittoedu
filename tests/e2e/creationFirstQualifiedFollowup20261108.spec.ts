import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'

// Ordinary creation only. Existing layoutAdoption's RETAINED mode owns the
// unchanged native/data/quiz/readability/UI Save/offline-cold quality checks.
// This observer never stops the model at an apparently usable first draft.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const filenameOnly = '回收观察看板.glx'
export const firstQualifiedBusinessBrief = '请制作一页16:9中文互动作品《回收观察看板》，采用GLX格式，文件名为“回收观察看板.glx”。\n'
  + '这是虚构样例数据，回收量单位为千克：行动前→行动后，纸张4→6、塑料3→4、金属1→2。总回收量从8千克增加到12千克，增加4千克，总体增长率为50%。\n'
  + '请用独立原生可编辑标题、原生可编辑表格和分组柱状图清楚展示三类回收量前后变化与总量结论；页面明确标注“虚构样例数据”。\n'
  + '同一页设置一道原生可编辑、可点击的单选题：“总回收量增长了百分之多少？”，提供50%、25%、40%、75%四个选项。作答前不显示答案解释；答对后说明原来8千克、现在12千克、增加4千克，并解释总体增长率为什么是50%；答错给出清楚反馈。\n'
  + '整体采用蓝绿配色，排版清晰易读，有合适的字号层级、留白、对齐和对比度。'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
const revive = (_key: string, value: any) => value?.__bytes ? new Uint8Array(Buffer.from(value.__bytes, 'base64')) : value
const samePath = (left: string | undefined, right: string) => !!left && resolve(left).toLowerCase() === resolve(right).toLowerCase()
function modelTotals(runs: any[]) {
  const requests = runs.flatMap(run => run.requests), tools = runs.flatMap(run => run.tools)
  const usage = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'].map(field => {
    const known = requests.filter(request => Number.isFinite(request.usage?.[field]))
    return [field, { knownSubtotal: !requests.length ? 0 : known.length ? known.reduce((n, request) => n + request.usage[field], 0) : null,
      knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]
  }))
  return { runs: runs.length, requests: requests.length, failedRequests: requests.filter(request => request.state === 'failed').length,
    unfinishedRequests: requests.filter(request => request.state === 'sending').length, usage,
    purposes: Object.fromEntries([...new Set(requests.map(request => request.kind ?? 'creation'))].map(kind => [kind, requests.filter(request => (request.kind ?? 'creation') === kind).length])),
    actualModels: [...new Set(requests.map(request => request.actualModel).filter(Boolean))], tools: tools.length,
    toolErrors: tools.filter(tool => tool.result?.kind === 'error').length, notCommitted: tools.filter(tool => tool.result?.data?.commit === 'not_committed').length,
    rejectedOperations: tools.filter(tool => tool.result?.kind === 'document-operation' && ['failed', 'conflict', 'rejected'].includes(tool.result.result?.status)).length,
    inputBytesKnown: requests.reduce((sum, request) => sum + (request.payload?.serializedBytes ?? 0), 0),
    monetaryCost: null, boundary: 'All observed parent/child requests, failures and internal retries remain in raw records; absent provider counters are unknown.' }
}

test('First qualified followup 20261108: ordinary one-page creation, read-only candidate observations', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_FIRST_QUALIFIED_REAL !== '1', 'One explicitly authorized ordinary source-model observation')
  test.setTimeout(2400000)
  const expectedBuild = process.env.GUOLING_FIRST_QUALIFIED_EXPECTED_BUILD_ID?.trim()
  if (!expectedBuild) throw new Error('Set the frozen final-source expected build before this one model submission')
  expect(process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE, 'This fresh model task targets the source build').toBeFalsy()
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'first-qualified-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  const candidateDirectory = join(directory, 'candidates'); mkdirSync(workspace); mkdirSync(candidateDirectory)
  const filename = join(workspace, filenameOnly), evidence = join(directory, 'evidence.json')
  const facts: Record<string, any> = { status: 'running', phase: 'launch', directory, workspace, profile, filename, expectedBuild,
    prompt: firstQualifiedBusinessBrief, promptOrigin: 'layoutAdoption20261108 ordinary ef955 business brief; clarifies native editable quiz already required by its quality check',
    promptRequestsSaveReopenExport: false, promptRequestsToolsCoordinatesOrQuickStop: false,
    startedAt: Date.now(), submittedPrompts: 0, automaticRetry: false, freshProfile: true, freshWorkspace: true,
    model: 'gpt-6-luna', effort: 'high', nativeConcurrency: 'owner-snapshot', runs: [], jobs: [], events: [], candidates: [], samples: [], errors: [],
    independentQualification: { earliestQualifiedCandidateKey: null, candidateAppearanceInterval: null, confirmationAt: null, evidencePath: null,
      status: 'pending separate zero-model quality and independent screenshot review',
      rule: 'Formal commit, sampled render opportunity, natural run end and independent quality confirmation are distinct facts.' },
    sampling: { requestedPollIntervalMs: 1000, screenshotsPerVisibleRevisionWhileWriting: 2, extraFinalSample: true,
      continuousFirstPixelObservation: false, runtimePaintReadinessInferred: false,
      rule: 'UI revision attributes bracket screenshots. Two animation frames are a render opportunity, not a quality or first-pixel claim. Fast revisions may have no independent visible sample.' },
    posterior: { modelCallsInQualityAcceptance: 0, sameNativeDataQuizReadabilityChecks: 'tests/e2e/layoutAdoption20261108.spec.ts RETAINED + READABILITY=1',
      saveAndColdAreSeparate: true, humanHandoffAndLocalEditNotRepeated: true } }
  const persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, runId = '', previousSampleAt: number | null = null
  const exportCandidates = () => {
    for (const candidate of facts.candidates) {
      if (candidate.archivePath) continue
      const observed = JSON.parse(readFileSync(candidate.snapshotPath, 'utf8'), revive), snapshot = observed.snapshot
      const path = candidate.snapshotPath.replace(/\.json$/, '.glx')
      writeFileSync(path, createCourseProjectV10Archive({ project: snapshot.model.project, resources: snapshot.model.resources }))
      candidate.archivePath = path; candidate.archiveCreatedAt = Date.now()
      candidate.archiveMeaning = 'Read-only serialization of the exact accepted author snapshot; not an assistant save or a quality verdict.'
    }
  }
  const capture = async () => {
    if (!app || !page || page.isClosed()) return
    const events = await page.evaluate(() => (window as any).__firstQualifiedEvents ?? [])
    const ids = new Set<string>([runId, ...facts.runs.map((run: any) => run.runId), ...events.map((event: any) => event.runId)].filter(Boolean))
    let changed = true
    while (changed) {
      const jobs = await app.evaluate(async ({ app }, ids) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        return load('./dist-electron/main/workbench/workbenchToolServices.js').workbenchDelegationService().listNative(ids)
      }, [...ids])
      facts.jobs = [...new Map([...facts.jobs, ...jobs].map((job: any) => [job.jobId, job])).values()]; changed = false
      for (const job of jobs) if (job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); changed = true }
    }
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), [...ids])
    for (const record of records) if (record) {
      const safeSelection = (selection: any) => selection && ({ model: selection.model, parameters: selection.parameters,
        connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider,
          protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } })
      const safe = { ...record, input: { ...record.input, selection: safeSelection(record.input.selection), visionSelection: safeSelection(record.input.visionSelection), compressionSelection: safeSelection(record.input.compressionSelection) } }
      facts.runs = [...facts.runs.filter((run: any) => run.runId !== record.runId), safe]
    }
    const observed = await app.evaluate(() => ({ candidates: (globalThis as any).__firstQualifiedCandidates ?? [], errors: (globalThis as any).__firstQualifiedObserverErrors ?? [] }))
    const old = new Map(facts.candidates.map((candidate: any) => [candidate.key, candidate]))
    facts.candidates = observed.candidates.map((candidate: any) => ({ firstVisibleOpportunity: null, appearanceSamples: [], independentlyQualifiedAt: null,
      ...candidate, ...(old.get(candidate.key) as any ?? {}) }))
    facts.observerErrors = observed.errors; facts.events = events; facts.accounting = modelTotals(facts.runs); persist()
  }
  const sampleAppearance = async (final = false) => {
    if (!page || page.isClosed()) return
    const startedAt = Date.now(), sample: Record<string, any> = { startedAt, previousSampleAt, final, outcome: 'not-observed', firstPixelClaim: false }
    previousSampleAt = startedAt
    try {
      const editor = page.locator('.course-editor-frame').filter({ visible: true }).first()
      if (!await editor.count() || !await editor.isVisible()) { sample.outcome = 'no-visible-course-editor'; return }
      const stage = editor.locator('[data-observation-source="authoring"][data-observation-project-id][data-observation-revision]').filter({ visible: true }).first()
      if (!await stage.count()) { sample.outcome = 'no-visible-author-projection'; return }
      const documentId = await editor.getAttribute('data-document-id')
      if (!documentId) { sample.outcome = 'editor-has-no-document-identity'; return }
      const head = await page.evaluate(async id => { const state = await window.desktopAPI.documents!.read(id); return { documentId: state.documentId, epoch: state.epoch, revision: state.revision } }, documentId)
      const candidate = facts.candidates.findLast((candidate: any) => candidate.documentId === documentId && candidate.epoch === head.epoch && candidate.revision === head.revision)
      if (!candidate) { sample.outcome = 'formal-candidate-not-yet-captured'; return }
      sample.candidateKey = candidate.key
      if (!final && (candidate.appearanceSamples?.length ?? 0) >= 2) { sample.outcome = 'revision-already-sampled'; return }
      await stage.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      sample.renderOpportunityAt = Date.now()
      const before = await stage.evaluate(element => ({ projectId: element.getAttribute('data-observation-project-id'), revision: Number(element.getAttribute('data-observation-revision')),
        surfaceId: element.getAttribute('data-observation-surface-id'), ready: element.getAttribute('data-observation-ready') }))
      const path = join(candidateDirectory, candidate.documentId + '-r' + candidate.revision + '-sample-' + ((candidate.appearanceSamples?.length ?? 0) + 1) + '.png')
      sample.screenshotStartedAt = Date.now(); await editor.screenshot({ path }); sample.screenshotFinishedAt = Date.now()
      const after = await stage.evaluate(element => ({ projectId: element.getAttribute('data-observation-project-id'), revision: Number(element.getAttribute('data-observation-revision')),
        surfaceId: element.getAttribute('data-observation-surface-id') }))
      sample.path = path; sample.projectionBefore = before; sample.projectionAfter = after
      sample.sameCandidateProjectionBeforeAndAfter = before.projectId === candidate.projectId && after.projectId === candidate.projectId
        && before.revision === candidate.revision && after.revision === candidate.revision && before.surfaceId === after.surfaceId
      sample.outcome = sample.sameCandidateProjectionBeforeAndAfter ? 'candidate-render-opportunity-sampled' : 'projection-changed-or-lagged-during-screenshot'
      sample.visualQualification = 'pending independent review'
      ;(candidate.appearanceSamples ??= []).push({ ...sample })
      if (sample.sameCandidateProjectionBeforeAndAfter && !candidate.firstVisibleOpportunity) candidate.firstVisibleOpportunity = {
        lowerBoundAt: Math.max(candidate.formalObservedAt, sample.previousSampleAt ?? candidate.formalObservedAt), renderOpportunityAt: sample.renderOpportunityAt, screenshotStartedAt: sample.screenshotStartedAt,
        screenshotFinishedAt: sample.screenshotFinishedAt, path, continuousFirstPixel: false, independentlyQualified: false }
    } catch (error) { sample.outcome = 'observation-error'; sample.reason = error instanceof Error ? error.message : String(error) }
    finally { sample.finishedAt = Date.now(); facts.samples.push(sample); persist() }
  }
  try {
    persist(); facts.launchStartedAt = Date.now(); persist()
    ;({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, windowTimeoutMs: 90000, oauthEffort: 'high', oauthNativeConcurrency: 'owner' }))
    facts.launchReadyAt = Date.now(); facts.startupWallMs = facts.launchReadyAt - facts.launchStartedAt
    facts.runtime = await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, userData: app.getPath('userData') }
    })
    expect(facts.runtime.buildInfo.buildId, 'exact final source before a model call').toBe(expectedBuild)
    page.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    facts.modelConfiguration = await configureActualOfficeModel(page, 'high'); await chooseM20Workspace(app, page, workspace)
    await app.evaluate(({ app }, directory) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'), fs = load('node:fs'), path = load('node:path')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost(), state: any = globalThis
      state.__firstQualifiedCandidates = []; state.__firstQualifiedObserverErrors = []
      const encode = (_key: string, value: unknown) => value instanceof Uint8Array ? { __bytes: Buffer.from(value).toString('base64') } : value
      state.__firstQualifiedOff = host.subscribeEvents((event: any) => {
        try {
          const observedAt = Date.now(), snapshot = event.type === 'changed' ? event.snapshot : undefined
          fs.appendFileSync(path.join(directory, 'formal-events.ndjson'), JSON.stringify({ observedAt, type: event.type, operationId: event.operationId,
            documentId: snapshot?.documentId ?? event.head?.documentId ?? event.documentId, epoch: snapshot?.epoch ?? event.head?.epoch ?? event.epoch,
            revision: snapshot?.revision ?? event.head?.revision, sequence: snapshot?.sequence ?? event.head?.sequence }) + '\n')
          if (snapshot?.model.kind !== 'course-v10') return
          const key = [snapshot.documentId, snapshot.epoch, snapshot.revision].join('/'), project = snapshot.model.project
          const snapshotPath = path.join(directory, snapshot.documentId + '-' + snapshot.epoch + '-r' + snapshot.revision + '-s' + snapshot.sequence + '.json')
          fs.writeFileSync(snapshotPath, JSON.stringify({ observedAt, operationId: event.operationId, snapshot }, encode))
          if (state.__firstQualifiedCandidates.some((candidate: any) => candidate.key === key)) return
          state.__firstQualifiedCandidates.push({ key, snapshotPath, formalObservedAt: observedAt, operationId: event.operationId, documentId: snapshot.documentId,
            epoch: snapshot.epoch, revision: snapshot.revision, sequence: snapshot.sequence, binding: snapshot.binding, dirty: snapshot.dirty,
            projectId: project.id, projectTitle: project.title, rootIds: project.rootIds, instanceCount: Object.keys(project.instances).length })
        } catch (error) { state.__firstQualifiedObserverErrors.push({ at: Date.now(), message: String(error) }) }
      })
    }, candidateDirectory)
    await page.evaluate(() => {
      const state = window as any; state.__firstQualifiedEvents = []
      state.__firstQualifiedExecutionOff = window.desktopAPI.execution!.subscribe(event => state.__firstQualifiedEvents.push({ observedAt: Date.now(), ...event }))
    })
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(firstQualifiedBusinessBrief)
    facts.phase = 'ordinary-creation'; facts.submissionAttemptedAt = Date.now(); facts.submittedPrompts = 1; persist()
    await assistant.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(async () => runId = await page!.evaluate(() => (window as any).__firstQualifiedEvents.find((event: any) => event.runId)?.runId ?? ''), { timeout: 45000 }).not.toBe('')
    facts.runId = runId; persist()
    await expect.poll(async () => {
      await capture(); await sampleAppearance()
      const run = facts.runs.find((run: any) => run.runId === runId)
      facts.progress = { at: Date.now(), status: run?.status, requests: run?.requests.length, tools: run?.tools.length }; persist()
      return run && terminal.has(run.status) ? run.status : null
    }, { timeout: 1800000, intervals: [1000] }).not.toBeNull()
    facts.parentTerminalObservedAt = Date.now()
    await expect.poll(async () => {
      await capture()
      return facts.runs.every((run: any) => terminal.has(run.status) && run.requests.every((request: any) => request.state !== 'sending')
        && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state))) && facts.jobs.every((job: any) => job.terminal)
    }, { timeout: 60000, intervals: [500, 1000] }).toBe(true)
    facts.treeSettledObservedAt = Date.now(); await sampleAppearance(true)
    exportCandidates()
    const run = facts.runs.find((run: any) => run.runId === runId)
    facts.modelResult = { status: run.status, createdAt: run.createdAt, terminalAt: run.updatedAt, modelWallMs: run.updatedAt - run.createdAt,
      treeWallMs: Math.max(...facts.runs.map((run: any) => run.updatedAt)) - run.createdAt,
      lastFormalCommitAt: facts.events.filter((event: any) => event.type === 'document.commit' && event.data.applicationStatus === 'applied').at(-1)?.time ?? null }
    const targetCandidates = facts.candidates.filter((candidate: any) => samePath(candidate.binding?.path, filename) || candidate.projectTitle === '回收观察看板')
    facts.finalCandidate = targetCandidates.at(-1) ?? null
    if (facts.finalCandidate) facts.posterior.command = { executable: 'npx', args: ['playwright', 'test', 'tests/e2e/layoutAdoption20261108.spec.ts', '--workers=1'], env: {
      GUOLING_LAYOUT_ADOPTION_RETAINED: facts.finalCandidate.archivePath, GUOLING_LAYOUT_ADOPTION_EXPECTED_BUILD_ID: expectedBuild,
      GUOLING_LAYOUT_ADOPTION_LABEL: 'first-qualified-posterior', GUOLING_LAYOUT_ADOPTION_READABILITY: '1' },
      clearConflictingEnv: ['GUOLING_LAYOUT_ADOPTION_REPAIR_FROM', 'GUOLING_LAYOUT_ADOPTION_REPAIR_PROMPT', 'GUOLING_LAYOUT_ADOPTION_SOURCE_HTML',
        'GUOLING_LAYOUT_ADOPTION_BUSINESS_REFLOW', 'GUOLING_LAYOUT_ADOPTION_TIMED_HANDOFF', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE'] }
    for (const actual of facts.runs) {
      expect(actual.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
      expect(actual.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
    }
    persist(); expect(run.status, 'natural outcome retained; no automatic repair').toBe('completed')
    expect(facts.finalCandidate, 'real formal candidate exists; quality remains separately unconfirmed').toBeTruthy()
    facts.status = 'ordinary-model-ended-candidates-observed-independent-quality-pending'; facts.phase = 'awaiting-independent-posterior'
  } catch (error) {
    if (facts.launchStartedAt && !facts.launchReadyAt) facts.startupWallMs = Date.now() - facts.launchStartedAt
    facts.status = 'failed'; facts.failurePhase = facts.phase; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined); await sampleAppearance(true).catch(() => undefined)
    exportCandidates()
    if (page && !page.isClosed()) {
      const pending = facts.runs.filter((run: any) => !terminal.has(run.status) || run.requests.some((request: any) => request.state === 'sending')).map((run: any) => run.runId)
      if (pending.length) {
        facts.cleanupStop = { at: Date.now(), runIds: pending, reason: 'observer deadline/failure; preserve all outcomes without resubmission' }; persist()
        await page.evaluate(async ids => { for (const id of ids) await window.desktopAPI.execution!.stop(id) }, pending).catch(() => undefined)
        await expect.poll(async () => { await capture(); return facts.runs.every((run: any) => terminal.has(run.status) && run.requests.every((request: any) => request.state !== 'sending')) }, { timeout: 30000, intervals: [500, 1000] }).toBe(true).catch(() => undefined)
      }
    }
    throw error
  } finally {
    await capture().catch(() => undefined)
    for (const run of facts.runs) json(join(directory, 'run-' + run.runId + '.json'), run)
    json(join(directory, 'execution-events.json'), facts.events)
    facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (app) await closeM20(app)
    await info.attach('ordinary first-qualified observation evidence', { path: evidence, contentType: 'application/json' })
  }
})
