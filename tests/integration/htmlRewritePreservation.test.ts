// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { createDomAuthoring } from '../../src/components/web/authoringDom'
import { mapAcknowledgedRange, type SourceSplice } from '../../src/core/tools/ToolReadCoverage'
import { prepareHtmlAuthoring } from '../../src/main/workbench/contentApply/applyService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_CONSUMER_ID, patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentOperation, DocumentSnapshot } from '../../src/shared/workbench/document'

const { JSDOM } = require('jsdom') as { JSDOM: new (html: string, options?: { runScripts: 'dangerously' }) => { window: { document: Document; change?(): void; close(): void } } }
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`
const original = page('<h1 id="title">旧标题</h1>')
const geometry = { translateX: 42, translateY: 8 }, style = { color: 'teal' }
// Static dragging persists just the software anchor in the binding. The actual id stays in the HTML.
const authored = patchHtmlAuthoringRecords(original.replace('id="title"', 'id="title" data-cw-author-key="heading"'), {
  heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
    { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'heading' } }], textIndex: 0, baseline: '旧标题' },
    overrides: { text: '老师的标题', geometry, style } },
})

async function fixture(source: string) {
  const root = await mkdtemp(join(tmpdir(), 'html-rewrite-'))
  roots.push(root)
  const workspaceRoot = join(root, 'workspace'), path = join(workspaceRoot, 'lesson.html')
  await mkdir(workspaceRoot)
  await writeFile(path, source)
  const host = new DocumentHostService(join(root, 'journal'))
  const context = { runId: randomUUID(), workspaceRoot, permission: 'workspace' as const }
  return { host, path, context }
}

const caption = 'Morning / East'
const markup = '<aside class="ticket"><strong>' + caption + '</strong></aside>'
const dynamic = (content: string) => patchHtmlAuthoringRecords(page('<main id="stage"></main><script>' + content + '</script>'), {
  label: { kind: 'text', binding: { kind: 'dom', path: [
    { tag: 'body', index: 1 }, { tag: 'main', index: 0, attributes: { id: 'stage' } },
    { tag: 'aside', index: 1, attributes: { class: 'ticket' } }, { tag: 'strong', index: 0 },
  ], textIndex: 0, baseline: caption }, overrides: { text: 'Morning / South', style } },
})

it('keeps a human edit on the same generated text after a local author patch and redraw', async () => {
  const source = dynamic('const draw = title => `<h2>${title}</h2>' + markup + '`; document.getElementById("stage").innerHTML=draw("A")')
  const { host, path, context } = await fixture(source)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  await host.agentFiles.execute(context, 'file.patch', { path, oldText: 'Morning', newText: 'Afternoon' }, randomUUID())
  const result = sourceOf(session.read())
  const records = readHtmlAuthoringRecords(result)
  expect(result).toContain(markup.replace('Morning', 'Afternoon'))
  expect(session.read().undoDepth).toBe(1)
  const dom = new JSDOM(result), root = dom.window.document
  const render = () => { root.querySelector('main')!.innerHTML = '<h2>A</h2>' + markup.replace('Morning', 'Afternoon') }
  render()
  const consumer = createDomAuthoring(root.documentElement, { records: () => records })
  try {
    for (let i = 0; i < 2; i++) {
      const label = root.querySelector('strong')!
      expect(label.textContent).toBe('Afternoon / South')
      expect(label.style.color).toBe('teal')
      const observed = consumer.describe(label.firstChild!)!
      expect(observed.initialValue).toBe('Afternoon / South')
      expect(observed.record.binding.baseline).toBe('Afternoon / East')
      if (!i) {
        const drafts = new HtmlTextDrafts()
        drafts.restore([{ original: observed.initialValue, value: 'Afternoon / North', source: result,
          from: 0, to: 0, authoring: { authorKey: observed.authorKey, record: observed.record } }])
        const saved = drafts.prepare(result)
        expect(saved.ready).toBe(true)
        const edited = readHtmlAuthoringRecords(saved.source).label
        expect(edited?.binding.baseline).toBe('Afternoon / East')
        expect(edited?.binding.textRevision).toBeUndefined()
        expect(edited?.overrides).toEqual({ text: 'Afternoon / North', style })
        drafts.reconcile(saved.source)
        expect(drafts.read()).toEqual([])
      }
      render(); consumer.refresh()
    }
  } finally { consumer.dispose(); dom.window.close() }
})

function patchLabel(content: string, oldText: string, newText: string) {
  const source = dynamic(content)
  const from = source.indexOf(oldText)
  const result = reconcileHtmlRewrite(source, source.replace(oldText, newText), { from, to: from + oldText.length })
  return { record: readHtmlAuthoringRecords(result.source).label, notice: result.notice }
}

it('leaves the original record alone for unrelated or ambiguous script text', () => {
  for (const content of [
    '// ' + markup,
    "const label = '" + caption + "'",
    'const example = "' + caption + '"; const draw = `' + markup + '`',
    'const draw = `' + markup.replace('ticket', 'other') + '`',
    'const draw = `' + markup.replace('<aside ', '<aside id="other" ') + '`',
    'const draw = `' + markup.replace('<aside ', '<aside data-item-id="other" ') + '`',
    'const draw = `' + markup + '`; const other = "Afternoon / East"',
  ]) {
    const { record } = patchLabel(content, 'Morning', 'Afternoon')
    expect(record?.binding.textRevision, content).toBeUndefined()
    expect(record?.binding.baseline, content).toBe(caption)
    expect(record?.overrides.text).toBe('Morning / South')
  }
})

it('never moves a human edit to the other row when a matching unused template changes', () => {
  const code = 'const example = `' + markup + '`; const row = time => `' + markup.replace('Morning', '${time}') + '`;'
    + 'document.getElementById("stage").innerHTML = "<h2>A</h2>" + row("Morning") + row("Afternoon")'
  const { record } = patchLabel(code, 'Morning', 'Afternoon')
  const dom = new JSDOM(page('<main id="stage"><h2>A</h2>' + markup + markup.replace('Morning', 'Afternoon') + '</main>'))
  const root = dom.window.document
  const consumer = createDomAuthoring(root.documentElement, { records: () => ({ label: record! }) })
  try {
    expect(Array.from(root.querySelectorAll('strong'), node => node.textContent)).toEqual(['Morning / South', 'Afternoon / East'])
  } finally { consumer.dispose(); dom.window.close() }
})

function switchable(replacement: string, withClass: boolean) {
  const field = '<p' + (withClass ? ' class="show"' : '') + '>Morning / East</p>'
  const source = page('<main></main><div></div><script>' + replacement.replace('FIELD', field) + '</script>')
  const before = patchHtmlAuthoringRecords(source, {
    show: { kind: 'text', binding: { kind: 'dom', baseline: caption, textIndex: 0, path: [
      { tag: 'body', index: 1 }, { tag: 'main', index: 0 },
      { tag: 'p', index: 0, ...(withClass && { attributes: { class: 'show' } }) },
    ] }, overrides: { text: 'Morning / South' } },
  })
  const from = before.indexOf(caption)
  const after = reconcileHtmlRewrite(before, before.replace(caption, 'Evening / East'), { from, to: from + caption.length })
  const records = readHtmlAuthoringRecords(after.source)
  // Run only this test's own page. Mount one authoring consumer, then let
  // the program replace the row at the same address before resolving again.
  const dom = new JSDOM(analyzeHtmlAuthoringRecords(after.source).source, { runScripts: 'dangerously' })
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
  const result = switchable(code, false)
  expect(result.switched).toBe('Evening / South')
})

it('reports competing edits and retires a matching override without losing style', () => {
  const content = "document.getElementById('stage').innerHTML='<h2>A</h2>" + markup + "'"
  const conflict = patchLabel(content, 'East', 'West')
  expect(conflict.notice).toContain('已保留手改')
  expect(conflict.record?.binding.textRevision).toEqual({ baseline: 'Morning / West', text: 'Morning / South' })
  expect(conflict.record?.overrides.text).toBe('Morning / South')
  const adopted = patchLabel(content, 'East', 'South')
  expect(adopted.notice).toBeUndefined()
  expect(adopted.record?.binding.textRevision).toEqual({ baseline: 'Morning / South' })
  expect(adopted.record?.overrides.style).toEqual(style)
})

it('carries the selected text origin through preview, a separate title edit and a redraw in the same container', async () => {
  const html = page('<main></main><code></code><script>'
    + 'const example = "<p>Morning / East</p>"; document.querySelector("code").textContent=example;'
    + 'function draw(){document.querySelector("main").innerHTML="<p>Morning / East</p><b>Seats</b>"}draw()'
    + '</script>')
  const view = new JSDOM(markTextOrigins(html), { runScripts: 'dangerously' })
  const doc = view.window.document
  const editor = createDomAuthoring(doc.documentElement, { records: () => ({}) })
  const first = editor.describe(doc.querySelector('p')!.firstChild!)!
  const second = editor.describe(doc.querySelector('b')!.firstChild!)!
  editor.dispose()
  expect(doc.querySelector('code')!.textContent).toBe('<p>Morning / East</p>')
  view.window.close()
  const label = { ...first.record, overrides: { text: 'Morning / South' } }
  const a = patchHtmlAuthoringRecords(html, { label })
  const before = patchHtmlAuthoringRecords(a, { label, other: { ...second.record, overrides: { text: 'Tables' } } })
  const from = before.indexOf('Morning', before.indexOf('function draw'))
  const after = reconcileHtmlRewrite(before, before.slice(0, from) + 'Afternoon' + before.slice(from + 7), { from, to: from + 7 })
  const result = reconcileHtmlRewrite(after.source, after.source.replace('<head>', '<head><title>Tickets</title>'))
  const { prepared, records } = await prepareHtmlAuthoring(result.source, undefined, randomUUID)
  const rendered = new JSDOM(prepared.html, { runScripts: 'dangerously' })
  const root = rendered.window.document
  const consumer = createDomAuthoring(root.documentElement, { records: () => records })
  try {
    expect(root.querySelector('b')!.textContent).toBe('Tables')
    const field = root.querySelector('p')!
    expect(field.textContent).toBe('Afternoon / South')
    field.textContent = 'Afternoon / East'
    consumer.refresh()
    expect(field.textContent).toBe('Afternoon / East')
    ;(rendered.window as unknown as { draw(): void }).draw()
    consumer.refresh()
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / South')
    root.querySelector('p')!.firstChild!.replaceWith(root.createTextNode('Afternoon / East'))
    consumer.refresh()
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
    ;(rendered.window as unknown as { draw(): void }).draw()
    consumer.refresh()
    root.querySelector('p')!.firstChild!.nodeValue = 'Afternoon / East'
    await new Promise(resolve => setImmediate(resolve))
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
  } finally { consumer.dispose(); rendered.window.close() }
})

it('keeps an unverified saved revision recoverable without authorizing it on another scene', () => {
  const html = page('<main><p>Afternoon / East</p></main>')
  const binding = { kind: 'dom' as const, baseline: caption, textIndex: 0, path: [
    { tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'p', index: 0 },
  ], textRevision: { baseline: 'Afternoon / East', text: 'Afternoon / South' } }
  const saved = patchHtmlAuthoringRecords(html, { label: { kind: 'text', binding, overrides: { text: 'Morning / South' } } })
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

it('preserves a shared producer for plain-text consumers on save and on a local source edit', async () => {
  const html = page('<main></main><code></code><script>const make=()=>"<p>Morning / East</p>";'
    + 'document.querySelector("main").innerHTML=make();document.querySelector("code").textContent=make();'
    + 'function change(){document.querySelector("main").innerHTML=make()}</script>')
  const view = new JSDOM(markTextOrigins(html), { runScripts: 'dangerously' })
  const doc = view.window.document
  const editor = createDomAuthoring(doc.documentElement, { records: () => ({}) })
  const { record } = editor.describe(doc.querySelector('p')!.firstChild!)!
  editor.dispose()
  view.window.close()
  const saved = patchHtmlAuthoringRecords(html, { label: { ...record, overrides: { text: 'Morning / South' } } })
  expect(analyzeHtmlAuthoringRecords(saved).source).toBe(html)
  const from = saved.indexOf('Morning')
  const result = reconcileHtmlRewrite(saved, saved.replace('Morning', 'Afternoon'), { from, to: from + 7 })
  const { prepared, records } = await prepareHtmlAuthoring(result.source, undefined, randomUUID)
  const imported = new JSDOM(prepared.html, { runScripts: 'dangerously' })
  const root = imported.window.document
  const consumer = createDomAuthoring(root.documentElement, { records: () => records })
  try {
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / South')
    expect(root.querySelector('code')!.textContent).toBe('<p>Afternoon / East</p>')
    imported.window.change!()
    consumer.refresh()
    expect(root.querySelector('p')!.textContent).toBe('Afternoon / East')
  } finally { consumer.dispose(); imported.window.close() }
  for (const [source, time] of [[saved, 'Morning'], [result.source, 'Afternoon']] as const) {
    const dom = new JSDOM(source, { runScripts: 'dangerously' })
    const root = dom.window.document
    try {
      expect(root.querySelector('code')!.textContent).toBe('<p>' + time + ' / East</p>')
      expect(root.querySelector('p')!.textContent).toBe(time + ' / South')
    } finally { dom.window.close() }
  }
})

function headings(source: string) {
  const dom = new JSDOM(source), records = readHtmlAuthoringRecords(source)
  const consumer = createDomAuthoring(dom.window.document.documentElement, { records: () => records })
  try {
    expect(dom.window.document.getElementById(HTML_AUTHORING_CONSUMER_ID)).toBeTruthy()
    return [...dom.window.document.querySelectorAll('h1')].map(node => ({
      text: node.textContent, color: node.style.color, translate: node.style.translate,
    }))
  } finally { consumer.dispose(); dom.window.close() }
}
function sourceOf(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'text') throw new Error('Expected HTML source')
  return snapshot.model.source
}
function expectRewritten(source: string) {
  const record = readHtmlAuthoringRecords(source).heading
  expect(record).toMatchObject({ binding: { baseline: '新标题 & 问题' }, overrides: { geometry, style } })
  expect(record.overrides).not.toHaveProperty('text')
  expect(headings(source)).toEqual([{ text: '新标题 & 问题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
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
  expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const updated = sourceOf(session.read())
  expect(updated).toContain(`<p>先思考</p><h1 id="title">${returned}</h1>`)
  expect(readHtmlAuthoringRecords(updated).heading.binding.baseline).toBe(returned)
  expect(headings(updated)).toEqual([{ text: visible, color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
  if (result.kind !== 'document-operation') throw new Error('Expected HTML revision')
  if (conflict) expect(result.advisories).toContainEqual(expect.objectContaining({
    code: 'authoring-preserved', message: expect.stringMatching(/title.*手改/),
  }))
  else expect(result.advisories ?? []).toEqual([])
  if (returned === visible) expect(readHtmlAuthoringRecords(updated).heading.overrides).not.toHaveProperty('text')
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2 })
  expect(await readFile(path, 'utf8')).toBe(original)
  await host.internalAPI.save(documentId)
  const cold = new DocumentHostService(join(context.workspaceRoot, 'cold-journal'))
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
  const snapshot = (await host.agentFiles.execute(context, 'file.read', { path, limit: 4500 }, randomUUID())).data as {
    text: string; authorView: string; version: string; nextCursor: string }
  expect(snapshot.text).toBe(authored.slice(0, 4500))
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
  expect(headings(sourceOf(session.read()))).toEqual([{ text: '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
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
  const source = patchHtmlAuthoringRecords(original, { heading: { ...heading, binding: { ...heading.binding,
    path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }] } } })
  const { host, path, context } = await fixture(source)
  const content = page('<h1 id="title">旧标题 </h1>')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  const saved = await readFile(path, 'utf8')
  expect(readHtmlAuthoringRecords(saved).heading.binding.baseline).toBe('旧标题 ')
  expect(headings(saved)).toEqual([{ text: '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
})

it('maps the open title range through both its local patch and the regenerated author records', async () => {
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
  const draft = patchHtmlAuthoringRecords(page(line), readHtmlAuthoringRecords(authored))
  const { host, path, context } = await fixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  const session = host.registry.get(documentId)
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const oldText = scope === 'line' ? line : draft
  const result = await host.agentFiles.execute(context, 'file.patch', { path, oldText,
    newText: oldText.replace(line, line.replace('旧标题', '讨论题')) }, randomUUID())
  expect(result.data).toMatchObject({ status: 'applied', dirty: true })
  expect(sourceOf(session.read())).toContain(line.replace('旧标题', '讨论题'))
  const expected = [{ text: scope === 'line' ? '讨论题' : '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }]
  expect(headings(sourceOf(session.read()))).toEqual(expected)
  await host.internalAPI.save(documentId)
  const cold = new DocumentHostService(join(context.workspaceRoot, 'cold-journal'))
  expect(headings(sourceOf(await cold.open(path)))).toEqual(expected)
})

it('retains the region, class and data identity after an ordinary id replaces a software anchor', async () => {
  const heading = readHtmlAuthoringRecords(authored).heading
  const source = patchHtmlAuthoringRecords(page('<main id="news"><h1 id="title" class="big" data-id="q1" data-cw-author-key="heading">旧标题</h1></main>'), {
    heading: { ...heading, scope: { 'dom:0:data-id': 'q1' }, binding: { ...heading.binding,
      path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 }, heading.binding.path[1]] } },
  })
  const { host, path, context } = await fixture(source)
  const content = page('<main id="news"><div><h1 id="title" class="big" data-id="q1">新标题 &amp; 问题</h1></div></main>')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  expectRewritten(await readFile(path, 'utf8'))
})

it('retains the missing title record without applying it to either lookalike', async () => {
  const { host, path, context } = await fixture(authored)
  const content = page('<h1>旧标题</h1><h1>旧标题</h1>')
  await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  const saved = await readFile(path, 'utf8')
  const heading = readHtmlAuthoringRecords(authored).heading
  heading.binding.path[1]!.attributes!.id = 'title'
  expect(readHtmlAuthoringRecords(saved).heading).toEqual(heading)
  const plain = { text: '旧标题', color: '', translate: '' }
  expect(headings(saved)).toEqual([plain, plain])
})

it('restores a missing hand edit when the author returns the original HTML id in a later patch', async () => {
  const { host, path, context } = await fixture(authored)
  const { documentId } = await host.open(path)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const content = page('<h1>旧标题</h1><h1>旧标题</h1>')
  const first = await host.agentFiles.execute(context, 'file.write', { path, mode: 'replace', content }, randomUUID())
  expect(first.data).toMatchObject({ advisories: [{ message: expect.stringMatching(/#title.*位移.*无法定位/) }] })
  const plain = { text: '旧标题', color: '', translate: '' }
  expect(headings(sourceOf(session.read()))).toEqual([plain, plain])
  await host.agentFiles.execute(context, 'file.patch', { path, oldText: '</h1><h1>', newText: '</h1><h1 id="title">' }, randomUUID())
  expect(headings(sourceOf(session.read()))).toEqual([plain,
    { text: '老师的标题', color: 'teal', translate: expect.stringMatching(/42px.*8px/) }])
  expect(await readFile(path, 'utf8')).toBe(authored)
})

it('does not reactivate an unplaced edit on a reused or ambiguous id even after a later patch', () => {
  const missing = reconcileHtmlRewrite(authored, page('<h1>旧标题</h1>')).source
  for (const body of [
    '<main id="other"><h1 id="title">旧标题</h1></main>',
    '<h1 id="title" data-id="other">旧标题</h1>',
    '<h1 id="title" data-cw-author-key="other">旧标题</h1>',
    '<h1 id="title">旧标题</h1><span id="title"></span>',
    '<h1 id="title">不同标题</h1>',
  ]) {
    const other = reconcileHtmlRewrite(missing, page(body)).source
    const later = reconcileHtmlRewrite(other, page(body + '<p>另加说明</p>')).source
    expect(headings(later), body).toEqual([{ text: body.includes('不同标题') ? '不同标题' : '旧标题', color: '', translate: '' }])
  }
})

it('keeps a prior drag additive when an author adds a base translation with file.patch', async () => {
  const source = patchHtmlAuthoringRecords(authored, {
    heading: { ...readHtmlAuthoringRecords(authored).heading, overrides: { geometry } },
  })
  const { host, path, context } = await fixture(source)
  expect(source).toContain('translate:42px 8px')
  const edit = await host.agentFiles.execute(context, 'file.patch', { path, oldText: '<head>',
    newText: '<head><style>h1{translate:11px 6px}</style>' }, randomUUID())
  expect(edit.data).toMatchObject({ saved: true })
  const saved = await readFile(path, 'utf8')
  expect(saved).toContain('h1{translate:11px 6px}')
  expect(saved.includes('translate:42px 8px')).toBe(false)
  expect(readHtmlAuthoringRecords(saved).heading.overrides).toEqual({ geometry })
})
