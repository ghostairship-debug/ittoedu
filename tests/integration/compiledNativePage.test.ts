// @vitest-environment node
import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readHtmlTextOverrides, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { applyTextPatches, matchTextPatches } from '../../src/core/tools/textPatchMatch'
import { agentFileSchemas } from '../../src/core/tools/AgentFileTools'
import { correctFailedPatch, PatchMismatch, planVersionedPatch } from '../../src/core/tools/patchCorrection'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { compiledNativePage } from '../../src/main/workbench/htmlImport/compiledNativePage'
import { nativeFrameSource } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { embeddedHtmlEdit } from '../../src/shared/html/embeddedHtmlEdit'
import { JSDOM } from 'jsdom'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { programSession } from '../helpers/glxProgramSession'
import { acpPagePrompt, boundPage } from '../../src/main/workbench/external/acp/AcpPageContext'
import { htmlAuthorReadForEditing } from '../../src/core/tools/htmlAuthorRead'
import { pageHandEdits } from '../../src/main/workbench/execution/ordinaryReply'

function example() {
  const designSize = { width: 960, height: 600 }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="4"><rect width="7" height="4" fill="green"/></svg>'
  const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  const resourceBindings = { 'cw-resource:leaf': 'pic' }
  const html = `<!doctype html><html><head><style>p{background-image:url('cw-resource:leaf')}</style></head>
    <body><p>叶片</p><img src="cw-resource:leaf"><button>观察</button>
    <script>document.querySelector('button').onclick = e => e.target.textContent = '观察完成'</script></body></html>`
  return {
    format: 'compiled-course-v1',
    course: {
      id: 'lesson', schemaVersion: 3, global: { overlay: [] as string[], underlay: [] },
      definitions: { 'guoling.html-program': { implementation: { kind: 'builtin', key: 'guoling.html-program' } } },
      assets: { pic: { url, byteLength: Buffer.byteLength(svg) } },
      surfaces: [{ id: 'sheet', kind: 'slide', childIds: ['content'], designSize }],
      instances: { content: {
        id: 'content', definitionId: 'guoling.html-program', data: { html: 'compiled-web:0', resourceBindings },
        frame: { ...designSize, transform: [1, 0, 0, 1, 0, 0] },
      } },
    },
    webPrograms: { content: [{ program: { nativeData: { html, resourceBindings } } }] },
  }
}

function wrap(data: ReturnType<typeof example>, extra = '') {
  return '<!doctype html><main id="course-root"></main><script type="application/json" id="course-data">' +
    JSON.stringify(data).replaceAll('<', '\\u003c') + '</script>' + extra
}

it('keeps a corrected batch on the chosen native document or its outer file', () => {
  const data = example(), native = data.webPrograms.content[0].program.nativeData
  native.html = native.html.replace('<p>', '<p class="label">')
  const root = '<main id="course-root" class="label">'
  const source = wrap(data).replace('<main id="course-root">', root)
  expect(nativeFrameSource(source)?.html).toBe(native.html)
  const first = { oldText: 'class="label"', newText: 'class="heading"' }
  const second = { oldText: '观察', newText: '查看' }
  const from = source.indexOf(second.oldText)
  const raw = { ...second, range: { from, to: from + second.oldText.length } }
  const inner = { oldText: '<button>观察</button>', newText: '<button>查看</button>' }
  type Edit = typeof first & { range?: { from: number; to: number } }
  function correction(bad: Edit) {
    const input = { path: 'page.html', edits: [first, bad] }
    try { planVersionedPatch('original', 'same', source, input, true) }
    catch (error) {
      if (!(error instanceof PatchMismatch)) throw error
      if (!bad.range) expect(error.message).toContain('唯一的 oldText，勿用外层 range')
      const tool = { callId: 'a', providerCallId: 'a', requestId: 'r', state: 'returned' as const,
        call: { name: 'file.patch', input }, result: error.receipt() }
      return (fixed: Edit) => {
        const expanded = correctFailedPatch({ retry: 'original', omit: [2], edits: [fixed] }, [tool])
        const patch = agentFileSchemas['file.patch'].parse(expanded)
        return applyTextPatches(source, planVersionedPatch('fix', 'same', source, patch, true))
      }
    }
    throw new Error('预期整组未提交')
  }
  const original = correction(second)
  expect(() => original(raw)).toThrow('原件')
  expect(() => original({ oldText: source, newText: '外层' })).toThrow('原件')
  const updated = original(inner)
  expect(updated).toContain(root)
  expect(nativeFrameSource(updated)?.html).toContain('<p class="heading">叶片</p>')
  expect(nativeFrameSource(updated)?.html).toContain('<button>查看</button>')
  const outer = correction({ ...raw, oldText: '不存在' })
  expect(() => outer(inner)).toThrow('外层')
  expect(outer(raw)).toContain('<main id="course-root" class="heading">')
})

it('writes only the single nested HTML field when editing the original player file', () => {
  const data = example()
  const source = wrap(data)
  const page = nativeFrameSource(source)!
  const edited = page.replace(page.html.replace('叶片', '枝叶'))
  expect(edited).toBe(source.replace('叶片', '枝叶'))
  expect(nativeFrameSource(edited)?.html).toContain('<p>枝叶</p>')
  data.webPrograms.content.push(data.webPrograms.content[0])
  expect(nativeFrameSource(wrap(data))).toBeUndefined()
})

it('edits the native token when the title uses another spelling of the same HTML', () => {
  const data = example()
  const html = data.webPrograms.content[0].program.nativeData.html
  const encode = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c')
  const token = encode(html).replaceAll('\\u003c', '\\u003C')
  const withTitle = { ...data, title: html }
  const source = wrap(withTitle).replace(encode(html), token)
  const next = html.replace('叶片', '叶脉 “</script>” \\')
  const edited = nativeFrameSource(source)!.replace(next)
  expect(edited).toBe(source.replace(token, encode(next)))
  expect(nativeFrameSource(edited)?.html).toBe(next)
  expect(nativeFrameSource(edited + '\n')?.html).toBe(next)
  // Encoding the old text again now makes the two tokens identical.
  const duplicate = nativeFrameSource(edited)!.replace(html)
  expect(nativeFrameSource(duplicate)).toBeUndefined()
})

it('keeps an unrelated resource pool editable without redirecting pooled HTML edits to the title', () => {
  const data = example(), native = data.webPrograms.content[0].program.nativeData
  function pool(path: Array<string | number>, content: string, offset = 0) {
    const entry = { version: 1, content: [content], strings: [{ path, insertions: [[offset, 0]] }] }
    return '<script type="application/json" id="course-resource-pool">' + JSON.stringify(entry) + '</script>'
  }
  const resource = pool(['course', 'assets', 'pic', 'url'], data.course.assets.pic.url)
  data.course.assets.pic.url = ''
  const source = wrap(data, resource)
  const next = native.html.replace('叶片', '叶脉')
  const edited = nativeFrameSource(source)!.replace(next)
  expect(edited).toBe(source.replace('叶片', '叶脉'))
  expect(nativeFrameSource(edited)?.html).toBe(next)

  const title = native.html
  const fragment = pool(['webPrograms', 'content', 0, 'program', 'nativeData', 'html'], '叶片', title.indexOf('叶片'))
  native.html = title.replace('叶片', '')
  const withTitle = { ...data, title }
  expect(nativeFrameSource(wrap(withTitle, fragment))).toBeUndefined()
})

it('saves a per-row display edit in the inner document and reopens it independently of the player', () => {
  const data = example()
  const initial = '<html><body><main></main><script>const rows=[{id:"a"},{id:"b"}];' +
    'document.querySelector("main").innerHTML = rows.map(row => `<article data-key="${row.id}"><b>Click</b></article>`).join("")</script></body></html>'
  data.webPrograms.content[0].program.nativeData.html = initial
  const source = wrap(data), route = '/html:0/body:1/main:0/iframe:0'
  const address = { authorKey: 'row', record: { kind: 'text' as const, overrides: {}, scope: { 'html:frame': route },
    binding: { kind: 'dom' as const, path: [{ tag: 'article', index: 1 }, { tag: 'b', index: 0 }], textIndex: 0, baseline: 'Click' } } }
  const target = { selector: 'article[data-key="b"] > b', tag: 'b', text: 'Click', index: 0, display: 'inline',
    movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' }
  const inner = embeddedHtmlEdit(source, route)!
  const field = inner.text(target, address)!
  expect(field.override).toBe(true)
  const saved = inner.replace(field.replace('Choose')!)
  const cold = embeddedHtmlEdit(saved, route)!
  const { window } = new JSDOM(cold.html, { runScripts: 'dangerously' })
  try { expect(window.document.querySelector('main')?.textContent).toBe('ClickChoose') }
  finally { window.close() }
  expect(cold.replace(cold.text({ ...target, text: 'Choose' }, address)!.replace('Click')!)).toBe(source)
  expect(embeddedHtmlEdit(source, '/id:other')).toBeUndefined()
})

it('keeps the native frame and its selected display edits in author reads without publishing child offsets as outer ranges', async () => {
  const data = example(), native = data.webPrograms.content[0].program.nativeData
  const inner = native.html
  const local = { selector: 'p', index: 0, before: '叶片', after: '秋天的枫叶' }
  native.html = writeHtmlTextOverrides(inner, [local])
  const raw = wrap(data)
  const { host, runId, workspace, sourcePath: path } = await htmlGlxFixture(raw)
  const { documentId, revision, epoch } = await host.open(path)
  await host.tools.attachRunDocument(runId, documentId, true)
  const target = await host.tools.issueTarget(runId, documentId, { kind: 'document' })
  const read = (view: 'author' | 'raw') => host.tools.execute(runId, randomUUID(), { name: 'file.read', input: { target, view, limit: 40 } })
  expect(await read('author')).toMatchObject({ kind: 'read', data: { total: inner.length, text: inner.slice(0, 40),
    authoring: { rawLength: raw.length, localText: { items: [local] }, embedded: { owner: 'course-data', key: 'content' } } } })
  expect(await read('raw')).toMatchObject({ kind: 'read', data: { total: raw.length, text: raw.slice(0, 40) } })
  const grep = await host.agentFiles.execute({ runId, workspaceRoot: workspace, permission: 'workspace' }, 'file.grep',
    { path, view: 'author', query: [local.before, local.after] }, randomUUID())
  const { matches, handEdits } = grep.data as { matches: unknown[]; handEdits: unknown[] }
  expect(matches).toMatchObject([{ offset: inner.indexOf(local.before), embedded: expect.stringContaining('course-data') }])
  expect(matches[0]).not.toHaveProperty('range')
  expect(handEdits).toMatchObject([{ text: local.after }])
  const prompt = acpPagePrompt({ workspaceId: 'work', conversationId: 'c', submissionId: 's', expectedRevision: 0, text: '查标题',
    documents: [{ documentId, epoch, revision, writable: [] }], permission: 'read-only' }, boundPage(host, workspace, documentId))
  for (const text of [prompt?.text, pageHandEdits(htmlAuthorReadForEditing(raw))]) {
    expect(text).toContain(local.after)
    expect(text).toContain('program.nativeData.html')
    expect(text).not.toMatch(/base64,|MutationObserver/)
  }
  data.webPrograms.content.push(data.webPrograms.content[0])
  const ambiguous = wrap(data)
  expect(htmlAuthorReadForEditing(ambiguous).source).toBe(ambiguous)
})

it('reads the dirty original and reconciles hand edits on native file.patch and file.write inside the same wrapper', async () => {
  const data = example(), inner = data.webPrograms.content[0].program.nativeData.html
  const original = wrap(data), frame = nativeFrameSource(original)!
  const local = { selector: 'p', index: 0, before: '叶片', after: '枫叶' }
  const human = frame.replace(writeHtmlTextOverrides(inner, [local]))
  const { host, runId, workspace, sourcePath: path } = await htmlGlxFixture(original)
  const { documentId, epoch, revision } = await host.open(path)
  await host.tools.attachRunDocument(runId, documentId, true)
  const session = host.registry.get(documentId)
  const run = (name: 'file.read' | 'file.write' | 'file.patch', input: object) =>
    host.agentFiles.execute({ runId, workspaceRoot: workspace, permission: 'workspace' }, name, { path, ...input }, randomUUID())
  await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect((await run('file.read', { view: 'author' })).data).toMatchObject({ text: inner, dirty: true,
    authoring: { embedded: { key: 'content' }, localText: { items: [local] } } })
  const oldText = '<button>观察</button>', newText = '<button class="show">观察样本</button>'
  const splices: { from: number; to: number }[] = []
  const off = session.subscribeCommits(({ operation }) => splices.push(...operation.textChanges?.source ?? []))
  try { await run('file.patch', { oldText, newText }) } finally { off() }
  const source = () => (session.read().model as { source: string }).source
  const changed = inner.replace(oldText, newText)
  expect(splices).toHaveLength(1)
  expect(splices[0].to - splices[0].from).toBeLessThan(oldText.length)
  expect(source()).toBe(frame.replace(writeHtmlTextOverrides(changed, [local])))
  const updated = changed.replace('观察完成', '完成记录')
  await run('file.write', { mode: 'replace', content: updated })
  expect(source()).toBe(frame.replace(writeHtmlTextOverrides(updated, [local])))
  await run('file.patch', { oldText: '<p>叶片</p>', newText: '<p>枫叶</p>' })
  expect(readHtmlTextOverrides(nativeFrameSource(source())!.html)).toEqual([])
  expect(source()).toBe(frame.replace(updated.replace('叶片', '枫叶')))
})

it('preserves a retained GLX player and its late hand edit when AI writes native content', async () => {
  const path = 'pages/original.html', original = wrap(example())
  const frame = nativeFrameSource(original)!
  const h = await programSession({ [path]: original })
  const version = (await h.file('read', { path })).version
  const notes = [{ selector: 'p', index: 0, before: '叶片', after: '枫叶' }]
  await h.author(path, original, frame.replace(writeHtmlTextOverrides(frame.html, notes)))
  const edit = await h.file('patch', { path, expectedVersion: version, oldText: '<button>观察</button>', newText: '<button>发现</button>' })
  const changed = frame.html.replace('>观察<', '>发现<')
  expect(h.snapshot().files[path]).toBe(frame.replace(writeHtmlTextOverrides(changed, notes)))
  const content = changed.replace('观察完成', '记录完成').replace('<body>', '<body data-note="course-data">')
  await h.file('write', { path, mode: 'replace', expectedVersion: edit.version, content })
  expect((await h.save()).files[path]).toBe(frame.replace(writeHtmlTextOverrides(content, notes)))
})

it('keeps explicit ranges in raw coordinates and refuses to transfer a stale patch to another frame', () => {
  const original = wrap(example())
  const oldText = 'course-root', newText = 'other-root', from = original.indexOf(oldText)
  const patch = { oldText, newText, range: { from, to: from + oldText.length } }
  expect(applyTextPatches(original, matchTextPatches(original, patch, true))).toBe(original.replace(oldText, newText))
  const other = original.replaceAll('"content"', '"other"')
  expect(() => matchTextPatches(other, { oldText: '叶片', newText: '枝叶' }, true, original)).toThrow('原件已变化')
})

it.each(['desktop', 'file', 'inline'])('imports the sole native document via %s with one shared asset and retains its dimensions on reopen', async route => {
  const source = wrap(example())
  const fixture = await htmlGlxFixture(source)
  const opened = route === 'desktop' ? await fixture.desktop()
    : await fixture.workflow(route === 'file' ? { from: 'entry.html' } : { content: source })
  const cold = await fixture.reopen(opened.documentId)
  expect(cold.deck.pages).toMatchObject([{ width: 960, height: 600 }])
  const html = cold.files[cold.deck.pages[0].path]
  expect(html).toContain('<p>叶片</p>')
  expect(html).not.toContain('course-data')
  expect(html).not.toContain('cw-resource:')
  expect(Object.keys(cold.files).filter(p => p.endsWith('.svg'))).toHaveLength(1)
  // All three routes now have the same project representation and reader.
  if (route !== 'desktop') return
  const reader = await fixture.offline(cold)
  expect(await reader.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(7)
  expect(await reader.locator('p').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('data:image/svg+xml')
  await reader.locator('button').click()
  expect(await reader.locator('button').innerText()).toBe('观察完成')
}, 15_000)

it('honors explicit whole-page import even if the only original is independently editable', async () => {
  const fixture = await htmlGlxFixture(wrap(example()))
  const opened = await importGlxOriginal(fixture.host, { path: fixture.sourcePath }, async file => file, true)
  const cold = await fixture.reopen(opened.documentId)
  expect(cold.files[cold.deck.pages[0].path]).toContain('course-data')
})

it('keeps one living program when a whole-page import contains its own navigable views', async () => {
  const data = example()
  const original = data.webPrograms.content[0].program.nativeData
  original.html = `<!doctype html><html><body><img src="cw-resource:leaf">
    <section><h2>新叶</h2></section><section hidden><h2>落叶</h2></section>
    <button onclick="go(n+1)">下一步</button>
    <script>let n=0;const pages=document.querySelectorAll("section");
    function go(i){ n=i; pages.forEach((p,j)=>{p.hidden=j!==n}) }</script></body></html>`
  const source = wrap(data)
  const previous = createGlxModel({ title:'旧播放器', files:{ 'index.html':Buffer.from(source) } })
  const retained = modelToProjectData(await readGlxModel(await createGlxBytes(previous)))
  expect(retained.deck.pages).toHaveLength(1)
  expect(retained.files['index.html']).toBe(source)
  const f = await htmlGlxFixture(source)
  const opened = await importGlxOriginal(f.host, { path:f.sourcePath }, async file => file, true)
  const cold = await f.reopen(opened.documentId)
  const [a,b] = cold.deck.pages
  expect(cold.deck.pages.map(p => p.title)).toEqual(['新叶','落叶'])
  expect(a.path).toBe(b.path)
  expect(cold.files[a.path]).not.toContain('course-data')
  expect(Object.keys(cold.files).filter(p => p.endsWith('.svg'))).toHaveLength(1)
  const reader = await f.offline(cold)
  await reader.getByRole('button', { name:'下一步' }).click()
  expect(await reader.locator('section:visible h2').innerText()).toBe('落叶')
}, 15_000)

it('keeps the complete program for ambiguous ownership, hand edits, interactions and missing media', async () => {
  const otherPage = example(), otherProgram = example(), moved = example(), missing = example(), overlay = example()
  otherPage.course.surfaces.push({ ...otherPage.course.surfaces[0], id: 'second' })
  otherProgram.webPrograms.content.push(otherProgram.webPrograms.content[0])
  moved.course.instances.content.frame.transform[4] = 100
  missing.course.assets.pic.byteLength++
  overlay.course.global.overlay.push('notes')
  for (const source of [
    wrap(otherPage), wrap(otherProgram), wrap(moved), wrap(missing), wrap(overlay),
    wrap(example(), '<script id="cw-html-authoring-records" type="application/json">{}</script>'),
    wrap(example(), '<script>window.extra = true</script>'),
    wrap(example()).replaceAll('cw-resource:leaf', 'cw-resource:leaf-invalid').replace('leaf-invalid', 'no-binding'),
  ]) expect(await compiledNativePage(source)).toBeUndefined()
})
