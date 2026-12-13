// @vitest-environment node
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

const source = '<html><head><style>body{min-height:200vh}section{width:800px;height:450px}p{font:24px/40px sans-serif}</style></head><body>'
  + '<section><p>First title</p></section><section><p>Second title</p></section><section><p>Third title</p></section></body></html>'
let browser: Browser, host: string, css: string, agent: string
beforeAll(async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client'
    import {EditorView} from '@codemirror/view'
    import {HtmlDocumentEditor} from './src/renderer/documentFiles/html/HtmlDocumentEditor'
    import './src/renderer/documentFiles/documentFileEditor.css'
    window.editor = () => EditorView.findFromDOM(document.querySelector('.cm-content'))
    window.mount = snapshot => {
      const root = createRoot(document.getElementById('root'))
      const render = current => root.render(<HtmlDocumentEditor committed={current} tabId="tab"
        source={current.model.source} onDraft={()=>{}} onUndo={()=>{}} onRedo={()=>{}} />)
      let delay = false
      window.addEventListener('message', event => {
        if (event.data?.event === 'page') window.lastView = event.data
        if (window.hold && event.data?.event === 'targets' && event.data.intent === 'select') delay = true
      })
      window.desktopAPI = {workspaceFiles: async request => {
        const refresh = request.type === 'html-preview.resolve-target' && request.targets.length === 1
          && request.targets[0].rawText === 'First draft'
        const pause = (delay && request.type === 'html-preview.resolve-target')
          || (window.holdFirst === 'refresh' && refresh)
          || (window.holdFirst === 'reject' && request.type === 'html-preview.edit')
        if (pause) {
          delay = false
          window.holdFirst = null
        }
        const response = await window.callHost(request)
        if (pause) await new Promise(resolve => { window.release = resolve })
        if (request.type !== 'html-preview.edit') return response
        if (response.result.status === 'applied') render(response.snapshot)
        return response.result
      }}
      render(snapshot)
    }
  ` }, bundle: true, platform: 'browser', jsx: 'automatic', define: { 'import.meta.url': 'location.href' }, write: false, outfile: 'host.js' })
  host = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text
  css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text
  const frame = await build({ entryPoints: ['src/player/htmlPreview/htmlPreviewAgent.ts'], bundle: true, platform: 'browser', write: false })
  agent = frame.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script')
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, timeout: 120_000 })
}, 300_000)
afterAll(async () => browser?.close(), 120_000)

async function openEditor(rejectFirst = false) {
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'html', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'fixture.html', version: null, bindingVersion: 1 } }, driver,
  { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const lease = { leaseId: 'lease', loadId: 'load', documentId: session.documentId, epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'http://localhost/frame' }
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  onTestFinished(() => page.close())
  page.setDefaultTimeout(30_000)
  const edits: HtmlPreviewRequest[] = []
  await page.exposeFunction('callHost', async (request: HtmlPreviewRequest) => {
    const context = { lease, tabId: 'tab', snapshot: session.read(), entryRealPath: 'fixture.html', rootRealPath: '.', bindingPath: 'fixture.html' }
    if (request.type === 'html-preview.open') return lease
    if (request.type === 'html-preview.resolve-target') return service.resolveTarget(request, context)
    if (request.type === 'html-preview.edit') {
      edits.push(request)
      const result = rejectFirst && edits.length === 1 ? { status: 'rejected', reason: 'stale-revision' } : await service.edit(request, context)
      return { result, snapshot: session.read() }
    }
  })
  await page.route('http://localhost/test', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>html,body,#root{margin:0;width:100%;height:100%}#root{display:flex}</style><div id="root"></div>' }))
  await page.route(lease.url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: source + '<script>' + agent + '</script>' }))
  await page.goto('http://localhost/test')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: host })
  const initial = session.read()
  if (initial.model.kind !== 'text') throw new Error('Expected a text snapshot for the HTML fixture')
  await page.evaluate(snapshot => Reflect.get(window, 'mount')(snapshot), { ...initial, model: initial.model })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('编辑').click()
  await button('完成编辑').waitFor()
  const frame = page.frameLocator('iframe[title="HTML 预览"]')
  return { page, button, edits, session, first: frame.getByText('First title'), second: frame.getByText('Second title'), selection: page.getByLabel('HTML 对象选框') }
}

it.each([false, true])('retires the previous HTML page selection before Delete, including a late hit (%s)', async held => {
  const { page, button, edits, session, first, selection } = await openEditor()
  if (held) await page.evaluate(() => Reflect.set(window, 'hold', true))
  await first.click()
  if (held) await page.waitForFunction(() => Reflect.get(window, 'release'))
  else {
    await selection.waitFor()
    await first.evaluate(element => element.ownerDocument.defaultView!.scrollBy(0, 8))
    await page.waitForFunction(() => Reflect.get(window, 'lastView')?.perPageScroll > 0)
    expect(await selection.count()).toBe(1)
  }
  await button('下一页').click()
  await page.getByText('2 / 3').waitFor()
  if (held) {
    await page.evaluate(() => Reflect.get(window, 'release')())
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  await page.keyboard.press('Delete')
  await page.evaluate(() => new Promise(requestAnimationFrame))
  expect(edits).toHaveLength(0)
  expect(await session.drain()).toMatchObject({ undoDepth: 0, model: { source } })
  expect(await selection.count()).toBe(0)
})

it('retains unapplied text while leaving its page', async () => {
  const { page, button, first, selection, session } = await openEditor(true)
  await first.dblclick()
  await page.getByRole('textbox', { name: '编辑此处文字' }).fill('First draft')
  await button('下一页').click()
  await page.getByText('2 / 3').waitFor()
  expect(await page.getByLabel('保留的 HTML 文字草稿：First title').inputValue()).toBe('First draft')
  expect(await selection.count()).toBe(0)
  expect(await session.drain()).toMatchObject({ undoDepth: 0, model: { source } })
})

it.each(['editing', 'submitted', 'rejected'])('isolates a pending first-page edit from the next page (%s)', async scenario => {
  const failed = scenario === 'rejected'
  const { page, button, first, second, session, edits } = await openEditor(failed)
  await page.evaluate(mode => Reflect.set(window, 'holdFirst', mode), failed ? 'reject' : 'refresh')
  const inline = page.getByRole('textbox', { name: '编辑此处文字' })
  await first.dblclick()
  await inline.fill('First draft')
  await inline.blur()
  await page.waitForFunction(() => Reflect.get(window, 'release'))
  await button('下一页').click()
  await page.getByText('2 / 3').waitFor()
  await second.dblclick()
  await inline.fill('Second draft')
  if (scenario !== 'editing') await inline.blur()
  await page.evaluate(() => Reflect.get(window, 'release')())
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  if (scenario === 'editing') {
    expect(await inline.isVisible()).toBe(true)
    await inline.blur()
  }
  await expect.poll(() => edits.length).toBe(2)
  await expect.poll(() => session.read().undoDepth).toBe(failed ? 1 : 2)
  expect(session.read().model).toMatchObject({ source: source.replace('First title', failed ? 'First title' : 'First draft')
    .replace('Second title', 'Second draft') })
  if (failed) expect(await page.getByLabel('保留的 HTML 文字草稿：First title').inputValue()).toBe('First draft')
})

it.each([0, 2])('preserves the exact source selection (%i characters) when preview locates the node', async length => {
  const { page, button, selection } = await openEditor()
  await button('源码').click()
  await page.locator('.cm-content').waitFor()
  const caret = source.indexOf('First title') + 5
  await page.evaluate(selection => Reflect.get(window, 'editor')().dispatch({ selection }), { anchor: caret, head: caret + length })
  await button('预览').click()
  await selection.waitFor()
  await button('源码').click()
  await page.locator('.cm-content:focus').waitFor()
  await page.keyboard.type('!')
  expect(await page.evaluate(() => Reflect.get(window, 'editor')().state.doc.toString())).toBe(source.slice(0, caret) + '!' + source.slice(caret + length))
})
