import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openCourseProjectV10Archive, createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'

// This is an explicit continuation of one retained real author session. It must
// never create a replacement model run, import the exported checkpoint, or
// silently substitute a different/newer recovery record.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const defaultDirectory = 'output/layout-adoption-20261108/followup-chart-first-startup-fixed-4l5nDD'
const oldDocumentId = '8f2ac6ee-b459-40ea-a3c6-0bc95fb92d8b'
const expectedBuild = '2026-11-08T07-59-13-748Z-375dac376872'
const filenameOnly = '回收观察看板.glx'
const humanTitle = '回收观察看板 · 人工校订'
const feedbackAppend = '按总量计算，不能把各类百分比直接相加。'
const samePath = (left: string, right: string) => resolve(left).toLowerCase() === resolve(right).toLowerCase()
const resourceValues = (resources: DocumentResources) => ({
  assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, Array.from(bytes)])),
  components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id,
    Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Array.from(bytes)]))])),
})
async function author(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected the formal GLX author session')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, dirty: snapshot.dirty,
      undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth, recovered: snapshot.recovered,
      binding: snapshot.binding, project: snapshot.model.project, resources: snapshot.model.resources }
  }, documentId)
}

test('zero-model explicit recovery of the retained human and AI author, UI Save and new-PID disk reopen', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_CREATION_RECOVERY_FOLLOWUP !== '1',
    'Opt in to the exact original-profile recovery continuation; no automatic replay')
  test.setTimeout(180000)
  expect(process.env.COURSEWARE_E2E_PACKAGED_EXECUTABLE, 'This continuation targets the existing375 source build').toBeFalsy()
  const directory = resolve(process.env.GUOLING_CREATION_RECOVERY_DIRECTORY || defaultDirectory)
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  const filename = join(workspace, filenameOnly), expectedPath = join(directory, 'failure-author.glx')
  expect(existsSync(expectedPath)).toBe(true); expect(existsSync(filename)).toBe(true); expect(existsSync(profile)).toBe(true)
  const expectedBytes = readFileSync(expectedPath), expected = openCourseProjectV10Archive(new Uint8Array(expectedBytes))
  expect(expected.project.revision).toBe(14)
  const diskBeforeBytes = readFileSync(filename), diskBefore = openCourseProjectV10Archive(new Uint8Array(diskBeforeBytes))
  expect(diskBefore.project.revision, 'The original unsaved live state is distinct from its saved disk baseline').toBe(9)
  const bindingEnvelope = JSON.parse(readFileSync(join(profile, 'workbench-v2/documents',
    'c8ec41165a026d37dd649c1eb9525e2fea61c53d758aeb3ef878acc140d54297.journal.binding.json'), 'utf8'))
  const retainedBinding = JSON.parse(bindingEnvelope.body)
  expect(retainedBinding).toMatchObject({ documentId: oldDocumentId, revision: 14, savedRevision: 9, disposition: 'active' })
  const output = mkdtempSync(join(directory, 'recovery-ui-'))
  const evidence = join(output, 'recovery-ui-evidence.json')
  writeFileSync(join(output, 'recovery-ui-disk-before.glx'), diskBeforeBytes, { flag: 'wx' })
  const facts: Record<string, any> = { status: 'running', phase: 'launch', directory, workspace, profile, output,
    filename, expectedPath, oldDocumentId, expectedBuild, startedAt: Date.now(), modelCallsThisRun: 0,
    explicitAction: 'Original recovery through WorkspaceRecoveryPanel, then actual UI Save', launches: [], errors: [], checks: {},
    retainedBinding,
    boundary: 'No model submission or checkpoint import. Private Electron HTTP/HTTPS and Chromium offline; host network is unchanged. Existing interactive branches are not repeated.' }
  const persist = () => writeFileSync(evidence, JSON.stringify(facts, null, 2) + '\n')
  let app: ElectronApplication | undefined, page: Page | undefined, activeDocumentId: string | undefined
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const capture = async (label: string) => {
    if (!page || page.isClosed()) return
    await page.screenshot({ path: join(output, `recovery-ui-${label}.png`), fullPage: true })
  }
  const launch = async (label: string) => {
    // launchM20's fixed offline receipt stays in a new output directory and
    // cannot overwrite the historical electron-session-offline.json.
    const launchDirectory = join(output, `recovery-ui-${label}`); mkdirSync(launchDirectory)
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20({ directory: launchDirectory, workspace, profile }, { visible: true })) }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    const runtime = await app!.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, userData: app.getPath('userData'), buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO }
    })
    expect(runtime.buildInfo.buildId).toBe(expectedBuild); expect(samePath(runtime.userData, profile)).toBe(true)
    facts.launches.push({ ...runtime, label, readyAt: Date.now() }); persist()
    await chooseM20Workspace(app!, page!, workspace)
    return runtime
  }
  const openEditor = async () => {
    await expect(editor()).toBeVisible({ timeout: 45000 })
    const button = editor().getByRole('button', { name: '在编辑器中打开', exact: true })
    if (await button.count()) await button.click()
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); activeDocumentId = id!
    return id!
  }
  const titleAndFeedback = (state: Awaited<ReturnType<typeof author>>) => {
    const texts = Object.values(state.project.instances).flatMap(instance => {
      const text = textComponentDataSchema.safeParse(instance.data)
      return text.success ? [plainDocumentText(text.data.content)] : []
    })
    expect(texts).toContain(humanTitle)
    expect(Object.values(state.project.instances).some(instance => {
      const value = instance.data as Record<string, unknown>
      return typeof value.success === 'string' && value.success.endsWith(feedbackAppend)
    })).toBe(true)
    return { humanTitle, feedbackAppend }
  }
  persist()
  try {
    const warmRuntime = await launch('warm')
    facts.phase = 'exact-recovery-discovery'
    const live = await page!.evaluate(() => window.desktopAPI.documents!.list())
    const boundLive = live.filter(snapshot => snapshot.binding.kind === 'file' && samePath(snapshot.binding.path, filename))
    facts.liveBeforeRecovery = boundLive.map(({ documentId, revision, dirty }) => ({ documentId, revision, dirty })); persist()
    expect(boundLive.length, 'Do not choose between multiple live owners').toBeLessThanOrEqual(1)
    if (boundLive.length) {
      expect(boundLive[0].documentId).not.toBe(oldDocumentId)
      expect(boundLive[0].dirty, 'Never discard a live conflicting draft to make recovery pass').toBe(false)
      expect(boundLive[0].revision).toBe(9)
      await page!.locator('.workspace-document-tabs').getByRole('button', { name: `关闭 ${filenameOnly}`, exact: true }).click()
      await expect.poll(async () => (await page!.evaluate(() => window.desktopAPI.documents!.list()))
        .some(snapshot => snapshot.documentId === boundLive[0].documentId)).toBe(false)
      facts.cleanDiskSessionClosedThroughUi = boundLive[0].documentId
    }
    const summaries = await page!.evaluate(() => window.desktopAPI.documents!.recoverySummaries!())
    const candidates = summaries.filter(snapshot => snapshot.binding.kind === 'file' && samePath(snapshot.binding.path, filename))
    facts.recoveryCandidates = candidates; persist()
    expect(candidates, 'Exactly the retained original recovery, never an automatically selected newer draft').toHaveLength(1)
    expect(candidates[0]).toMatchObject({ documentId: oldDocumentId, revision: 14, dirty: true, recoverable: true })
    expect(candidates[0].recoveryUnavailable).toBeUndefined(); expect(candidates[0].rawInputOnly).toBeFalsy()
    await page!.locator('.lesson-workspace-toolbar').getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
    const panel = page!.getByRole('complementary', { name: '未保存文档的恢复稿', exact: true })
    const row = panel.locator('li').filter({ has: page!.locator('small').filter({ hasText: filename }) })
    await expect(row).toHaveCount(1)
    facts.phase = 'explicit-ui-original-recovery'; persist()
    await row.getByRole('button', { name: '恢复并打开', exact: true }).click()
    const restoredId = await openEditor(); expect(restoredId).toBe(oldDocumentId)
    const restored = await author(page!, restoredId)
    expect(restored.revision).toBe(14); expect(restored.dirty).toBe(true); expect(restored.undoDepth).toBe(5)
    expect(restored.project).toEqual(expected.project); expect(resourceValues(restored.resources)).toEqual(resourceValues(expected.resources))
    expect(restored.binding.kind).toBe('file')
    if (restored.binding.kind === 'file') expect(samePath(restored.binding.path, filename)).toBe(true)
    facts.restored = { documentId: restored.documentId, epoch: restored.epoch, revision: restored.revision,
      dirty: restored.dirty, undoDepth: restored.undoDepth, recovered: restored.recovered, ...titleAndFeedback(restored) }
    const stillSaved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(stillSaved.project).toEqual(diskBefore.project); expect(resourceValues(stillSaved.resources)).toEqual(resourceValues(diskBefore.resources))
    facts.checks.explicitRecoveryExact = true; facts.checks.recoveryDidNotSaveOriginal = true
    writeFileSync(join(output, 'recovery-ui-restored-author.glx'), createCourseProjectV10Archive({ project: restored.project, resources: restored.resources }), { flag: 'wx' })
    await capture('restored'); facts.phase = 'explicit-ui-save'; persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await author(page!, restoredId)).dirty).toBe(false)
    const saved = await author(page!, restoredId), diskSaved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(saved.project).toEqual(restored.project); expect(diskSaved.project).toEqual(saved.project)
    expect(resourceValues(diskSaved.resources)).toEqual(resourceValues(saved.resources)); expect(saved.undoDepth).toBe(restored.undoDepth)
    facts.saved = { revision: saved.revision, dirty: saved.dirty, undoDepth: saved.undoDepth, at: Date.now() }
    facts.checks.uiSavedActualRecoveredSession = true; await capture('saved'); persist()
    await closeM20(app!); app = undefined; page = undefined; activeDocumentId = undefined
    facts.phase = 'new-pid-disk-reopen'; persist()
    const coldRuntime = await launch('cold'); expect(coldRuntime.pid).not.toBe(warmRuntime.pid)
    await m20Row(page!, filenameOnly).dblclick()
    const coldId = await openEditor(), cold = await author(page!, coldId)
    expect(cold.project).toEqual(diskSaved.project); expect(resourceValues(cold.resources)).toEqual(resourceValues(diskSaved.resources))
    expect(cold.dirty).toBe(false)
    facts.cold = { documentId: coldId, revision: cold.revision, dirty: cold.dirty, pid: coldRuntime.pid, ...titleAndFeedback(cold) }
    facts.checks.newPidOrdinaryOpenEqualsSaved = true; facts.checks.humanTitleAndFeedbackRetained = true
    expect(facts.errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; await capture('cold'); persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && !page.isClosed()) {
      facts.liveAtFailure = await page.evaluate(() => window.desktopAPI.documents!.list()).catch(() => [])
      facts.recoveriesAtFailure = await page.evaluate(() => window.desktopAPI.documents!.recoverySummaries!()).catch(() => [])
      if (activeDocumentId) {
        const state = await author(page, activeDocumentId).catch(() => undefined)
        if (state) writeFileSync(join(output, 'recovery-ui-failure-author.glx'), createCourseProjectV10Archive({ project: state.project, resources: state.resources }), { flag: 'wx' })
      }
      await capture('failure').catch(() => undefined)
    }
    persist(); throw error
  } finally {
    facts.finishedAt = Date.now(); persist()
    if (app) await closeM20(app)
    await info.attach('recovery-ui-evidence', { path: evidence, contentType: 'application/json' })
  }
})
