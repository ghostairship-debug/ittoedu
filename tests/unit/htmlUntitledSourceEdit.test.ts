// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { captureDocumentHtml } from '../../src/main/workbench/documentSourceResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { escapeHtmlAttribute } from '../../src/shared/html/htmlSourceEscaping'
import { sourceElementStyleChange } from '../../src/renderer/documentFiles/html/htmlEditingTarget'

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

it('edits a computed output label through its value setter even when the host is static', async () => {
  const source = '<html><body><output id="net">Due 4</output><script>' +
    'window.reprice=n=>document.getElementById("net").value="Due "+(n*2);reprice(2)</script></body></html>'
  const authoring = { authorKey: 'net', record: { kind: 'text' as const, overrides: {},
    binding: { kind: 'dom' as const, path: [{ tag: 'output', index: 0 }], textIndex: 0, baseline: 'Due 4' } } }
  const target = { ...paragraph, authoring, rawText: 'Due 4',
    domPath: [...paragraph.domPath.slice(0, 2), { name: 'output', index: 0 }], live: {
      selector: '#net', tag: 'output', index: 0, isolated: true, text: 'Due 4', display: 'inline',
      movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' } }
  const { edit, current } = await draft(source)
  expect(await edit(target, { kind: 'text', value: 'Total 4' })).toMatchObject({ status: 'applied', patch: { recompute: true } })
  expect(current()).toContain('<output id="net">Due 4</output>')
  const { window } = new JSDOM(current(), { runScripts: 'dangerously' })
  try {
    window.reprice(5)
    expect(window.document.querySelector('output')!.value).toBe('Total 10')
  } finally { window.close() }
})

it('saves a single keyed copy of a shared caption, follows a reorder, and retires the reader on restore', async () => {
  const source = '<html><body><main></main><script>const rows=[{id:"a"},{id:"b"}];' +
    'function draw(){ document.querySelector("main").innerHTML = rows.map(row => `<article data-key="${row.id}"><b>Click</b></article>`).join("") }draw()</script></body></html>'
  const authoring = { authorKey: 'card', record: { kind: 'text' as const, overrides: {},
    binding: { kind: 'dom' as const, path: [{ tag: 'article', index: 1 }, { tag: 'b', index: 0 }], textIndex: 0, baseline: 'Click' } } }
  const target = (text: string) => ({ ...paragraph, scriptCreated: true, authoring, rawText: text, live: {
    selector: 'article[data-key="b"] > b', tag: 'b', text, index: 0, display: 'inline',
    movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' } })
  const { edit, current } = await draft(source)
  expect(await edit(target('Click'), { kind: 'text', value: 'Edited' })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('<b>Click</b>')
  const { window } = new JSDOM(current(), { runScripts: 'dangerously' })
  try {
    const main = window.document.querySelector('main')!
    expect(main.textContent).toBe('ClickEdited')
    window.eval('rows.reverse();draw()')
    await Promise.resolve()
    expect(main.textContent).toBe('EditedClick')
  } finally { window.close() }
  const reopened = await draft(current())
  expect(await reopened.edit(target('Edited'), { kind: 'text', value: 'Click' }))
    .toMatchObject({ status: 'applied', patch: { live: { restore: true } } })
  expect(reopened.current()).toBe(source)
})

it('edits a rendered literal, moves and rotates the same box without adding author records or freezing computed text', async () => {
  const source = '<html><head></head><body><main></main><script>const root=document.querySelector("main");' +
    'root.innerHTML=`<p class="tip">原文</p><p class="value">${Date.now()}</p>`</script></body></html>'
  const { session, current, edit } = await draft(source)
  const live = { tag: 'p', selector: '.tip', text: '原文', index: 0, movable: true, rotatable: true, display: 'block',
    translate: 'none', rotate: 'none', scale: 'none' }
  const authoring = { authorKey: 'tip', record: { kind: 'text' as const, overrides: {},
    binding: { kind: 'dom' as const, path: [{ tag: 'main', index: 0 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: '原文' } } }
  const matrix: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0]
  const target = { ...paragraph, scriptCreated: true, live, liveBox: live, authoring, geometry: {
    frame: { width: 80, height: 30, transform: matrix }, parentToInstance: matrix, author: {}, boxInsets: { width: 0, height: 0 } } }
  expect(await edit(target, { kind: 'geometry', geometry: { translateX: 19, translateY: -7 } })).toMatchObject({ status: 'applied' })
  expect(await edit(target, { kind: 'geometry', geometry: { translateX: 1 } })).toMatchObject({ status: 'applied' })
  expect(await edit(target, { kind: 'geometry', geometry: { rotation: 35 } })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('.tip{translate:20px -7px !important;rotate:35deg !important}')
  expect(await edit(target, { kind: 'text', value: '局部' })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('<p class="tip">局部</p>')
  const changing = { ...target, rawText: '102', live: { ...live, selector: '.value', text: '102' } }
  expect(await edit(changing, { kind: 'text', value: '103' })).toMatchObject({ status: 'rejected' })
  expect(current()).toContain('${Date.now()}')
  expect(readHtmlAuthoringRecords(current())).toEqual({})
  expect(session.read().undoDepth).toBe(4)
})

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
  expect(current()).toContain('translate: 15px -5px')
  expect(readHtmlAuthoringRecords(current())).toEqual({})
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

it('edits a proven assignment and groups a native image beside the paragraph without changing its script', async () => {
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
  expect(beforeDrop).toBe(source.replace('原文', '改过的说明'))
  const updated = { ...target, rawText: '改过的说明', authoring: { ...target.authoring, record: { ...target.authoring.record,
    binding: { ...target.authoring.record.binding, baseline: '改过的说明' } } } }
  expect(await edit(updated, drop)).toMatchObject({ status: 'applied', revision: 2 })
  expect(current()).toContain('document.querySelector("p").textContent="改过的说明"')
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2 })
  const rendered = () => new JSDOM(current(), { runScripts: 'dangerously' }).window.document
  expect(rendered().querySelector('figure p')?.textContent).toBe('改过的说明')
  expect(rendered().querySelector('figure img')?.getAttribute('src')).toBe(svgUrl)
  const history = (type: 'undo' | 'redo') => session.execute({ documentId: identity.documentId, epoch: identity.epoch,
    baseRevision: session.read().revision, operationId: type, actor: 'human', mutation: { type } })
  await history('undo')
  expect(current()).toBe(beforeDrop)
  await history('redo')
  const path = [{ tag: 'body', index: 1 }, { tag: 'figure', index: 0 }, { tag: 'p', index: 1 }]
  const moved = { ...updated, domPath: [{ name: 'html', index: 0 }, ...path.map(s => ({ name: s.tag, index: s.index }))],
    authoring: { ...updated.authoring, record: { ...updated.authoring.record,
      binding: { ...updated.authoring.record.binding, path } } } }
  expect(await edit(moved, { ...drop, free: { x: -112.5, y: 14 } })).toMatchObject({ status: 'applied' })
  expect(rendered().images[0]!.style.left).toBe('-112.5px')
  expect(await edit(moved, drop)).toMatchObject({ status: 'applied' })
  expect(rendered().images[0]!.style.float).toBe('right')
  expect(readHtmlAuthoringRecords(current())).toEqual({})
  const specific = await draft(source.replace('querySelector("p")', 'querySelector("body > p")'))
  expect(await specific.edit(target, drop)).toMatchObject({ status: 'rejected' })
  expect(specific.session.read().undoDepth).toBe(0)
  const plain = await draft('<p>原文</p>')
  expect(await plain.edit({ ...target, scriptCreated: false }, drop)).toMatchObject({ status: 'applied' })
  const element = new JSDOM(plain.current()).window.document.querySelector('p')!
  expect(element.textContent).toBe('原文')
  expect(element.querySelector('img')?.src).toBe(svgUrl)
  expect(readHtmlAuthoringRecords(plain.current())).toEqual({})
  expect(plain.session.read().undoDepth).toBe(1)
})

it('composes two drags into CSS and undoes the second against the first native translation', async () => {
  const { edit, current, session } = await draft('<html><body><p>原文</p></body></html>')
  const target = { ...paragraph, bindingStatus: 'bound' as const, authoring: { authorKey: 'title',
    record: { kind: 'text' as const, overrides: {}, binding: { kind: 'dom' as const, baseline: paragraph.rawText,
      path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0 } } } }
  const move = (translateX: number, translateY: number) => edit(target, { kind: 'geometry', geometry: { translateX, translateY } })
  expect(await move(15, -5)).toMatchObject({ status: 'applied' })
  const first = current()
  expect(first).toContain('translate: 15px -5px')
  expect(await move(5, 0)).toMatchObject({ status: 'applied' })
  expect(current()).toBe('<html><body><p style="translate: 20px -5px;">原文</p></body></html>')
  expect(session.read().undoDepth).toBe(2)
  await session.execute({ documentId: identity.documentId, epoch: identity.epoch, baseRevision: 2,
    operationId: 'undo-second', actor: 'human', mutation: { type: 'undo' } })
  expect(current()).toBe(first)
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
  expect(current()).toContain('translate: 80px 0px')
  const binding = first.authoring.record.binding
  const target: Parameters<typeof edit>[0] = { ...second, geometry: {
    frame: { width: 100, height: 48, transform: [1, 0, 0, 1, 80, 0] }, parentToInstance: [1, 0, 0, 1, 0, 0],
    boxInsets: { width: 0, height: 0 }, author: {}, textBlock: { authorKey: 'line-0', binding, runIndex: 1, height: 200 },
  } }
  expect(await edit(target, { kind: 'geometry', geometry: { textBlock: true, fractionY: -.1 } }))
    .toMatchObject({ status: 'applied', patch: { handle: second.handle, value: '终点' } })
  expect(readHtmlAuthoringRecords(current())).toEqual({})
  expect(current()).toContain('translate: 80px -20px')
  expect(await edit(second, { kind: 'text', value: '终点站' })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('起点<br>终点站</p>')
})

it('keeps the pins of a fixed percentage box and composes repeated local translations without nesting', async () => {
  const { current, edit } = await draft('<p style="position:fixed;inset:10px 25% auto 20%;translate:-50% 0px">原文</p>')
  const binding = { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: '原文' }
  const target: Parameters<typeof edit>[0] = { ...paragraph, authoring: { authorKey: 'title', record: { kind: 'text', binding, overrides: {} } },
    geometry: { frame: { width: 550, height: 30, transform: [1, 0, 0, 1, 0, 0] }, parentToInstance: [1, 0, 0, 1, 0, 0],
      boxInsets: { width: 0, height: 0 }, author: {}, basis: { width: 1000 } } }
  for (const distance of [20, 40]) {
    expect(await edit(target, { kind: 'geometry', geometry: { translateX: 20 } })).toMatchObject({ status: 'applied' })
    const css = new JSDOM(current()).window.document.querySelector('p')!.style
    expect(css.position).toBe('fixed')
    expect(css.inset).toBe('10px 25% auto 20%')
    expect(css.translate).toBe(`calc(-50% + ${distance}px) 0px`)
    expect(readHtmlAuthoringRecords(current())).toEqual({})
  }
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

it('materializes a self-contained legacy page without replay only in the offline copy', async () => {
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
  const bytes = await preparePortableHtml({ filename: 'page.html', text: model.source, closure })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('p')!.textContent).toBe('已修改')
    expect(window.document.body.dataset.marker).toBe('cw-html-authoring-consumer')
    expect(window.document.body.dataset.obsolete).toBeUndefined()
    expect(window.document.getElementById('cw-html-authoring-consumer')).toBeNull()
    expect(window.document.getElementById('cw-html-authoring-records')).toBeNull()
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
  const bytes = await preparePortableHtml({ filename: 'page.html', text: model.source, closure })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    const [other, edited] = window.document.images
    expect(edited!.getAttribute('src')).toBe('data:image/png;base64,AQID#icon')
    expect(edited!.style.width).toBe('123px')
    expect(edited!.style.translate).toContain('23px')
    expect(other!.style.width).toBe('')
    expect(readHtmlAuthoringRecords(current())).toEqual({})
    expect(current()).toContain('src="' + src + '" style="translate: 23px 0px; width: 123px;"')
  } finally { window.close() }
})

it('keeps nested frame resources from the draft when editing a child page', async () => {
  const html = '<p>原文</p><img src="../图片.svg"><img src="missing.svg">'
  const { context, current, edit, session } = await draft('<iframe src="pages/child.html"></iframe>', {
    assets: { '图片.svg': svg }, components: { pages: { 'child.html': new TextEncoder().encode(html) } },
  })
  const authoring = { authorKey: 'nested', record: { kind: 'text' as const, overrides: {},
    scope: { 'html:sources': '["pages/child.html"]' },
    binding: { kind: 'dom' as const, path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: paragraph.rawText } } }
  const frameSources = { 'pages/child.html': { html, base: 'pages/child.html' } }
  expect(await edit({ ...paragraph, scriptCreated: true, authoring }, { kind: 'text', value: '子页' },
    { ...context(), frameSources })).toMatchObject({ status: 'applied' })
  expect(current()).toBe('<iframe src="pages/child.html"></iframe>')
  const child = () => new TextDecoder().decode(session.read().model.resources.components.pages!['child.html'])
  expect(child()).toBe(html.replace('原文', '子页'))
  expect(session.read().model.resources.assets['图片.svg']).toEqual(svg)
  expect(session.read().undoDepth).toBe(1)
  await session.execute({ documentId: identity.documentId, epoch: identity.epoch,
    baseRevision: session.read().revision, operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
  expect(child()).toBe(html)
})

it('writes a nested image against its own <base> while undo restores both sources', async () => {
  const html = '<base href="assets/"><p>原文</p><img src="old.svg">'
  const entry = '<img src="old.svg"><iframe id="child" src="pages/child.html"></iframe>'
  const { context, current, edit, session } = await draft(entry, {
    assets: { 'pages/child.html': new TextEncoder().encode(html) }, components: {},
  })
  const authoring = { authorKey: 'nested', record: { kind: 'image' as const, overrides: {},
    scope: { 'html:frame': '/id:child@pages/child.html' },
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1 }], baseline: 'pages/assets/old.svg' } } }
  const frameSources = { 'pages/child.html': { html, base: 'pages/child.html' } }
  expect(await edit({ ...paragraph, rawText: 'old.svg', kind: 'image', attributeName: 'src', scriptCreated: true, authoring },
    { kind: 'image', name: 'new.svg', mimeType: 'image/svg+xml', bytes: svg }, { ...context(), frameSources })).toMatchObject({ status: 'applied' })
  expect(current()).toBe(entry)
  const child = () => new TextDecoder().decode(session.read().model.resources.assets['pages/child.html'])
  expect(child()).toBe(html.replace('old.svg', svgUrl))
  expect(session.read().undoDepth).toBe(1)
  await session.execute({ documentId: identity.documentId, epoch: identity.epoch,
    baseRevision: session.read().revision, operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
  expect(child()).toBe(html)
  expect(current()).toBe(entry)
})

it('keeps the generated count live when a user edits its caption and asks the preview to recompute', async () => {
  const source = '<main></main><script>function render(points){document.querySelector("main").innerHTML=' +
    '`<p class="points">Points: ${points}/20</p>`}render(8)</script>'
  const text = 'Points: 8/20'
  const report = { ...paragraph, rawText: text, scriptCreated: true, authoring: {
    authorKey: 'counter', record: { kind: 'text' as const, overrides: {}, binding: { kind: 'dom' as const,
      path: [{ tag: 'main', index: 0 }, { tag: 'p', index: 0 }], baseline: text, textIndex: 0 } } },
    live: { tag: 'p', selector: '.points', text, index: 0, display: 'block',
      movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' } }
  const { edit, current } = await draft(source)
  expect(await edit(report, { kind: 'text', value: 'Score: 9/20' }))
    .toMatchObject({ status: 'rejected', detail: expect.stringContaining('数字') })
  expect(current()).toBe(source)
  expect(await edit(report, { kind: 'text', value: 'Score: 8/20' }))
    .toMatchObject({ status: 'applied', patch: { recompute: true } })
  const { window } = new JSDOM(current(), { runScripts: 'dangerously' })
  try {
    window.eval('render(10)')
    expect(window.document.querySelector('.points')?.textContent).toBe('Score: 10/20')
  } finally { window.close() }
})

it('keeps a generated caption and its recovered draft in the selected nested srcdoc only', async () => {
  const page = '<main></main><script>document.querySelector("main").innerHTML = "<b class=label>Echo</b>"</script>'
  const wrap = (id: string, body: string) => '<iframe id="' + id + '" srcdoc="' + escapeHtmlAttribute(body, '"') + '"></iframe>'
  const source = page + wrap('peer', page) + wrap('one', wrap('two', page))
  const scope = { 'html:frame': '/id:one/id:two', 'html:sources': '[]' }
  const authoring = { authorKey: 'card', record: { kind: 'text' as const, overrides: {}, scope,
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'b', index: 0 }],
      textIndex: 0, baseline: 'Echo' } } }
  const report = { ...paragraph, scriptCreated: true, authoring, rawText: 'Echo', live: {
    selector: '.label', tag: 'b', text: 'Echo', index: 0, display: 'inline',
    movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' } }
  const { context, service, edit, current } = await draft(source)
  const [resolved] = (await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease',
    loadId: 'load', revision: 0, targets: [report] }, context())).targets
  expect(resolved).toMatchObject({ status: 'editable', locator: { liveText: 'source' } })
  const drafts = new HtmlTextDrafts()
  drafts.change({ report, resolved }, source, 'new')
  const expected = page + wrap('peer', page) + wrap('one', wrap('two', page.replace('Echo', 'new')))
  expect(drafts.prepare(source)).toMatchObject({ ready: true, source: expected })
  drafts.change({ report, resolved }, source, 'continued')
  expect(await edit(report, { kind: 'text', value: 'new' })).toMatchObject({ status: 'applied',
    patch: { live: { frame: scope['html:frame'] } } })
  expect(current()).toBe(expected)
  drafts.reconcile(current())
  const next = drafts.prepare(current())
  expect(next).toMatchObject({ ready: true,
    source: page + wrap('peer', page) + wrap('one', wrap('two', page.replace('Echo', 'continued'))) })
  drafts.reconcile(next.source)
  expect(drafts.read()).toEqual([])
  const stale = { ...report, authoring: { ...authoring, record: { ...authoring.record, scope: { 'html:frame': '/id:gone' } } } }
  expect(await edit(stale, { kind: 'text', value: 'wrong' })).toMatchObject({ status: 'rejected' })
  expect(current()).toBe(expected)
})

it('cuts and pastes an exact inline frame leaf and sends only its style to the live frame', async () => {
  const child = '<p>原文</p><p>不要改</p>'
  const twin = '<iframe id="other" srcdoc="' + child + '"></iframe>'
  const entry = '<html><body><p>原文</p>' + twin + '<iframe id="chosen" srcdoc="' + child + '"></iframe></body></html>'
  const { current, edit, session } = await draft(entry)
  const target = (baseline: string, route = '/id:chosen') => ({ ...paragraph, rawText: baseline, scriptCreated: true, authoring: {
    authorKey: 'inline', record: { kind: 'text' as const, overrides: {}, scope: { 'html:frame': route },
      binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], baseline } },
  } })
  expect(await edit(target('原文', '/id:missing'), { kind: 'text', value: '错误' })).toMatchObject({ status: 'rejected' })
  expect(current()).toBe(entry)
  expect(await edit(target('原文'), { kind: 'text', value: '' })).toMatchObject({ status: 'applied' })
  expect(await edit(target(''), { kind: 'text', value: 'A & B' })).toMatchObject({ status: 'applied' })
  const before = current()
  expect(await edit(target('A & B', '/html:0/body:1/iframe:2'), { kind: 'style', patch: { color: 'red' } })).toMatchObject({ status: 'applied' })
  expect(current()).toContain('<body><p>原文</p>' + twin)
  expect(readHtmlAuthoringRecords(current())).toEqual({})
  const dom = new JSDOM(current())
  try {
    const html = dom.window.document.querySelector<HTMLIFrameElement>('#chosen')!.srcdoc
    expect(html).toBe('<p style="color: red;">A &amp; B</p><p>不要改</p>')
  } finally { dom.window.close() }
  const change = sourceElementStyleChange(new HtmlSourceAnalysis(before), new HtmlSourceAnalysis(current()))
  expect(change?.framePaths?.[0]?.at(-1)).toMatchObject({ name: 'iframe', index: 2 })
  expect(change?.domPath.at(-1)).toMatchObject({ name: 'p', index: 0 })
  expect(session.read().undoDepth).toBe(3)
})
