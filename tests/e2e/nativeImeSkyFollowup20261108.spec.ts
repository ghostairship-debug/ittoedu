import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import PptxGenJS from 'pptxgenjs'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off' })

type Format = 'docx' | 'pptx'
type Phase = 'word' | 'ppt'
type InputEventFact = {
  type: string; key?: string; code?: string; keyCode?: number; isComposing?: boolean
  isTrusted: boolean; data?: string | null; inputType?: string; text: string | null; wallTime: number
}
type Probe = { events: InputEventFact[]; dispatches: unknown[]; composing: boolean }
const preservedText = 'Non-target content must remain unchanged.'
const chinese = /[\u3400-\u9fff]/u
const delay = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')

function inspectedTarget(inspection: ReturnType<typeof inspectOfficeContent>, format: Format) {
  if (format === 'docx' && inspection.format === 'docx') {
    return { text: inspection.paragraphs[0]!.text, preserved: inspection.paragraphs.slice(1) }
  }
  if (format === 'pptx' && inspection.format === 'pptx') {
    const shapes = inspection.slides[0]!.shapes
    const target = shapes.find(shape => shape.name === 'native-ime-target')
    if (!target) throw new Error('The existing PPT target shape is absent')
    return { text: target.text ?? '', targetId: target.shapeId, preserved: shapes.filter(shape => shape.name !== 'native-ime-target') }
  }
  throw new Error('Unexpected Office inspection format')
}

async function current(page: Page, path: string, format: Format) {
  return page.evaluate(async ({ path, format }) => {
    const snapshot = format === 'docx'
      ? await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
      : await window.desktopAPI.pptxPreview!({ type: 'pptx-preview.open', path, draft: true })
    if (!snapshot?.inspection || !snapshot.history) throw new Error('The current Office draft/history is unavailable')
    return { binding: snapshot.binding, inspection: snapshot.inspection, history: snapshot.history, draftDirty: snapshot.draftDirty }
  }, { path, format })
}

async function observeNativeInput(page: Page, format: Format) {
  await page.evaluate(format => {
    const root = document.querySelector(format === 'docx' ? '.office-word-editor' : '.pptx-editor')
    if (!root) throw new Error('The intended Office editor is absent')
    const probe: Probe = { events: [], dispatches: [], composing: false }
    ;(window as any).__nativeImeSkyProbe = probe
    const originalDispatch = EventTarget.prototype.dispatchEvent
    EventTarget.prototype.dispatchEvent = function (event) {
      if ((event.type.startsWith('composition') || event.type === 'beforeinput' || event.type === 'input')
        && this instanceof Node && root.contains(this)) {
        probe.dispatches.push({ type: event.type, isTrusted: event.isTrusted, wallTime: Date.now(), stack: new Error().stack })
      }
      return originalDispatch.call(this, event)
    }
    for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'keydown', 'keyup', 'beforeinput', 'input']) {
      document.addEventListener(type, raw => {
        if (!(raw.target instanceof Node) || !root.contains(raw.target)) return
        const event = raw as KeyboardEvent & CompositionEvent & InputEvent
        if (type === 'compositionstart') probe.composing = true
        if (type === 'compositionend') probe.composing = false
        probe.events.push({ type, key: event.key, code: event.code, keyCode: event.keyCode,
          isComposing: event.isComposing, isTrusted: event.isTrusted, data: event.data,
          inputType: event.inputType, text: raw.target.textContent, wallTime: Date.now() })
      }, true)
    }
  }, format)
}

async function nativeProbe(page: Page): Promise<Probe> {
  return page.evaluate(() => {
    const probe = (window as any).__nativeImeSkyProbe
    if (!probe) throw new Error('The read-only native input observer is absent')
    return probe
  })
}

async function runtime(app: ElectronApplication) {
  return app.evaluate(({ app, BrowserWindow }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const renderer = fs.readFileSync(path.join(app.getAppPath(), 'dist-renderer/index.html'), 'utf8')
    const entries = [...renderer.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)].map(match => 'dist-renderer/' + match[1].replace(/^\.?\//, ''))
    const rendererIdentity = Object.fromEntries(['dist-renderer/index.html', ...entries].map(file => [file,
      crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), file))).digest('hex')]))
    const window = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
    if (!window) throw new Error('The owned Electron window is absent')
    return { pid: process.pid, packaged: app.isPackaged, executable: process.execPath, appPath: app.getAppPath(),
      profile: app.getPath('userData'), hwnd: Number(window.getNativeWindowHandle().readBigUInt64LE()),
      mainBuildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, rendererIdentity,
      title: window.getTitle(), visible: window.isVisible(), focused: window.isFocused() }
  })
}

async function waitForMarker(path: string, app: ElectronApplication, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (app.process().exitCode !== null) throw new Error('The owned application exited while waiting for SKY input')
    if (existsSync(path)) {
      try { return JSON.parse(readFileSync(path, 'utf8')) as unknown } catch { /* The root may still be writing this marker. */ }
    }
    await delay(250)
  }
  throw new Error(`No complete continuation marker arrived within ${timeoutMs}ms: ${path}`)
}

test('root SKY native IME in Word then PPT retains one History change, saves and cold reopens', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_IME_SKY_AUTHORIZED !== '1', 'Only root may claim the exclusive SKY foreground lane')
  const configuredWait = Number(process.env.GUOLING_IME_SKY_WAIT_MS ?? 480_000)
  const waitMs = Number.isFinite(configuredWait) ? Math.min(900_000, Math.max(30_000, configuredWait)) : 480_000
  test.setTimeout(waitMs * 2 + 300_000)
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  const directory = process.env.GUOLING_IME_SKY_DIRECTORY
    ? resolve(process.env.GUOLING_IME_SKY_DIRECTORY) : mkdtempSync(join(base, 'native-ime-sky-'))
  mkdirSync(directory, { recursive: true })
  for (const file of ['ready.json', 'evidence.json', 'continue-word.json', 'continue-ppt.json']) {
    if (existsSync(join(directory, file))) throw new Error(`Use a new isolated SKY directory; retained control/evidence exists: ${file}`)
  }
  const facts: Record<string, any> = { status: 'running', directory, phase: 'preparation', startedAt: new Date().toISOString(),
    method: 'Root SKY press_key only for real native input. Harness prepares and observes; it never inserts Chinese or generates input events.',
    formats: [], paidModelStarted: false, independentDeviceClaimed: false }
  const save = () => json(join(directory, 'evidence.json'), facts)
  save()
  console.log(JSON.stringify({ status: 'preparing-sky-handshake', directory, ready: join(directory, 'ready.json') }))
  let app: ElectronApplication | undefined, page: Page | undefined
  const previousOffline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  const selectedPhase = process.env.GUOLING_IME_SKY_PHASE?.trim()
  if (selectedPhase && !['word', 'ppt'].includes(selectedPhase)) throw new Error('Select word or ppt explicitly, or omit for both')
  const formats: Format[] = selectedPhase === 'ppt' ? ['pptx'] : selectedPhase === 'word' ? ['docx'] : ['docx', 'pptx']
  facts.selectedFormats = formats
  try {
    for (const format of formats) {
      const phase: Phase = format === 'docx' ? 'word' : 'ppt'
      const stageDirectory = join(directory, phase), workspace = join(stageDirectory, 'workspace'), profile = join(stageDirectory, 'profile')
      mkdirSync(workspace, { recursive: true })
      if (existsSync(profile)) throw new Error('This native input phase requires its own new profile')
      const filename = `原生输入法-${phase}.${format}`, file = join(workspace, filename), originalText = `Native IME ${phase}: `
      if (format === 'docx') {
        writeFileSync(file, (await applyOfficeContent(undefined, { format, operation: 'create', blocks: [
          { type: 'paragraph', text: originalText }, { type: 'paragraph', text: preservedText },
        ] })).bytes)
      } else {
        const ppt = new PptxGenJS(); ppt.layout = 'LAYOUT_WIDE'
        const slide = ppt.addSlide()
        slide.addText(originalText, { x: 1, y: 1, w: 10, h: 1, fontSize: 28, objectName: 'native-ime-target' })
        slide.addText(preservedText, { x: 1, y: 3, w: 10, h: 1, fontSize: 20, objectName: 'native-ime-preserved' })
        writeFileSync(file, await ppt.write({ outputType: 'nodebuffer' }) as Buffer)
      }
      const fixture = { directory: stageDirectory, workspace, profile }
      const disk = () => inspectedTarget(inspectOfficeContent(readFileSync(file), format), format)
      const original = disk(), stage: Record<string, any> = { format, phase, status: 'running', startedAt: Date.now(), file, workspace, profile, original }
      facts.formats.push(stage); facts.phase = `${phase}-launch`; save()
      ;({ app, page } = await launchM20(fixture, { visible: true }))
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
      stage.runtime = await runtime(app)
      await chooseM20Workspace(app, page, workspace); await m20Row(page, filename).dblclick()
      const editor = page.locator(format === 'docx' ? '.office-word-editor' : '.pptx-editor').filter({ visible: true })
      if (format === 'pptx') {
        await expect(editor.getByTestId('pptx-edit-surface')).toContainText(originalText.trim(), { timeout: 45_000 })
        await editor.getByTestId('pptx-edit-surface').getByText(originalText.trim(), { exact: true }).first().dblclick()
      }
      const body = editor.locator(format === 'docx' ? '[data-word-kernel="prosemirror"]' : '[data-ppt-text-editor][contenteditable="true"]').filter({ visible: true }).first()
      await expect(body).toBeVisible({ timeout: 45_000 })
      stage.activeEditContext = await body.evaluate(element => !!(element as HTMLElement & { editContext?: unknown }).editContext)
      if (stage.activeEditContext) throw new Error('The live editor uses EditContext; this DOM-only observer cannot certify its native input source')
      await observeNativeInput(page, format)
      if (format === 'docx') await editor.getByRole('textbox', { name: '第 1 段', exact: true }).click()
      else await body.click()
      stage.before = await current(page, file, format)
      const screenshot = join(stageDirectory, 'ready.png'); await page.screenshot({ path: screenshot })
      const marker = join(directory, `continue-${phase}.json`)
      const ready = { status: 'waiting-for-root-sky', readyAt: Date.now(), phase, directory, workspace, profile, file, marker, screenshot,
        runtime: await runtime(app), originalText: original.text,
        focus: await body.evaluate(element => ({ active: document.activeElement?.getAttribute('contenteditable'),
          activeTag: document.activeElement?.tagName, text: element.textContent, selection: document.getSelection()?.toString() })),
        instructions: ['Select this actual owned window using SKY returned Window objects; Window.id is not HWND.',
          'Use SKY to verify Microsoft Pinyin Chinese mode, position the caret (End), then press n/i/h/a/o individually.',
          'Capture the real Chinese candidate and confirm using the actually observed candidate key; no type_text or insertText.',
          ...(format === 'pptx' ? ['After candidate commit, use SKY Escape to leave PPT text editing and commit this one edit.'] : []),
          'Write this marker as JSON only after the real composition is complete; include SKY key/candidate evidence references if available.'] }
      stage.ready = ready; facts.phase = `${phase}-waiting-for-root-sky`; save()
      json(join(directory, `ready-${phase}.json`), ready); json(join(directory, 'ready.json'), ready)
      console.log(JSON.stringify({ status: ready.status, phase, ready: join(directory, 'ready.json'), marker }))
      stage.continuation = await waitForMarker(marker, app, waitMs)
      stage.continuedAt = Date.now()
      stage.native = await nativeProbe(page)
      const events = stage.native.events as InputEventFact[]
      stage.compositionProof = {
        trustedStart: events.some(event => event.type === 'compositionstart' && event.isTrusted),
        trustedChineseUpdate: events.some(event => event.type === 'compositionupdate' && event.isTrusted && chinese.test(event.data ?? '')),
        trustedChineseBeforeInput: events.some(event => event.type === 'beforeinput' && event.isTrusted && chinese.test(event.data ?? '')),
        trustedChineseInput: events.some(event => event.type === 'input' && event.isTrusted && chinese.test(event.data ?? '')),
        ended: events.some(event => event.type === 'compositionend') && !stage.native.composing,
        endEvents: events.filter(event => event.type === 'compositionend'),
        scriptedDispatches: stage.native.dispatches,
      }
      facts.phase = `${phase}-verify-native-input`; save()
      for (const key of ['trustedStart', 'trustedChineseUpdate', 'trustedChineseBeforeInput', 'trustedChineseInput', 'ended']) {
        expect(stage.compositionProof[key], `${phase}: ${key}`).toBe(true)
      }
      expect(stage.compositionProof.scriptedDispatches).toEqual([])
      // Native typing remains in the editor's local draft until the existing
      // Save/flush action stages it in the shared Office History owner.
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await expect.poll(async () => (await current(page!, file, format)).history.undoDepth).toBe(stage.before.history.undoDepth + 1)
      stage.committed = await current(page, file, format)
      const committed = inspectedTarget(stage.committed.inspection, format)
      expect(chinese.test(committed.text)).toBe(true)
      expect(committed.preserved).toEqual(original.preserved)
      expect(committed.targetId).toBe(original.targetId)
      stage.committedTarget = committed
      stage.nativeVerifiedAt = Date.now()
      const saveExpected = async (text: string) => {
        const button = editor.getByRole('button', { name: '保存', exact: true })
        if (await button.isEnabled()) await button.click()
        else expect((await current(page!, file, format)).draftDirty).not.toBe(true)
        await expect.poll(() => disk().text).toBe(text)
      }
      facts.phase = `${phase}-save-history`; save()
      await saveExpected(committed.text)
      await editor.getByRole('button', { name: '撤销', exact: true }).click()
      await expect(editor.getByRole('button', { name: '重做', exact: true })).toBeEnabled()
      await expect.poll(async () => inspectedTarget((await current(page!, file, format)).inspection, format).text).toBe(original.text)
      const undone = await current(page, file, format)
      expect(undone.history.undoDepth).toBe(stage.before.history.undoDepth)
      expect(inspectedTarget(undone.inspection, format).preserved).toEqual(original.preserved)
      await saveExpected(original.text)
      await editor.getByRole('button', { name: '重做', exact: true }).click()
      await expect(editor.getByRole('button', { name: '撤销', exact: true })).toBeEnabled()
      await expect.poll(async () => inspectedTarget((await current(page!, file, format)).inspection, format).text).toBe(committed.text)
      stage.redone = await current(page, file, format)
      expect(stage.redone.history.undoDepth).toBe(stage.before.history.undoDepth + 1)
      await saveExpected(committed.text)
      expect(disk().preserved).toEqual(original.preserved)
      stage.sharedHistory = { oneUndoEntry: true, beforeDepth: stage.before.history.undoDepth,
        committedDepth: stage.committed.history.undoDepth, undoneDepth: undone.history.undoDepth, redoneDepth: stage.redone.history.undoDepth }
      stage.savedAt = Date.now()
      await page.screenshot({ path: join(stageDirectory, 'saved.png') })
      facts.phase = `${phase}-cold-reopen`; save()
      const oldPid = stage.runtime.pid
      await closeM20(app); app = undefined; page = undefined
      ;({ app, page } = await launchM20(fixture, { visible: true }))
      page.on('pageerror', error => errors.push(error.message))
      stage.coldRuntime = await runtime(app)
      expect(stage.coldRuntime.pid).not.toBe(oldPid)
      await chooseM20Workspace(app, page, workspace); await m20Row(page, filename).dblclick()
      await expect(page.locator(format === 'docx' ? '[data-word-kernel="prosemirror"]' : '[data-testid="pptx-edit-surface"]').filter({ visible: true }).first()).toContainText(committed.text, { timeout: 45_000 })
      stage.cold = await current(page, file, format)
      expect(inspectedTarget(stage.cold.inspection, format)).toEqual(committed)
      expect(stage.cold.history.undoDepth).toBe(stage.before.history.undoDepth + 1)
      expect(stage.cold.draftDirty).not.toBe(true)
      expect(errors).toEqual([])
      stage.errors = errors; stage.status = 'passed'; stage.finishedAt = Date.now()
      await page.screenshot({ path: join(stageDirectory, 'cold-reopened.png') })
      await closeM20(app); app = undefined; page = undefined
      save()
    }
    facts.status = 'passed'; facts.phase = 'complete'; facts.finishedAt = new Date().toISOString(); save()
    json(join(directory, 'ready.json'), { status: 'complete', evidence: join(directory, 'evidence.json') })
    await info.attach('SKY native IME evidence', { path: join(directory, 'evidence.json'), contentType: 'application/json' })
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack : String(error); facts.finishedAt = new Date().toISOString()
    if (page) {
      facts.lastNativeProbe = await nativeProbe(page).catch(() => undefined)
      await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined)
    }
    save(); json(join(directory, 'ready.json'), { status: 'failed', phase: facts.phase, evidence: join(directory, 'evidence.json') })
    throw error
  } finally {
    if (app) await closeM20(app)
    if (previousOffline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previousOffline
  }
})
