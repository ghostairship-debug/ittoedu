import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'

// This continues the exact a4 file and profile through ordinary UI History.
// It performs no text input and never imports, edits or deletes a journal.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })

const defaultSource = 'output/creation-followup-20261108/native-ime-sky-ppt-fixed-a4/evidence.json'
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
const samePath = (left: string, right: string) => resolve(left).toLowerCase() === resolve(right).toLowerCase()

function target(inspection: ReturnType<typeof inspectOfficeContent>) {
  if (inspection.format !== 'pptx') throw new Error('Expected the retained native PPT inspection')
  const shapes = inspection.slides[0]!.shapes
  const shape = shapes.find(shape => shape.name === 'native-ime-target')
  if (!shape) throw new Error('The retained native input target is absent')
  return { text: shape.text, targetId: shape.shapeId, preserved: shapes.filter(shape => shape.name !== 'native-ime-target') }
}

async function readDraft(page: Page, file: string) {
  // Call only after the UI has acknowledged the preceding operation. A stale
  // read is reported, not hidden in an expect.poll callback or a write retry.
  return page.evaluate(async path => {
    const value = await window.desktopAPI.pptxPreview!({ type: 'pptx-preview.open', path, draft: true })
    if (!value.inspection || !value.history) throw new Error(value.editingError ?? 'Retained PPT inspection/history unavailable')
    return { inspection: value.inspection, history: value.history, draftDirty: value.draftDirty, binding: value.binding }
  }, file)
}

test('zero-model posterior of actual a4 native PPT input uses its retained History, UI Save and new-PID reopen', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_IME_POSTERIOR_AUTHORIZED !== '1',
    'Root alone runs the retained native-input posterior on the exact original file/profile')
  test.setTimeout(240_000)
  const sourcePath = resolve(process.env.GUOLING_IME_POSTERIOR_SOURCE || defaultSource)
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'))
  const originalStage = source.formats?.find((stage: any) => stage.format === 'pptx')
  if (!originalStage?.committedTarget || !originalStage.committed?.history) throw new Error('The source has no actual committed native PPT facts')
  for (const key of ['trustedStart', 'trustedChineseUpdate', 'trustedChineseBeforeInput', 'trustedChineseInput', 'ended']) {
    expect(originalStage.compositionProof?.[key], `Retained actual input proof: ${key}`).toBe(true)
  }
  expect(originalStage.compositionProof.scriptedDispatches).toEqual([])
  expect(originalStage.committed.history.undoDepth).toBe(1)
  expect(originalStage.committed.history.entries).toHaveLength(1)
  const historyEntry = originalStage.committed.history.entries[0]
  expect(historyEntry.actor).toBe('human'); expect(historyEntry.id).toBeTruthy()
  const expected = originalStage.committedTarget, original = originalStage.original
  expect(/[\u3400-\u9fff]/u.test(expected.text)).toBe(true)
  expect(expected.targetId).toBe(original.targetId)
  expect(expected.preserved).toEqual(original.preserved)
  const file = resolve(originalStage.file), workspace = resolve(originalStage.workspace), profile = resolve(originalStage.profile)
  expect(existsSync(file)).toBe(true); expect(existsSync(profile)).toBe(true)
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  const directory = process.env.GUOLING_IME_POSTERIOR_DIRECTORY
    ? resolve(process.env.GUOLING_IME_POSTERIOR_DIRECTORY) : mkdtempSync(join(base, 'native-ime-posterior-'))
  mkdirSync(directory, { recursive: true })
  if (existsSync(join(directory, 'evidence.json'))) throw new Error('Use a fresh posterior output directory; old evidence stays immutable')
  const disk = () => target(inspectOfficeContent(readFileSync(file), 'pptx'))
  const beforeBytes = readFileSync(file)
  writeFileSync(join(directory, 'retained-disk-before.pptx'), beforeBytes, { flag: 'wx' })
  const facts: Record<string, any> = { status: 'running', phase: 'preparation', directory, sourcePath, file, workspace, profile,
    startedAt: new Date().toISOString(), originalFailure: { status: source.status, phase: source.phase, failure: source.failure },
    actualInputSource: { proof: originalStage.compositionProof, nativeEventCount: originalStage.native?.events?.length,
      continuation: originalStage.continuation, runtime: originalStage.runtime },
    historyEntry, expected, original, diskBefore: disk(), launches: [], errors: [], checks: {},
    inputThisRun: false, modelCallsThisRun: 0, journalMutationsByHarness: false,
    boundary: 'The real input proof remains the a4 source. This posterior only uses ordinary UI recovery/History/Save on the same file/profile; no text editing, journal deletion or unknown-write replay.' }
  const persist = () => json(join(directory, 'evidence.json'), facts)
  persist(); console.log(JSON.stringify({ status: 'prepared-retained-posterior', directory, sourcePath }))
  let app: ElectronApplication | undefined, page: Page | undefined
  const previousOffline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  const editor = () => page!.locator('.pptx-editor').filter({ visible: true })
  const undo = () => editor().getByRole('button', { name: '撤销', exact: true })
  const redo = () => editor().getByRole('button', { name: '重做', exact: true })
  const stage = () => editor().getByTestId('pptx-edit-surface')
  const screenshot = async (name: string) => {
    if (page && !page.isClosed()) await page.screenshot({ path: join(directory, `${name}.png`) })
  }
  const launch = async (name: string) => {
    const launchDirectory = join(directory, name); mkdirSync(launchDirectory)
    ;({ app, page } = await launchM20({ directory: launchDirectory, workspace, profile }, { visible: true }))
    page.on('pageerror', error => { facts.errors.push({ phase: facts.phase, message: error.message }); persist() })
    const runtime = await app.evaluate(({ app, BrowserWindow }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const window = BrowserWindow.getAllWindows()[0]
      return { pid: process.pid, profile: app.getPath('userData'), executable: process.execPath,
        appPath: app.getAppPath(), packaged: app.isPackaged,
        buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO,
        hwnd: window ? Number(window.getNativeWindowHandle().readBigUInt64LE()) : undefined }
    })
    expect(samePath(runtime.profile, profile)).toBe(true)
    expect(runtime.pid).not.toBe(originalStage.runtime.pid)
    facts.launches.push({ name, ...runtime }); persist()
    await chooseM20Workspace(app, page, workspace)
    return runtime
  }
  const explicitRecoveryIfOffered = async () => {
    const toggle = page!.getByRole('button', { name: /^恢复稿(?:（|$)/ })
    if (!await toggle.count()) { facts.recoveryUi = { offered: false }; return }
    const expanded = await toggle.getAttribute('aria-expanded') === 'true'
    if (!expanded) await toggle.click()
    const panel = page!.getByRole('complementary', { name: '未保存文档的恢复稿', exact: true })
    await expect(panel).toBeVisible()
    const row = panel.locator('li').filter({ hasText: file })
    facts.recoveryUi = { panelPresent: true, matchingRows: await row.count(), panelText: await panel.innerText() }
    if (await row.count()) {
      await expect(row).toHaveCount(1)
      const button = row.getByRole('button', { name: /^(恢复并打开|打开已恢复稿)$/ })
      if (!await button.count()) throw new Error('The retained source has a recovery row but no supported ordinary recovery action')
      await button.click(); facts.recoveryUi.explicitlyRestored = true
    }
    await panel.getByRole('button', { name: '关闭', exact: true }).click(); persist()
  }
  const opened = async () => {
    await m20Row(page!, basename(file)).dblclick()
    await expect(editor()).toBeVisible({ timeout: 45_000 })
    await expect(stage()).toContainText('Native IME ppt:', { timeout: 45_000 })
    // One actual retained entry must be either applied or undone. Wait for its
    // UI projection before a read; this is not a retry of any mutation.
    await expect.poll(async () => await undo().isEnabled() || await redo().isEnabled()).toBe(true)
  }
  const assertIdentityAndPreserved = (state: Awaited<ReturnType<typeof readDraft>>) => {
    const value = target(state.inspection)
    expect(value.targetId).toBe(expected.targetId); expect(value.preserved).toEqual(expected.preserved)
    return value
  }
  const assertAppliedHistory = (state: Awaited<ReturnType<typeof readDraft>>) => {
    expect(state.history.undoDepth).toBe(1); expect(state.history.redoDepth).toBe(0)
    expect(state.history.entries).toHaveLength(1); expect(state.history.entries[0]).toEqual(historyEntry)
    expect(assertIdentityAndPreserved(state).text).toBe(expected.text)
  }
  const saveUi = async (name: string, text: string) => {
    facts.phase = name; persist()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor().locator('.pptx-editor__status')).toHaveText('已保存')
    expect(disk().text).toBe(text); expect(disk().targetId).toBe(expected.targetId)
    expect(disk().preserved).toEqual(expected.preserved)
    const state = await readDraft(page!, file)
    expect(state.draftDirty).not.toBe(true)
    assertIdentityAndPreserved(state)
    facts[name] = { disk: disk(), history: state.history, draftDirty: state.draftDirty }; persist()
    return state
  }
  const redoUi = async (name: string) => {
    facts.phase = name; persist()
    await expect(undo()).toBeDisabled(); await expect(redo()).toBeEnabled()
    await redo().click()
    await expect(undo()).toBeEnabled() // Was disabled: UI acknowledges the worker/receipt.
    await expect(redo()).toBeDisabled()
    await expect(stage()).toContainText(expected.text)
    const state = await readDraft(page!, file); assertAppliedHistory(state)
    facts[name] = state; persist(); return state
  }
  try {
    facts.phase = 'retained-first-launch'; persist()
    const firstRuntime = await launch('warm')
    await screenshot('initial-workspace')
    await explicitRecoveryIfOffered(); await opened()
    facts.phase = 'inspect-actual-retained-start'; persist()
    const initial = await readDraft(page!, file)
    facts.initial = initial; facts.initialDisk = disk(); await screenshot('actual-retained-start'); persist()
    const initialValue = assertIdentityAndPreserved(initial)
    if (initialValue.text === original.text && initial.history.undoDepth === 0 && initial.history.redoDepth === 1) {
      facts.recoveryMode = 'ordinary-open-adopted-retained-undone-state; explicitly redo the known entry'
      await redoUi('restore-a4-entry-by-ui-redo')
      await saveUi('save-restored-a4-chinese', expected.text)
    } else if (initialValue.text === expected.text && initial.history.undoDepth === 1 && initial.history.redoDepth === 0) {
      facts.recoveryMode = 'ordinary-open-has-saved-chinese-and-one-known-entry'
      assertAppliedHistory(initial)
      if (initial.draftDirty || disk().text !== expected.text) await saveUi('save-actual-starting-chinese', expected.text)
    } else {
      throw new Error('The actual retained state is neither the known a4 Chinese entry nor its one-step Undo; preserve this state and inspect the blocker')
    }
    facts.phase = 'ui-undo-known-a4-entry'; persist()
    await expect(redo()).toBeDisabled(); await expect(undo()).toBeEnabled()
    await undo().click()
    await expect(redo()).toBeEnabled() // Was disabled: do not read inside Undo's worker/CAS interval.
    await expect(undo()).toBeDisabled()
    await expect(stage()).toContainText(original.text.trim())
    const undone = await readDraft(page!, file)
    expect(assertIdentityAndPreserved(undone).text).toBe(original.text)
    expect(undone.history.undoDepth).toBe(0); expect(undone.history.redoDepth).toBe(1)
    facts.undone = undone; persist()
    await saveUi('undo-save-original', original.text)
    await redoUi('ui-redo-same-a4-entry')
    const finalSaved = await saveUi('redo-save-chinese', expected.text); assertAppliedHistory(finalSaved)
    await screenshot('chinese-saved-after-history')
    await closeM20(app!); app = undefined; page = undefined
    facts.phase = 'new-pid-ordinary-disk-reopen'; persist()
    const coldRuntime = await launch('cold'); expect(coldRuntime.pid).not.toBe(firstRuntime.pid)
    await opened(); await expect(stage()).toContainText(expected.text)
    const cold = await readDraft(page!, file); assertAppliedHistory(cold)
    expect(cold.draftDirty).not.toBe(true); expect(disk()).toEqual(expected)
    facts.cold = cold; facts.checks = { actualA4InputProofReusedWithoutModification: true, sameOriginalFileAndProfile: true,
      sameTargetAndNonTargetSemantics: true, sameSingleHistoryEntryId: historyEntry.id,
      undoSavedOriginal: true, redoSavedChinese: true, newPidColdOriginalChinese: true }
    await screenshot('cold-original-chinese')
    expect(facts.errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.finishedAt = new Date().toISOString(); persist()
    await info.attach('retained actual native input posterior', { path: join(directory, 'evidence.json'), contentType: 'application/json' })
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack : String(error)
    facts.finishedAt = new Date().toISOString(); await screenshot('failure').catch(() => undefined); persist(); throw error
  } finally {
    if (app) await closeM20(app)
    if (previousOffline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previousOffline
  }
})
