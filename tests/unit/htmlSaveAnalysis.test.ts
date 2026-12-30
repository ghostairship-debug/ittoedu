// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { captureDocumentHtml, prepareDocumentSave } from '../../src/main/workbench/documentSourceResources'
import * as worker from '../../src/main/workbench/htmlImport/htmlResourceAnalysis'
import { htmlSaveAnalysis } from '../../src/main/workbench/htmlImport/htmlSaveAnalysis'
import { createHtmlPreviewResourceCollector } from '../../src/main/workbench/htmlPreview/htmlPreviewResources'

afterEach(() => { vi.restoreAllMocks() })

const model = (source: string) => ({ kind: 'text' as const, source, resources: { assets: {}, components: {} } })
const binding = (name: string) => ({ kind: 'untitled' as const, suggestedName: name + '.html' })
const save = (name: string, source: string) => prepareDocumentSave(model(source), binding(name))

it('reuses resources for title and textarea edits but reads dependencies after a real closing tag', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const page = '<title>动画</title><textarea>学生答案</textarea><script>let score = 0</script>'
  await save('rcdata', page)
  const edited = page.replace('动画', '课件 &amp; 讲义').replace('学生答案', '第一次答案')
  expect((await save('rcdata', edited)).model.source).toBe(edited)
  expect(run).toHaveBeenCalledTimes(1)
  const linked = edited.replace('第一次答案', '</textarea><img src="map.png"><textarea>')
  expect((await save('rcdata', linked)).sourcePublication?.references).toContain('map.png')
})

it('reuses dependency facts across interleaved tabs, inert JSON, displayed record strings and human overlays', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const a = '<h1>Heading</h1><script type="application/json">{"caption":"old"}</script><script>const names=[{text:"First"},{text:`Second`}]</script>'
  const b = '<img src="https://example.org/picture.jpg"><p>Caption</p>'
  await save('first', a)
  await save('other', b)
  const edited = writeHtmlTextOverrides(a.replace('Heading', 'New').replace('old', 'new')
    .replace('First', 'Different length').replace('Second', "Let's go"), [{ selector: 'h1', index: 0, before: 'New', after: 'Edit' }])
  expect((await save('first', edited)).model.source).toBe(edited)
  const current = b.replace('Caption', 'Description')
  const report = vi.fn()
  await prepareDocumentSave(model(current), binding('other'), { onHtmlResourceSources: report })
  expect(report).toHaveBeenCalledWith([{ url: 'https://example.org/picture.jpg', usage: 'image' }], undefined)
  expect(run).toHaveBeenCalledTimes(2)
  const output = await captureDocumentHtml(model(edited), binding('first'))
  expect(output.html).toContain('Different length')
  expect(output.html).toContain('gl-live-reader')
  expect(output.diagnostics).toEqual([])
  expect(run).toHaveBeenCalledTimes(3)
})

it('shares the entry scan with a simultaneous preview but never shares changed resource addresses', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const collect = createHtmlPreviewResourceCollector(undefined, undefined, htmlSaveAnalysis('parallel.html'))
  const source = '<img src="https://example.org/first.png">'
  const [urls] = await Promise.all([collect(source, '.'), save('parallel', source)])
  expect(urls).toEqual([{ url: 'https://example.org/first.png', usage: 'image' }])
  expect(run).toHaveBeenCalledTimes(1)
  const [other] = await Promise.all([collect(source.replace('first', 'second'), '.'), save('parallel', source.replace('first', 'third'))])
  expect(other).toEqual([{ url: 'https://example.org/second.png', usage: 'image' }])
  expect(run).toHaveBeenCalledTimes(3)
})

it('invalidates on real resource paths, computed property selectors and user-modified readers', async () => {
  const a = '<img id="image"><script>const data=[{kind:"title"}];document.getElementById("image")[data["0"].kind]="cover.png"</script>'
  expect((await save('computed', a)).sourcePublication?.references).toEqual([])
  expect((await save('computed', a.replace('title', 'src'))).sourcePublication?.references).toEqual(['cover.png'])
  const b = '<img id="image"><script>const data=[{file:""}];document.getElementById("image").src=data["0"].file</script>'
  await save('lookup', b)
  expect((await save('lookup', b.replace('file:""', 'file:"photo.png"'))).sourcePublication?.references).toEqual(['photo.png'])
  const c = writeHtmlTextOverrides('<h1>Original</h1><button data-say="Original">Play</button>',
    [{ selector: 'h1', index: 0, before: 'Original', after: 'New' }])
  expect((await save('custom', c)).sourcePublication?.references).toEqual([])
  const withFetch = c.replace('id="gl-live-reader">', 'id="gl-live-reader">fetch("records.json");')
  expect((await save('custom', withFetch)).sourcePublication?.references).toEqual(['records.json'])
})

it('keeps import maps, linked markup and active script syntax in the dependency inputs', async () => {
  const a = '<script type="importmap">{"imports":{}}</script><script type="module">import "entry"</script>'
  await save('map', a)
  const revised = a.replace('"imports":{}', '"imports":{"entry":"./main.js"}')
  expect((await save('map', revised)).sourcePublication?.references).toEqual(['main.js'])
  const b = '<h1>Lesson</h1><script>const rows=[{text:`hello`}]</script>'
  await save('new-link', b)
  const changed = b.replace('hello', '${fetch("sidebar.json")}')
  expect((await save('new-link', changed)).sourcePublication?.references).toEqual(['sidebar.json'])
  const linked = changed.replace('Lesson', '<img src="picture.jpg">')
  expect((await save('new-link', linked)).sourcePublication?.references).toEqual(expect.arrayContaining(['sidebar.json', 'picture.jpg']))
})

it('reuses nested template text and compiled JSX children while keeping syntax and resource inputs live', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const source = '<script>const label = `<div>${ok ? `<section class="${kind}"><b>Caption</b>${extra}</section>` : ""}</div>`;' +
    '(0,T.jsxs)("header",{children:["First",(0,T.jsx)(`h1`,{children:`Second`})]})</script>'
  await save('compiled', source)
  const edited = source.replace('Caption', 'A new label').replace('First', 'New').replace('Second', 'More information')
  expect((await save('compiled', edited)).model.source).toEqual(edited)
  expect(run).toHaveBeenCalledTimes(1)
  const attr = edited.replace('${kind}', '${fetch("kind.json")}')
  expect((await save('compiled', attr)).sourcePublication?.references).toEqual(['kind.json'])
  const injection = edited.replace('A new label', '` + fetch("note.json") + `')
  expect((await save('compiled', injection)).sourcePublication?.references).toEqual(['note.json'])
  const child = edited.replace('More information', '${fetch("title.json")}')
  expect((await save('compiled', child)).sourcePublication?.references).toEqual(['title.json'])
})

it('retains JSX component inputs, raw styles, template attributes and static HTML links', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const source = '<script>const page = `<style>.a{color:red}</style><img title="old">${part}`;' +
    'T.jsx(Button,{children:"foo"}); T.jsx("style",{children:"body"});document.body.innerHTML=`<p>Hello</p>`</script>'
  await save('markup', source)
  for (const value of ['old', 'foo', 'body', 'color:red']) await save('markup', source.replace(value, 'changed'))
  expect(run).toHaveBeenCalledTimes(5)
  const linked = source.replace('<p>Hello</p>', '<p><img src="new.png"></p>')
  expect((await save('markup', linked)).sourcePublication?.references).toEqual(['new.png'])
})

it('reuses display captions around computations while checking interpolation, markup and URL changes', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const source = '<script>line.innerHTML=`Count ${total} votes<i title="old">${total}</i>`;' +
    'status.textContent=`Voted ${n} times`; image.src=`icons/${type}.png`</script>'
  await save('count', source)
  const caption = source.replace('Count', 'Current count').replace(' votes', ' people').replace(' times', ' rounds')
  await save('count', caption)
  expect(run).toHaveBeenCalledTimes(1)
  for (const next of [caption.replace('total', 'other'), caption.replace('old', 'new'), caption.replace('.png', '.svg'),
    caption.replace('Voted', 'Before ${load()}'), caption.replace(' people', '<img src="x.png">')]) {
    await save('count', caption)
    run.mockClear()
    await save('count', next)
    expect(run).toHaveBeenCalledTimes(1)
  }
})

it('rereads held scripts and their actual relative dependencies after a template caption changes', async () => {
  const run = vi.spyOn(worker, 'analyzeHtmlResources')
  const source = '<script>const view=`<h2>Title</h2>${body}`</script>'
  await save('held', source)
  const bytes = (text: string) => new TextEncoder().encode(text)
  const capture = (caption: string, file: string) => prepareDocumentSave({
    ...model(source.replace('Title', caption) + '<script src="reader.js"></script>'),
    resources: { assets: {
      'reader.js': bytes('fetch("' + file + '")'), 'first.json': bytes('[1]'), 'second.json': bytes('[2]'),
    }, components: {} },
  }, binding('held'))
  const first = await capture('Revision', 'first.json')
  const second = await capture('New title', 'second.json')
  expect(run).toHaveBeenCalledTimes(3)
  expect(first.sourcePublication?.references).toEqual(['reader.js', 'first.json'])
  expect(second.sourcePublication?.references).toEqual(['reader.js', 'second.json'])
  expect(Object.keys(second.model.resources.assets)).toEqual(['reader.js', 'second.json'])
})
