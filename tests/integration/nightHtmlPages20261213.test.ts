// @vitest-environment node
import { build } from 'esbuild'
import type { Browser } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { legacyHtml } from '../helpers/legacyHtml'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { injectEarlyPreviewAgent } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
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
      window.desktopAPI = {documents: {dispatch: async operation => {
        const {result, snapshot} = await window.dispatchDocument(operation)
        render(snapshot)
        return result
      }}, workspaceFiles: async request => {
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
  const frame = await build({ entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'], bundle: true, platform: 'browser', write: false })
  agent = frame.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script')
  browser = await launchTestChromium({ timeout: 120_000 })
}, 300_000)
afterAll(async () => browser?.close(), 120_000)

async function openEditor(rejectFirst = false, html = source) {
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'html', epoch: 'epoch', model: driver.load(new TextEncoder().encode(html)),
    binding: { kind: 'file', path: 'fixture.html', version: null, bindingVersion: 1 } }, driver,
  { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const lease = { leaseId: 'lease', loadId: 'load', documentId: session.documentId, epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'http://localhost/frame' }
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  onTestFinished(() => page.close())
  page.setDefaultTimeout(30_000)
  const edits: HtmlPreviewRequest[] = []
  await page.exposeFunction('dispatchDocument', async (operation: Parameters<typeof session.execute>[0]) => {
    const result = await session.execute(operation)
    return { result, snapshot: session.read() }
  })
  await page.exposeFunction('callHost', async (request: HtmlPreviewRequest) => {
    const context = { lease, tabId: 'tab', snapshot: session.read(), entryRealPath: 'fixture.html', rootRealPath: '.', bindingPath: 'fixture.html' }
    if (request.type === 'html-preview.open') return { ...lease, revision: session.read().revision }
    if (request.type === 'html-preview.resolve-target') return service.resolveTarget(request, context)
    if (request.type === 'html-preview.edit') {
      edits.push(request)
      const result = rejectFirst && edits.length === 1 ? { status: 'rejected', reason: 'stale-revision' } : await service.edit(request, context)
      return { result, snapshot: session.read() }
    }
  })
  await page.route('http://localhost/test', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>html,body,#root{margin:0;width:100%;height:100%}#root{display:flex}</style><div id="root"></div>' }))
  await page.route(lease.url, route => {
    const model = session.read().model
    if (model.kind !== 'text') throw new Error('Expected a text snapshot')
    return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: injectEarlyPreviewAgent(model.source, '<script>' + agent + '</script>', true) })
  })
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
  return { page, frame, button, edits, session, first: frame.getByText('First title'), second: frame.getByText('Second title'), selection: page.getByLabel('HTML 对象选框') }
}

const generated = `<!doctype html><style>p{font:24px/40px sans-serif}</style>
  <p id="first">小米</p><p id="second"></p><script>
  const names = ["小米", "小米"]
  function show(index) { document.querySelector("#second").textContent = names[index] }
  show(1)
  </script>`

it('edits a rendered value at the actual array index and runs the saved HTML cold', async () => {
  const { page, frame, session } = await openEditor(false, generated)
  await frame.locator('#second').dblclick()
  const input = page.getByRole('textbox', { name: '编辑此处文字' })
  await input.fill('小满')
  await input.blur()
  await expect.poll(() => session.read().undoDepth).toBe(1)
  const saved = await session.save()
  if (saved.model.kind !== 'text') throw new Error('Expected HTML')
  expect(saved.dirty).toBe(false)
  expect(saved.model.source).toContain('["小米", "小满"]')
  expect(saved.model.source).not.toMatch(/__guolingText|cw-html-authoring-records/)
  const cold = await browser.newPage()
  try {
    await cold.setContent(saved.model.source)
    expect(await cold.locator('p').allTextContents()).toEqual(['小米', '小满'])
    await cold.evaluate('show(0)')
    expect(await cold.locator('#second').textContent()).toBe('小米')
  } finally { await cold.close() }
})

it('keeps the input if the program repaints the same caption from a different record', async () => {
  const { page, frame, session } = await openEditor(false, generated)
  const caption = frame.locator('#second')
  await caption.dblclick()
  const input = page.getByRole('textbox', { name: '编辑此处文字' })
  await input.fill('保留输入')
  await caption.evaluate(() => Reflect.get(window, 'show')(0))
  await input.blur()
  await page.getByText(/这处文字尚未应用/).first().waitFor()
  expect(await input.textContent()).toBe('保留输入')
  expect(await session.drain()).toMatchObject({ undoDepth: 0, model: { source: generated } })
})

it('keeps a running second scene after editing its direct property beside a disconnected old record', async () => {
  const old = { orphan: { kind: 'text' as const, binding: { kind: 'dom' as const, baseline: 'Missing',
    path: [{ tag: 'body', index: 1 }, { tag: 'aside', index: 4 }] }, overrides: { text: 'Old edit' } } }
  const html = legacyHtml(`<p id="line"></p><script>
    const rows = [{caption: "Opening"}, {caption: "Second scene"}]
    function show(index) { document.querySelector("#line").textContent = rows[index].caption }
    show(0)
  </script>`, old)
  const { page, frame, session } = await openEditor(false, html)
  const caption = frame.locator('#line')
  await caption.evaluate(() => Reflect.get(window, 'show')(1))
  await caption.dblclick()
  const input = page.getByRole('textbox', { name: '编辑此处文字' })
  await input.fill('Edited scene')
  await input.press('Escape')
  await expect.poll(() => session.read().undoDepth).toBe(1)
  await expect.poll(() => caption.textContent()).toBe('Edited scene')
  await caption.evaluate(() => { const show = Reflect.get(window, 'show'); show(0); show(1) })
  expect(await caption.textContent()).toBe('Edited scene')
  const saved = session.read().model
  if (saved.kind !== 'text') throw new Error('Expected HTML')
  expect(readHtmlAuthoringRecords(saved.source)).toEqual(old)
  expect(saved.source).not.toContain('window.oldSoftware')
  expect(await page.getByText(/旧手改仍保留在文档中/).isVisible()).toBe(true)
})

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

it.each(['declarative', 'script', 'shared'])('edits one %s shadow host and reopens the saved source without preview code', async mode => {
  const template = '<template shadowrootmode="open"><button>Original</button></template>'
  const content = mode === 'declarative' ? template : ''
  const html = `<!doctype html><button id="normal">Original</button>
    <div id="left">${content}</div><div id="right">${content}</div>` + (mode !== 'declarative' ? `<script>
    ${mode === 'shared' ? "const caption = '<button>Original</button>'" : ''}
    function paint(host) {
      const root = host.shadowRoot || host.attachShadow({ mode: 'open' })
      root.innerHTML = ${mode === 'shared' ? 'caption' : "'<button>Original</button>'"}
    }
    document.querySelectorAll('div').forEach(paint)
  </script>` : '')
  const { page, frame, session } = await openEditor(false, html)
  await frame.locator('#left button').dblclick()
  const input = page.getByRole('textbox', { name: '编辑此处文字' })
  await input.fill('Edited & <left>')
  await input.blur()
  await expect.poll(() => session.read().undoDepth).toBe(1)
  const saved = await session.save()
  if (saved.model.kind !== 'text') throw new Error('Expected HTML')
  expect(saved.dirty).toBe(false)
  expect(saved.model.source).not.toMatch(/__guolingText|cw-html-authoring-records|cw-text:/)
  const cold = await browser.newPage()
  try {
    await cold.setContent(saved.model.source)
    const captions = () => Promise.all(['#left button', '#right button', '#normal'].map(s => cold.locator(s).textContent()))
    expect(await captions()).toEqual(['Edited & <left>', 'Original', 'Original'])
    if (mode !== 'declarative') {
      if (mode === 'shared') expect(saved.model.source).toContain("const caption = '<button>Original</button>'")
      await cold.evaluate(() => {
        const next = document.createElement('div')
        next.id = 'left'
        document.querySelector('#left')!.replaceWith(next)
        document.querySelectorAll('div').forEach(Reflect.get(window, 'paint'))
      })
      expect(await captions()).toEqual(['Edited & <left>', 'Original', 'Original'])
    }
  } finally { await cold.close() }
})
