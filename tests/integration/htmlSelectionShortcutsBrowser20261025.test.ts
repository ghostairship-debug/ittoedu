// @vitest-environment node
import { build } from 'esbuild'
import { launchTestChromium } from '../helpers/launchTestChromium'
import type { Locator, Page } from 'playwright'
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { HtmlPreviewPageMessage, HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

type Clipboard = { text: string; keys: string[] }
type ShortcutWindow = typeof window & { localClipboard: Clipboard; resizedTarget?: string; previewMessages: HtmlPreviewPageMessage[] }

// Install in every frame before any document loads. A trusted key may never
// fall through to the OS clipboard, even if preview focus unexpectedly moves.
function installLocalClipboard() {
  const state: Clipboard = { text: '', keys: [] }
  ;(window as ShortcutWindow).localClipboard = state
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return
    const command = event.code === 'KeyC' ? 'copy' : event.code === 'KeyX' ? 'cut' : event.code === 'KeyV' ? 'paste' : null
    if (!command) return
    event.preventDefault()
    if (!event.isTrusted || window !== window.top || !(event.target instanceof HTMLElement)
      || !event.target.closest('#editor')) return
    const data = new DataTransfer()
    if (command === 'paste') data.setData('text/plain', state.text)
    const useDefault = event.target.dispatchEvent(new ClipboardEvent(command, {
      clipboardData: data, bubbles: true, cancelable: true,
    }))
    state.keys.push(command)
    if (command === 'paste') return
    if (!useDefault) state.text = data.getData('text/plain')
    else if (event.target.isContentEditable) {
      // Inline editing uses the native deletion/undo stack. Only the text
      // transfer is simulated. Object edits must use HtmlPreviewPane's handler.
      const selection = getSelection()
      state.text = selection?.rangeCount ? selection.getRangeAt(0).cloneContents().textContent ?? '' : ''
      if (command === 'cut') document.execCommand('delete')
    }
  }, true)
}
const clipboard = (page: Page) => page.evaluate(() => (window as ShortcutWindow).localClipboard)
async function pressClipboardKey(page: Page, key: 'C' | 'X' | 'V') {
  // Refuse to send a shortcut if script installation or focus setup failed.
  expect(await page.evaluate(() => Boolean((window as ShortcutWindow).localClipboard &&
    document.activeElement?.closest('#editor') && !(document.activeElement instanceof HTMLIFrameElement)))).toBe(true)
  await page.keyboard.press('Control+' + key)
}
const seedClipboard = (page: Page, text: string) => page.evaluate(value => {
  ;(window as ShortcutWindow).localClipboard.text = value
}, text)

// A resize remeasures the selected field. Wait for the controller's reply
// in the preview so its new observation is current before the cut commits.
async function resizeDuringCut(page: Page, handle: string) {
  const preview = page.frameLocator('iframe[title="HTML 预览"]').locator('html')
  await preview.evaluate((_, handle) => {
    window.addEventListener('resize', () => {
      function acknowledge({ data }: MessageEvent) {
        if (data?.type !== 'html-preview.selection' || data.handle !== handle || !data.editable) return
        window.removeEventListener('message', acknowledge)
        ;(window as ShortcutWindow).resizedTarget = handle
      }
      window.addEventListener('message', acknowledge)
    }, { once: true })
  }, handle)
  await page.setViewportSize({ width: 1030, height: 700 })
  await expect.poll(() => preview.evaluate(() => (window as ShortcutWindow).resizedTarget), { timeout: 5_000 }).toBe(handle)
}

// Paste may be queued while Main renews the cut field. Observe the resulting
// patch on that field, then check exact whitespace and history after the write.
async function expectPastedText(field: Locator, text: string) {
  await field.filter({ hasText: text }).waitFor({ state: 'attached', timeout: 5_000 })
  expect(await field.textContent()).toBe(text)
}

it('cuts and pastes the same selected HTML field through real keys and Main, retains formal undo/redo, and saves a cold-rebindable empty duplicate', async () => {
  const output = process.env.AI_SCRATCH ?? path.resolve('output/html-shortcuts-20261025')
  await fs.mkdir(output, { recursive: true })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'html-shortcuts-'))
  const filename = path.join(directory, 'keys.html'), source = '<html><head><style>body{margin:0}p{margin:20px;font:24px/40px sans-serif}</style></head><body><div><p>A</p><p>A</p></div></body></html>'
  await fs.writeFile(filename, source)
  const host = new DocumentHostService(path.join(directory, 'journal')), initial = await host.open(filename)
  if (initial.binding.kind !== 'file') throw new Error('Expected file')
  const lease = { leaseId: 'shortcuts', loadId: 'shortcuts', documentId: initial.documentId, epoch: initial.epoch,
    revision: initial.revision, bindingVersion: initial.binding.bindingVersion, url: 'http://localhost/html-frame' }
  const owner = { initial, filename, lease }
  const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id), execute: operation => host.internalAPI.dispatch(operation), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
  const requests: HtmlPreviewRequest[] = []
  const edits: unknown[] = []
  const bundle = await build({ entryPoints: [path.resolve('tests/helpers/htmlShortcutBrowserHarness.tsx')], bundle: true, format: 'iife', platform: 'browser', globalName: 'HtmlShortcutFixture', target: 'es2022', write: false, outfile: 'harness.js', loader: { '.css': 'css' }, logLevel: 'silent' })
  const agent = await build({ entryPoints: [path.resolve('src/shared/html/preview/htmlPreviewAgent.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false, logLevel: 'silent' })
  const browser = await launchTestChromium()
  const context = await browser.newContext({ offline: true, viewport: { width: 1000, height: 700 } })
  await context.addInitScript(installLocalClipboard)
  const page = await context.newPage()
  const errors: string[] = []
  let stage = 'mount'
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.route('http://localhost/shortcuts', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><style>html,body,#editor{margin:0;width:100%;height:100%}.html-preview-pane{height:100%}.html-preview-pane__body{height:550px}.html-preview-pane iframe{width:100%;height:100%}.canvas-plain-text-editor__inline{white-space:pre-wrap;user-select:text}</style><div id="editor"></div>' }))
    await page.route(lease.url, async route => {
      const current = await host.internalAPI.read(owner.initial.documentId)
      if (current.model.kind !== 'text') throw new Error('Expected current source')
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `${current.model.source}<script>${agent.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script')}</script>` })
    })
    await page.exposeFunction('htmlShortcutCall', async (request: HtmlPreviewRequest) => {
      requests.push(request)
      if (request.type === 'html-preview.edit' && request.leaseId === lease.leaseId && request.baseRevision === initial.revision)
        await resizeDuringCut(page, request.target)
      const snapshot = await host.internalAPI.read(owner.initial.documentId)
      const editContext = { lease: owner.lease, tabId: 'shortcut-tab', snapshot, bindingPath: owner.filename, rootRealPath: directory, entryRealPath: owner.filename }
      const response = request.type === 'html-preview.resolve-target' ? await service.resolveTarget(request, editContext)
        : request.type === 'html-preview.edit' ? await service.edit(request, editContext) : undefined
      if (request.type === 'html-preview.edit') edits.push({ stage, change: request.change.kind, revision: request.baseRevision, response })
      return { response, snapshot: await host.internalAPI.read(owner.initial.documentId) }
    })
    await page.exposeFunction('htmlShortcutHistory', async (direction: 'undo' | 'redo') => {
      const current = await host.internalAPI.read(owner.initial.documentId)
      await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type: direction } })
      return host.internalAPI.read(owner.initial.documentId)
    })
    await page.goto('http://localhost/shortcuts')
    await page.evaluate(() => {
      const messages: HtmlPreviewPageMessage[] = []
      ;(window as ShortcutWindow).previewMessages = messages
      addEventListener('message', event => { if (event.data?.protocol === 1) messages.push(event.data) })
    })
    for (const css of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: css.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const mountInput: { initial: unknown; lease: unknown } = { initial, lease }
    await page.evaluate(({ initial, lease }) => { (window as any).htmlShortcutFacts = (window as any).HtmlShortcutFixture.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease) }, mountInput)
    const edit = page.getByRole('button', { name: '编辑', exact: true })
    await expect.poll(() => edit.isEnabled()).toBe(true)
    await edit.click()
    await page.getByRole('button', { name: '完成编辑', exact: true }).waitFor()
    const frame = page.frameLocator('iframe[title="HTML 预览"]'), first = frame.locator('p').first(), second = frame.locator('p').nth(1)
    await first.click()
    await page.getByLabel('HTML 对象选框').waitFor()
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('html-preview-pane')
    expect(requests.filter((request): request is Extract<HtmlPreviewRequest, { type: 'html-preview.resolve-target' }> => request.type === 'html-preview.resolve-target').flatMap(request => request.targets).some(target => target.rawText === 'A' && target.bindingStatus === 'unresolved')).toBe(true)
    stage = 'copy-cut'
    await pressClipboardKey(page, 'C')
    expect(await clipboard(page)).toEqual({ text: 'A', keys: ['copy'] })
    await seedClipboard(page, 'replace on cut')
    await pressClipboardKey(page, 'X')
    await expect.poll(async () => (await host.internalAPI.read(initial.documentId)).undoDepth, { timeout: 5_000 }).toBe(1)
    await expect.poll(() => first.textContent()).toBe('')
    expect(await second.textContent()).toBe('A')
    expect(await clipboard(page)).toEqual({ text: 'A', keys: ['copy', 'cut'] })
    const pasted = 'Pasted <literal>\nline'
    await seedClipboard(page, pasted)
    await pressClipboardKey(page, 'V')
    expect(await clipboard(page)).toEqual({ text: pasted, keys: ['copy', 'cut', 'paste'] })
    await expectPastedText(first, pasted)
    const afterPaste = await host.internalAPI.read(initial.documentId)
    expect(afterPaste.undoDepth).toBe(2)
    // The resize measured the pre-cut document. Once the paste is committed,
    // the same field must resume reporting its new text at the new revision.
    const [cut, paste] = requests.filter(request => request.type === 'html-preview.edit')
    expect(cut).toBeDefined()
    expect(paste?.target).toBe(cut.target)
    await expect.poll(() => page.evaluate(() => (window as ShortcutWindow).previewMessages.flatMap(message =>
      message.event === 'targets' && message.intent === 'observe'
        ? message.targets.map(({ handle, rawText }) => ({ handle, rawText, revision: message.revision })) : [],
    )), { timeout: 5_000 }).toEqual(expect.arrayContaining([
      { handle: cut.target, rawText: 'A', revision: initial.revision },
      { handle: cut.target, rawText: pasted, revision: afterPaste.revision },
    ]))
    stage = 'undo-redo'
    await page.keyboard.press('Control+Z')
    await expect.poll(() => first.textContent()).toBe('')
    await page.keyboard.press('Control+Y')
    await expect.poll(() => first.textContent()).toBe(pasted)
    // Undo/redo retains the previous box while Main resolves the restored field.
    // Start a fresh selection so that the old box cannot satisfy waitFor().
    const reselectAfterHistory = async (field: Locator) => {
      const box = page.getByLabel('HTML 对象选框')
      await page.keyboard.press('Escape')
      await box.waitFor({ state: 'hidden' })
      await field.click()
      await box.waitFor()
    }
    await reselectAfterHistory(first)
    stage = 'select-all-input'
    await page.keyboard.press('Control+A')
    const input = page.getByRole('textbox', { name: '编辑此处文字' })
    // Wait for the focused input's own range. Under white-space:normal the
    // visible selection collapses newlines, but the range must keep them.
    await expect.poll(() => input.evaluate(element => {
      const selection = element.ownerDocument.getSelection()
      if (element !== element.ownerDocument.activeElement || selection?.rangeCount !== 1) return null
      const range = selection.getRangeAt(0)
      return element.contains(range.commonAncestorContainer) ? range.cloneContents().textContent : null
    })).toBe(pasted)
    await pressClipboardKey(page, 'X')
    expect(await input.textContent()).toBe('')
    expect(await clipboard(page)).toEqual({ text: pasted, keys: ['copy', 'cut', 'paste', 'cut'] })
    await page.keyboard.press('Escape')
    stage = 'save-cold'
    await expect.poll(async () => (await host.internalAPI.read(initial.documentId)).undoDepth).toBe(3)
    await host.internalAPI.save(initial.documentId)
    const cold = await new DocumentHostService(path.join(directory, 'cold-journal')).open(filename)
    if (cold.model.kind !== 'text') throw new Error('Expected source')
    const records = readHtmlAuthoringRecords(cold.model.source)
    expect(records).toEqual({})
    expect(cold.model.source).toContain('<div><p></p><p>A</p></div>')
    await page.route('http://localhost/cold', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: cold.model.kind === 'text' ? cold.model.source : '' }))
    await page.goto('http://localhost/cold')
    await expect.poll(() => page.locator('p').first().textContent()).toBe('')
    expect(await page.locator('p').nth(1).textContent()).toBe('A')
    stage = 'nested-selected-clipboard'
    const nestedFile = path.join(directory, 'nested.html'), child = '<html><body><p id="target">Nested current</p><p>Keep nested</p></body></html>'
    await fs.writeFile(nestedFile, `<html><head></head><body><iframe id="lesson" style="width:800px;height:450px" srcdoc="${child.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe></body></html>`)
    const nested = await host.open(nestedFile)
    if (nested.binding.kind !== 'file') throw new Error('Expected nested file')
    owner.initial = nested; owner.filename = nestedFile; owner.lease = { ...lease, documentId: nested.documentId, epoch: nested.epoch,
      leaseId: 'nested-shortcuts', loadId: 'nested-shortcuts', bindingVersion: nested.binding.bindingVersion }
    await page.goto('http://localhost/shortcuts')
    for (const css of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: css.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const nestedMountInput: { initial: unknown; lease: unknown } = { initial: nested, lease: owner.lease }
    await page.evaluate(({ initial, lease }) => { (window as any).htmlShortcutFacts = (window as any).HtmlShortcutFixture.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease) }, nestedMountInput)
    await expect.poll(() => page.getByRole('button', { name: '编辑', exact: true }).isEnabled()).toBe(true)
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await page.getByRole('button', { name: '完成编辑', exact: true }).waitFor()
    const inner = page.frameLocator('iframe[title="HTML 预览"]').frameLocator('iframe#lesson')
    await inner.locator('#target').click()
    await page.getByLabel('HTML 对象选框').waitFor()
    await pressClipboardKey(page, 'X')
    await expect.poll(() => inner.locator('#target').textContent()).toBe('')
    expect(await clipboard(page)).toEqual({ text: 'Nested current', keys: ['cut'] })
    await seedClipboard(page, 'Nested changed')
    await pressClipboardKey(page, 'V')
    await expectPastedText(inner.locator('#target'), 'Nested changed')
    expect(await clipboard(page)).toEqual({ text: 'Nested changed', keys: ['cut', 'paste'] })
    expect(await inner.locator('p').nth(1).textContent()).toBe('Keep nested')
    expect((await host.internalAPI.read(nested.documentId)).undoDepth).toBe(2)
    stage = 'nested-format-shortcuts'
    // The frame renders styles before Main finishes renewing the selected
    // field. Wait for the selection toolbar to return control to the user.
    const editText = page.getByRole('button', { name: '编辑文字', exact: true })
    const waitForFormat = () => expect.poll(() => editText.isEnabled()).toBe(true)
    await page.keyboard.press('Control+B')
    await expect.poll(() => inner.locator('#target').evaluate(element => getComputedStyle(element).fontWeight)).toBe('700')
    await waitForFormat()
    await inner.locator('#target').dblclick()
    await page.getByRole('textbox', { name: '编辑此处文字' }).waitFor()
    await page.keyboard.press('Control+I')
    await expect.poll(() => inner.locator('#target').evaluate(element => getComputedStyle(element).fontStyle)).toBe('italic')
    await waitForFormat()
    await page.keyboard.press('Control+U')
    await expect.poll(() => inner.locator('#target').evaluate(element => getComputedStyle(element).textDecorationLine)).toContain('underline')
    expect(await inner.locator('#target b,#target i,#target u,#target strong,#target em').count()).toBe(0)
    expect(await inner.locator('#target').textContent()).toBe('Nested changed')
    expect(await inner.locator('p').nth(1).evaluate(element => getComputedStyle(element).fontWeight)).toBe('400')
    await waitForFormat()
    stage = 'selected-delete-escape'
    await page.keyboard.press('Delete')
    await expect.poll(() => inner.locator('#target').textContent()).toBe('')
    await page.keyboard.press('Control+Z')
    await expect.poll(() => inner.locator('#target').textContent()).toBe('Nested changed')
    await reselectAfterHistory(inner.locator('#target'))
    await page.keyboard.press('Backspace')
    await expect.poll(() => inner.locator('#target').textContent()).toBe('')
    await page.keyboard.press('Control+Z')
    await expect.poll(() => inner.locator('#target').textContent()).toBe('Nested changed')
    await reselectAfterHistory(inner.locator('#target'))
    await page.keyboard.press('Escape')
    expect(await page.getByLabel('HTML 对象选框').count()).toBe(0)
    expect(await page.getByRole('button', { name: '完成编辑', exact: true }).isVisible()).toBe(true)
    await fs.writeFile(path.join(output, 'html-selected-keys-facts.json'), JSON.stringify({ carrier: 'real Chromium keys + HtmlPreviewPane + actual Agent + Main DocumentHostService/HtmlSourceEditService', clipboard: 'page-local', duplicateColdClear: true, neighbor: 'A', initialBinding: 'unresolved', coldUndoDepth: cold.undoDepth, nestedParentOwnedClipboard: true, formatting: { selectedBold: true, inlineItalic: true, underline: true, nativeRichMarkup: false }, requests: requests.map(request => request.type) }, null, 2))
  } finally {
    const current = await host.internalAPI.read(initial.documentId)
    await fs.writeFile(path.join(output, 'html-selected-diagnostics.json'), JSON.stringify({ stage, errors, edits, current: { revision: current.revision, undoDepth: current.undoDepth, records: current.model.kind === 'text' ? readHtmlAuthoringRecords(current.model.source) : {} }, messages: await page.evaluate(() => (window as ShortcutWindow).previewMessages).catch(() => undefined), body: await page.locator('body').innerText().catch(() => '') }, null, 2))
    await browser.close(); await fs.rm(directory, { recursive: true, force: true })
  }
}, 30_000)
