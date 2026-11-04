import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openCourseProjectV10Archive as openCourseProjectArchive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import type { DocumentSaveFact } from '../../src/shared/workbench/documentSave'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'

// A deterministic replay of the retained model-authored artifact. No model setup,
// author mutation, alternate writer, or semantic substitute for file-byte checks.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
const outputName = '校园节水行动.glx'
const replaySource = process.env.GUOLING_G15_REPLAY_SOURCE?.trim() || undefined
const replaySha256 = process.env.GUOLING_G15_REPLAY_SHA256?.trim() || undefined
if (!!replaySource !== !!replaySha256) throw new Error('GUOLING_G15_REPLAY_SOURCE and GUOLING_G15_REPLAY_SHA256 must be provided together')
const sourcePath = replaySource ? resolve(replaySource) : resolve('output/office-complete-20261104/G15/run-5BEMKb/workspace', outputName)
const sourceSha256 = replaySha256?.toLowerCase() ?? '972069a0bd1b76ca576c252123013a91cc7e090d4855bfc14c0cbff021aac6fd'
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const stageTiming = (startedAtMs: number) => { const completedAtMs = Date.now(); return { startedAtMs, completedAtMs, durationMs: completedAtMs - startedAtMs } }
type SaveObservation = { observedAtMs: number; fact: DocumentSaveFact }
type ProbeGlobal = typeof globalThis & {
  __g15ExplicitSaveProbe?: { events: SaveObservation[]; stop?: () => void }
}

function fileSnapshot(filename: string) {
  const sampledAtMs = Date.now(), descriptor = openSync(filename, 'r')
  try {
    const stat = fstatSync(descriptor), bytes = readFileSync(descriptor)
    return { sampledAtMs, completedAtMs: Date.now(), bytes: bytes.length, mtimeMs: stat.mtimeMs, sha256: sha256(bytes) }
  } finally { closeSync(descriptor) }
}
function resourceHashes(resources: { assets: Record<string, Uint8Array>; components: Record<string, Record<string, Uint8Array>> }) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, sha256(bytes)])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)]))])) }
}
// Kept local from g15CreationQuality: importing a spec would register its model
// test. The shared ordinary Electron harness remains the only launch path.
async function readAuthor(page: Page, id: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected the current GLX author model')
    const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))].map(value => value.toString(16).padStart(2, '0')).join('')
    const assets = Object.fromEntries(await Promise.all(Object.entries(snapshot.model.resources.assets).map(async ([id, bytes]) => [id, await hash(bytes)])))
    const components = Object.fromEntries(await Promise.all(Object.entries(snapshot.model.resources.components).map(async ([id, files]) => [id, Object.fromEntries(await Promise.all(Object.entries(files).map(async ([name, bytes]) => [name, await hash(bytes)])))])))
    return { project: snapshot.model.project, resources: { assets, components }, revision: snapshot.revision, dirty: snapshot.dirty, saving: snapshot.saving }
  }, id)
}
type Author = Awaited<ReturnType<typeof readAuthor>>
const authorEvidence = (author: Author) => ({ projectSha256: sha256(JSON.stringify(author.project)), resources: author.resources,
  revision: author.revision, dirty: author.dirty, saving: author.saving })
async function subscribeSaves(app: ElectronApplication) {
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const owner = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    const scope = globalThis as ProbeGlobal
    scope.__g15ExplicitSaveProbe?.stop?.()
    const probe: NonNullable<ProbeGlobal['__g15ExplicitSaveProbe']> = { events: [] }
    scope.__g15ExplicitSaveProbe = probe
    // Observe all save facts in this isolated process, including unexpected saves
    // during open/close. Never call the owner writer from the probe.
    probe.stop = owner.subscribeSaves((fact: DocumentSaveFact) => probe.events.push({ observedAtMs: Date.now(), fact: structuredClone(fact) }))
  })
}
async function saveFacts(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as ProbeGlobal).__g15ExplicitSaveProbe?.events ?? [])
}
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    const buildInfoPath = path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json')
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'),
      buildInfo: BUILD_INFO, buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(buildInfoPath)).digest('hex') }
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
  await page.mouse.click(point.x, point.y)
  return chain
}

test('G15 retained GLX explicit clean save reaches saved before byte baselining; hot and cold interactions preserve author and bytes', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Ordinary Windows Electron acceptance')
  test.setTimeout(180000)
  const base = resolve('output/office-complete-20261104/G15-explicit-save'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  expect(existsSync(sourcePath), 'retained actual-model artifact must exist; never synthesize a replacement').toBe(true)
  const sourceBefore = fileSnapshot(sourcePath)
  expect(sourceBefore.sha256, 'replay the inspected retained artifact').toBe(sourceSha256)
  const filename = join(workspace, outputName)
  copyFileSync(sourcePath, filename)
  const original = openCourseProjectArchive(new Uint8Array(readFileSync(filename)))
  const facts: Record<string, any> = { status: 'running', phase: 'launch', directory, workspace, filename,
    startedAt: new Date().toISOString(), modelInvoked: false, source: { path: sourcePath, expectedSha256: sourceSha256, before: sourceBefore },
    pids: [], screenshots: [], errors: [], timings: {} }
  const persist = () => writeFileSync(join(directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n')
  let app: ElectronApplication | undefined, page: Page | undefined
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const launch = async (phase: 'hot' | 'cold') => {
    const startedAtMs = Date.now()
    const launched = await launchM20({ directory, workspace, profile }, { visible: true })
    facts.timings[phase + 'LaunchShell'] = stageTiming(startedAtMs)
    app = launched.app; page = launched.page
    facts.pids.push(app.process().pid)
    page.on('pageerror', error => facts.errors.push(error.message))
    await subscribeSaves(app)
    return runtimeIdentity(app)
  }
  const open = async (phase: 'hot' | 'cold') => {
    const startedAtMs = Date.now()
    await chooseM20Workspace(app!, page!, workspace)
    await m20Row(page!, outputName).dblclick()
    await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy()
    facts.timings[phase + 'Open'] = stageTiming(startedAtMs)
    return id!
  }
  const photograph = async (name: string) => {
    const path = join(directory, name + '.png'); await editor().screenshot({ path })
    facts.screenshots.push({ name, path }); persist()
  }
  const closeDocument = async () => {
    await page!.getByRole('button', { name: '关闭 ' + outputName, exact: true }).click()
    await expect(page!.locator('.workspace-document-tabs').getByRole('tab', { name: /^校园节水行动\.glx/ })).toHaveCount(0)
  }
  try {
    persist()
    facts.runtime = await launch('hot')
    expect(facts.runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    expect(resolve(facts.runtime.userData).toLowerCase()).toBe(resolve(profile).toLowerCase())
    const hotId = await open('hot'), initial = await readAuthor(page!, hotId)
    expect(initial.dirty).toBe(false); expect(initial.saving).toBe(false)
    expect(initial.project).toEqual(original.project); expect(initial.resources).toEqual(resourceHashes(original.resources))
    expect(await saveFacts(app!)).toEqual([])
    facts.beforeSave = { documentId: hotId, author: authorEvidence(initial), file: fileSnapshot(filename) }
    expect(facts.beforeSave.file.sha256).toBe(sourceBefore.sha256)
    facts.phase = 'explicit-clean-save'
    const clickStartedAtMs = Date.now()
    await editor().getByRole('button', { name: '保存', exact: true }).click()
    const clickReturnedAtMs = Date.now(), fileAtClickReturn = fileSnapshot(filename), factsAtClickReturn = await saveFacts(app!)
    // Reproduce and timestamp the old dirty-only wait without treating it as a
    // publication barrier. It may pass before saving starts or reaches saved.
    await expect.poll(async () => page!.evaluate(async id => !(await window.desktopAPI.documents!.read(id)).dirty, hotId)).toBe(true)
    const legacyCheckReturnedAtMs = Date.now()
    const legacyState = await page!.evaluate(async id => { const value = await window.desktopAPI.documents!.read(id); return { revision: value.revision, dirty: value.dirty, saving: value.saving } }, hotId)
    facts.saveTiming = { clickStartedAtMs, clickReturnedAtMs, fileAtClickReturn, factsAtClickReturn,
      legacyDirtyOnly: { returnedAtMs: legacyCheckReturnedAtMs, wouldPass: !legacyState.dirty, state: legacyState, file: fileSnapshot(filename), saveFacts: await saveFacts(app!) } }
    persist()
    await expect.poll(async () => (await saveFacts(app!)).find(event => event.fact.documentId === hotId && (event.fact.status === 'saved' || event.fact.status === 'failed'))?.fact.status ?? null,
      { timeout: 30000, intervals: [50, 100, 250] }).not.toBeNull()
    const terminalObservedAtMs = Date.now(), terminalFacts = await saveFacts(app!)
    facts.saveTiming.terminalObservedAtMs = terminalObservedAtMs
    facts.saveTiming.terminalFile = fileSnapshot(filename)
    facts.saveFacts = terminalFacts; persist()
    const starts = terminalFacts.filter(event => event.fact.status === 'saving'), terminals = terminalFacts.filter(event => event.fact.status !== 'saving')
    expect(starts).toHaveLength(1); expect(terminals).toHaveLength(1)
    const terminal = terminals[0].fact
    expect(terminal.status).toBe('saved')
    if (terminal.status !== 'saved') throw new Error('Explicit GUI save failed')
    expect(terminal.documentId).toBe(hotId); expect(terminal.saveId).toBe(starts[0].fact.saveId)
    expect(terminal.time).toBeGreaterThanOrEqual(starts[0].fact.time)
    await expect.poll(async () => { const state = await readAuthor(page!, hotId); return !state.dirty && !state.saving }).toBe(true)
    const hot = await readAuthor(page!, hotId), baseline = fileSnapshot(filename)
    const savedArchive = openCourseProjectArchive(new Uint8Array(readFileSync(filename)))
    expect(hot.project).toEqual(savedArchive.project); expect(hot.resources).toEqual(resourceHashes(savedArchive.resources))
    expect(terminal.savedRevision).toBe(hot.revision); expect(terminal.currentRevision).toBe(hot.revision)
    expect(baseline.sampledAtMs).toBeGreaterThanOrEqual(terminalObservedAtMs)
    facts.baseline = { establishedAtMs: Date.now(), author: authorEvidence(hot), file: baseline,
      explicitSaveChangedBytes: baseline.sha256 !== facts.beforeSave.file.sha256 }
    facts.timings.explicitSave = stageTiming(clickStartedAtMs)
    // ZIP timestamps may legitimately change on this explicit save. Every later
    // assertion compares full file bytes against this real saved baseline.
    persist(); await photograph('explicitly-saved')
    const assertBytes = () => {
      const observed = fileSnapshot(filename), retained = fileSnapshot(sourcePath)
      expect(observed.sha256, 'full GLX bytes after the saved baseline').toBe(baseline.sha256)
      expect(observed.bytes).toBe(baseline.bytes); expect(observed.mtimeMs, 'runtime must not rewrite the file').toBe(baseline.mtimeMs)
      expect(retained.sha256, 'the retained source artifact must remain untouched').toBe(sourceBefore.sha256)
      expect(retained.mtimeMs).toBe(sourceBefore.mtimeMs)
      return observed
    }
    const exercise = async (phase: 'hot' | 'cold', id: string, authorBefore: Author, expectedSaves: SaveObservation[]) => {
      const startedAtMs = Date.now()
      facts.phase = phase + '-interaction'; persist()
      const scene = editor().getByTestId('bottom-scene-' + authorBefore.project.rootIds[2]).locator('.bottom-scene-card__main')
      await scene.click(); await expect(scene).toHaveAttribute('aria-current', 'page')
      const chrome = editor().getByTestId('course-try-run-chrome')
      await chrome.getByRole('button', { name: '试运行', exact: true }).click()
      await expect.poll(async () => !!await visibleInFrames(page!, 'button[aria-label="14%"]'), { timeout: 15000 }).toBe(true)
      const found = await visibleInFrames(page!, 'button[aria-label="14%"]')
      if (!found) throw new Error('The retained authored answer button disappeared before its real click')
      const beforeFeedback = await found.frame.getByRole('status').allTextContents()
      expect(beforeFeedback.join('\n')).not.toMatch(/14\s*[%％]/)
      const pointerChain = await clickAuthored(page!, found.frame, found.locator)
      const feedback = found.frame.getByRole('status').filter({ hasText: /14\s*[%％]/ })
      await expect(feedback).toBeVisible()
      const text = await feedback.innerText()
      for (const number of ['9000', '7740', '1260']) expect(text.replace(/[,，\s]/g, '')).toContain(number)
      expect(text).toMatch(/平均/); expect(text).toMatch(/总量|加权|权重/)
      const during = await readAuthor(page!, id)
      expect(during).toEqual(authorBefore)
      expect(await saveFacts(app!)).toEqual(expectedSaves)
      const duringFile = assertBytes()
      await photograph(phase + '-answer')
      await chrome.getByRole('button', { name: '编辑', exact: true }).click()
      const after = await readAuthor(page!, id), afterSaves = await saveFacts(app!)
      expect(after).toEqual(authorBefore); expect(after.dirty).toBe(false); expect(after.saving).toBe(false)
      expect(afterSaves).toEqual(expectedSaves)
      facts[phase] = { documentId: id, actualPointer: true, pointerChain, beforeFeedback, feedback: text,
        beforeAuthor: authorEvidence(authorBefore), duringAuthor: authorEvidence(during), afterAuthor: authorEvidence(after),
        duringFile, afterFile: assertBytes(), saveFactsBefore: expectedSaves, saveFactsAfter: afterSaves }
      facts.timings[phase + 'Interaction'] = stageTiming(startedAtMs)
      persist()
    }
    await exercise('hot', hotId, hot, terminalFacts)
    await closeDocument()
    expect(await saveFacts(app!)).toEqual(terminalFacts)
    facts.afterHotClose = assertBytes()
    await closeM20(app!); app = undefined
    facts.afterHotExit = assertBytes(); facts.phase = 'cold-process'; persist()
    const coldOpenStartedAtMs = Date.now()
    facts.coldRuntime = await launch('cold')
    expect(facts.pids[1]).not.toBe(facts.pids[0])
    for (const property of ['packaged', 'execPath', 'appPath', 'userData', 'buildInfo', 'buildInfoSha256']) expect(facts.coldRuntime[property], 'same runtime on new PID: ' + property).toEqual(facts.runtime[property])
    const coldId = await open('cold'), cold = await readAuthor(page!, coldId)
    expect(cold.project).toEqual(hot.project); expect(cold.resources).toEqual(hot.resources)
    expect(cold.dirty).toBe(false); expect(cold.saving).toBe(false)
    expect(await saveFacts(app!)).toEqual([])
    facts.coldOpen = { documentId: coldId, author: authorEvidence(cold), file: assertBytes(), saveFacts: [] }
    facts.timings.coldLaunchAndOpen = stageTiming(coldOpenStartedAtMs)
    await exercise('cold', coldId, cold, [])
    await closeDocument()
    expect(await saveFacts(app!)).toEqual([])
    facts.afterColdClose = assertBytes()
    await closeM20(app!); app = undefined
    facts.afterColdExit = assertBytes()
    expect(facts.errors).toEqual([])
    facts.status = 'explicit-save-hot-cold-byte-conservation-passed'; facts.phase = 'complete'
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page && !page.isClosed()) {
      const path = join(directory, 'failure.png')
      await page.screenshot({ path, fullPage: true }).catch(() => undefined)
      if (existsSync(path)) facts.screenshots.push({ name: 'failure', path })
    }
    throw error
  } finally {
    if (app) {
      facts.finalSaveFacts = await saveFacts(app).catch(() => null)
      await closeM20(app)
    }
    facts.finishedAt = new Date().toISOString()
    facts.source.after = fileSnapshot(sourcePath)
    facts.source.unchanged = facts.source.after.sha256 === sourceBefore.sha256
    if (existsSync(filename)) facts.finalFile = fileSnapshot(filename)
    facts.assertionFailures = info.errors.map(error => error.message ?? String(error))
    persist()
    await info.attach('G15 explicit save and byte conservation', { path: join(directory, 'evidence.json'), contentType: 'application/json' })
  }
})
