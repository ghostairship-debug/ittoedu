import { expect, it, vi } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { legacyHtml } from '../helpers/legacyHtml'
import { sourceElementStyleChange } from '../../src/renderer/documentFiles/html/htmlEditingTarget'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { ownJsonValueSchema as jsonValueSchema } from '../../src/shared/ownRecordSchema'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { HTML_AUTHORING_CONSUMER_ID, extractHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer } from '../../src/shared/html/htmlAuthoringRecords'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import { createFlowBilateralDom } from '../../src/shared/html/paragraphImageLayout'
import { htmlImageLayout } from '../../src/shared/html/htmlInlineImageStyle'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { createElement } from 'react'
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { HtmlTargetAiButton } from '../../src/renderer/documentFiles/html/HtmlTargetAiButton'
import { HtmlLightEditOverlay } from '../../src/renderer/documentFiles/html/HtmlLightEditOverlay'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'

it('keeps a wrapped title editable and never transfers it to a new same-word sibling', () => {
  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = '<section id="poll"><h1>Before</h1></section>'
  const records: Record<string, ComponentAuthorRecord> = {}
  const consumer = createDomAuthoring(root, { records: () => records })
  try {
    const title = () => root.querySelector('h1')!
    const { authorKey, record } = consumer.describe(title().firstChild!)!
    const edit = { ...record, overrides: { text: 'After' } }
    records[authorKey] = edit
    title().innerHTML = '<span>Before</span>'
    consumer.refresh()
    expect(title().textContent).toBe('After')
    expect(consumer.describe(title().firstElementChild!.firstChild!)?.authorKey).toBe(authorKey)
    delete records[authorKey]
    consumer.refresh()
    expect(title().textContent).toBe('Before')
    title().insertAdjacentHTML('afterend', '<h1>Before</h1>')
    records[authorKey] = edit
    consumer.refresh()
    expect([...root.querySelectorAll('h1')].map(node => node.textContent)).toEqual(['Before', 'Before'])
    root.querySelector('h1 + h1')!.remove()
    consumer.refresh()
    expect(title().textContent).toBe('After')
  } finally { consumer.dispose(); root.remove() }
})

function observation() {
  const container = document.createElement('div'); document.body.append(container)
  container.innerHTML = '<p data-item-id="a">same</p><p data-item-id="b">same</p><img src="old.png">'
  const consumer = createDomAuthoring(container, { records: () => ({}) })
  const value = consumer.describe(container.querySelectorAll('p')[1]!.firstChild!)!
  consumer.dispose(); container.remove()
  return { ...value, record: { ...value.record, binding: { ...value.record.binding,
    path: [{ tag: 'body', index: 1 }, ...value.record.binding.path] } } }
}

it('saves escaped native text and imports historical author data without executing a consumer', () => {
  const value = observation(), source = '<html><body><p data-item-id="a">same</p><p data-item-id="b">same</p></body></html>'
  const records = { [value.authorKey]: { ...value.record, overrides: { text: 'changed </script> only B' } } }
  const saved = patchHtmlAuthoringRecords(source, records)
  expect(saved).not.toContain('cw-html-authoring-')
  expect(saved).not.toContain('id="cw-html-frame-bootstrap"')
  expect(saved).not.toContain('cw-author-input-')
  expect(refreshHtmlAuthoringConsumer(saved)).toBe(saved)
  expect(saved).not.toContain('changed </script>')
  expect(readHtmlAuthoringRecords(saved)).toEqual({})
  expect(extractHtmlAuthoringRecords(legacyHtml(source, records))).toEqual({ source, authoringRecords: records, frameSources: {} })
  const frame = document.createElement('iframe'); document.body.append(frame)
  const doc = frame.contentDocument!
  doc.open(); doc.write(saved); doc.close()
  expect(doc.getElementById(HTML_AUTHORING_CONSUMER_ID)).toBeNull()
  expect([...doc.querySelectorAll('p')].map(node => node.textContent)).toEqual(['same', 'changed </script> only B'])
  expect(Reflect.get(doc.defaultView!, '__cwHtmlAuthoringConsumer')).toBeUndefined()
  frame.remove()
})

it('does not redirect a child or shadow edit into a same-word main document', () => {
  const { record } = observation()
  const source = '<html><body><p data-item-id="b">same</p></body></html>'
  const local = { ...record, overrides: { text: 'updated' } }
  const embedded = { ...local, scope: { 'html:frame': '/managed' } }
  const shadow = { ...local, binding: { ...record.binding, path: [
    { tag: 'body', index: 1 }, { tag: 'section', index: 0 }, { tag: '#shadow-root', index: 0 }, { tag: 'p', index: 0 },
  ] } }
  const bridge = 'id="cw-html-frame-bootstrap"'
  const single = patchHtmlAuthoringRecords(source, { local })
  expect(single).not.toContain(bridge)
  expect(single).toContain('>updated</p>')
  expect(() => patchHtmlAuthoringRecords(source, { embedded })).toThrow(/源码/)
  expect(() => patchHtmlAuthoringRecords(source, { shadow })).toThrow(/源码/)
  expect(patchHtmlAuthoringRecords(source, { local }, { sources: { frame: { html: '<p>keep</p>', base: 'frame.html' } } })).toBe(single)
})

const dynamicSource = '<html><body><p></p><script>document.querySelector("p").textContent="same"</script><img src="old.png"></body></html>'
const dynamicField = { authorKey: 'program-field', record: { kind: 'text' as const, overrides: {},
  binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: 'same' } } }

it('keeps dynamic IME input as a document draft until ACK, including typing after Save', () => {
  const value = dynamicField, source = dynamicSource
  const target: HtmlSelectedTarget = { report: { handle: 'dynamic', kind: 'text', domPath: [], rawText: 'same', sectionOrder: null,
    attributeName: null, rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: true, authoring: value },
  resolved: { handle: 'dynamic', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 0,
    bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: 0 }, valueSpan: null, attributeName: null,
    expectedRaw: 'same', authoring: value } } }
  const drafts = new HtmlTextDrafts()
  drafts.change(target, source, '中文中段输入')
  const rebound = legacyHtml(source, { [value.authorKey]: { ...value.record, scope: { 'dom:0:data-item-id': 'other' } } })
  expect(drafts.prepare(rebound).ready).toBe(false)
  expect(readHtmlAuthoringRecords(rebound)[value.authorKey].overrides.text).toBeUndefined()
  expect(drafts.read()[0].value).toBe('中文中段输入')
  const unresolved = source.replace('"same"', 'readFromRuntime()')
  expect(drafts.prepare(unresolved)).toEqual({ ready: false, source: unresolved })
  expect(drafts.read()[0].value).toBe('中文中段输入')
  const first = drafts.prepare(source)
  expect(first).toEqual({ ready: true, source: source.replace('same', '中文中段输入') })
  expect(drafts.prepare(first.source)).toEqual(first)
  expect(drafts.find(target, source)?.value).toBe('中文中段输入')
  expect(drafts.read()).toHaveLength(1)
  drafts.change(target, source, '中文中段输入继续')
  const optimistic = drafts.prepare(first.source)
  expect(optimistic.ready).toBe(true)
  expect(optimistic.source).toBe(source.replace('same', '中文中段输入继续'))
  drafts.reconcile(first.source)
  expect(drafts.read()[0]).toMatchObject({ original: '中文中段输入', value: '中文中段输入继续', issue: undefined })
  const second = drafts.prepare(first.source)
  expect(second).toEqual(optimistic)
  drafts.reconcile(second.source)
  expect(drafts.read()).toHaveLength(0)
})

it('commits dynamic text through the same HTML Session, undo/redo and normal disk SaveAs', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'html-author-records-'))
  const filename = path.join(folder, 'original.html'), copied = path.join(folder, 'saved-as.html')
  const source = dynamicSource
  await fs.writeFile(filename, source)
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: filename, version: 'original', bindingVersion: 1 }, saved: true }, driver, {
    async append() {}, async save(input) {
      if (input.binding.kind !== 'file') throw new Error('file')
      await fs.writeFile(input.binding.path, input.bytes)
      return { ...input.binding, version: 'saved' }
    },
  })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const value = dynamicField
  const context: HtmlPreviewEditContext = { lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 1, loadId: 'load', url: 'https://preview.invalid' },
    tabId: 'tab', entryRealPath: filename, rootRealPath: folder, bindingPath: filename, snapshot: session.read() }
  try {
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0,
      targets: [{ handle: 'dynamic', kind: 'text', domPath: [], sectionOrder: null, rawText: 'same', attributeName: null,
        rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: true, authoring: { authorKey: value.authorKey, record: value.record } }] }, context)
    expect(await service.edit({ type: 'html-preview.edit', operationId: 'text-edit', documentId: 'doc', epoch: 'epoch', baseRevision: 0,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'dynamic', change: { kind: 'text', value: '正式作者修改' } }, context)).toMatchObject({ status: 'applied' })
    expect(session.read().undoDepth).toBe(1)
    await session.execute({ documentId: 'doc', epoch: 'epoch', baseRevision: 1, operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
    expect(session.read().model).toMatchObject({ source })
    await session.execute({ documentId: 'doc', epoch: 'epoch', baseRevision: 2, operationId: 'redo', actor: 'human', mutation: { type: 'redo' } })
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 3,
      targets: [{ handle: 'image', kind: 'image', domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'img', index: 2 }],
        sectionOrder: null, rawText: 'old.png', attributeName: 'src', rect: { x: 0, y: 0, width: 1, height: 1 }, scriptCreated: false }] },
      { ...context, snapshot: session.read() })
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64'))
    expect(await service.edit({ type: 'html-preview.edit', operationId: 'image-edit', documentId: 'doc', epoch: 'epoch', baseRevision: 3,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'image', change: { kind: 'image', name: 'selected.png', mimeType: 'image/png', bytes: png } },
      { ...context, snapshot: session.read() })).toMatchObject({ status: 'applied' })
    await session.save({ kind: 'file', path: copied, version: null, bindingVersion: 2 })
    const cold = driver.load(await fs.readFile(copied))
    expect(cold.kind).toBe('text')
    if (cold.kind === 'text') {
      expect(readHtmlAuthoringRecords(cold.source)).toEqual({})
      expect(cold.source).toContain('textContent="正式作者修改"')
      expect(cold.source).toContain('<script>document.querySelector("p").textContent="正式作者修改"</script>')
      expect(cold.source).toContain(`src="data:image/png;base64,${Buffer.from(png).toString('base64')}"`)
    }
    expect(await fs.readdir(folder)).toEqual(['original.html', 'saved-as.html'])
    expect(await fs.readFile(filename, 'utf8')).toBe(source)
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
})

it('keeps manual geometry when an exactly mapped HTML text value changes', async () => {
  const value = observation(), original = '<html><body><p data-item-id="a">same</p><p data-item-id="b">same</p></body></html>'
  const record = { ...value.record, overrides: { style: { color: 'red' }, geometry: { translateX: 20, translateY: 10, width: 180 } } }
  const source = patchHtmlAuthoringRecords(original, { [value.authorKey]: record })
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const context: HtmlPreviewEditContext = { lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 0,
    bindingVersion: 1, loadId: 'load', url: 'https://preview.invalid' }, tabId: 'tab', entryRealPath: 'sample.html',
    rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() }
  const targets = [{ handle: 'static', kind: 'text' as const, domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 1 }],
    sectionOrder: null, rawText: 'same', attributeName: null, rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: false,
    authoring: { authorKey: value.authorKey, record } }]
  const resolved = (await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0, targets }, context)).targets[0]!
  expect(resolved).toMatchObject({ status: 'editable', locator: { valueSpan: expect.any(Object) } })
  const drafts = new HtmlTextDrafts()
  drafts.change({ report: targets[0]!, resolved }, source, 'normal draft save')
  const prepared = drafts.prepare(source)
  const native = (html: string) => new DOMParser().parseFromString(html, 'text/html').querySelector<HTMLElement>('[data-item-id=b]')!
  expect(native(prepared.source).textContent).toBe('normal draft save')
  expect(native(prepared.source).style).toMatchObject({ color: 'red', width: '180px', translate: '20px 10px' })
  expect(readHtmlAuthoringRecords(prepared.source)).toEqual({})
  await service.edit({ type: 'html-preview.edit', operationId: 'source-text', documentId: 'doc', epoch: 'epoch', baseRevision: 0,
    bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'static', change: { kind: 'text', value: 'new value' } }, context)
  const saved = session.read().model
  if (saved.kind !== 'text') throw new Error('text')
  expect(native(saved.source).textContent).toBe('new value')
  expect(native(saved.source).style).toMatchObject({ color: 'red', width: '180px', translate: '20px 10px' })
  // A committed session update can reach the renderer before the edit ACK.
  // Only the exact source occurrence can settle the active input.
  const active = new HtmlTextDrafts()
  active.change({ report: targets[0]!, resolved }, source, 'new value')
  active.reconcile(saved.source)
  expect(active.read()).toHaveLength(0)
  const notApplied = new HtmlTextDrafts()
  notApplied.change({ report: targets[0]!, resolved }, source, 'new value')
  notApplied.reconcile(saved.source.replace('>new value</p>', '>same</p>'))
  expect(notApplied.read()).toHaveLength(1)
  const nextRecord = { ...value.record, binding: { ...value.record.binding, baseline: 'new value' } }
  await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 1,
    targets: [{ ...targets[0]!, rawText: 'new value', authoring: { authorKey: value.authorKey, record: nextRecord } }] }, { ...context, snapshot: session.read() })
  await service.edit({ type: 'html-preview.edit', operationId: 'record-style', documentId: 'doc', epoch: 'epoch', baseRevision: 1,
    bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'static', change: { kind: 'style', patch: { width: '140px' } } }, { ...context, snapshot: session.read() })
  const restyled = session.read().model
  if (restyled.kind !== 'text') throw new Error('text')
  expect(native(restyled.source).style).toMatchObject({ color: 'red', width: '140px', translate: '20px 10px' })
  expect(readHtmlAuthoringRecords(restyled.source)).toEqual({})
})

// The ordinary export can apply an offset through CSS or Web Animations.
async function coldParagraphs(source: string) {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setContent(source)
    const paragraphs = await page.locator('p').evaluateAll(nodes => nodes.map(p => ({
      text: p.textContent, width: p.style.width, translate: getComputedStyle(p).translate,
      parent: p.parentElement?.id, className: p.className,
    })))
    expect(errors).toEqual([])
    return paragraphs
  } finally { await browser.close() }
}

it('targets a repeated static object and keeps its geometry through structure text, style and move on cold open', async () => {
  const original = '<html><body><p>same</p><p>same</p></body></html>'
  const frame = document.createElement('iframe'); document.body.append(frame)
  const doc = frame.contentDocument!
  doc.open(); doc.write(original); doc.close()
  const consumer = createDomAuthoring(doc.documentElement, { records: () => ({}) })
  const selected = consumer.describe(doc.querySelectorAll('p')[1]!.firstChild!)!
  consumer.dispose()
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(original)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const context = (): HtmlPreviewEditContext => ({ lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: session.read().revision,
    bindingVersion: 1, loadId: 'load', url: 'https://preview.invalid' }, tabId: 'tab', entryRealPath: 'sample.html',
    rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() })
  const currentSource = () => { const model = session.read().model; if (model.kind !== 'text') throw new Error('text'); return model.source }
  const sourceEdit = async (command: Parameters<typeof service.editSource>[0]['command']) => {
    const revision = session.read().revision
    expect(await service.editSource({ type: 'html-preview.edit-source', operationId: `source-${revision}`, documentId: 'doc', epoch: 'epoch',
      baseRevision: revision, bindingVersion: 1, leaseId: 'lease', loadId: 'load', command }, context())).toMatchObject({ status: 'applied' })
  }
  const targetNode = () => flattenHtmlSourceNodes(inspectHtmlSource(currentSource()).roots)
    .filter(node => node.name === 'p')[1]!
  try {
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0,
      targets: [{ handle: 'static', kind: 'text', domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 1 }],
        sectionOrder: null, rawText: 'same', attributeName: null, rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: false,
        bindingStatus: selected.bindingStatus, authoring: { authorKey: selected.authorKey, record: selected.record } }] }, context())
    expect(await service.edit({ type: 'html-preview.edit', operationId: 'geometry', documentId: 'doc', epoch: 'epoch', baseRevision: 0,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'static', change: { kind: 'geometry', geometry: { translateX: 25, width: 180 } } }, context()))
      .toMatchObject({ status: 'applied' })
    expect(currentSource()).not.toContain('data-cw-author-key')
    expect(targetNode().attributes.style).toContain('25px')
    await sourceEdit({ type: 'text', target: targetNode().children[0].address!, text: 'source changed' })
    const currentRecord = { ...selected.record, binding: { ...selected.record.binding, baseline: 'source changed' } }
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: session.read().revision,
      targets: [{ handle: 'light-style', kind: 'text', domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 1 }],
        sectionOrder: null, rawText: 'source changed', attributeName: null, rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: false,
        authoring: { authorKey: selected.authorKey, record: currentRecord } }] }, context())
    expect(await service.edit({ type: 'html-preview.edit', operationId: 'light-style', documentId: 'doc', epoch: 'epoch', baseRevision: session.read().revision,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'light-style', change: { kind: 'style', patch: { width: '140px' } } }, context()))
      .toMatchObject({ status: 'applied' })
    await sourceEdit({ type: 'style', target: targetNode().address!, patch: { 'line-height': '1.6' } })
    const body = flattenHtmlSourceNodes(inspectHtmlSource(currentSource()).roots).find(node => node.name === 'body')!
    await sourceEdit({ type: 'move', target: targetNode().address!, parent: body.address!, index: 0 })
    expect(readHtmlAuthoringRecords(currentSource())).toEqual({})
    expect(currentSource()).toMatch(/line-height:\s*1.6/)
    expect(await coldParagraphs(currentSource())).toMatchObject([
      { text: 'source changed', translate: '25px', width: '140px' },
      { text: 'same', translate: 'none' },
    ])
  } finally { frame.remove() }
})

it('applies the first static anchor ACK to the same live handle without rerunning the page', async () => {
  document.body.innerHTML = '<p>same</p><p>same</p>'
  const target = document.querySelectorAll('p')[1]!
  const action = vi.fn(); target.onclick = action
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 0, y: 0, width: 20, height: 10, left: 0, top: 0, right: 20, bottom: 10, toJSON: () => ({}) }) })
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: target.firstChild, offset: 0 }) })
  const posted = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  const dispose = mountHtmlPreviewAgent(document)
  // This unit checks the ACK/input bridge; JSDOM has no browser paint layout.
  // Real painted pointer selection is covered by htmlPaintAndInputBrowser20261025.
  const consumer = Reflect.get(window, '__cwHtmlAuthoringConsumer') as ReturnType<typeof createDomAuthoring>
  const hit = vi.spyOn(consumer, 'hit').mockImplementation(() => consumer.describe(target.firstChild!) ?? undefined)
  const message = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  try {
    message({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    message({ type: 'html-preview.edit-mode', loadId: 'load', requestId: 'edit', enabled: true })
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const report = posted.mock.calls.map(call => call[0]).find(item => item.event === 'targets')!.targets[0]
    const source = document.documentElement.outerHTML.replace(/<div[^>]*data-html-preview-edit-markers[^>]*>[\s\S]*?<\/div>/, '')
    const driver = new TextDriver()
    const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
      binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
      { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
    const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
    const context: HtmlPreviewEditContext = { lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 0,
      bindingVersion: 1, loadId: 'load', url: 'https://preview.invalid' }, tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() }
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0, targets: [report] }, context)
    const result = await service.edit({ type: 'html-preview.edit', operationId: 'gesture', documentId: 'doc', epoch: 'epoch', baseRevision: 0,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: report.handle, change: { kind: 'geometry', geometry: { translateX: 25 } } }, context)
    expect(result.status).toBe('applied')
    if (result.status !== 'applied') throw new Error('geometry')
    const stored = session.read().model
    if (stored.kind !== 'text') throw new Error('expected HTML source')
    expect(result.patch.authoringRecords).toBeUndefined()
    const apply = (prior: string, next: string) => {
      const change = sourceElementStyleChange(new HtmlSourceAnalysis(prior), new HtmlSourceAnalysis(next))
      expect(change).toBeDefined()
      expect(jsonValueSchema.safeParse(change).success).toBe(true)
      message({ type: 'html-preview.styles', loadId: 'load', styles: [], inline: [change] })
    }
    apply(source, stored.source)
    expect(target.getAttribute('data-cw-author-key')).toBeNull()
    expect(target.style.translate).toContain('25px')
    expect(document.querySelector('p')!.style.translate).toBe('')
    expect(session.read().undoDepth).toBe(1)
    // A source image, unlike a projected one, is not stored on the text record.
    // Its display gaps still have to report the same anchored text owner.
    const first = target.firstChild as Text
    const image = document.createElement('img')
    image.style.setProperty('--flow-bilateral', '1')
    target.prepend(image)
    const layout = htmlImageLayout.mount(image)!
    try {
      createFlowBilateralDom().applyFlowBilateralDomGaps(target, [{ node: first, offset: 2, width: 60 }])
      hit.mockImplementation(() => consumer.describe(target.lastChild!) ?? undefined)
      posted.mockClear()
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      const wrapped = posted.mock.calls.map(call => call[0]).find(item => item.event === 'targets')!.targets[0]
      expect(wrapped.rawText).toBe('same')
      expect(wrapped.authoring?.authorKey).toBe(report.authoring.authorKey)
    } finally { layout.destroy(); image.remove() }
    apply(stored.source, source)
    expect(target.style.translate).toBe('')
    message({ type: 'html-preview.edit-mode', loadId: 'load', requestId: 'finish', enabled: false })
    target.click()
    expect(action).toHaveBeenCalledOnce()
  } finally {
    dispose(); posted.mockRestore(); hit.mockRestore()
    if (rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
    else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    Reflect.deleteProperty(document, 'caretPositionFromPoint')
    Reflect.deleteProperty(window, '__cwHtmlAuthoringRecords')
    document.body.replaceChildren()
  }
})

it('keeps runtime classes through an unrelated source edit and a move into a runtime styled parent', async () => {
  const key = 'runtime-styled-target'
  const original = '<html><body><h1>Heading</h1><article id="dest" class="loading"></article><p id="b" class="loading" data-cw-author-key="runtime-styled-target">same</p><script id="program">document.getElementById("b").className="ready";document.getElementById("dest").className="ready"</script></body></html>'
  const record = { kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 },
    { tag: 'p', index: 2, attributes: { id: 'b', class: 'ready', 'data-cw-author-key': key } }], textIndex: 0, baseline: 'same' }, overrides: { geometry: { translateX: 25 } } }
  const source = patchHtmlAuthoringRecords(original, { [key]: record })
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const current = () => { const model = session.read().model; if (model.kind !== 'text') throw new Error('text'); return model.source }
  const apply = async (command: Parameters<typeof service.editSource>[0]['command']) => {
    const snapshot = session.read()
    await service.editSource({ type: 'html-preview.edit-source', operationId: `source-${snapshot.revision}`, documentId: 'doc', epoch: 'epoch',
      baseRevision: snapshot.revision, bindingVersion: 1, leaseId: 'lease', loadId: 'load', command }, {
      lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: snapshot.revision, bindingVersion: 1, loadId: 'load', url: 'https://preview.invalid' },
      tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot })
  }
  let nodes = flattenHtmlSourceNodes(inspectHtmlSource(current()).roots)
  await apply({ type: 'text', target: nodes.find(node => node.name === 'h1')!.children[0].address!, text: 'New heading' })
  expect(current()).toContain('<h1>New heading</h1>')
  expect(current()).toContain('id="b" class="loading"')
  expect(readHtmlAuthoringRecords(current())).toEqual({})
  nodes = flattenHtmlSourceNodes(inspectHtmlSource(current()).roots)
  await apply({ type: 'move', target: nodes.find(node => node.attributes.id === 'b')!.address!, parent: nodes.find(node => node.attributes.id === 'dest')!.address!, index: 0 })
  expect(await coldParagraphs(current())).toMatchObject([
    { parent: 'dest', className: 'ready', translate: '25px' },
  ])
})

it('compiles one real HTML pointer stream through the iframe and parent matrices into one Session history', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const source = '<html><body><p id="title">Hello</p></body></html>'
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const lease = { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 1, loadId: 'load', url: 'about:blank' }
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const context = () => ({ lease, tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() })
  const previous = window.desktopAPI
  const requests: string[] = []
  Reflect.set(window, 'desktopAPI', { workspaceFiles: async (request: Parameters<typeof service.edit>[0] | Parameters<typeof service.resolveTarget>[0]) => {
    requests.push(request.type)
    if (request.type === 'html-preview.resolve-target') return service.resolveTarget(request, context())
    return service.edit(request, context())
  } })
  const props = { lease, committed: session.read(), tabId: 'tab', textDrafts: new HtmlTextDrafts(), onUndo() {}, onRedo() {} }
  const view = render(createElement(HtmlPreviewPane, props))
  const iframe = view.getByTitle('HTML 预览') as HTMLIFrameElement
  Object.defineProperty(iframe, 'offsetWidth', { configurable: true, value: 400 })
  Object.defineProperty(iframe, 'offsetHeight', { configurable: true, value: 200 })
  iframe.getBoundingClientRect = () => ({ x: 100, y: 50, left: 100, top: 50, width: 400, height: 200, right: 500, bottom: 250, toJSON() {} })
  const posted = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((...args: unknown[]) => {
    if ((args[0] as { type: string }).type === 'html-preview.styles') (args[2] as MessagePort[])[0]!.postMessage(true)
  })
  const report = { handle: 'title', kind: 'text', domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
    sectionOrder: null, rawText: 'Hello', attributeName: null, rect: { x: 20, y: 40, width: 200, height: 40 }, scriptCreated: false, bindingStatus: 'bound',
    authoring: { authorKey: 'title-key', record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'title' } }], textIndex: 0, baseline: 'Hello' }, overrides: {} } },
    geometry: { frame: { width: 100, height: 20, transform: [1, 0, 0, 1, 10, 20] }, parentToInstance: [2, 0, 0, 2, 0, 0], author: {}, boxInsets: { width: 0, height: 0 } } }
  try {
    // The approved view starts in normal run mode; exercise the actual mode
    // handshake before expecting author handles, retaining the geometry proof.
    const receive = async (data: Record<string, unknown>) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
        data: { protocol: 1, leaseId: 'lease', loadId: 'load', ...data } }))
    })
    await receive({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
    const off = posted.mock.calls.map(call => call[0]).filter(value => value.type === 'html-preview.edit-mode').at(-1)!
    await receive({ event: 'edit-mode-ready', seq: 1, requestId: off.requestId, enabled: false })
    await act(async () => { fireEvent.click(view.getByRole('button', { name: '编辑' })) })
    const on = posted.mock.calls.map(call => call[0]).filter(value => value.type === 'html-preview.edit-mode').at(-1)!
    await receive({ event: 'edit-mode-ready', seq: 2, requestId: on.requestId, enabled: true })
    await act(async () => window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
      data: { event: 'targets', protocol: 1, leaseId: 'lease', loadId: 'load', seq: 3, targets: [report] } })))
    expect(await view.findByLabelText('HTML 对象选框')).toBeTruthy()
    let seq = 3
    const pointer = (phase: string, x: number, y: number) => receive({ event: 'gesture', seq: ++seq,
      handle: report.handle, phase, pointerId: 1, x, y, shift: false, alt: false })
    await pointer('start', 20, 40)
    await pointer('update', 40, 50)
    await pointer('update', 60, 60)
    expect(session.read().undoDepth).toBe(0)
    await pointer('end', 60, 60)
    await waitFor(() => expect(session.read().undoDepth).toBe(1))
    expect(requests.filter(type => type === 'html-preview.edit')).toHaveLength(1)
    const saved = session.read().model
    if (saved.kind !== 'text') throw new Error('text')
    expect(new DOMParser().parseFromString(saved.source, 'text/html').querySelector('p')!.style.translate).toBe('20px 10px')
    expect(readHtmlAuthoringRecords(saved.source)).toEqual({})
    const previews = posted.mock.calls.map(call => call[0]).filter(item => item.type === 'html-preview.authoring-preview')
    expect(previews.at(-1).geometry).toMatchObject({ translateX: 20, translateY: 10 })
    view.rerender(createElement(HtmlPreviewPane, { ...props, committed: session.read() }))
    const messages = posted.mock.calls.map(call => call[0])
    expect(messages.find(item => item.type === 'html-preview.styles')).toMatchObject({ previewKey: 'title-key' })
    expect(messages.some(item => item.type === 'html-preview.authoring-preview' && item.geometry === null)).toBe(false)
  } finally { view.unmount(); posted.mockRestore(); Reflect.set(window, 'desktopAPI', previous); vi.unstubAllGlobals() }
})

it('keeps the other anchored object width when moving a repeated sibling then styling the moved object', async () => {
  const original = '<html><body><p data-cw-author-key="a">same</p><p data-cw-author-key="b">same</p></body></html>'
  const record = (key: string, index: number, width: number) => ({ kind: 'text' as const, binding: { kind: 'dom' as const,
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index, attributes: { 'data-cw-author-key': key } }], textIndex: 0, baseline: 'same' }, overrides: { geometry: { width } } })
  const source = patchHtmlAuthoringRecords(original, { a: record('a', 0, 90), b: record('b', 1, 180) }), driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const current = () => { const model = session.read().model; if (model.kind !== 'text') throw new Error('text'); return model.source }
  const apply = async (command: Parameters<typeof service.editSource>[0]['command']) => {
    const snapshot = session.read()
    await service.editSource({ type: 'html-preview.edit-source', operationId: `source-${snapshot.revision}`, documentId: 'doc', epoch: 'epoch',
      baseRevision: snapshot.revision, bindingVersion: 1, leaseId: 'lease', loadId: 'load', command }, {
      lease: { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: snapshot.revision, bindingVersion: 1, loadId: 'load', url: 'about:blank' },
      tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot })
  }
  let nodes = flattenHtmlSourceNodes(inspectHtmlSource(current()).roots)
  await apply({ type: 'move', target: nodes.filter(node => node.name === 'p')[1]!.address!,
    parent: nodes.find(node => node.name === 'body')!.address!, index: 0 })
  nodes = flattenHtmlSourceNodes(inspectHtmlSource(current()).roots)
  await apply({ type: 'style', target: nodes.find(node => node.name === 'p')!.address!, patch: { width: '140px' } })
  const copy = new DOMParser().parseFromString(current(), 'text/html')
  expect([...copy.querySelectorAll('p')].map(p => p.style.width)).toEqual(['140px', '90px'])
  expect(readHtmlAuthoringRecords(current())).toEqual({})
})

it('opens the exact HTML author field after preparing pending input and refuses a rebound key', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const value = observation(), key = value.authorKey, driver = new TextDriver()
  const record = { ...value.record, overrides: { text: '人工起始文字', geometry: { translateX: 25 }, style: { color: 'red' } } }
  const original = '<html><body><p data-item-id="a">same</p><p data-item-id="b">same</p><script>/* dynamic program stays */</script></body></html>'
  const source = legacyHtml(original, { [key]: record })
  const session = await DocumentSession.create({ documentId: 'html-ai', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const context: HtmlPreviewEditContext = { lease: { leaseId: 'lease', documentId: 'html-ai', epoch: 'epoch', revision: 0,
    bindingVersion: 1, loadId: 'load', url: 'about:blank' }, tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() }
  const report: HtmlSelectedTarget['report'] = { handle: 'dynamic', kind: 'text', domPath: [], rawText: record.overrides.text,
    sectionOrder: null, attributeName: null, rect: { x: 0, y: 0, width: 20, height: 10 }, scriptCreated: true, bindingStatus: 'bound',
    authoring: { authorKey: key, record } }
  const resolution = await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0, targets: [report] }, context)
  const target: HtmlSelectedTarget = { report, resolved: resolution.targets[0]! }
  const prepareTarget = async (): Promise<HtmlSelectedTarget> => {
    if (session.read().revision === 0) await service.edit({ type: 'html-preview.edit', operationId: 'pending-human-text', documentId: 'html-ai', epoch: 'epoch', baseRevision: 0,
      bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'dynamic', change: { kind: 'text', value: '人工最终文字' } }, context)
    const latest = { ...report, rawText: '人工最终文字', scriptCreated: false,
      domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 1 }],
      authoring: { authorKey: key, record: { ...value.record, binding: { ...value.record.binding, baseline: '人工最终文字' } } } }
    const resolved = await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
      revision: session.read().revision, targets: [latest] }, { ...context, snapshot: session.read() })
    return { report: latest, resolved: resolved.targets[0]! }
  }
  const prepare = vi.fn(async () => session.read())
  let unregister = workbenchSelection.register('html-ai', prepare)
  const opened = vi.spyOn(elementCards, 'openText')
  const view = render(createElement(HtmlTargetAiButton, { target, committed: session.read(), prepareTarget }))
  try {
    fireEvent.click(view.getByRole('button', { name: 'AI 修改' }))
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(prepare).toHaveBeenCalledOnce()
    expect(opened.mock.calls[0][0]).toMatchObject({ documentId: 'html-ai', content: '人工最终文字', target: {
      kind: 'html-author-field', authorKey: key, field: 'text', record: { binding: { ...record.binding, baseline: '人工最终文字' }, scope: record.scope, overrides: {} } } })
    const address = opened.mock.calls[0][0].target
    if (address.kind !== 'html-author-field') throw new Error('exact author field')
    expect(address.record.overrides).toEqual({})
    expect(session.read().undoDepth).toBe(1)
    const model = session.read().model
    if (model.kind !== 'text') throw new Error('text')
    expect(address.source).toEqual({ from: model.source.indexOf('人工最终文字'), to: model.source.indexOf('人工最终文字') + '人工最终文字'.length })
    expect(readHtmlAuthoringRecords(model.source)).toEqual({})
    const selected = new DOMParser().parseFromString(model.source, 'text/html').querySelector<HTMLElement>('[data-item-id=b]')!
    expect(selected.textContent).toBe('人工最终文字')
    expect(selected.style.color).toBe('red')
    expect(selected.style.translate).toBe('25px 0px')
    expect(model.source).toContain('<script>/* dynamic program stays */</script>')
    unregister()
    unregister = workbenchSelection.register('html-ai', async () => ({ ...session.read(), model: { ...model,
      source: legacyHtml(model.source, { [key]: { ...record, scope: { 'dom:0:data-item-id': 'other' } } }) } }))
    fireEvent.click(view.getByRole('button', { name: 'AI 修改' }))
    await view.findByText('对象已变化，请重新选择；输入已保留。')
    expect(opened).toHaveBeenCalledOnce()
    view.unmount(); unregister()
    const literal = 'literal <img src=x> & value'
    const staticSource = '<html><body><p data-item-id="a">same</p><p data-item-id="b">literal &lt;img src=x&gt; &amp; value</p></body></html>'
    const staticSession = await DocumentSession.create({ documentId: 'html-ai-static', epoch: 'epoch', model: driver.load(new TextEncoder().encode(staticSource)),
      binding: { kind: 'file', path: 'static.html', version: null, bindingVersion: 1 } }, driver,
      { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
    const from = staticSource.indexOf('literal'), to = staticSource.indexOf('</p>', from)
    unregister = workbenchSelection.register('html-ai-static', async () => staticSession.read())
    const staticView = render(createElement(HtmlLightEditOverlay, { target: { report: { ...report, rawText: literal, bindingStatus: 'source-required',
      authoring: { ...value, record: { ...value.record, binding: { ...value.record.binding, baseline: literal } } } },
      resolved: { handle: 'dynamic', status: 'editable', locator: { documentId: 'html-ai-static', epoch: 'epoch', revision: 0,
        bindingVersion: 1, targetKind: 'text', elementSpan: { start: staticSource.indexOf('<p data-item-id="b">'), end: to + 4 }, valueSpan: { start: from, end: to },
        expectedRaw: staticSource.slice(from, to), attributeName: null } } }, committed: staticSession.read(), position: { left: 0, top: 0 }, value: literal,
      onValue() {}, async onText() { return { status: 'unchanged' as const, revision: 0 } }, async onImage() { return { status: 'unchanged' as const, revision: 0 } }, onClose() {} }))
    try {
      fireEvent.click(staticView.getByRole('button', { name: 'AI 修改' }))
      await waitFor(() => expect(opened).toHaveBeenCalledTimes(2))
      expect(opened.mock.calls[1][0]).toMatchObject({ documentId: 'html-ai-static', content: literal,
        target: { kind: 'html-author-field', authorKey: key, field: 'text', source: { from, to } } })
      expect(staticSession.read().undoDepth).toBe(0)
      expect(staticSession.read().model).toEqual(driver.load(new TextEncoder().encode(staticSource)))
    } finally { staticView.unmount() }
    unregister()
    const imageSource = "<html><body><img src='old?a&amp;b'></body></html>", imageFrom = imageSource.indexOf('old?'), imageTo = imageSource.indexOf("'", imageFrom)
    const imageSnapshot = { ...staticSession.read(), model: driver.load(new TextEncoder().encode(imageSource)) }
    unregister = workbenchSelection.register('html-ai-static', async () => imageSnapshot)
    const imageView = render(createElement(HtmlLightEditOverlay, { target: { report: { ...report, kind: 'image', rawText: 'old?a&b', attributeName: 'src',
      authoring: { authorKey: 'image', record: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 0 }], baseline: 'old?a&b' }, overrides: {} } } },
      resolved: { handle: 'dynamic', status: 'editable', locator: { documentId: 'html-ai-static', epoch: 'epoch', revision: 0, bindingVersion: 1,
        targetKind: 'image', elementSpan: { start: imageSource.indexOf('<img'), end: imageSource.indexOf('>', imageSource.indexOf('<img')) + 1 }, valueSpan: { start: imageFrom, end: imageTo },
        expectedRaw: imageSource.slice(imageFrom, imageTo), attributeName: 'src' } } }, committed: imageSnapshot, position: { left: 0, top: 0 }, value: 'old?a&b',
      onValue() {}, async onText() { return { status: 'unchanged' as const, revision: 0 } }, async onImage() { return { status: 'unchanged' as const, revision: 0 } }, onClose() {} }))
    try {
      fireEvent.click(imageView.getByRole('button', { name: 'AI 修改' }))
      await waitFor(() => expect(opened).toHaveBeenCalledTimes(3))
      expect(opened.mock.calls[2][0]).toMatchObject({ content: 'old?a&b', target: { kind: 'html-author-field', authorKey: 'image', field: 'src',
        source: { from: imageFrom, to: imageTo, quote: "'" } } })
    } finally { imageView.unmount() }
  } finally {
    view.unmount(); unregister()
    for (const card of elementCards.texts()) if (card.documentId.startsWith('html-ai')) await elementCards.closeText(card.key)
    opened.mockRestore(); vi.unstubAllGlobals()
  }
})
