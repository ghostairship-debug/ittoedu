// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { htmlPreviewRequestSchema, type HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { sourceTextChange } from '../../src/renderer/documentFiles/html/htmlEditingTarget'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { htmlPaintFixture } from '../helpers/htmlPaintFixture'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { HtmlLightEditOverlay } from '../../src/renderer/documentFiles/html/HtmlLightEditOverlay'
import { HtmlSelectionToolbar } from '../../src/renderer/documentFiles/html/HtmlSelectionToolbar'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { ElementTextCardLayer } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { HTML_AUTHORING_CONSUMER_ID, extractHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const imageUrl = (bytes: Uint8Array, mimeType = 'image/png') => `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`
const roots: string[] = []
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(async () => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

async function setup(source: string, entryName = 'lesson.html') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-m23-html-edit-')); roots.push(root)
  const filename = path.join(root, entryName)
  await fs.writeFile(filename, source)
  const host = new DocumentHostService(path.join(root, 'journal'))
  const snapshot = await host.open(filename)
  if (snapshot.binding.kind !== 'file') throw new Error('file binding')
  const lease = { leaseId: 'lease', loadId: 'load', documentId: snapshot.documentId, epoch: snapshot.epoch,
    revision: snapshot.revision, bindingVersion: snapshot.binding.bindingVersion, url: 'preview://test' }
  const context: HtmlPreviewEditContext = { lease, tabId: 'tab', snapshot, bindingPath: filename,
    rootRealPath: await fs.realpath(root), entryRealPath: await fs.realpath(filename) }
  const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
    execute: operation => host.internalAPI.dispatch(operation), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
  return { root, filename, host, snapshot, lease, context, service }
}

it('saves an independent HTML text format through Main, undo/redo and a cold native reopen without changing its neighbor', async () => {
  const source = '<html><head><style>p{font-size:12px}</style></head><body><p id="title">Title</p><p id="neighbor">Keep</p><button onclick="window.clicked=true">Run</button></body></html>'
  const f = await setup(source)
  const frame = document.createElement('iframe'); document.body.append(frame)
  const doc = frame.contentDocument!
  doc.open(); doc.write(source); doc.close()
  const adapter = createDomAuthoring(doc.documentElement, { records: () => ({}) })
  const authoring = adapter.describe(doc.getElementById('title')!.firstChild!)!
  adapter.dispose()
  const report = { handle: 'title', kind: 'text' as const, domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
    sectionOrder: null, rawText: 'Title', attributeName: null, rect: { x: 0, y: 0, width: 120, height: 20 }, scriptCreated: false,
    authoring, bindingStatus: 'bound' as const,
    geometry: { frame: { width: 120, height: 20, transform: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number] },
      parentToInstance: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], author: {}, boxInsets: { width: 0, height: 0 } } }
  try {
    expect((await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: f.snapshot.revision,
      targets: [report] }, f.context)).targets[0].status).toBe('editable')
    const patch = { 'font-size': '24px', color: '#123456' }
    expect(await f.service.edit({ type: 'html-preview.edit', operationId: 'format-title', documentId: f.snapshot.documentId, epoch: f.snapshot.epoch,
      baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion, leaseId: 'lease', loadId: 'load', target: 'title',
      change: { kind: 'style', patch } }, f.context)).toMatchObject({ status: 'applied' })
    const after = await f.host.internalAPI.read(f.snapshot.documentId)
    expect(after.undoDepth).toBe(f.snapshot.undoDepth + 1)
    expect(after.model.kind).toBe('text')
    if (after.model.kind !== 'text') throw new Error('text')
    expect(extractHtmlAuthoringRecords(after.model.source).source).toBe(after.model.source)
    expect(after.model.source).toContain('<p id="neighbor">Keep</p>')
    const undo = await f.host.internalAPI.dispatch({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
      operationId: 'undo-format', actor: 'human', mutation: { type: 'undo' } })
    expect(undo.status).toBe('applied')
    const undone = await f.host.internalAPI.read(after.documentId)
    expect(undone.model).toMatchObject({ source })
    expect((await f.host.internalAPI.dispatch({ documentId: undone.documentId, epoch: undone.epoch, baseRevision: undone.revision,
      operationId: 'redo-format', actor: 'human', mutation: { type: 'redo' } })).status).toBe('applied')
    await f.host.internalAPI.save(after.documentId)
    const cold = await new DocumentHostService(path.join(f.root, 'reopen-format')).open(f.filename)
    if (cold.model.kind !== 'text') throw new Error('text')
    expect(cold.model.source).toBe(after.model.source)
    expect(readHtmlAuthoringRecords(cold.model.source)).toEqual({})
    doc.open(); doc.write(cold.model.source); doc.close()
    expect(doc.getElementById(HTML_AUTHORING_CONSUMER_ID)).toBeNull()
    expect(doc.defaultView!.getComputedStyle(doc.getElementById('title')!).fontSize).toBe('24px')
    expect(doc.defaultView!.getComputedStyle(doc.getElementById('title')!).color).toBe('rgb(18, 52, 86)')
    expect(doc.defaultView!.getComputedStyle(doc.getElementById('neighbor')!).fontSize).toBe('12px')
    expect(doc.getElementById('neighbor')!.textContent).toBe('Keep')
    doc.querySelector('button')!.click()
    expect(Reflect.get(doc.defaultView!, 'clicked')).toBe(true)
    expect(Reflect.get(doc.defaultView!, '__cwHtmlAuthoringConsumer')).toBeUndefined()
  } finally { frame.remove() }
})

it('moves an inline drawing as a single authored frame without turning it into a replaceable img', async () => {
  const source = '<html><body><svg id="map" viewBox="0 0 80 50"><circle cx="26" cy="18" r="12"/></svg><p>Trail</p></body></html>'
  const f = await setup(source)
  const frame = document.createElement('iframe'); document.body.append(frame)
  try {
    const doc = frame.contentDocument!
    doc.open(); doc.write(source); doc.close()
    const adapter = createDomAuthoring(doc.documentElement, { records: () => ({}), inlineGraphics: 'frame' })
    const { authorKey, record } = adapter.describe(doc.querySelector('svg')!)!
    expect(adapter.targets().filter(node => node.nodeType === 1)).toEqual([doc.querySelector('svg')])
    adapter.dispose()
    const report = { handle: 'drawing', kind: 'image' as const, domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 },
      { name: 'svg', index: 0 }], rawText: '', sectionOrder: null, attributeName: null,
      rect: { x: 0, y: 0, width: 80, height: 50 }, scriptCreated: false, authoring: { authorKey, record }, bindingStatus: 'bound' as const }
    const { targets } = await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
      revision: f.snapshot.revision, targets: [report] }, f.context)
    expect(targets[0]).toMatchObject({ status: 'editable', locator: { elementSpan: { start: source.indexOf('<svg') }, valueSpan: null } })
    const request = { type: 'html-preview.edit' as const, documentId: f.snapshot.documentId, epoch: f.snapshot.epoch,
      baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion, leaseId: 'lease', loadId: 'load', target: 'drawing' }
    expect((await f.service.edit({ ...request, operationId: 'replace', change: { kind: 'image', bytes: new Uint8Array([1]),
      name: 'wrong.png', mimeType: 'image/png' } }, f.context)).status).toBe('rejected')
    const geometry = { translateX: 12, translateY: 35 }
    expect((await f.service.edit({ ...request, operationId: 'move', change: { kind: 'geometry', geometry } }, f.context)).status).toBe('applied')
    await f.host.internalAPI.save(f.snapshot.documentId)
    const cold = await new DocumentHostService(path.join(f.root, 'reopen-map')).open(f.filename)
    if (cold.model.kind !== 'text') throw new Error('text')
    expect(cold.model.source).toContain('<circle cx="26" cy="18" r="12"/></svg><p>Trail</p>')
    expect(readHtmlAuthoringRecords(cold.model.source)).toEqual({})
    doc.open(); doc.write(cold.model.source); doc.close()
    expect(doc.querySelector('svg')!.style.translate).toBe('12px 35px')
  } finally { frame.remove() }
})

it('saves a text edit beyond 64 KiB after more than 4096 target reports without losing the original selection', async () => {
  const f = await setup('<html><body><p>old</p><button>keep</button></body></html>')
  const report = { handle: 'selected', kind: 'text' as const, domPath: [{ name: 'html', index: 0 },
    { name: 'body', index: 1 }, { name: 'p', index: 0 }], sectionOrder: null, rawText: 'old', attributeName: null,
    rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  const resolve = (targets: typeof report[]) => f.service.resolveTarget({ type: 'html-preview.resolve-target',
    leaseId: 'lease', loadId: 'load', revision: f.snapshot.revision, targets }, f.context)
  expect((await resolve([report])).targets[0].status).toBe('editable')
  for (let batch = 0; batch < 64; batch++) await resolve(Array.from({ length: 64 }, (_, index) => ({ ...report, handle: `another-${batch}-${index}` })))
  const value = '正文'.repeat(33_000)
  const request = htmlPreviewRequestSchema.parse({ type: 'html-preview.edit', operationId: 'long-text',
    documentId: f.snapshot.documentId, epoch: f.snapshot.epoch, baseRevision: f.snapshot.revision,
    bindingVersion: f.lease.bindingVersion, leaseId: 'lease', loadId: 'load', target: 'selected', change: { kind: 'text', value } })
  if (request.type !== 'html-preview.edit') throw new Error('Expected text edit')
  expect(await f.service.edit(request, f.context)).toMatchObject({ status: 'applied' })
  await f.host.internalAPI.save(f.snapshot.documentId)
  expect(await fs.readFile(f.filename, 'utf8')).toBe(`<html><body><p>${value}</p><button>keep</button></body></html>`)
  const reopened = await new DocumentHostService(path.join(f.root, 'reopen-journal')).open(f.filename)
  expect(reopened.model).toMatchObject({ source: `<html><body><p>${value}</p><button>keep</button></body></html>` })
})

it('commits only the located text in one human History entry and supports undo', async () => {
  const f = await setup('<html>\r\n<body><p>same</p><p>same</p><button>+1</button></body></html>\r\n')
  const report = { handle: 'target', kind: 'text' as const, domPath: [{ name: 'html', index: 0 },
    { name: 'body', index: 1 }, { name: 'p', index: 1 }], sectionOrder: null, rawText: 'same', attributeName: null,
    rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  const resolved = await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: f.snapshot.revision, targets: [report] }, f.context)
  expect(resolved.targets[0]?.status).toBe('editable')
  const request: Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }> = {
    type: 'html-preview.edit', operationId: 'op-text', documentId: f.snapshot.documentId, epoch: f.snapshot.epoch,
    baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion, leaseId: 'lease', loadId: 'load',
    target: 'target', change: { kind: 'text', value: '新 <文>' },
  }
  const result = await f.service.edit(request, f.context)
  expect(result).toMatchObject({ status: 'applied', patch: { handle: 'target', kind: 'text', value: '新 <文>' } })
  const after = await f.host.internalAPI.read(f.snapshot.documentId)
  expect(after.model).toMatchObject({ source: '<html>\r\n<body><p>same</p><p>新 &lt;文&gt;</p><button>+1</button></body></html>\r\n' })
  expect(after.undoDepth).toBe(f.snapshot.undoDepth + 1)
  const undo = await f.host.internalAPI.dispatch({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
    operationId: 'undo-text', actor: 'human', mutation: { type: 'undo' } })
  expect(undo.status).toBe('applied')
  expect((await f.host.internalAPI.read(after.documentId)).model).toMatchObject({ source: (f.snapshot.model as { source: string }).source })
})

it('carries selected bytes in one source commit without writing through an unrelated asset-directory symlink', async () => {
  const f = await setup('<html><body><picture><source srcset="old.webp"><img src="old.png" srcset="other.png" alt="图"></picture></body></html>')
  const report = { handle: 'image', kind: 'image' as const, domPath: [{ name: 'html', index: 0 },
    { name: 'body', index: 1 }, { name: 'picture', index: 0 }, { name: 'img', index: 1 }], sectionOrder: null,
    rawText: 'old.png', attributeName: 'src', rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: f.snapshot.revision, targets: [report] }, f.context)
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])
  const request: Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }> = {
    type: 'html-preview.edit', operationId: 'op-image', documentId: f.snapshot.documentId, epoch: f.snapshot.epoch,
    baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion, leaseId: 'lease', loadId: 'load',
    target: 'image', change: { kind: 'image', name: 'selected.png', mimeType: 'image/png', bytes },
  }
  const url = imageUrl(bytes)
  expect(await f.service.edit(request, f.context)).toMatchObject({ status: 'applied', patch: { value: url, rewroteResponsive: true } })
  const after = await f.host.internalAPI.read(f.snapshot.documentId)
  expect(after.model).toMatchObject({ source: `<html><body><picture><source srcset="${url}"><img src="${url}" srcset="${url}" alt="图"></picture></body></html>` })
  await f.host.internalAPI.save(f.snapshot.documentId)
  expect((await new DocumentHostService(path.join(f.root, 'reopen-images')).open(f.filename)).model).toEqual(after.model)
  await expect(fs.stat(path.join(f.root, 'lesson.assets'))).rejects.toMatchObject({ code: 'ENOENT' })

  const other = await setup('<html><body><img src="old.png"></body></html>')
  await fs.symlink(f.root, path.join(other.root, 'lesson.assets'), 'dir')
  const otherReport = { ...report, domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'img', index: 0 }] }
  await other.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: other.snapshot.revision, targets: [otherReport] }, other.context)
  const outsideEntries = await fs.readdir(f.root)
  const inline = await other.service.edit({ ...request, documentId: other.snapshot.documentId, epoch: other.snapshot.epoch,
    baseRevision: other.snapshot.revision, bindingVersion: other.lease.bindingVersion }, other.context)
  expect(inline).toMatchObject({ status: 'applied', patch: { value: url } })
  expect((await other.host.internalAPI.read(other.snapshot.documentId)).model).toMatchObject({ source: `<html><body><img src="${url}"></body></html>` })
  expect(await fs.readdir(f.root)).toEqual(outsideEntries)
  expect(await fs.readlink(path.join(other.root, 'lesson.assets'))).toBe(f.root)

  const conflict = await setup('<html><body><img src="old.png"></body></html>')
  const rejected = new HtmlSourceEditService({ readDocument: id => conflict.host.internalAPI.read(id),
    execute: async operation => ({ status: 'conflict', documentId: operation.documentId, operationId: operation.operationId,
      code: 'fixture-conflict', message: 'fixture conflict', applied: false }),
    withFileAccess: work => conflict.host.fileCoordinator.withFileAccess(work) })
  await rejected.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: conflict.snapshot.revision, targets: [otherReport] }, conflict.context)
  expect(await rejected.edit({ ...request, operationId: 'op-conflict', documentId: conflict.snapshot.documentId,
    epoch: conflict.snapshot.epoch, baseRevision: conflict.snapshot.revision,
    bindingVersion: conflict.lease.bindingVersion }, conflict.context)).toMatchObject({ status: 'rejected', reason: 'conflict' })
  await expect(fs.stat(path.join(conflict.root, 'lesson.assets', 'image-op-conflict.png'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps selected bytes in the source of an HTML file with reserved filename characters', async () => {
  const f = await setup('<html><body><img src="old.png"></body></html>', 'lesson#1.html')
  const report = { handle: 'image', kind: 'image' as const,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'img', index: 0 }],
    sectionOrder: null, rawText: 'old.png', attributeName: 'src', rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: f.snapshot.revision, targets: [report] }, f.context)
  const bytes = Uint8Array.from([137,80,78,71,13,10,26,10,0])
  const result = await f.service.edit({ type: 'html-preview.edit', operationId: 'image-1', documentId: f.snapshot.documentId,
    epoch: f.snapshot.epoch, baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion,
    leaseId: 'lease', loadId: 'load', target: 'image',
    change: { kind: 'image', name: 'photo.png', mimeType: 'image/png', bytes } }, f.context)
  expect(result).toMatchObject({ status: 'applied', patch: { value: imageUrl(bytes) } })
  await f.host.internalAPI.save(f.snapshot.documentId)
  const reopened = await new DocumentHostService(path.join(f.root, 'reserved-reopen')).open(f.filename)
  expect(reopened.model).toMatchObject({ source: `<html><body><img src="${imageUrl(bytes)}"></body></html>` })
  expect(path.basename(reopened.binding.kind === 'file' ? reopened.binding.path : '')).toBe('lesson#1.html')
  await expect(fs.stat(path.join(f.root, 'lesson#1.assets'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('replaces an img with no src by inserting one attribute and can undo to the original placeholder', async () => {
  const f = await setup('<html><body><img alt="待补图片" width="90"></body></html>')
  const report = { handle: 'empty-image', kind: 'image' as const,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'img', index: 0 }],
    sectionOrder: null, rawText: '', attributeName: 'src', rect: { x: 0, y: 0, width: 90, height: 80 }, scriptCreated: false }
  // Browser inserts an empty head; the locator maps this rendered path back to the source.
  const resolved = await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: f.snapshot.revision, targets: [report] }, f.context)
  expect(resolved.targets[0]).toMatchObject({ status: 'editable', locator: { valueSpan: null, expectedRaw: '' } })
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
  const url = imageUrl(bytes, 'image/svg+xml')
  const result = await f.service.edit({ type: 'html-preview.edit', operationId: 'no-src-image', documentId: f.snapshot.documentId,
    epoch: f.snapshot.epoch, baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion,
    leaseId: 'lease', loadId: 'load', target: 'empty-image',
    change: { kind: 'image', name: 'photo.svg', mimeType: 'image/svg+xml',
      bytes } }, f.context)
  expect(result).toMatchObject({ status: 'applied', patch: { kind: 'image', value: url } })
  const after = await f.host.internalAPI.read(f.snapshot.documentId)
  expect(after.model).toMatchObject({ source: `<html><body><img alt="待补图片" width="90" src="${url}"></body></html>` })
  await f.host.internalAPI.save(f.snapshot.documentId)
  expect((await new DocumentHostService(path.join(f.root, 'placeholder-reopen')).open(f.filename)).model).toEqual(after.model)
  expect((await f.host.internalAPI.dispatch({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
    operationId: 'no-src-undo', actor: 'human', mutation: { type: 'undo' } })).status).toBe('applied')
  expect((await f.host.internalAPI.read(after.documentId)).model).toMatchObject({ source: '<html><body><img alt="待补图片" width="90"></body></html>' })
  await expect(fs.stat(path.join(f.root, 'lesson.assets'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('patches an unselected source leaf in place and never follows an identical shifted sibling', async () => {
  const source = '<article><p>A &amp; B</p><p>A &amp; B</p></article><input><script>let n=0</script>'
  const previous = new HtmlSourceAnalysis(source)
  const next = new HtmlSourceAnalysis(source.replace('A &amp; B', 'A &lt; B'))
  const edit = sourceTextChange(previous, next)
  expect(edit).toMatchObject({ expected: 'A & B', value: 'A < B' })
  expect(sourceTextChange(previous, new HtmlSourceAnalysis(source.replace('A', '<b>A</b>')))).toBeUndefined()
  expect(sourceTextChange(previous, new HtmlSourceAnalysis(source.replace('n=0', 'n=1')))).toBeUndefined()
  document.body.innerHTML = source
  const [first, second] = document.querySelectorAll('p')
  // Assertions run in the same realm as the simulated page. Observe the DOM
  // with its original getter, without creating a dependency for that page.
  const read = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!.get!
  const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  document.querySelector('input')!.value = 'draft'
  const apply = () => command({ type: 'html-preview.patch', loadId: 'load', ...edit })
  apply()
  expect(read.call(first)).toBe('A < B')
  expect(read.call(second)).toBe('A & B')
  command({ type: 'html-preview.patch', loadId: 'load', ...sourceTextChange(next, previous) })
  expect(read.call(first)).toBe('A & B')
  expect(document.querySelector('input')!.value).toBe('draft')
  first!.remove()
  await Promise.resolve()
  apply()
  expect(read.call(second)).toBe('A & B')
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ event: 'html-preview.patch-result', ok: false }), '*')
})

it('keeps a projected text edit in place after the authoring observer refreshed, but respects page reads', async () => {
  document.body.innerHTML = '<p>原来</p>'
  const text = document.querySelector('p')!.firstChild as Text
  const read = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')!.get!
  const adapter = createDomAuthoring(document.documentElement, { records: () => ({}) })
  const { authorKey, record } = adapter.describe(text)!
  adapter.dispose()
  const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  const records = { [authorKey]: { ...record, overrides: { text: '临时' } } }
  command({ type: 'html-preview.authoring-records', loadId: 'load', records })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(read.call(text)).toBe('临时')
  const patch = { type: 'html-preview.patch', loadId: 'load', kind: 'text', expected: '原来', value: '临时',
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }], attributes: {}, authoringRecords: records }
  command(patch)
  const mismatch = expect.objectContaining({ event: 'html-preview.patch-result', ok: false })
  expect(post).not.toHaveBeenCalledWith(mismatch, '*')
  // The same value, now actually consumed by the page.
  expect(text.nodeValue).toBe('临时')
  command(patch)
  expect(post).toHaveBeenCalledWith(mismatch, '*')
})

it.each(['load', 'first frame', 'click'])('reloads when a page cached the old text for a calculation at %s', async phase => {
  const source = '<p>15</p><button>Pair</button>'
  document.body.innerHTML = source
  const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  let total = 0
  const cache = () => { total = 2 * Number(document.querySelector('p')!.textContent) }
  if (phase === 'load') {
    window.addEventListener('load', cache, { once: true })
    window.dispatchEvent(new Event('load'))
  } else if (phase === 'first frame') await new Promise<void>(resolve => window.requestAnimationFrame(() => { cache(); resolve() }))
  else {
    const button = document.querySelector('button')!
    button.onclick = cache
    button.click()
  }
  const edit = sourceTextChange(new HtmlSourceAnalysis(source), new HtmlSourceAnalysis(source.replace('15', '20')))
  command({ type: 'html-preview.patch', loadId: 'load', ...edit })
  expect(total).toBe(30)
  expect(document.querySelector('p')!.textContent).toBe('15')
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ event: 'html-preview.patch-result', ok: false }), '*')
})

it('rewrites responsive candidates on hot patch, restores them on undo, and rejects script changes', () => {
  document.body.innerHTML = '<picture><source srcset="hero.webp 400w, hero2.webp 800w" sizes="90vw" type="image/webp"><source srcset="hero.png 1x" type="IMAGE/PNG"><img src="old.png" srcset="old2.png 1x, old3.png 2x" sizes="80vw"></picture>'
  const image = document.querySelector('img')!
  image.getBoundingClientRect = () => ({ x: 5, y: 5, left: 5, top: 5, width: 100, height: 80, right: 105, bottom: 85, toJSON: () => ({}) })
  const posted: unknown[] = []
  vi.spyOn(window.parent, 'postMessage').mockImplementation(message => { posted.push(message) })
  onTestFinished(htmlPaintFixture(document.querySelector('p, img')!))
  const dispose = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  fireEvent.click(image, { clientX: 10, clientY: 10 })
  expect(posted.some(value => (value as { event?: string }).event === 'targets')).toBe(false)
  command({ type: 'html-preview.edit-mode', loadId: 'load', requestId: 'test-edit-mode', enabled: true })
  fireEvent.click(image, { clientX: 10, clientY: 10 })
  const target = posted.find(value => (value as { event?: string }).event === 'targets') as { targets: Array<{ handle: string }> }
  expect(target?.targets).toHaveLength(1)
  command({ type: 'html-preview.patch', loadId: 'load', handle: target.targets[0]!.handle, kind: 'image', value: 'new.png', expected: 'old.png' })
  expect(image.getAttribute('src')).toBe('new.png')
  expect(image.getAttribute('srcset')).toBe('new.png 1x, new.png 2x')
  expect(image.getAttribute('sizes')).toBe('80vw')
  expect(document.querySelector('source')?.getAttribute('srcset')).toBe('new.png 400w, new.png 800w')
  expect(document.querySelector('source')?.getAttribute('sizes')).toBe('90vw')
  expect(document.querySelector('source')?.getAttribute('type')).toBeNull()
  expect(document.querySelectorAll('source')[1]?.getAttribute('srcset')).toBe('new.png 1x')
  expect(document.querySelectorAll('source')[1]?.getAttribute('type')).toBe('IMAGE/PNG')
  command({ type: 'html-preview.patch', loadId: 'load', handle: target.targets[0]!.handle, kind: 'image', value: 'old.png', expected: 'new.png' })
  expect(image.getAttribute('srcset')).toBe('old2.png 1x, old3.png 2x')
  expect(image.getAttribute('sizes')).toBe('80vw')
  expect(document.querySelector('source')?.getAttribute('srcset')).toBe('hero.webp 400w, hero2.webp 800w')
  expect(document.querySelector('source')?.getAttribute('sizes')).toBe('90vw')
  expect(document.querySelector('source')?.getAttribute('type')).toBe('image/webp')
  expect(document.querySelectorAll('source')[1]?.getAttribute('srcset')).toBe('hero.png 1x')
  expect(document.querySelectorAll('source')[1]?.getAttribute('type')).toBe('IMAGE/PNG')
  document.querySelector('source')!.setAttribute('type', 'image/avif')
  command({ type: 'html-preview.patch', loadId: 'load', handle: target.targets[0]!.handle, kind: 'image', value: 'new.png', expected: 'old.png' })
  expect(image.getAttribute('src')).toBe('old.png')
  expect(document.querySelector('source')?.getAttribute('type')).toBe('image/avif')
  document.querySelector('source')!.setAttribute('type', 'image/webp')
  image.setAttribute('srcset', 'script-other.png')
  command({ type: 'html-preview.patch', loadId: 'load', handle: target.targets[0]!.handle, kind: 'image', value: 'new.png', expected: 'old.png' })
  expect(image.getAttribute('src')).toBe('old.png')
  expect(image.getAttribute('srcset')).toBe('script-other.png')
  image.setAttribute('srcset', 'old2.png 1x, old3.png 2x')
  image.setAttribute('src', 'script.png')
  command({ type: 'html-preview.patch', loadId: 'load', handle: target.targets[0]!.handle, kind: 'image', value: 'new.png', expected: 'old.png' })
  expect(image.getAttribute('src')).toBe('script.png')
  expect(posted.find(value => (value as { event?: string }).event === 'html-preview.patch-result'))
    .toMatchObject({ ok: false, handle: target.targets[0]!.handle })
  dispose()
})

it('reports a nested section under its actual page section after a text double click', () => {
  document.body.innerHTML = '<section id="page"><section><p>内层文字</p></section></section>'
  const text = document.querySelector('p')!.firstChild as Text
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true,
    value: () => ({ offsetNode: text, offset: 0 }) })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 5, y: 5, left: 5, top: 5, width: 80, height: 20, right: 85, bottom: 25, toJSON: () => ({}) }) })
  const posted: unknown[] = []
  vi.spyOn(window.parent, 'postMessage').mockImplementation(message => { posted.push(message) })
  onTestFinished(htmlPaintFixture(document.querySelector('p, img')!))
  const dispose = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  fireEvent.doubleClick(document.querySelector('p')!, { clientX: 10, clientY: 10 })
  expect(posted.some(value => (value as { event?: string }).event === 'targets')).toBe(false)
  command({ type: 'html-preview.edit-mode', loadId: 'load', requestId: 'test-edit-mode', enabled: true })
  fireEvent.doubleClick(document.querySelector('p')!, { clientX: 10, clientY: 10 })
  expect(posted.find(value => (value as { event?: string }).event === 'targets'))
    .toMatchObject({ targets: [{ kind: 'text', sectionOrder: 0, rawText: '内层文字' }] })
  dispose()
})

it.each(['replace icon', 'prepend badge', 'replace caption', 'rewrite text'])(
  'tracks newly inserted content without losing adjacent parser text on %s', operation => {
  document.body.innerHTML = '<p><i></i>same</p>'
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true,
    value: () => ({ offsetNode: document.querySelector('p')!.lastChild, offset: 0 }) })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 5, y: 5, left: 5, top: 5, width: 80, height: 20, right: 85, bottom: 25, toJSON: () => ({}) }) })
  const posted: unknown[] = []
  vi.spyOn(window.parent, 'postMessage').mockImplementation(message => { posted.push(message) })
  onTestFinished(htmlPaintFixture(document.querySelector('p, img')!))
  const dispose = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  command({ type: 'html-preview.edit-mode', loadId: 'load', requestId: 'test-edit-mode', enabled: true })
  const paragraph = document.querySelector('p')!
  if (operation === 'replace icon') {
    paragraph.lastElementChild!.outerHTML = '<svg></svg>'
  } else if (operation === 'prepend badge') {
    paragraph.insertAdjacentHTML('afterbegin', '<b></b>')
  } else if (operation === 'replace caption') {
    paragraph.lastChild!.remove()
    paragraph.lastElementChild!.outerHTML = 'same'
  } else paragraph.textContent = 'same'
  fireEvent.doubleClick(paragraph, { clientX: 10, clientY: 10 })
  expect(posted.find(value => (value as { event?: string }).event === 'targets'))
    .toMatchObject({ targets: [{ rawText: 'same', scriptCreated: operation === 'replace caption' || operation === 'rewrite text' }] })
  dispose()
})

it('keeps an AI action for a drawing, a partial selection and a layout-only object, without a false content action', async () => {
  const committed = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source: '<canvas id="plot"></canvas>',
    resources: { assets: {}, components: {} } } } as DocumentSnapshot
  const request = vi.fn()
  onTestFinished(workbenchSelection.register(committed.documentId, async () => committed))
  onTestFinished(workbenchSelection.onRequest(request))
  const props = { committed, lease: { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, url: 'about:blank' },
    anchor: { left: 10, top: 10, width: 60, height: 40 }, bounds: { left: 0, top: 0, right: 500, bottom: 400 },
    editing: false, composing: false, displayOnly: false, style: {}, onEdit: vi.fn(), onStyle: vi.fn(), prepareTarget: vi.fn() }
  const report = { kind: 'image' as const, handle: 'plot', domPath: [{ name: 'canvas', index: 0 }], sectionOrder: null,
    attributeName: null, rawText: '', scriptCreated: false, rect: { x: 10, y: 10, width: 60, height: 40 }, bindingStatus: 'bound' as const,
    authoring: { authorKey: 'plot', record: { kind: 'image' as const, binding: { kind: 'dom' as const,
      path: [{ tag: 'canvas', index: 0, attributes: { id: 'plot' } }], baseline: '' }, overrides: {} } } }
  const resolved = { handle: 'plot', status: 'editable' as const, locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 1, targetKind: 'image' as const, elementSpan: { start: 0, end: 27 }, valueSpan: null, attributeName: null, expectedRaw: '' } }
  const view = render(createElement(HtmlSelectionToolbar, { ...props, target: { report, resolved } }))
  render(createElement(ElementTextCardLayer))
  onTestFinished(() => elementCards.forgetDocument(committed.documentId))
  expect(screen.queryByRole('button', { name: '编辑图片' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
  expect(await screen.findByRole('dialog', { name: 'AI 修改：图形' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'AI 修改要求' })).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: '关闭 AI 卡' }))
  view.rerender(createElement(HtmlSelectionToolbar, { ...props, partialSource: true, target: {
    report: { ...report, kind: 'text', rawText: '倒计时', authoring: undefined },
    resolved: { ...resolved, locator: { ...resolved.locator, targetKind: 'text', liveText: 'none' } },
  } }))
  expect(screen.queryByRole('button', { name: '编辑文字' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
  expect(await screen.findByRole('dialog', { name: /倒计时/ })).toBeTruthy()
  expect(request).not.toHaveBeenCalled()
  expect(props.prepareTarget).not.toHaveBeenCalled()
})

it('opens an isolated short task with a hidden location for a dynamic HTML hit, refusing stale revisions', async () => {
  const committed = { documentId: 'doc', epoch: 'epoch', revision: 1,
    model: { kind: 'text', source: '<html><body><img alt="图"><p>计数 1</p></body></html>', resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  const image = { report: { handle: 'image', kind: 'image' as const, domPath: [], sectionOrder: null, rawText: '', attributeName: 'src',
    rect: { x: 1, y: 1, width: 40, height: 30 }, scriptCreated: false },
  resolved: { handle: 'image', status: 'editable' as const, locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 1, targetKind: 'image' as const, elementSpan: { start: 12, end: 25 }, valueSpan: null,
    attributeName: 'src', expectedRaw: '' } } }
  const props = { committed, position: { left: 4, top: 4 }, value: '', onValue: vi.fn(), onText: vi.fn(), onImage: vi.fn(), onClose: vi.fn() }
  const request = vi.fn()
  let snapshot = committed
  onTestFinished(workbenchSelection.register(committed.documentId, async () => snapshot))
  onTestFinished(workbenchSelection.onRequest(request))
  workbenchSelection.setHtmlFocus('doc', { epoch: 'epoch', revision: 1, page: { index: 2, count: 4, title: '练习' } })
  onTestFinished(() => { workbenchSelection.setHtmlFocus('doc', null); elementCards.forgetDocument('doc') })
  render(createElement(ElementTextCardLayer))
  const open = vi.spyOn(elementCards, 'openHtmlLocation')
  const mounted = render(createElement(HtmlLightEditOverlay, { ...props, target: image }))
  expect(screen.getByRole('button', { name: '替换图片' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'AI 修改' })).toBeTruthy()
  mounted.rerender(createElement(HtmlLightEditOverlay, { ...props, target: { report: { ...image.report,
    handle: 'dynamic', kind: 'text', rawText: '计数 1', attributeName: null, scriptCreated: true,
    sectionOrder: 2, domPath: [{ name: 'p', index: 4 }] },
    resolved: { handle: 'dynamic', status: 'not-editable', reason: 'script-created' } } }))
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
  const panel = await screen.findByRole('dialog', { name: /第 3 页 · 文字 · 计数 1/ })
  expect(panel.textContent).not.toContain('p[4]')
  expect(screen.getByRole('textbox', { name: 'AI 修改要求' })).toHaveValue('')
  expect(screen.queryByRole('checkbox', { name: '仅修改此选区' })).toBeNull()
  expect(request).not.toHaveBeenCalled()
  const [,reference] = open.mock.calls[0]
  expect(reference).toMatchObject({ documentId: 'doc', epoch: 'epoch', revision: 1, htmlFocus: { page: { index: 2 } } })
  expect(JSON.parse(reference.htmlFocus.element!.location.split('\n')[1])).toMatchObject({ text: '计数 1', section: 3, path: 'p[4]', rect: [1, 1, 40, 30] })
  fireEvent.click(screen.getByRole('button', { name: '关闭 AI 卡' }))
  snapshot = { ...committed, revision: 2 }
  fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
  expect(await screen.findByText('网页已变化，请重新选择对象。')).toBeTruthy()
  expect(open).toHaveBeenCalledOnce()
  expect(request).not.toHaveBeenCalled()
  mounted.unmount()
})

it('keeps the same frame and script state when canonical change arrives before the edit ACK', async () => {
  const original = '<html><body><p>old</p></body></html>'
  const updated = '<html><body><p>new</p></body></html>'
  const snapshot = (revision: number, source: string): DocumentSnapshot => ({ documentId: 'doc', epoch: 'epoch', revision,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 },
    dirty: true, saving: false, recoverable: true, undoDepth: revision - 1, redoDepth: 0 })
  const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 1, url: 'courseware-preview://app/token/file/lesson.html' }
  let settle!: (value: object) => void
  const pending = new Promise<object>(resolve => { settle = resolve })
  const workspaceFiles = vi.fn(async (request: { type: string }) => request.type === 'html-preview.resolve-target'
    ? { revision: 1, targets: [{ handle: 'text', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 1, targetKind: 'text', elementSpan: { start: 12, end: 22 }, valueSpan: { start: 15, end: 18 },
      attributeName: null, expectedRaw: 'old' } }] }
    : request.type === 'html-preview.edit' ? pending : { released: true })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const props = { lease, committed: snapshot(1, original), tabId: 'tab', textDrafts: new HtmlTextDrafts(), onUndo: vi.fn(), onRedo: vi.fn(), active: true }
  const mounted = render(createElement(HtmlPreviewPane, props))
  const frame = screen.getByTitle('HTML 预览') as HTMLIFrameElement
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms')
  const frameWindow = frame.contentWindow!
  Reflect.set(frameWindow, 'testCounter', 7)
  Object.defineProperties(frame, { offsetWidth: { value: 400 }, offsetHeight: { value: 300 } })
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300)
  const post = vi.spyOn(frameWindow, 'postMessage').mockImplementation(() => {})
  const send = (data: object) => act(() => { window.dispatchEvent(new MessageEvent('message', { source: frameWindow,
    data: { protocol: 1, leaseId: 'lease', loadId: 'load', ...data } })) })
  const mode = () => post.mock.calls.map(([message]) => message).filter(message => message.type === 'html-preview.edit-mode').at(-1)
  send({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
  send({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: false, seq: 1 })
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  send({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: true, seq: 2 })
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frameWindow, data: { event: 'key', protocol: 1,
    leaseId: 'lease', loadId: 'load', seq: 3, intent: 'undo' } })) })
  expect(props.onUndo).not.toHaveBeenCalled()
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frameWindow, data: { event: 'targets', protocol: 1,
    leaseId: 'lease', loadId: 'load', seq: 4, intent: 'edit', targets: [{ handle: 'text', kind: 'text',
      domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }], sectionOrder: null,
      rawText: 'old', attributeName: null, rect: { x: 5, y: 5, width: 40, height: 20 }, scriptCreated: false }] } })) })
  const input = await screen.findByRole('textbox', { name: '编辑此处文字' })
  input.textContent = 'new'
  fireEvent.input(input)
  expect(input.textContent).toBe('new')
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(workspaceFiles).toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.edit' })))
  mounted.rerender(createElement(HtmlPreviewPane, { ...props, committed: snapshot(2, updated) }))
  expect(screen.getByTitle('HTML 预览')).toBe(frame)
  expect(Reflect.get(frameWindow, 'testCounter')).toBe(7)
  expect(screen.queryByText('源码已从其他编辑入口变化。')).toBeNull()
  settle({ status: 'applied', revision: 2, savedRevision: null, dirty: true,
    patch: { handle: 'text', kind: 'text', value: 'new' } })
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull())
  expect(props.textDrafts.read()).toEqual([])
  expect(screen.getByTitle('HTML 预览')).toBe(frame)
  expect(Reflect.get(frameWindow, 'testCounter')).toBe(7)
  const finish = screen.getByRole('button', { name: '完成编辑' })
  finish.focus()
  fireEvent.click(finish)
  send({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: false, seq: 5 })
  fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true })
  fireEvent.keyDown(document.activeElement!, { key: 'y', ctrlKey: true })
  expect(props.onUndo).toHaveBeenCalledTimes(1)
  expect(props.onRedo).toHaveBeenCalledTimes(1)
  mounted.unmount()
})

it('does not downgrade revision or hot patch after a newer canonical change precedes an older ACK', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage')
  let settle!: (value: object) => void
  const pending = new Promise<object>(resolve => { settle = resolve })
  const workspaceFiles = vi.fn(async (request: { type: string; revision?: number }) => request.type === 'html-preview.resolve-target'
    ? { revision: request.revision, targets: [{ handle: 'target', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch',
      revision: request.revision, bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: 10 },
      valueSpan: { start: 1, end: 4 }, attributeName: null, expectedRaw: 'old' } }] }
    : pending)
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 1, url: 'courseware-preview://app/token/file/lesson.html' }
  const onTarget = vi.fn(), onApplied = vi.fn(), onEditSettled = vi.fn()
  const controller = new HtmlPreviewController(frame, lease, { onTarget, onApplied, onEditSettled, onPatchMismatch: vi.fn(),
    onEditing: vi.fn(), onPage: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn() })
  const report = { handle: 'target', kind: 'text', domPath: [{ name: 'html', index: 0 }], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 }, scriptCreated: false }
  const send = (seq: number) => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
    data: { event: 'targets', protocol: 1, leaseId: 'lease', loadId: 'load', seq, targets: [report] } }))
  send(1)
  await waitFor(() => expect(onTarget).toHaveBeenCalledWith(expect.objectContaining({ report,
    resolved: expect.objectContaining({ status: 'editable' }) }), undefined, undefined))
  const edit = controller.editText('new')
  const newer = { documentId: 'doc', epoch: 'epoch', revision: 3,
    model: { kind: 'text', source: 'later', resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  controller.updateCommitted(newer)
  settle({ status: 'applied', revision: 2, savedRevision: null, dirty: true,
    patch: { handle: 'target', kind: 'text', value: 'new' } })
  expect((await edit).status).toBe('applied')
  expect(onApplied).not.toHaveBeenCalled()
  expect(posted).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.patch' }), '*')
  send(2)
  await waitFor(() => expect(workspaceFiles).toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.resolve-target', revision: 3 })))
  controller.dispose()
  frame.remove()
})

it('M30 accepts edit-mode ACK only from the current load and latest command', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage')
  const onEditModeReady = vi.fn()
  const controller = new HtmlPreviewController(frame, { leaseId: 'lease', loadId: 'load', documentId: 'doc',
    epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'courseware-preview://app/token/file/lesson.html' }, {
    onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady, onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  controller.setEditMode(true)
  const first = posted.mock.calls.at(-1)?.[0] as { requestId: string }
  controller.setEditMode(false)
  const current = posted.mock.calls.at(-1)?.[0] as { requestId: string }
  const reply = (loadId: string, seq: number, requestId: string, enabled: boolean) =>
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: {
      event: 'edit-mode-ready', protocol: 1, leaseId: 'lease', loadId, seq, requestId, enabled,
    } }))
  reply('previous-load', 1, current.requestId, false)
  reply('load', 2, first.requestId, true)
  expect(onEditModeReady).not.toHaveBeenCalled()
  reply('load', 3, current.requestId, false)
  expect(onEditModeReady).toHaveBeenCalledExactlyOnceWith(false)
  reply('load', 4, current.requestId, false)
  expect(onEditModeReady).toHaveBeenCalledTimes(1)
  controller.dispose()
  frame.remove()
})

it('confirms only source-editable ranges and ignores discovery results after leaving edit mode', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage')
  let finish!: (value: object) => void
  const workspaceFiles = vi.fn().mockResolvedValueOnce({ revision: 1, targets: [
    { handle: 'text', status: 'editable' }, { handle: 'dynamic', status: 'not-editable', reason: 'script-created' },
  ] }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const controller = new HtmlPreviewController(frame, { leaseId: 'lease', loadId: 'load', documentId: 'doc',
    epoch: 'epoch', revision: 1, bindingVersion: 1, url: 'courseware-preview://app/token/file/lesson.html' }, {
    onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  const report = { handle: 'text', kind: 'text', domPath: [{ name: 'html', index: 0 }], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  const discovery = (seq: number, scanId: string) => window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow, data: { event: 'edit-targets', protocol: 1, leaseId: 'lease', loadId: 'load', seq, scanId,
      targets: [report, { ...report, handle: 'dynamic', scriptCreated: true }] },
  }))
  try {
    controller.setEditMode(true)
    discovery(1, 'scan-1')
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ type: 'html-preview.confirm-targets', loadId: 'load', scanId: 'scan-1', handles: ['text'] }, '*'))
    discovery(2, 'scan-2')
    expect(workspaceFiles).toHaveBeenCalledTimes(2)
    controller.setEditMode(false)
    finish({ revision: 1, targets: [{ handle: 'text', status: 'editable' }] })
    await Promise.resolve(); await Promise.resolve()
    expect(posted.mock.calls.filter(call => call[0].type === 'html-preview.confirm-targets')).toHaveLength(1)
  } finally { controller.dispose(); frame.remove() }
})

it.each([
  ['density', '<img src="old.png" srcset="hero.webp 1x, fallback.png 2x" sizes="80vw">',
    '<img src="$new" srcset="$new 1x, $new 2x" sizes="80vw">', true],
  ['width', '<img src="old.png" srcset="hero.webp 400w, fallback.png 800w" sizes="(max-width: 600px) 100vw, 80vw">',
    '<img src="$new" srcset="$new 400w, $new 800w" sizes="(max-width: 600px) 100vw, 80vw">', true],
  ['src only', '<img src="old.png">', '<img src="$new">', false],
  ['picture', '<picture><source srcset="hero.webp 1x, fallback.webp 2x" sizes="90vw" type="image/webp"><source srcset="matching.png" type="IMAGE/PNG"><img src="old.png" srcset="alt.png" sizes="80vw"></picture>',
    '<picture><source srcset="$new 1x, $new 2x" sizes="90vw"><source srcset="$new" type="IMAGE/PNG"><img src="$new" srcset="$new" sizes="80vw"></picture>', true],
  ['density without 1x', '<img src="old.png" srcset="fallback.png 2x">', '<img src="$new" srcset="$new 2x">', true],
] as const)('replaces every candidate in %s markup and restores the source on undo', async (name, markup, expectedMarkup, responsive) => {
  const source = `<html><body>${markup}</body></html>`
  const f = await setup(source)
  const picture = name === 'picture'
  const report = { handle: 'img', kind: 'image' as const,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 },
      ...(picture ? [{ name: 'picture', index: 0 }] : []), { name: 'img', index: picture ? 2 : 0 }],
    sectionOrder: null, rawText: 'old.png', attributeName: 'src', rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }
  await f.service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
    revision: f.snapshot.revision, targets: [report] }, f.context)
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])
  const result = await f.service.edit({ type: 'html-preview.edit', operationId: 'op-responsive', documentId: f.snapshot.documentId,
    epoch: f.snapshot.epoch, baseRevision: f.snapshot.revision, bindingVersion: f.lease.bindingVersion,
    leaseId: 'lease', loadId: 'load', target: 'img',
    change: { kind: 'image', name: 'picked.png', mimeType: 'image/png', bytes } }, f.context)
  const url = imageUrl(bytes)
  expect(result).toMatchObject({ status: 'applied', patch: { value: url } })
  if (result.status !== 'applied') throw new Error('image replacement did not commit')
  expect(result.patch.rewroteResponsive).toBe(responsive ? true : undefined)
  const after = await f.host.internalAPI.read(f.snapshot.documentId)
  expect(after.model).toMatchObject({ source: `<html><body>${expectedMarkup.replaceAll('$new', url)}</body></html>` })
  expect(after.undoDepth).toBe(f.snapshot.undoDepth + 1)
  await f.host.internalAPI.save(f.snapshot.documentId)
  expect((await new DocumentHostService(path.join(f.root, 'responsive-reopen')).open(f.filename)).model).toEqual(after.model)
  expect((await f.host.internalAPI.dispatch({ documentId: after.documentId, epoch: after.epoch,
    baseRevision: after.revision, operationId: 'responsive-undo', actor: 'human',
    mutation: { type: 'undo' } })).status).toBe('applied')
  expect((await f.host.internalAPI.read(after.documentId)).model).toMatchObject({ source })
})
