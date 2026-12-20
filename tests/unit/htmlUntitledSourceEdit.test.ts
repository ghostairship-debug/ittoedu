// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { captureDocumentHtml } from '../../src/main/workbench/documentSourceResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { extractHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentResources } from '../../src/shared/workbench/document'

const identity = { documentId: 'draft', epoch: 'epoch', leaseId: 'lease', loadId: 'load', bindingVersion: 0 }
const paragraph = { handle: 'p', kind: 'text' as const, rawText: '原文', sectionOrder: null, scriptCreated: false,
  domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
  attributeName: null, rect: { x: 0, y: 0, width: 80, height: 30 } }
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
const svgUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`

async function draft(source: string, resources: DocumentResources = { assets: {}, components: {} }) {
  const session = await DocumentSession.create({ documentId: identity.documentId, epoch: identity.epoch,
    model: { kind: 'text', source, resources }, binding: { kind: 'untitled', suggestedName: '未命名.html' } },
  new TextDriver(), { async append() {}, async save() { throw new Error('Unexpected save') } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() },
    execute: operation => session.execute(operation), withFileAccess() { throw new Error('Unexpected file access') } })
  const context = (): HtmlPreviewEditContext => ({ lease: { ...identity, revision: 0, url: 'https://preview.invalid' },
    tabId: 'tab', rootRealPath: '', entryRealPath: '', bindingPath: '', snapshot: session.read() })
  const current = () => {
    const { model } = session.read()
    if (model.kind !== 'text') throw new Error('Expected text')
    return model.source
  }
  const edit = async (target: Parameters<typeof service.resolveTarget>[0]['targets'][number],
    change: Parameters<typeof service.edit>[0]['change'], preview = context()) => {
    const revision = preview.snapshot.revision
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load',
      revision, targets: [target] }, preview)
    return service.edit({ ...identity, type: 'html-preview.edit', target: target.handle, baseRevision: revision,
      operationId: `edit-${revision}`, change }, preview)
  }
  return { session, context, service, current, edit }
}

it('edits text, styles, geometry and images in one untitled HTML session and undoes each change', async () => {
  const source = '<html><body><p>原文</p><img src="old.svg"></body></html>'
  const { session, current, edit } = await draft(source)
  const history = [source]
  expect(await edit(paragraph, { kind: 'text', value: '新文字' })).toMatchObject({ status: 'applied', revision: 1 })
  expect(current()).toBe(source.replace('原文', '新文字'))
  history.push(current())
  const updated = { ...paragraph, rawText: '新文字' }
  expect(await edit(updated, { kind: 'style', patch: { color: 'teal' } })).toMatchObject({ status: 'applied' })
  expect(current()).toMatch(/color:\s*teal/)
  history.push(current())
  const geometry = { translateX: 15, translateY: -5 }
  const authoring = { authorKey: 'title', record: { kind: 'text' as const, overrides: {},
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: updated.rawText } } }
  expect(await edit({ ...updated, authoring }, { kind: 'geometry', geometry })).toMatchObject({ status: 'applied' })
  expect(readHtmlAuthoringRecords(current()).title!.overrides.geometry).toEqual(geometry)
  history.push(current())
  const image = { ...paragraph, kind: 'image' as const, handle: 'img', attributeName: 'src', rawText: 'old.svg',
    domPath: [...paragraph.domPath.slice(0, 2), { name: 'img', index: 1 }] }
  expect(await edit(image, { kind: 'image', name: '图片.svg', bytes: svg, mimeType: 'image/svg+xml' }))
    .toMatchObject({ status: 'applied', patch: { value: svgUrl } })
  expect(current()).toContain(`<img src="${svgUrl}">`)
  expect(session.read()).toMatchObject({ binding: { kind: 'untitled' }, undoDepth: 4, dirty: true })
  for (const expected of history.reverse()) {
    const { documentId, epoch, revision } = session.read()
    await session.execute({ documentId, epoch, baseRevision: revision, operationId: `undo-${revision}`,
      actor: 'human', mutation: { type: 'undo' } })
    expect(current()).toBe(expected)
  }
})

it('adds a dropped image to bound dynamic text as one undoable edit without rewriting the program', async () => {
  const source = '<html><body><p></p><script>document.querySelector("p").textContent="原文"</script></body></html>'
  const { session, edit, current } = await draft(source)
  const target = { ...paragraph, scriptCreated: true, bindingStatus: 'bound' as const, authoring: {
    authorKey: 'story', record: { kind: 'text' as const, overrides: {},
      binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: '原文' } },
  } }
  const inlineImage = { src: svgUrl, alt: '雨伞.svg', side: 'right' as const, width: 80 }
  const drop = { kind: 'inline-image' as const, ...inlineImage }
  expect(await edit({ ...target, bindingStatus: 'unmounted' }, drop)).toMatchObject({ status: 'rejected' })
  expect(await edit(target, { kind: 'text', value: '改过的说明' })).toMatchObject({ status: 'applied', revision: 1 })
  const beforeDrop = current()
  const overrides = { text: '改过的说明', inlineImage }
  expect(await edit({ ...target, rawText: overrides.text }, drop)).toMatchObject({
    status: 'applied', revision: 2, patch: { kind: 'text', value: overrides.text, authoringRecords: { story: { overrides } } },
  })
  expect(extractHtmlAuthoringRecords(current()).source).toBe(source)
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2 })
  const history = (type: 'undo' | 'redo') => session.execute({ documentId: identity.documentId, epoch: identity.epoch,
    baseRevision: session.read().revision, operationId: type, actor: 'human', mutation: { type } })
  await history('undo')
  expect(current()).toBe(beforeDrop)
  await history('redo')
  expect(readHtmlAuthoringRecords(current()).story!.overrides).toEqual(overrides)
  const free = { x: -112.5, y: 14 }
  const moved = { ...target, rawText: overrides.text }
  expect(await edit(moved, { ...drop, free })).toMatchObject({ status: 'applied' })
  expect(session.read().undoDepth).toBe(3)
  expect(readHtmlAuthoringRecords(current()).story!.overrides).toEqual({ text: overrides.text, inlineImage: { ...inlineImage, free } })
  expect(extractHtmlAuthoringRecords(current()).source).toBe(source)
  expect(await edit(moved, drop)).toMatchObject({ status: 'applied' })
  expect(readHtmlAuthoringRecords(current()).story!.overrides).toEqual(overrides)
})

it('keeps one block transform across drags on different lines and still edits the hit line', async () => {
  const { edit, current } = await draft('<html><body><p>起点<br>终点</p></body></html>')
  const path = [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }]
  const line = (textIndex: number, rawText: string) => ({ ...paragraph, handle: `run-${textIndex}`, rawText,
    bindingStatus: 'bound' as const, authoring: { authorKey: `line-${textIndex}`, record: { kind: 'text' as const, overrides: {},
      binding: { kind: 'dom' as const, path, textIndex, baseline: rawText } } } })
  const first = line(0, '起点'), second = line(1, '终点')
  const move = { textBlock: true, translateX: 80 } as const
  expect(await edit(first, { kind: 'geometry', geometry: move })).toMatchObject({ status: 'applied' })
  const binding = readHtmlAuthoringRecords(current())['line-0']!.binding
  const target: Parameters<typeof edit>[0] = { ...second, geometry: {
    frame: { width: 100, height: 48, transform: [1, 0, 0, 1, 80, 0] }, parentToInstance: [1, 0, 0, 1, 0, 0],
    boxInsets: { width: 0, height: 0 }, author: move, textBlock: { authorKey: 'line-0', binding, runIndex: 1 },
  } }
  expect(await edit(target, { kind: 'geometry', geometry: { textBlock: true, translateY: -20 } }))
    .toMatchObject({ status: 'applied', patch: { handle: second.handle, value: '终点' } })
  expect(readHtmlAuthoringRecords(current())).toEqual({
    'line-0': { kind: 'text', binding, overrides: { geometry: { ...move, translateY: -20 } } },
  })
  expect(await edit(second, { kind: 'text', value: '终点站' })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('起点<br>终点站</p>')
})

it('applies source commands only to the current draft version and epoch', async () => {
  const source = '<p>原文</p>'
  const { service, context, current } = await draft(source)
  const request = { ...identity, type: 'html-preview.edit-source' as const, baseRevision: 0, operationId: 'rewrite',
    command: { type: 'text' as const, target: { kind: 'text' as const, from: 3, to: 5 }, text: '已编辑' } }
  for (const mismatch of [{ epoch: 'old' }, { bindingVersion: 1 }]) {
    expect(await service.editSource({ ...request, ...mismatch }, context())).toMatchObject({ status: 'rejected' })
  }
  expect(await service.editSource(request, context())).toMatchObject({ status: 'applied', reload: true })
  expect(await service.editSource(request, context())).toMatchObject({ status: 'rejected', reason: 'stale-revision' })
  expect(current()).toBe('<p>已编辑</p>')
})

it('replays a self-contained legacy page with the current consumer only in the offline copy', async () => {
  const records = { title: { kind: 'text', overrides: { text: '已修改' },
    binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: '原文' } } }
  const data = `<script id="cw-html-authoring-records" type="application/json">${JSON.stringify({ version: 1, records })}</script>`
  const authored = '<script>document.body.dataset.marker = "cw-html-authoring-consumer"</script>'
  const old = '<script id="cw-html-authoring-consumer" data-keep="yes">document.body.dataset.obsolete = "ran"</script>'
  const source = `<html><head>${data}</head><body><p>原文</p>${authored}${old}</body></html>`
  const { session, current } = await draft(source)
  const { model, binding } = session.read()
  if (model.kind !== 'text') throw new Error('Expected text')
  const closure = await captureDocumentHtml(model, binding)
  expect(closure.localReferences).toHaveLength(0)
  const bytes = await preparePortableHtml({ filename: 'page.html', text: model.source, closure },
    { async compile() { throw new Error('Unexpected module') } })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('p')!.textContent).toBe('已修改')
    expect(window.document.body.dataset.marker).toBe('cw-html-authoring-consumer')
    expect(window.document.body.dataset.obsolete).toBeUndefined()
    expect(window.document.getElementById('cw-html-authoring-consumer')!.dataset.keep).toBe('yes')
    expect(current()).toBe(source)
  } finally { window.close() }
})

it('keeps the moved and resized image bound when the offline page embeds its relative URL', async () => {
  const src = 'assets/a.png?v=1#icon'
  const { session, edit, current } = await draft(`<html><body><img src="${src}"><img src="${src}"></body></html>`,
    { assets: { 'assets/a.png': Uint8Array.of(1, 2, 3) }, components: {} })
  const authoring = { authorKey: 'photo', record: { kind: 'image' as const, overrides: {},
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1 }], baseline: src } } }
  const image = { ...paragraph, kind: 'image' as const, handle: 'img', attributeName: 'src', rawText: src, authoring,
    domPath: [...paragraph.domPath.slice(0, 2), { name: 'img', index: 1 }] }
  expect(await edit(image, { kind: 'geometry', geometry: { translateX: 23, width: 123 } })).toMatchObject({ status: 'applied' })
  const { model, binding } = session.read()
  if (model.kind !== 'text') throw new Error('Expected text')
  const closure = await captureDocumentHtml(model, binding)
  const bytes = await preparePortableHtml({ filename: 'page.html', text: model.source, closure },
    { async compile() { throw new Error('Unexpected module') } })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    const [other, edited] = window.document.images
    expect(edited!.getAttribute('src')).toBe('data:image/png;base64,AQID#icon')
    expect(edited!.style.width).toBe('123px')
    expect(edited!.style.translate).toContain('23px')
    expect(other!.style.width).toBe('')
    expect(readHtmlAuthoringRecords(current()).photo!.binding.baseline).toBe(src)
  } finally { window.close() }
})

it('keeps nested frame resources from the draft when editing a child page', async () => {
  const html = '<p>原文</p><img src="../图片.svg"><img src="missing.svg">'
  const { context, current, edit } = await draft('<iframe src="pages/child.html"></iframe>', {
    assets: { '图片.svg': svg }, components: { pages: { 'child.html': new TextEncoder().encode(html) } },
  })
  const authoring = { authorKey: 'nested', record: { kind: 'text' as const, overrides: {},
    scope: { 'html:sources': '["pages/child.html"]' },
    binding: { kind: 'dom' as const, path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: paragraph.rawText } } }
  const frameSources = { 'pages/child.html': { html, base: 'pages/child.html' } }
  expect(await edit({ ...paragraph, scriptCreated: true, authoring }, { kind: 'text', value: '子页' },
    { ...context(), frameSources })).toMatchObject({ status: 'applied' })
  const edited = extractHtmlAuthoringRecords(current())
  expect(edited.authoringRecords.nested!.overrides.text).toBe('子页')
  expect(edited.frameSources['pages/child.html']!.resources).toEqual({ '图片.svg': svgUrl })
})
