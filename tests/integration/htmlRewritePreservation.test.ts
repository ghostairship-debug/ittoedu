// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { mapAcknowledgedRange, type SourceSplice } from '../../src/core/tools/ToolReadCoverage'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { analyzeHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { applyDirectEdit } from '../../src/shared/html/v2/directEditFacade'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import type { DocumentOperation, DocumentSnapshot } from '../../src/shared/workbench/document'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { legacyHtml } from '../helpers/legacyHtml'

const roots: string[] = []
const hosts: DocumentHostService[] = []
function openHost(home: string) {
  const host = new DocumentHostService(home)
  hosts.push(host)
  return host
}
afterEach(async () => {
  for (const host of hosts.splice(0)) await closeTestDocuments(host)
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`
const original = page('<h1 id="title">旧标题</h1>')
const geometry = { translateX: 42, translateY: 8 }, style = { color: 'teal' }
const heading: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
  { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'heading' } }], textIndex: 0, baseline: '旧标题' },
  overrides: { text: '老师的标题', geometry, style } }
const anchored = original.replace('id="title"', 'id="title" data-cw-author-key="heading"')
// An old input and a new edit are different documents. Only a historical
// fixture contains a player. All successful writes must work without one.
const authored = legacyHtml(anchored, { heading })
const currentEdit = patchHtmlAuthoringRecords(anchored, { heading })

function expectNative(source: string) {
  expect(replayScriptBytes(source)).toBe(0)
  expect(readHtmlAuthoringRecords(source)).toEqual({})
  expect(source).not.toMatch(/cw-text:|cw-sink|cw-html-authoring-|data-cw-author-key|domTextOverrides/)
}

async function fixture(source: string) {
  const root = await mkdtemp(join(tmpdir(), 'html-rewrite-'))
  roots.push(root)
  const workspaceRoot = join(root, 'workspace'), path = join(workspaceRoot, 'lesson.html')
  await mkdir(workspaceRoot)
  await writeFile(path, source)
  const host = openHost(join(root, 'journal'))
  const context = { runId: randomUUID(), workspaceRoot, permission: 'workspace' as const }
  return { host, path, context }
}

const caption = 'Morning / East'
const markup = '<aside class="ticket"><strong>' + caption + '</strong></aside>'
function program(code: string) {
  return page('<main id="stage"></main><script>' + code + '</script>')
}
function observe(html: string, selector: string) {
  const { window } = new JSDOM(markTextOrigins(html), { runScripts: 'dangerously' })
  const editor = createDomAuthoring(window.document.documentElement, { records: () => ({}) })
  try {
    const spot = editor.describe(window.document.querySelector(selector)!.firstChild!)!
    return { authorKey: spot.authorKey, record: spot.record }
  } finally { editor.dispose(); window.close() }
}
function rewrite(before: string, oldText: string, newText: string) {
  const from = before.indexOf(oldText)
  expect(from).toBeGreaterThanOrEqual(0)
  return reconcileHtmlRewrite(before, before.replace(oldText, newText), { from, to: from + oldText.length })
}
const ticket: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path: [
  { tag: 'body', index: 1 }, { tag: 'main', index: 0, attributes: { id: 'stage' } },
  { tag: 'aside', index: 1, attributes: { class: 'ticket' } }, { tag: 'strong', index: 0 },
], textIndex: 0, baseline: caption }, overrides: { text: 'Morning / South' } }

it('keeps a human edit on the same generated text after a local author patch, redraw and second human edit', async () => {
  const styled = markup.replace('<strong>', '<strong style="color:teal">')
  const html = program('const draw = title => `<h2>${title}</h2>' + styled + '`; document.getElementById("stage").innerHTML=draw("A")')
  const source = patchHtmlAuthoringRecords(html, { label: { ...observe(html, 'strong').record, overrides: ticket.overrides } })
  expectNative(source)
  const { host, path, context } = await fixture(source)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  await host.agentFiles.execute(context, 'file.patch', { path, oldText: 'Morning', newText: 'Afternoon' }, randomUUID())
  const result = sourceOf(session.read())
  expect(result).toContain(styled.replace(caption, 'Afternoon / South'))
  expect(session.read().undoDepth).toBe(1)
  expectNative(result)
  const { window } = new JSDOM(result, { runScripts: 'dangerously' })
  try {
    for (let i = 0; i < 2; i++) {
      const label = window.document.querySelector('strong')!
      expect(label.textContent).toBe('Afternoon / South')
      expect(label.style.color).toBe('teal')
      window.eval('document.getElementById("stage").innerHTML=draw("B")')
    }
  } finally { window.close() }
  const authoring = observe(result, 'strong')
  expect(authoring.record.binding.baseline).toBe('Afternoon / South')
  const drafts = new HtmlTextDrafts()
  drafts.restore([{ original: 'Afternoon / South', value: 'Afternoon / North', source: result, from: 0, to: 0, authoring }])
  const saved = drafts.prepare(result)
  expect(saved.ready).toBe(true)
  expect(saved.source).toContain(styled.replace(caption, 'Afternoon / North'))
  expectNative(saved.source)
  drafts.reconcile(saved.source)
  expect(drafts.read()).toEqual([])
})

it('retains unplaced edits as recoverable input when a script change cannot identify their producer', () => {
  for (const content of [
    '// ' + markup,
    "const label = '" + caption + "'",
    'const example = "' + caption + '"; const draw = `' + markup + '`',
    'const draw = `' + markup.replace('ticket', 'other') + '`',
    'const draw = `' + markup.replace('<aside ', '<aside id="other" ') + '`',
    'const draw = `' + markup.replace('<aside ', '<aside data-item-id="other" ') + '`',
    'const draw = `' + markup + '`; const other = "Afternoon / East"',
  ]) {
    const before = legacyHtml(program(content), { label: ticket })
    expect(() => rewrite(before, 'Morning', 'Afternoon'), content).toThrow(UnresolvedHtmlAuthoringEdit)
    expect(readHtmlAuthoringRecords(before).label).toEqual(ticket)
  }
})

it('never moves a human edit to the other row when a matching unused template changes', () => {
  const code = 'const example = `' + markup + '`; const row = time => `' + markup.replace('Morning', '${time}') + '`;'
    + 'document.getElementById("stage").innerHTML = "<h2>A</h2>" + row("Morning") + row("Afternoon")'
  const before = legacyHtml(program(code), { label: ticket })
  expect(() => rewrite(before, 'Morning', 'Afternoon')).toThrow(UnresolvedHtmlAuthoringEdit)
  const { source, authoringRecords } = analyzeHtmlAuthoringRecords(before)
  const dom = new JSDOM(source, { runScripts: 'dangerously' })
  const root = dom.window.document
  const consumer = createDomAuthoring(root.documentElement, { records: () => authoringRecords })
  try {
    expect(Array.from(root.querySelectorAll('strong'), node => node.textContent)).toEqual(['Morning / South', 'Afternoon / East'])
  } finally { consumer.dispose(); dom.window.close() }
})

function switchable(replacement: string, withClass: boolean, direct = false) {
  const field = '<p' + (withClass ? ' class="show"' : '') + '>Morning / East</p>'
  const source = page('<main></main><div></div><script>' + replacement.replace('FIELD', field) + '</script>')
  const before = legacyHtml(source, {
    show: { kind: 'text', binding: { kind: 'dom', baseline: caption, textIndex: 0, path: [
      { tag: 'body', index: 1 }, { tag: 'main', index: 0 },
      { tag: 'p', index: 0, ...(withClass && { attributes: { class: 'show' } }) },
    ] }, overrides: { text: 'Morning / South' } },
  })
  const update = () => rewrite(before, caption, 'Evening / East')
  if (!direct) expect(update).toThrow(UnresolvedHtmlAuthoringEdit)
  const recovered = direct ? update().source : before
  if (direct) expectNative(recovered)
  const { source: html, authoringRecords: records } = analyzeHtmlAuthoringRecords(recovered)
  const dom = new JSDOM(html, { runScripts: 'dangerously' })
  const root = dom.window.document
  const author = createDomAuthoring(root.documentElement, { records: () => records })
  try {
    const initial = root.querySelector('main p')!.textContent
    dom.window.change?.()
    author.refresh()
    return { initial, switched: root.querySelector('main p')!.textContent, record: records.show }
  } finally { author.dispose(); dom.window.close() }
}

it.each([
  "const spare='FIELD';",
  "const spare=()=>'FIELD';",
  "const spare=()=>'FIELD'; document.querySelector('div').innerHTML=spare();",
  "document.querySelector('div').innerHTML='FIELD';",
  "const spare='FIELD'; document.querySelector('div').innerHTML=spare;",
])('does not give a different scene the override from an unused or unrelated template (%s)', writer => {
  const result = switchable(writer + `const row=t=>'<p class="show">'+t+' / East</p>'
    document.querySelector('main').innerHTML=row('Morn'+'ing')
    function change(){document.querySelector('main').innerHTML=row('Evening')}`, true)
  expect(result.initial).toBe('Morning / South')
  expect(result.switched).toBe('Evening / East')
  expect(result.record.binding.textRevision).toBeUndefined()
})

it.each([false, true])('does not give a different scene the override from an unused return (class %s)', style => {
  const result = switchable(`function card(t) {
    if (t === 'promo') return 'FIELD'
    return '<p${style ? ' class="show"' : ''}>'+t+' / East</p>'
  }
  function show(t){ document.querySelector('main').innerHTML=card(t) }
  show('Morning')
  function change(){show('Evening')}`, style)
  expect(result.initial).toBe('Morning / South')
  expect(result.switched).toBe('Evening / East')
})

it('does not give a different scene the override from the other conditional result', () => {
  const result = switchable(`function show(t){
    document.querySelector('main').innerHTML=t === 'promo' ? 'FIELD' : '<p class="show">'+t+' / East</p>'
  }
  show('Morning')
  function change(){show('Evening')}`, true)
  expect(result.initial).toBe('Morning / South')
  expect(result.switched).toBe('Evening / East')
})

it.each([
  "document.querySelector('main').innerHTML='FIELD'",
  "const offer='FIELD'; const target=document.querySelector('main');target.innerHTML=offer",
])('follows a direct program write to the observed anonymous label (%s)', code => {
  const result = switchable(code, false, true)
  expect(result.switched).toBe('Evening / South')
})

it('rejects a competing program edit and adopts a matching human edit without losing style', () => {
  const content = "document.getElementById('stage').innerHTML='<h2>A</h2>" + markup + "'"
  const source = program(content).replace('<head>', '<head><style>.ticket strong{color:teal}</style>')
  const before = legacyHtml(source, { label: ticket })
  expect(() => rewrite(before, 'East', 'West')).toThrow(/转接/)
  expect(readHtmlAuthoringRecords(before).label).toEqual(ticket)
  const adopted = rewrite(before, 'East', 'South')
  expectNative(adopted.source)
  expect(adopted.source).toBe(source.replace('East', 'South'))
  expect(adopted.notice).toBeUndefined()
})

it('carries the selected text origin through preview, a separate title edit and a redraw in the same container', async () => {
  const html = page('<main></main><code></code><script>'
    + 'const example = "<p>Morning / East</p>"; document.querySelector("code").textContent=example;'
    + 'function draw(){document.querySelector("main").innerHTML="<p>Morning / East</p><b>Seats</b>"}draw()'
    + '</script>')
  const label = { ...observe(html, 'p').record, overrides: { text: 'Morning / South' } }
  const other = { ...observe(html, 'b').record, overrides: { text: 'Tables' } }
  expect(label.binding.textOrigin).toBeTruthy()
  const before = legacyHtml(html, { label, other })
  const from = before.indexOf('Morning', before.indexOf('function draw'))
  const after = reconcileHtmlRewrite(before, before.slice(0, from) + 'Afternoon' + before.slice(from + 7), { from, to: from + 7 })
  const result = reconcileHtmlRewrite(after.source, after.source.replace('<head>', '<head><title>Tickets</title>'))
  expectNative(result.source)
  const rendered = new JSDOM(result.source, { runScripts: 'dangerously' })
  const root = rendered.window.document
  try {
    expect(root.querySelector('title')!.textContent).toBe('Tickets')
    expect(root.querySelector('code')!.textContent).toBe('<p>Morning / East</p>')
    expect(root.querySelector('b')!.textContent).toBe('Tables')
    const field = root.querySelector('p')!
    expect(field.textContent).toBe('Afternoon / South')
    field.textContent = 'Afternoon / East'
    expect(field.textContent).toBe('Afternoon / East')
    rendered.window.draw()
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / South')
    root.querySelector('p')!.firstChild!.replaceWith(root.createTextNode('Afternoon / East'))
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
    rendered.window.draw()
    root.querySelector('p')!.firstChild!.nodeValue = 'Afternoon / East'
    await new Promise(resolve => setImmediate(resolve))
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
  } finally { rendered.window.close() }
})

it('keeps an unverified saved revision recoverable without authorizing it on another scene', () => {
  const html = page('<main><p>Afternoon / East</p></main>')
  const binding = { kind: 'dom' as const, baseline: caption, textIndex: 0, path: [
    { tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'p', index: 0 },
  ], textRevision: { baseline: 'Afternoon / East', text: 'Afternoon / South' } }
  const saved = legacyHtml(html, { label: { kind: 'text', binding, overrides: { text: 'Morning / South' } } })
  expect(() => rewrite(saved, '<main>', '<main class="new">')).toThrow(UnresolvedHtmlAuthoringEdit)
  const records = readHtmlAuthoringRecords(saved)
  const dom = new JSDOM(saved), root = dom.window.document
  const consumer = createDomAuthoring(root.documentElement, { records: () => records })
  try {
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
    expect(records.label!.binding.textRevision).toEqual(binding.textRevision)
    root.querySelector('p')!.textContent = caption
    consumer.refresh()
    expect(root.querySelector('p')!.textContent).toBe(caption)
  } finally { consumer.dispose(); dom.window.close() }
})

it('keeps a shared producer intact until its HTML sink is separated from plain-text consumers', () => {
  const html = page('<main></main><code></code><script>const make=()=>"<p>Morning / East</p>";'
    + 'document.querySelector("main").innerHTML=make();document.querySelector("code").textContent=make();'
    + 'function change(){document.querySelector("main").innerHTML=make()}</script>')
  const authoring = observe(html, 'p')
  const target = { kind: 'text' as const, hit: { tag: 'p', rawText: caption }, record: authoring.record }
  const direct = applyDirectEdit(html, target, 'Morning / South')
  expect(direct).toMatchObject({ status: 'rejected', level: 'L3', source: html })
  const drafts = new HtmlTextDrafts()
  drafts.restore([{ original: caption, value: 'Morning / South', source: html, from: 0, to: 0, authoring }])
  expect(drafts.prepare(html)).toEqual({ ready: false, source: html })
  expect(drafts.read()).toMatchObject([{ value: 'Morning / South', source: html, issue: expect.stringContaining('源码') }])
  // The author separates the first HTML sink. Resolve the live hit again
  // before applying the retained change, then edit the source offline.
  const split = html.replace('innerHTML=make()', 'innerHTML="<p>Morning / East</p>"')
  const next = applyDirectEdit(split, { ...target, record: observe(split, 'p').record }, drafts.read()[0]!.value)
  expect(next.status).toBe('applied')
  const updated = rewrite(next.source, 'Morning / South', 'Afternoon / South').source
  for (const [source, time] of [[next.source, 'Morning'], [updated, 'Afternoon']] as const) {
    expectNative(source)
    const dom = new JSDOM(source, { runScripts: 'dangerously' })
    const root = dom.window.document
    try {
      expect(root.querySelector('code')!.textContent).toBe('<p>Morning / East</p>')
      expect(root.querySelector('p')!.textContent).toBe(time + ' / South')
      dom.window.change()
      expect(root.querySelector('p')!.textContent).toBe(caption)
    } finally { dom.window.close() }
  }
})

function headings(source: string) {
  const dom = new JSDOM(source)
  try {
    return [...dom.window.document.querySelectorAll('h1')].map(node => ({
      text: node.textContent, color: node.style.color, translate: node.style.translate,
    }))
  } finally { dom.window.close() }
}
function sourceOf(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'text') throw new Error('Expected HTML source')
  return snapshot.model.source
}
function expectRewritten(source: string, title = '新标题 & 问题') {
  expectNative(source)
  expect(headings(source)).toEqual([{ text: title, color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
}

it.each([
  { returned: '\n  旧标题 \t', visible: '老师的标题', conflict: false },
  { returned: '讨论题', visible: '老师的标题', conflict: true },
  { returned: '旧标题 · 第二场', visible: '老师的标题 · 第二场', conflict: false },
  { returned: '老师的标题', visible: '老师的标题', conflict: false },
])('merges an ordinary whole-page response over unsaved edits ($returned)', async ({ returned, visible, conflict }) => {
  const { host, path, context } = await fixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId)
  expect(await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: authored } } })).toMatchObject({ status: 'applied' })
  const target = { kind: 'markdown-range' as const, from: 0, to: authored.length }
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [target] }],
    contentOutput: { kind: 'content', documentId, target } })
  const content = page(`<p>先思考</p><h1 id="title">${returned}</h1>`)
  const result = await host.tools.execute(context.runId, randomUUID(), { name: 'text.replace', input: { content } })
  if (conflict) {
    expect(result).toMatchObject({ kind: 'error', message: expect.stringMatching(/#title.*转接/) })
    expect(sourceOf(session.read())).toBe(authored)
    expect(session.read().undoDepth).toBe(1)
    expect(await readFile(path, 'utf8')).toBe(original)
    return
  }
  expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const updated = sourceOf(session.read())
  expect(updated).toContain('<p>先思考</p>')
  expectRewritten(updated, visible)
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2 })
  expect(await readFile(path, 'utf8')).toBe(original)
  await host.internalAPI.save(documentId)
  const cold = openHost(join(context.workspaceRoot, 'cold-journal'))
  expect(headings(sourceOf(await cold.open(path)))).toEqual(headings(updated))
})

it('keeps the unsaved position and style through an open-file rewrite, undo and redo', async () => {
  const { host, path, context } = await fixture(original)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  const human = async (mutation: DocumentOperation['mutation']) => {
    const { epoch, revision } = session.read()
    expect(await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human', mutation }))
      .toMatchObject({ status: 'applied' })
  }
  await human({ type: 'command', command: { type: 'markdown.replace', source: authored } })
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const snapshot = (await host.agentFiles.execute(context, 'file.read', { path, limit: 64 }, randomUUID())).data as {
    text: string; authorView: string; version: string; nextCursor: string }
  expect(snapshot.text).toBe(authored.slice(0, 64))
  expect(snapshot.authorView).toContain('view:"author"')
  await expect(host.agentFiles.execute(context, 'file.read', { path, view: 'author', cursor: snapshot.nextCursor }, randomUUID()))
    .rejects.toThrow('分页')
  const author = (await host.agentFiles.execute(context, 'file.read', { path, view: 'author', limit: 32 }, randomUUID())).data as {
    text: string; version: string; nextCursor: string }
  expect(author).toMatchObject({ dirty: true, version: snapshot.version,
    authoring: { edits: [{ key: 'heading', baseline: '旧标题', text: '老师的标题', geometry, style }], rawLength: authored.length } })
  const next = (await host.agentFiles.execute(context, 'file.read', { path, cursor: author.nextCursor }, randomUUID())).data as {
    text: string; truncated: boolean }
  expect(next.truncated).toBe(false)
  const source = author.text + next.text
  expect(source).toBe(original.replace('id="title"', 'id="title" data-cw-author-key="heading"'))
  const result = await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace',
    expectedVersion: author.version, content: page('<p>先思考</p><h1 id="title">新标题 &amp; 问题</h1>') }, randomUUID())
  expect(result.data).toMatchObject({ saved: false, dirty: true })
  await expect(host.agentFiles.execute(context, 'file.read', { path, cursor: author.nextCursor }, randomUUID())).rejects.toThrow('版本已改变')
  expect(session.read().undoDepth).toBe(2)
  expectRewritten(sourceOf(session.read()))
  expect(await readFile(path, 'utf8')).toBe(original)
  await human({ type: 'undo' })
  expect(sourceOf(session.read())).toBe(authored)
  expectRewritten(patchHtmlAuthoringRecords(authored, readHtmlAuthoringRecords(authored)), '老师的标题')
  await human({ type: 'redo' })
  expectRewritten(sourceOf(session.read()))
})

it('refreshes the existing title binding when file.patch changes just the closed page text', async () => {
  const { host, path, context } = await fixture(authored)
  const { data } = await host.agentFiles.execute(context, 'file.read', { path, view: 'author' }, randomUUID())
  expect(data).toMatchObject({ text: expect.stringContaining('>旧标题</h1>'), dirty: false, truncated: false })
  const result = await host.agentFiles.execute(context, 'file.patch', { path, expectedVersion: (data as { version: string }).version,
    oldText: '>旧标题</h1>', newText: '>新标题 &amp; 问题</h1>' }, randomUUID())
  expect(result.data).toMatchObject({ saved: true, dirty: false })
  expectRewritten(sourceOf(await host.open(path)))
})

it('keeps a manual title when even an explicit file replacement only adds a trailing space', async () => {
  const heading = readHtmlAuthoringRecords(authored).heading
  const source = legacyHtml(original, { heading: { ...heading, binding: { ...heading.binding,
    path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }] } } })
  const { host, path, context } = await fixture(source)
  const content = page('<h1 id="title">旧标题 </h1>')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  const saved = await readFile(path, 'utf8')
  expectNative(saved)
  expect(headings(saved)).toEqual([{ text: '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
})

it('maps the open title range through its local patch and removal of the legacy records', async () => {
  const { host, path, context } = await fixture(authored)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const oldText = '旧标题', newText = '新标题 &amp; 问题'
  const from = authored.indexOf(`>${oldText}</h1>`) + 1, range = { from, to: from + oldText.length }
  const changes: SourceSplice[] = []
  const off = session.subscribeCommits(({ operation }) => changes.push(...operation.textChanges?.source ?? []))
  try {
    await host.agentFiles.execute(context, 'file.patch', { path, oldText, newText, range }, randomUUID())
  } finally { off() }
  const updated = sourceOf(session.read())
  expectRewritten(updated)
  expect(session.read().undoDepth).toBe(1)
  const mapped = mapAcknowledgedRange(range, changes)
  expect(updated.slice(mapped.from, mapped.to)).toBe(newText)
})

it.each(['line', 'document'])('distinguishes unchanged patch context from a whole-page edit (%s)', async scope => {
  const line = '\n<h1 id="title" data-cw-author-key="heading">旧标题</h1>\n'
  const draft = legacyHtml(page(line), readHtmlAuthoringRecords(authored))
  const { host, path, context } = await fixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId)
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const oldText = scope === 'line' ? line : draft
  const result = host.agentFiles.execute(context, 'file.patch', { path, oldText,
    newText: oldText.replace(line, line.replace('旧标题', '讨论题')) }, randomUUID())
  if (scope === 'document') {
    await expect(result).rejects.toThrow(/#title.*转接/)
    expect(sourceOf(session.read())).toBe(draft)
    expect(await readFile(path, 'utf8')).toBe(original)
    return
  }
  await expect(result).resolves.toMatchObject({ data: { status: 'applied', dirty: true } })
  expectRewritten(sourceOf(session.read()), '讨论题')
  await host.internalAPI.save(documentId)
  const cold = openHost(join(context.workspaceRoot, 'cold-journal'))
  expectRewritten(sourceOf(await cold.open(path)), '讨论题')
})

it('retains the region, class and data identity after an ordinary id replaces a software anchor', async () => {
  const heading = readHtmlAuthoringRecords(authored).heading
  const source = legacyHtml(page('<main id="news"><h1 id="title" class="big" data-id="q1" data-cw-author-key="heading">旧标题</h1></main>'), {
    heading: { ...heading, scope: { 'dom:0:data-id': 'q1' }, binding: { ...heading.binding,
      path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 }, heading.binding.path[1]] } },
  })
  const { host, path, context } = await fixture(source)
  const content = page('<main id="news"><div><h1 id="title" class="big" data-id="q1">新标题 &amp; 问题</h1></div></main>')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  expectRewritten(await readFile(path, 'utf8'))
})

it('blocks an unplaced hand edit without overwriting either lookalike on disk', async () => {
  const { host, path, context } = await fixture(authored)
  const content = page('<h1>旧标题</h1><h1>旧标题</h1>')
  await expect(host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID()))
    .rejects.toThrow(/#title.*转接/)
  expect(await readFile(path, 'utf8')).toBe(authored)
  const plain = { text: '旧标题', color: '', translate: '' }
  expect(headings(content)).toEqual([plain, plain])
})

it('allows a corrected proposal to recover the title after a failed unplaced rewrite', async () => {
  const { host, path, context } = await fixture(authored)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const content = page('<h1>旧标题</h1><h1>旧标题</h1>')
  await expect(host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID()))
    .rejects.toThrow(/#title.*转接/)
  expect(sourceOf(session.read())).toBe(authored)
  expect(session.read().undoDepth).toBe(0)
  const corrected = content.replace('</h1><h1>', '</h1><h1 id="title">')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content: corrected }, randomUUID())
  expectNative(sourceOf(session.read()))
  expect(headings(sourceOf(session.read()))).toEqual([{ text: '旧标题', color: '', translate: '' },
    { text: '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
  expect(await readFile(path, 'utf8')).toBe(authored)
})

it('drops an empty legacy player on file.patch and keeps ordinary document JSON', async () => {
  const data = '<script type="application/json" id="example">{"text":"示例"}</script>'
  const { host, path, context } = await fixture(legacyHtml(original + data, {}))
  await host.agentFiles.execute(context, 'file.patch', { path, oldText: '旧标题', newText: '课堂练习' }, randomUUID())
  const result = await readFile(path, 'utf8')
  expect(result).toBe(original.replace('旧标题', '课堂练习') + data)
  expectNative(result)
})

it('supports renaming a unique id when the authoring anchor still identifies that single heading', () => {
  const renamed = anchored.replace('id="title"', 'id="schedule"')
  const result = reconcileHtmlRewrite(authored, renamed).source
  expect(result).toContain('id="schedule"')
  expectRewritten(result, '老师的标题')
})

it('rejects reused or ambiguous ids even after a later proposal', () => {
  for (const body of [
    '<main id="other"><h1 id="title">旧标题</h1></main>',
    '<h1 id="title" data-id="other">旧标题</h1>',
    '<h1 id="title" data-cw-author-key="other">旧标题</h1>',
    '<h1 id="title">旧标题</h1><h1 id="other" data-cw-author-key="heading">旧标题</h1>',
    '<h1 id="title">旧标题</h1><span id="title"></span>',
    '<h1 id="title">不同标题</h1>',
  ]) {
    expect(() => reconcileHtmlRewrite(authored, page(body)), body).toThrow(UnresolvedHtmlAuthoringEdit)
    expect(() => reconcileHtmlRewrite(authored, page(body + '<p>另加说明</p>')), body).toThrow(UnresolvedHtmlAuthoringEdit)
    expect(readHtmlAuthoringRecords(authored).heading).toEqual(heading)
  }
})

it('keeps a prior drag additive when an author adds a base translation with file.patch', async () => {
  const source = legacyHtml(anchored, { heading: { ...heading, overrides: { geometry } } })
  const { host, path, context } = await fixture(source)
  const edit = await host.agentFiles.execute(context, 'file.patch', { path, oldText: '<head>',
    newText: '<head><style>h1{translate:11px 6px}</style>' }, randomUUID())
  expect(edit.data).toMatchObject({ saved: true })
  const saved = await readFile(path, 'utf8')
  expectNative(saved)
  expect(saved).toContain('h1{translate:11px 6px}')
  expect(headings(saved)).toEqual([{ text: '旧标题', color: '', translate: '53px 14px' }])
})

it.each(['merge', 'conflict'])('keeps an unsaved native hand edit on a file.write based on an earlier read (%s)', async mode => {
  const { host, path, context } = await fixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const read = await host.agentFiles.execute(context, 'file.read', { path }, randomUUID())
  expect(read.data).toMatchObject({ text: original })
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: currentEdit } } })
  const proposed = original.replace('<body>', '<body><p>先思考</p>').replace('旧标题', mode === 'merge' ? '旧标题 · 第二场' : '讨论题')
  const result = host.agentFiles.execute({ ...context, sourceBasis: () => revision }, 'file.write',
    { path, mode: 'replace', content: proposed }, randomUUID())
  if (mode === 'conflict') {
    await expect(result).rejects.toThrow(/同处已修改/)
    expect(sourceOf(session.read())).toBe(currentEdit)
    expect(session.read().undoDepth).toBe(1)
  } else {
    await expect(result).resolves.toMatchObject({ data: { status: 'applied', saved: false, dirty: true } })
    expectRewritten(sourceOf(session.read()), '老师的标题 · 第二场')
    expect(sourceOf(session.read())).toContain('<p>先思考</p>')
    expect(session.read().undoDepth).toBe(2)
  }
  expect(await readFile(path, 'utf8')).toBe(original)
})

it('keeps the edited number on disk when an earlier file.write changes its sign', async () => {
  const input = '<!doctype html><input id="score" type="number" value="-20"><p>Score</p>'
  const { host, path, context } = await fixture(input)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId), human = input.replace('-20', '-80')
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  await host.agentFiles.execute(context, 'file.read', { path, view: 'author' }, randomUUID())
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  await expect(host.agentFiles.execute({ ...context, sourceBasis: () => revision }, 'file.write',
    { path, mode: 'replace', content: input.replace('-20', '20') }, randomUUID())).rejects.toThrow(/同处已修改/)
  expect(sourceOf(session.read())).toBe(human)
  await host.internalAPI.save(documentId)
  expect(await readFile(path, 'utf8')).toBe(human)
})

it('retains a competing manual source edit when an author patches the earlier text', async () => {
  const { host, path, context } = await fixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: currentEdit } } })
  const patch = (oldText: string, newText: string) => host.agentFiles.execute({ ...context, sourceBasis: () => revision },
    'file.patch', { path, oldText, newText }, randomUUID())
  await expect(patch('旧标题', '讨论题')).rejects.toThrow()
  expect(sourceOf(session.read())).toBe(currentEdit)
  await expect(patch('<head>', '<head><title>新标题</title>')).resolves.toMatchObject({ data: { status: 'applied' } })
  expect(sourceOf(session.read())).toBe(currentEdit.replace('<head>', '<head><title>新标题</title>'))
  expect(await readFile(path, 'utf8')).toBe(original)
})

it('captures the migrated heading in the offline build without modifying either input', async () => {
  const { host, path, context } = await fixture(authored)
  const { documentId, epoch, revision, binding } = await host.open(path)
  const dist = join(context.workspaceRoot, 'dist')
  await mkdir(dist)
  const buildPath = join(dist, 'index.html')
  const build = original.replace('<body>', '<body><p>编译产物</p>')
  await writeFile(buildPath, build)
  const snapshot = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
    bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null }, buildPath)
  expectRewritten(snapshot.text, '老师的标题')
  expectRewritten(snapshot.closure.html, '老师的标题')
  expect(snapshot.closure.html).toContain('<p>编译产物</p>')
  expect(await readFile(buildPath, 'utf8')).toBe(build)
  expect(await readFile(path, 'utf8')).toBe(authored)
})
