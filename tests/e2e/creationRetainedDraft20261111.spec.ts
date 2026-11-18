import { expect, test, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { observeRemediationAuthoring } from './helpers/creationRemediationAuthoring20261111'
import { readCreationRemediationExpectations } from './helpers/creationRemediationPolicy20261111'

// A zero-model observer of the retained 24-page author. The original profile,
// journal, GLX, evidence, and runs are immutable inputs. Only an exact journal
// copy is opened, through the existing DocumentHost recovery UI. The observer
// archive is pure driver serialization, never an original workflow Save.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })

const defaultEvidence = 'output/creation-remediation-20261111/real-creation-v2/24pages-creation-bHxvVi/creation-Oa3IVK/evidence.json'
const defaultOutput = 'output/creation-remediation-20261111/24pages-draft-audit'
const originalDocumentId = 'd1692f22-6040-4c62-9203-4aae7fef6e56'
const originalRootRunId = '34410389-e7f0-4366-b3b7-7e42eaf6a50b'
const originalJournal = 'c570b114e5cd32d7b8b5e2a9267af0b693107040791f5e5bda324f85ebabf921.journal'
const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const samePath = (left: string, right: string) => resolve(left).toLowerCase() === resolve(right).toLowerCase()
const json = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')

function fingerprint(file: string) {
  const bytes = readFileSync(file)
  return { path: resolve(file), bytes: bytes.length, sha256: sha(bytes) }
}

async function author(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('The recovered owner is not a formal V10 document')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      dirty: snapshot.dirty, saving: snapshot.saving, saveError: snapshot.saveError ?? null,
      humanEditingBlocked: snapshot.humanEditingBlocked, undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth,
      recovered: snapshot.recovered, binding: snapshot.binding, project: snapshot.model.project,
      resources: snapshot.model.resources }
  }, documentId)
}

function semanticModel(value: Awaited<ReturnType<typeof author>>) {
  return { project: { ...value.project, revision: 0 }, resources: {
    assets: Object.fromEntries(Object.entries(value.resources.assets).map(([id, bytes]) => [id, sha(bytes)])),
    components: Object.fromEntries(Object.entries(value.resources.components).map(([id, files]) => [id,
      Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha(bytes)]))])),
  } }
}

function ownerHead(value: Awaited<ReturnType<typeof author>>) {
  const { project, resources, ...head } = value
  return { ...head, projectId: project.id, pageCount: project.rootIds.length,
    modelSemanticsSha256: sha(JSON.stringify(semanticModel(value))) }
}

async function isPreviewFrame(page: Page, frame: Frame) {
  if (frame.isDetached()) return false
  if (frame === page.mainFrame()) return true
  let outer = frame
  for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
    if (!await (await current.frameElement()).isVisible()) return false
    outer = current
  }
  return (await outer.frameElement()).evaluate(node => node instanceof Element && node.closest('[data-testid="course-preview-host"]') !== null)
}

async function previewInventory(page: Page) {
  const frames: any[] = []
  for (const frame of page.frames()) {
    if (!await isPreviewFrame(page, frame)) continue
    const scope = frame === page.mainFrame() ? page.getByTestId('course-preview-host') : frame
    const controls = scope.locator('button,a,input,select,textarea,[role="button"],[role="link"],[tabindex],[data-navigation]')
    const items: any[] = []
    for (let index = 0; index < await controls.count(); index++) {
      const item = controls.nth(index)
      if (!await item.isVisible()) continue
      items.push(await item.evaluate(element => {
        const rect = element.getBoundingClientRect()
        const chain: string[] = []
        let fallback = false
        for (let ancestor: Element | null = element; ancestor;) {
          if (ancestor.matches('[data-playback-chrome]')) fallback = true
          const id = ancestor.getAttribute('data-component-instance') ?? ancestor.getAttribute('data-component-surface')
          if (id) chain.push(id)
          ancestor = ancestor.parentElement ?? (ancestor.getRootNode() as ShadowRoot).host ?? null
        }
        return { tag: element.tagName, id: element.id, role: element.getAttribute('role'),
          text: (element.textContent ?? '').trim().slice(0, 260), label: element.getAttribute('aria-label'),
          title: element.getAttribute('title'), type: element.getAttribute('type'), name: element.getAttribute('name'),
          testId: element.getAttribute('data-testid'), navigation: element.getAttribute('data-navigation'),
          value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? element.value : null,
          disabled: element instanceof HTMLButtonElement || element instanceof HTMLInputElement ? element.disabled : element.getAttribute('aria-disabled'),
          pressed: element.getAttribute('aria-pressed'), selected: element.getAttribute('aria-selected'), checked: element.getAttribute('aria-checked'),
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, componentChain: chain, hostFallback: fallback }
      }))
    }
    frames.push({ index: page.frames().indexOf(frame), name: frame.name(), url: frame.url(), controls: items })
  }
  return { frames,
    visibleRoots: await page.getByTestId('course-preview-host').locator('[data-component-surface],[data-component-program-root]').evaluateAll(elements => elements
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden')
      .map(element => element.getAttribute('data-component-surface') ?? element.getAttribute('data-component-program-root'))),
    fallbackCount: await page.getByTestId('course-preview-host').locator('[data-playback-chrome="navigation"]').count() }
}

test('zero-model isolated DocumentHost recovery observes retained 24-page author and actual preview', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_RETAINED_DRAFT_AUDIT !== '1',
    'Root explicitly runs the immutable retained-draft observer; this test never launches a model')
  test.setTimeout(300_000)
  const sourceEvidence = resolve(process.env.GUOLING_RETAINED_DRAFT_SOURCE || defaultEvidence)
  const sourceDirectory = dirname(sourceEvidence)
  const source = JSON.parse(readFileSync(sourceEvidence, 'utf8'))
  expect(source.rootRunId).toBe(originalRootRunId)
  expect(source.status).toBe('failed')
  const workspace = resolve(source.workspace), sourceProfile = resolve(source.profile)
  const filename = join(workspace, source.creationCase.outputName)
  const originalDocuments = join(sourceProfile, 'workbench-v2/documents')
  const journalPath = join(originalDocuments, originalJournal)
  const bindingPath = journalPath + '.binding.json'
  // Only the public binding metadata is inspected here. The product decodes and
  // validates the journal; this harness has no recovery parser or replay code.
  const binding = JSON.parse(JSON.parse(readFileSync(bindingPath, 'utf8')).body)
  expect(binding).toMatchObject({ documentId: originalDocumentId, revision: 35, savedRevision: 0, undoDepth: 35, redoDepth: 0 })
  expect(binding.binding.kind).toBe('file')
  expect(samePath(binding.binding.path, filename)).toBe(true)
  const acceptance = readCreationRemediationExpectations(source.creationCase.acceptance, 24)
  if (!acceptance) throw new Error('The actual 24-page case has no retained authoring expectations')
  const base = resolve(process.env.GUOLING_RETAINED_DRAFT_OUTPUT_BASE || defaultOutput)
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'recovery-'))
  const profile = join(directory, 'profile'), documents = join(profile, 'workbench-v2/documents')
  expect(samePath(profile, sourceProfile)).toBe(false)
  mkdirSync(documents, { recursive: true })
  const protectedPaths = [sourceEvidence, join(sourceDirectory, 'limited-original-records.json'),
    ...readdirSync(sourceDirectory).filter(name => /^run-.*\.json$/.test(name)).map(name => join(sourceDirectory, name)),
    filename, journalPath, bindingPath]
  const protectedBefore = protectedPaths.map(fingerprint)
  for (const file of [journalPath, bindingPath]) copyFileSync(file, join(documents, basename(file)), constants.COPYFILE_EXCL)
  const copied = [journalPath, bindingPath].map(file => ({ original: fingerprint(file), copy: fingerprint(join(documents, basename(file))) }))
  copied.forEach(pair => expect({ bytes: pair.copy.bytes, sha256: pair.copy.sha256 }).toEqual({ bytes: pair.original.bytes, sha256: pair.original.sha256 }))
  const evidenceFile = join(directory, 'evidence.json')
  const facts: Record<string, any> = { kind: 'isolated-retained-draft-observer', status: 'running', phase: 'prepared',
    directory, sourceEvidence, originalRootRunId, originalDocumentId, workspace, sourceProfile, profile, filename,
    startedAt: new Date().toISOString(), originalFailure: { status: source.status, failure: source.failure },
    originalBinding: binding, protectedBefore, copied, modelCallsThisRun: 0, originalWorkflowSaves: 0,
    observerAuthorTextInputs: 0, observerHistoryActions: 0, observerSnapshots: [], errors: [],
    boundary: 'Exact copied journal restored by normal DocumentHost UI. Original artifacts never opened for writing. Observer snapshot is not an original workflow save or a successful creation delivery. All pages receive read-only native/layout observation; actual classroom actions remain a separate posterior.' }
  const persist = () => json(evidenceFile, facts)
  let app: ElectronApplication | undefined, page: Page | undefined
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (target: Page | Locator, label: string) => {
    const file = join(directory, label.replace(/^cold-/, 'recovered-') + '.png')
    await target.screenshot({ path: file })
    ;(facts.screenshots ??= []).push(file); persist()
  }
  const previousOffline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  persist(); console.log(JSON.stringify({ status: 'prepared-zero-model-retained-observer', directory, sourceEvidence }))
  try {
    facts.phase = 'isolated-launch'; persist()
    ;({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true,
      runtimeRoot: process.env.GUOLING_RETAINED_DRAFT_RUNTIME_ROOT || source.runtimeRoot }))
    page.on('pageerror', error => { facts.errors.push({ phase: facts.phase, message: error.message }); persist() })
    const runtime = await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      const shared = globalThis as typeof globalThis & { __retainedDraftSaveFacts?: unknown[]; __retainedDraftSaveOff?: () => void }
      shared.__retainedDraftSaveFacts = []
      shared.__retainedDraftSaveOff = host.subscribeSaves((fact: unknown) => shared.__retainedDraftSaveFacts!.push(fact))
      return { pid: process.pid, userData: app.getPath('userData'), appPath: app.getAppPath(),
        buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO }
    })
    facts.runtime = runtime
    expect(samePath(runtime.userData, profile)).toBe(true)
    expect(runtime.pid).not.toBe(source.runtime.pid)
    expect(runtime.buildInfo.buildId).toBe(process.env.GUOLING_RETAINED_DRAFT_EXPECT_BUILD || source.runtime.buildInfo.buildId)
    await chooseM20Workspace(app, page, workspace)
    facts.phase = 'original-recovery-ui'; persist()
    const summaries = await page.evaluate(() => window.desktopAPI.documents!.recoverySummaries!())
    const candidates = summaries.filter(item => item.documentId === originalDocumentId)
    facts.recoveryCandidates = candidates; persist()
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ documentId: originalDocumentId, revision: 35, dirty: true, recoverable: true })
    expect(candidates[0].recoveryUnavailable).toBeUndefined()
    expect(candidates[0].rawInputOnly).toBeFalsy()
    const toggle = page.getByRole('button', { name: /^恢复稿（\d+）$/ })
    await expect(toggle).toBeVisible()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    const panel = page.getByRole('complementary', { name: '未保存文档的恢复稿', exact: true })
    const row = panel.locator('li').filter({ has: page.locator('small').filter({ hasText: filename }) })
    await expect(row).toHaveCount(1)
    await row.getByRole('button', { name: '恢复并打开', exact: true }).click()
    await expect(editor()).toBeVisible({ timeout: 45_000 })
    if (await editor().getAttribute('data-editor-mode') !== 'deep')
      await editor().getByRole('button', { name: '在编辑器中打开', exact: true }).click()
    await expect(editor()).toHaveAttribute('data-document-id', originalDocumentId)
    if (await panel.isVisible()) await panel.getByRole('button', { name: '关闭', exact: true }).click()
    const restored = await author(page, originalDocumentId)
    expect(restored).toMatchObject({ documentId: originalDocumentId, revision: 35, dirty: true, undoDepth: 35, redoDepth: 0,
      saving: false, humanEditingBlocked: false, saveError: null })
    expect(restored.project.rootIds).toHaveLength(24)
    facts.restored = ownerHead(restored)
    expect(restored.epoch, 'Recovery owns a new lifecycle; it cannot certify an old workflow candidate').not.toBe(binding.epoch)
    facts.recoveryIdentityBoundary = { originalRunEpoch: binding.epoch, recoveredEpoch: restored.epoch,
      sameDocumentId: restored.documentId === binding.documentId, newRecoveryLifecycle: true,
      originalWorkflowCandidateReused: false, originalWorkflowSave: false }
    json(join(directory, 'restored-project.json'), restored.project)
    json(join(directory, 'restored-resource-hashes.json'), semanticModel(restored).resources)
    await shot(page, 'recovered-editor')

    facts.phase = 'pure-observer-snapshot'; persist()
    const snapshotFile = join(directory, 'observer-snapshot.glx')
    const snapshot = await app.evaluate(async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      const session = host.registry.get(input.documentId)
      await session.drain()
      const readHead = (state: any) => ({ documentId: state.documentId, epoch: state.epoch, revision: state.revision,
        binding: state.binding, dirty: state.dirty, saving: state.saving, undoDepth: state.undoDepth, redoDepth: state.redoDepth })
      const captured = session.read(), before = readHead(captured)
      const driver = load('./dist-electron/main/workbench/documentArchiveWorker.js').createDocumentArchiveDriver()
      const bytes = await driver.serialize(captured.model)
      process.getBuiltinModule('node:fs').writeFileSync(input.filename, bytes, { flag: 'wx' })
      const durable = await host.journal.inspect(input.documentId)
      return { before, after: readHead(session.read()), path: input.filename, bytes: bytes.byteLength,
        sha256: process.getBuiltinModule('node:crypto').createHash('sha256').update(bytes).digest('hex'),
        durable: { documentId: durable.documentId, epoch: durable.epoch, revision: durable.revision,
          savedRevision: durable.savedRevision, sequence: durable.sequence },
        originalWorkflowSave: false, method: 'restored owner model -> production archive driver.serialize -> observer-only file' }
    }, { documentId: originalDocumentId, filename: snapshotFile })
    expect(snapshot.after).toEqual(snapshot.before)
    expect(snapshot.durable).toMatchObject({ documentId: originalDocumentId, revision: 35, savedRevision: 0 })
    facts.observerSnapshots.push(snapshot); persist()

    facts.phase = 'all-24-pages-native-and-painted-layout'; persist()
    try { await observeRemediationAuthoring(page, editor(), restored.project, acceptance, facts, persist, shot) }
    catch (error) {
      // A complete observation can contain real quality defects. Keep those
      // defects and continue the requested actual preview inventory; never turn
      // them into a successful quality judgment or rewrite the authored work.
      if (facts.remediationAuthoring?.pages?.length !== 24 || !facts.remediationAuthoring?.violations?.length) throw error
      facts.layoutAssertion = error instanceof Error ? error.message : String(error)
    }
    facts.phase = 'optional-isolated-ui-history'; persist()
    if (process.env.GUOLING_RETAINED_DRAFT_UNDO_REDO === '1') {
      const undo = editor().getByRole('button', { name: '撤销', exact: true })
      const redo = editor().getByRole('button', { name: '重做', exact: true })
      await expect(undo).toBeEnabled(); await expect(redo).toBeDisabled()
      await undo.click(); facts.observerHistoryActions++
      await expect.poll(async () => (await author(page!, originalDocumentId)).redoDepth).toBe(1)
      const undone = await author(page, originalDocumentId)
      expect(undone.undoDepth).toBe(34)
      expect(semanticModel(undone)).not.toEqual(semanticModel(restored))
      facts.historyUndo = ownerHead(undone); await shot(page, 'isolated-history-undo'); persist()
      await expect(redo).toBeEnabled(); await redo.click(); facts.observerHistoryActions++
      await expect.poll(async () => (await author(page!, originalDocumentId)).redoDepth).toBe(0)
      const redone = await author(page, originalDocumentId)
      expect(redone.undoDepth).toBe(35)
      expect(semanticModel(redone)).toEqual(semanticModel(restored))
      facts.historyRedo = ownerHead(redone); facts.historyReturnedToOriginalSemantics = true
      await shot(page, 'isolated-history-redo'); persist()
    }

    facts.phase = 'actual-whole-course-preview'; persist()
    const preview = editor().getByRole('button', { name: '整课预览', exact: true }).filter({ visible: true })
    if (await preview.count()) await preview.click()
    else {
      await editor().getByRole('button', { name: '更多工具', exact: true }).click()
      await editor().getByRole('menuitem', { name: '整课预览', exact: true }).click()
    }
    await expect(page.getByRole('dialog', { name: '整课预览', exact: true })).toBeVisible()
    const previewHost = page.getByTestId('course-preview-host')
    await expect(previewHost).toBeVisible()
    await previewHost.evaluate(async element => {
      await element.ownerDocument.fonts.ready
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    })
    facts.previewEntry = { kind: 'actual-formal-whole-course-preview', openedBy: 'actual 整课预览 UI',
      fromRecoveredDocumentId: originalDocumentId, observerExports: 0, authoredNavigationClicked: false }
    await expect.poll(async () => {
      facts.previewInventory = await previewInventory(page!)
      return facts.previewInventory.frames.some((frame: any) => frame.controls.some((item: any) =>
        !item.hostFallback && (item.tag === 'BUTTON' || item.role === 'button')
        && /上一页|下一页|24页目录/.test([item.label, item.text, item.title].join(' '))))
    }, { timeout: 15_000, message: 'Actual authored navigation must finish mounting before its DOM inventory is captured' }).toBe(true)
    json(join(directory, 'preview-navigation-inventory.json'), facts.previewInventory)
    writeFileSync(join(directory, 'preview-dom.html'), await previewHost.evaluate(element => element.outerHTML), 'utf8')
    await shot(page, 'actual-whole-course-preview')
    await page.getByTestId('course-preview-overlay').getByRole('button', { name: '关闭预览', exact: true }).click()
    facts.afterObservation = ownerHead(await author(page, originalDocumentId))
    expect(semanticModel(await author(page, originalDocumentId))).toEqual(semanticModel(restored))
    facts.status = facts.remediationAuthoring.violations.length ? 'observed-with-layout-findings' : 'observed-awaiting-human-content-and-actions'
    facts.phase = 'complete'; persist()
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && !page.isClosed()) {
      await shot(page, 'failure').catch(() => undefined)
      facts.liveAtFailure = await page.evaluate(() => window.desktopAPI.documents!.list()).catch(() => [])
      facts.recoveriesAtFailure = await page.evaluate(() => window.desktopAPI.documents!.recoverySummaries!()).catch(() => [])
    }
    persist(); throw error
  } finally {
    if (app) {
      facts.observerSaveEvents = await app.evaluate(() => {
        const shared = globalThis as typeof globalThis & { __retainedDraftSaveFacts?: unknown[]; __retainedDraftSaveOff?: () => void }
        shared.__retainedDraftSaveOff?.()
        return shared.__retainedDraftSaveFacts ?? []
      }).catch(() => [{ unavailable: true }])
      await closeM20(app)
    }
    if (previousOffline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previousOffline
    facts.protectedAfter = protectedPaths.map(fingerprint)
    facts.originalArtifactsUnchanged = JSON.stringify(facts.protectedAfter) === JSON.stringify(protectedBefore)
    facts.finishedAt = new Date().toISOString(); persist()
    await info.attach('isolated retained 24-page observer', { path: evidenceFile, contentType: 'application/json' })
    expect(facts.originalArtifactsUnchanged, 'Original journal, GLX, binding, and all run/evidence records stay byte-identical').toBe(true)
    expect(facts.observerSaveEvents ?? [], 'Pure observer serialization must not generate a formal Save').toEqual([])
    expect(existsSync(profile) && statSync(profile).isDirectory()).toBe(true)
  }
})
