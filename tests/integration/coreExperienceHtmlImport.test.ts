// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyProjectEditToSession, createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { splitHtmlSections } from '../../src/main/workbench/htmlImport/splitHtmlSections'
import { isSourceDocumentModel } from '../../src/shared/workbench/document'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { independentHtmlPages } from '../../src/shared/html/independentHtmlSlides'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'

it.each(['independent', 'shared'])('keeps an edit to the middle of a %s deck on cold open and offline return', async mode => {
  const shared = mode === 'shared'
  const sections = ['起点', '中途', '终点'].map((text, index) =>
    `<section${shared && index > 0 ? ' hidden' : ''}><h2>${text}</h2><input></section>`).join('')
  const nav = `<button onclick="show(n-1)">上一节</button><button onclick="show(n+1)">下一节</button>
    <script>let n=0;const slides=document.querySelectorAll("section")
    function show(i) {
      if (i < 0 || i >= slides.length) return false
      n=i
      slides.forEach((s,j) => { s.hidden = j !== n })
    }</script>`
  const fixture = await htmlGlxFixture(`<!doctype html><style>@media print{section{break-after:page}}</style>
    <header>雨水观测</header><main>${sections}</main><footer>自然观察</footer>${shared ? nav : ''}`)
  const opened = await fixture.desktop()
  const session = createGlxProjectSession(fixture.host.registry.get(opened.documentId), { actor: 'human' })
  const project = session.snapshot()
  expect(project.deck.pages).toHaveLength(3)
  expect(new Set(project.deck.pages.map(p => p.path)).size).toBe(shared ? 1 : 3)
  if (shared) expect(project.deck.pages.map(p => p.view?.index)).toEqual([0, 1, 2])
  const page = project.deck.pages[1]
  const html = String(project.files[page.path])
  expect(html).toContain('<h2>中途</h2>')
  project.files[page.path] = html.replace('中途', '河流')
  await session.commit(project, opened.revision)
  const cold = await fixture.reopen(opened.documentId)
  if (shared) {
    const inner = inspectProgramRoutes(String(cold.files[page.path]))
    expect(inner?.pages.map(p => p.title)).toEqual(['起点', '河流', '终点'])
  }
  const reader = await fixture.offline(cold)
  const main = shared ? reader : reader.frameLocator('[data-page="' + page.id + '"] iframe')
  const next = reader.getByRole('button', { name: shared ? '下一节' : '下一页', exact: true })
  const previous = reader.getByRole('button', { name: shared ? '上一节' : '上一页', exact: true })
  await next.click()
  expect(await main.locator('section:visible h2').innerText()).toBe('河流')
  await main.locator('section:visible input').fill('已记录')
  await next.click()
  await previous.click()
  expect(await main.locator('section:visible input').inputValue()).toBe('已记录')
  expect(await main.locator('header').innerText()).toBe('雨水观测')
  expect(await main.locator('footer').innerText()).toBe('自然观察')
}, 15_000)

it('keeps cross-section styles, navigation and coupled controls in one living document', () => {
  const document = (left: string, right = '') =>
    '<section><h1>A</h1>' + left + '</section><section id="b"><h1>B</h1>' + right + '</section>'
  const radio = '<input type="radio" name="q">'
  expect(independentHtmlPages(document('<style>h1{color:red}</style>'))).toBeUndefined()
  expect(independentHtmlPages(document('<a href="./index.html#b">next</a>'))).toBeUndefined()
  expect(independentHtmlPages(document('', '<a href="./index.html#b">up</a>'), undefined, false, 'site/index.html')).toBeUndefined()
  expect(independentHtmlPages(document('<a href="other.html#b">up</a>'), undefined, false, 'site/index.html')).toHaveLength(2)
  expect(independentHtmlPages(document(radio, radio))).toBeUndefined()
  expect(independentHtmlPages('<style>body:has(#b){color:red}</style>' + document(''))).toBeUndefined()
  expect(independentHtmlPages('<style>h1{filter:url(#blur)}</style>' + document('<svg><filter id="blur"/></svg>'))).toBeUndefined()
  const local = '<form>' + radio + '</form>'
  expect(independentHtmlPages(document(local, local))).toHaveLength(2)
})

it('honors a stop before creating a project', async () => {
  const f = await htmlGlxFixture('<p>已停止</p>')
  await f.host.tools.stop(f.runId)
  await expect(f.workflow({ from: 'entry.html' })).rejects.toThrow()
  expect(f.host.registry.listIdentities()).toHaveLength(0)
  expect(await fs.readdir(f.workspace)).toEqual(['entry.html'])
})

async function editOpenedSource(host: DocumentHostService, filename: string, source: string) {
  const opened = await host.open(filename)
  expect(isSourceDocumentModel(opened.model)).toBe(true)
  const result = await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
    operationId: `edit-${path.basename(filename)}`, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  expect(result.status).toBe('applied')
}

it.each(['workflow', 'desktop'])('imports current opened HTML and recursive dependencies via %s', async route => {
  const f = await htmlGlxFixture('<p>disk HTML</p>')
  const currentHtml = '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body><p>session HTML</p><script type="module" src="main.js"></script></body></html>'
  const mainPath = f.file('main.js'), helperPath = f.file('helper.js')
  await fs.writeFile(mainPath, 'window.currentValue="disk JS";')
  await fs.writeFile(helperPath, 'export const value="disk helper";')
  await fs.writeFile(f.file('theme.css'), 'p{color:rgb(3,4,5)}')
  await editOpenedSource(f.host, f.sourcePath, currentHtml)
  await editOpenedSource(f.host, mainPath, 'import {value} from "./helper.js";window.currentValue=value;')
  await editOpenedSource(f.host, helperPath, 'export const value="session helper";')
  const snapshot = route === 'desktop' ? await f.desktop() : await f.workflow({ from: 'entry.html' })
  const project = await f.reopen(snapshot.documentId)
  const page = await f.offline(project)
  expect(await page.locator('p').innerText()).toBe('session HTML')
  expect(await page.locator('p').evaluate(el => getComputedStyle(el).color)).toBe('rgb(3, 4, 5)')
  expect(await page.evaluate(() => Reflect.get(window, 'currentValue'))).toBe('session helper')
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe('<p>disk HTML</p>')
  expect(await fs.readFile(helperPath, 'utf8')).toBe('export const value="disk helper";')
  expect(await f.host.readOpenedSource(f.file('theme.css'))).toBeUndefined()
})

it('uses unsaved JS, JSON and CSS dependencies in a saved original and independent offline reader', async () => {
  const f = await htmlGlxFixture('<p class="source"></p><script type="module" src="entry.js"></script>')
  const entryPath = f.file('entry.js'), helperPath = f.file('helper.js'), jsonPath = f.file('data.json')
  const cssPath = f.file('theme.css'), nestedPath = f.file('nested.css')
  await fs.writeFile(entryPath, 'console.log("disk entry")')
  await fs.writeFile(helperPath, 'export const value="disk helper";')
  await fs.writeFile(jsonPath, '{"message":"disk JSON"}')
  await fs.writeFile(cssPath, '.source{color:red}')
  await fs.writeFile(nestedPath, '.source{color:rgb(3,4,5)}')
  await editOpenedSource(f.host, entryPath, 'import {value} from "./helper.js";import data from "./data.json";import "./theme.css";document.querySelector(".source").textContent=value+" "+data.message')
  await editOpenedSource(f.host, helperPath, 'export const value="session helper";')
  await editOpenedSource(f.host, jsonPath, '{"message":"session JSON"}')
  await editOpenedSource(f.host, cssPath, '@import "nested.css";.source{background:blue}')
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  expect(project.files['entry.js']).toContain('data.message')
  expect(project.files['data.json']).toBe('{"message":"session JSON"}')
  expect(project.files['theme.css']).toContain('nested.css')
  const page = await f.offline(project)
  const current = page.locator('.source')
  expect(await current.innerText()).toBe('session helper session JSON')
  expect(await current.evaluate(el => getComputedStyle(el).color)).toBe('rgb(3, 4, 5)')
  expect(await fs.readFile(jsonPath, 'utf8')).toBe('{"message":"disk JSON"}')
  expect(await fs.readFile(cssPath, 'utf8')).toBe('.source{color:red}')
})

it.each(['workflow', 'desktop', 'inline'])('turns a third-party vertical deck into editable pages with one local theme via %s', async route => {
  const source = '<!doctype html><link rel="stylesheet" href="./theme.css"><main>' +
    '<section><h2>云与<em>水</em></h2><p>先观察</p></section><section><h2>小实验</h2><details><summary>看答案</summary>蒸发</details></section></main>'
  const theme = 'section{min-height:100vh} h2{color:rgb(4,5,6)}'
  const f = await htmlGlxFixture(source, route === 'inline' ? new Map([['theme.css', Buffer.from(theme)]]) : undefined)
  if (route !== 'inline') await fs.writeFile(f.file('theme.css'), theme)
  await editOpenedSource(f.host, f.sourcePath, source.replace('小实验', '模拟实验'))
  const opened = route === 'desktop' ? await f.desktop() : await f.workflow(route === 'inline'
    ? { content: source.replace('小实验', '模拟实验') } : { from: 'entry.html' })
  const project = await f.reopen(opened.documentId)
  expect(project.deck.pages.map(p => p.title)).toEqual(['云与水', '模拟实验'])
  const [a, b] = project.deck.pages
  expect(project.files[a!.path]).not.toContain('模拟实验')
  expect(project.files[b!.path]).not.toContain('先观察')
  expect(Object.keys(project.files).filter(key => key.endsWith('theme.css'))).toHaveLength(1)
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(source)
  const reader = await f.offline(project)
  await reader.getByRole('button', { name: '下一页', exact: true }).click()
  const next = reader.frameLocator('[data-page="' + b!.id + '"] iframe')
  expect(await next.locator('h2').innerText()).toBe('模拟实验')
  expect(await next.locator('h2').evaluate(el => getComputedStyle(el).color)).toBe('rgb(4, 5, 6)')
  await next.locator('summary').click()
  expect(await next.locator('details').innerText()).toContain('蒸发')
})

it.each(['workflow', 'file'] as const)('keeps a two-column layout together through %s creation, save and reopen', async route => {
  const html = '<!doctype html><html><head><style>main{display:grid;grid-template-columns:1fr 1fr}</style></head>' +
    '<body><main class="slides"><section><h1>左栏</h1></section><section><h1>右栏</h1></section></main></body></html>'
  const f = await htmlGlxFixture(html)
  const snapshot = route === 'file' ? await f.desktop() : await f.workflow({ content: html })
  const project = await f.reopen(snapshot.documentId)
  expect(project.deck.pages).toHaveLength(1)
  const page = await f.offline(project)
  const headings = await page.locator('h1').evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent, left: node.getBoundingClientRect().left, top: node.getBoundingClientRect().top })))
  expect(headings.map(heading => heading.text)).toEqual(['左栏', '右栏'])
  expect(headings[1]!.left).toBeGreaterThan(headings[0]!.left)
  expect(headings[1]!.top).toBe(headings[0]!.top)
})

// Explicit slide arrays can have authored gates and start without reader buttons.
// Exercise the same opt-in as the page rail before using the real offline control.
async function slidesWithReaderTurns(f: Awaited<ReturnType<typeof htmlGlxFixture>>, slides: string[]) {
  const opened = await f.workflow({ slides })
  const session = f.host.registry.get(opened.documentId)
  await applyProjectEditToSession(session, {
    expectedRevision: opened.revision, operationId: 'enable-reader-turns',
    operations: [{ op: 'page.update', pageId: 'start', navigation: 'linear', patch: {} }],
  }, { actor: 'human' })
  return f.reopen(opened.documentId)
}

it('keeps both cards visible, then plays the next page’s own reveal after saving and reopening', async () => {
  const html = '<!doctype html><body><main class="steps" style="display:flex"><article>A</article><article>B</article></main></body>'
  const scripted = '<!doctype html><body><button onclick="this.nextElementSibling.hidden=false">揭晓</button><p hidden>答案</p></body>'
  const f = await htmlGlxFixture(html)
  const project = await slidesWithReaderTurns(f, [html, scripted])
  const page = await f.offline(project)
  const cards = page.frameLocator('[data-page="start"] iframe').locator('article')
  const rects = await cards.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
  expect(rects).toHaveLength(2)
  expect(rects[0].right).toBeLessThanOrEqual(rects[1].left)
  expect(await cards.first().isVisible()).toBe(true)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  const second = page.frameLocator('[data-page="page-2"] iframe')
  await second.locator('button').waitFor()
  expect(await second.locator('p').isVisible()).toBe(false)
  await second.locator('button').click()
  expect(await second.locator('p').innerText()).toBe('答案')
  expect(await second.locator('p').isVisible()).toBe(true)
})

it('creates independent host pages from current unsaved HTML, saves/reopens and resumes without duplication', async () => {
  const f = await htmlGlxFixture('<!doctype html><html><body><main><section><h1>旧第一课</h1></section><section><h1>第二课</h1></section></main></body></html>')
  const source = await f.host.open(f.sourcePath)
  const updated = source.model.kind === 'text' ? source.model.source.replace('旧第一课', '当前未落盘第一课') : ''
  await f.host.internalAPI.dispatch({ documentId: source.documentId, epoch: source.epoch, baseRevision: source.revision,
    operationId: 'human-source', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: updated } } })
  const current = await f.host.tools.workflowSource(f.runId, 'entry.html')
  const split = splitHtmlSections(current.text!, 'sections')
  const opened = await f.workflow({ slides: split.sections.map(section => section.html) })
  const session = f.host.registry.get(opened.documentId)
  const change = { operationId: 'title', expectedRevision: opened.revision,
    operations: [{ op: 'page.update' as const, pageId: 'start', patch: { title: '开篇' } }] }
  const first = await applyProjectEditToSession(session, change, { actor: 'human' })
  expect(await applyProjectEditToSession(session, change, { actor: 'human' })).toEqual(first)
  expect(session.read().undoDepth).toBe(opened.undoDepth + 1)
  const project = await f.reopen(opened.documentId)
  expect(project.deck.pages.map(page => page.id)).toEqual(['start', 'page-2'])
  expect(project.deck.pages[0]!.title).toBe('开篇')
  expect(project.files['index.html']).toContain('当前未落盘第一课')
  expect(project.files['page-2.html']).toContain('第二课')
  expect(await fs.readFile(f.sourcePath, 'utf8')).toContain('旧第一课')
})

it('retains a coupled program as a single responsive work entry', async () => {
  const html = '<!doctype html><html><body><main><section><h1>A</h1></section><section><h1>B</h1></section></main><script>window.shared={count:0};document.querySelector("h1").onclick=()=>++window.shared.count</script></body></html>'
  const f = await htmlGlxFixture(html)
  const project = await f.reopen((await f.desktop()).documentId)
  expect(project.deck.pages).toHaveLength(1)
  const page = await f.offline(project)
  await page.locator('h1').first().click()
  await page.setViewportSize({ width: 580, height: 420 })
  await page.locator('h1').first().click()
  expect(await page.evaluate(() => Reflect.get(window, 'shared').count)).toBe(2)
})

it('keeps a dynamic HTML fragment on the existing slide', async () => {
  const html = '<button onclick="this.textContent=\'changed\'">片段互动</button>'
  const f = await htmlGlxFixture(html)
  const project = await slidesWithReaderTurns(f, ['<h1>第一张</h1>', html])
  expect(project.deck.pages).toHaveLength(2)
  const page = await f.offline(project)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  const button = page.frameLocator('[data-page="page-2"] iframe').locator('button')
  await button.click()
  expect(await button.innerText()).toBe('changed')
})

it('resolves CSS references from siblings without corrupting image bytes', async () => {
  const f = await htmlGlxFixture('<link rel="stylesheet" href="./replacement.css"><p class="sample">示例</p>')
  const cssPath = f.file('replacement.css')
  await fs.writeFile(cssPath, '@import "nested.css";.sample{background:url(./pixel.png)}')
  await fs.writeFile(f.file('nested.css'), '.sample{color:rgb(1,2,3)}')
  const pixel = Uint8Array.of(137,80,78,71,13,10,26,10,0,255,123)
  await fs.writeFile(f.file('pixel.png'), pixel)
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  expect(project.files['pixel.png']).toEqual(pixel)
  const page = await f.offline(project)
  const sample = page.locator('.sample')
  expect(await sample.evaluate(el => getComputedStyle(el).color)).toBe('rgb(1, 2, 3)')
  expect(await sample.evaluate(el => getComputedStyle(el).backgroundImage)).toContain('data:image/png')
})

it('adopts HTML author records into the single H5 consumer with image override resources on normal save', async () => {
  const svg = (color: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6" fill="${color}"/></svg>`).toString('base64')}`
  const original = svg('red'), replacement = svg('blue')
  const html = '<!doctype html><html><body><p id="caption">Hello</p><img id="picture" src="' + original + '"><button onclick="this.textContent=\'clicked\'">run</button></body></html>'
  const records = {
    caption: { kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'caption' } }], textIndex: 0, baseline: 'Hello' }, overrides: { text: 'Edited once', geometry: { translateX: 17, width: 120 } } },
    picture: { kind: 'image' as const, binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1, attributes: { id: 'picture' } }], baseline: original }, overrides: { src: replacement } },
  }
  const f = await htmlGlxFixture(patchHtmlAuthoringRecords(html, records))
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  const page = await f.offline(project)
  expect(await page.locator('#caption').innerText()).toBe('Edited once')
  expect(await page.locator('#caption').evaluate(el => el.getBoundingClientRect().width)).toBe(120)
  expect(await page.locator('#picture').getAttribute('src')).toBe(replacement)
  await page.locator('button').click()
  expect(await page.locator('button').innerText()).toBe('clicked')
})

it('runs saved nested iframe/srcdoc modules, CSS and images through the real native document consumer', async () => {
  const escaped = (html: string) => html.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const nested = '<!doctype html><html><body><button id="count">0</button><script type="module" src="main.js"></script></body></html>'
  const child = `<html><head><base href="assets/"></head><body><img id="picture" src="picture.svg"><button id="count">0</button><iframe name="nested" srcdoc="${escaped(nested)}"></iframe><script type="module" src="main.js"></script></body></html>`
  const html = '<!doctype html><html><body><iframe name="experiment" id="experiment" src="child/page.html"></iframe><script>window.parentRuns=(window.parentRuns||0)+1</script></body></html>'
  const f = await htmlGlxFixture(html)
  await fs.mkdir(f.file('child/assets'), { recursive: true })
  await fs.writeFile(f.file('child/page.html'), child)
  await fs.writeFile(f.file('child/assets/main.js'), 'import "./theme.css";window.childRuns=(window.childRuns||0)+1;let count=0;document.getElementById("count").onclick=()=>document.getElementById("count").textContent=String(++count)')
  await fs.writeFile(f.file('child/assets/theme.css'), '@import "nested.css";button{background-image:url(picture.svg)}')
  await fs.writeFile(f.file('child/assets/nested.css'), 'button{color:rgb(1,2,3)}')
  await fs.writeFile(f.file('child/assets/picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6" fill="green"/></svg>')
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  const page = await f.offline(project)
  const childFrame = page.frame({ name: 'experiment' })!
  await childFrame.waitForFunction(() => Reflect.get(window, 'childRuns') === 1)
  await childFrame.locator('#count').click()
  expect(await childFrame.locator('#count').textContent()).toBe('1')
  expect(await childFrame.locator('#count').evaluate(node => getComputedStyle(node).color)).toBe('rgb(1, 2, 3)')
  expect(await childFrame.locator('#picture').evaluate((node: HTMLImageElement) => ({ complete: node.complete, width: node.naturalWidth, height: node.naturalHeight }))).toEqual({ complete: true, width: 8, height: 6 })
  expect(await childFrame.locator('#count').evaluate(node => getComputedStyle(node).backgroundImage)).toContain('data:image/svg+xml')
  const nestedFrame = childFrame.childFrames().find(frame => frame.name() === 'nested')!
  await nestedFrame.waitForFunction(() => Reflect.get(window, 'childRuns') === 1)
  await nestedFrame.locator('#count').click()
  expect(await nestedFrame.locator('#count').textContent()).toBe('1')
  expect(await childFrame.locator('#count').textContent()).toBe('1')
  expect(await page.evaluate(() => Reflect.get(window, 'parentRuns'))).toBe(1)
})
