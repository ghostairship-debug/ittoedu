// @vitest-environment node
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createGlxPreview, renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { glxPreviewResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { glxOfficeSession, roster } from '../../helpers/glxOfficeSession'
import { editorHit, programSourceAt, type EditorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { effectiveTextField, type InlinePlacement } from '../../../src/renderer/glx/glxInlineTarget'
import { prepareInlineEdit } from '../../../src/renderer/glx/glxInlineEdit'
import { framePatches } from '../../../src/renderer/glx/glxLiveFramePatch'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const host = `
  import { useState, useRef } from 'react'
  import { createRoot } from 'react-dom/client'
  import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
  function Editor() {
    const [view, set] = useState(window.initial)
    const ref = useRef()
    window.flush = () => ref.current.flush()
    window.locate = range => set(prev => ({ ...prev, sourceRange: range }))
    return <GlxSourceEditor ref={ref} {...view} path="index.html" point={{x:.12, y:.12, width:800, height:500}}
      onClose={()=>{}} onDirtyChange={dirty=>window.dirty=dirty} onBindings={seed=>window.bindingSeed=seed}
      onCommit={async (next, revision) => set(await window.commit(next, revision))} />
  }
  createRoot(document.querySelector('main')).render(<Editor />)
`

it('从程序字段修改列表数字、布尔值，联改跳转门槛与反馈，逐笔撤销并冷开运行', async () => {
  const source = `<main></main><p id="note"></p><script>
const stops = [{id:'a',title:'集合'}, {id:'b',title:'成行'}]
const groups = [{id:'blue',name:'甲班',count:18,enabled:true},{id:'red',name:'乙班',count:23,enabled:true}]
let active=0, passengers=groups.filter(g => g.enabled).reduce((n,g) => n+g.count, 0)
function move(i) {
  if (!ready()) return
  active = i
  document.querySelector('main').textContent=stops[active].title
}
function forward(){ move(active+1) }
function ready(){
  if (passengers < 42) { note.textContent = '至少42人'; return false }
  return true
}
function similar(){ return passengers < 42 }
</script>`
  const app = await glxOfficeSession({ 'index.html': source, '人数.xlsx': await roster() })
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } })
    page.setDefaultTimeout(4000)
    const view = () => ({ project: app.snapshot(), source: app.snapshot().files['index.html'] as string, revision: app.session.revision })
    await page.exposeFunction('commit', async (next: string, revision: number) => {
      const project = app.snapshot()
      project.files['index.html'] = next
      await app.session.commit(project, revision)
      return view()
    })
    await page.setContent('<style>body{margin:0}main{height:100vh}</style><main></main>')
    await page.evaluate(initial => { Object.assign(window, { initial }) }, view())
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    await page.getByText('程序字段与条件').click()
    const apply = async () => {
      const before = app.session.revision
      await page.getByRole('button', { name: '应用', exact: true }).click()
      await page.waitForFunction(() => !Reflect.get(window, 'dirty'))
      expect(app.session.revision).toBe(before + 1)
    }
    const test = async (html: string) => {
      const trial = await browser.newPage()
      await trial.setContent(html)
      await trial.evaluate('forward()')
      const text = await trial.locator('body').innerText()
      await trial.close()
      return text
    }
    await page.getByRole('button', { name: '编辑数据「乙班」' }).click()
    await page.getByRole('button', { name: '数量 · 数据联动' }).click()
    expect(await page.evaluate(() => Reflect.get(window, 'bindingSeed'))).toEqual({
      targetPath: 'index.html', targetField: '记录 · groups · id:"red" · count',
    })
    await page.getByLabel('数量', { exact: true }).fill('')
    expect(await page.evaluate(() => Reflect.get(window, 'flush')())).toBe(false)
    expect(view().source).toBe(source)
    await page.getByLabel('数量', { exact: true }).fill('24')
    expect(await page.evaluate(() => Reflect.get(window, 'flush')())).toBe(true)
    await page.waitForFunction(() => !Reflect.get(window, 'dirty'))
    expect(await test(view().source)).toBe('成行')
    await page.getByRole('button', { name: '编辑数据「甲班」' }).click()
    await page.getByLabel('enabled', { exact: true }).selectOption('false')
    await apply()
    expect(await test(view().source)).toBe('至少42人')
    await page.getByLabel(/^判断条件 · ready/).fill('45')
    await page.getByRole('button', { name: /预填为 45/ }).click()
    await apply()
    const saved = await app.save()
    expect(saved.files['index.html']).toContain('function similar(){ return passengers < 42 }')
    expect(saved.files['index.html']).toContain('if (passengers < 45)')
    expect(await test(saved.files['index.html'] as string)).toBe('至少45人')
    expect(await test((await app.history('undo')).files['index.html'] as string)).toBe('至少42人')
    expect(await test((await app.history('undo')).files['index.html'] as string)).toBe('成行')
  } finally { await browser.close() }
}, 30_000)

it('edits the selected source, drags a live button, edits CSS and both LaTeX forms in a sandbox, and flushes one GLX revision per action', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-source-'))
  const service = new DocumentHostService(root)
  onTestFinished(async () => {
    await closeTestDocuments(service)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const source = '<!doctype html><style>body{margin:0;color:navy}button{display:block;width:200px;height:100px}</style>' +
    '<body><button onclick="this.dataset.active=1">同一句</button><p>同一句</p><p>\\(a+b\\)</p><p>$$c=d$$</p>' +
    '<div id="slot"></div><script>const show=()=>\'<p>程序原文<br>保留第二行</p>\';document.getElementById("slot").innerHTML=show()</script>' +
    '<span id="total" style="color:orange">正在统计</span><script>document.getElementById("total").textContent=["本轮",3*8,"票"].join(" ")</script>' +
    '<div style="position:absolute;left:375px;top:140px;transform:scale(.9) rotate(-2deg)">' +
    '<button id="zoom" style="scale:1.2 .9;translate:5px 7px;transform-origin:0 0;transform:rotate(5deg)" onclick="this.dataset.active=1">放大</button></div>' +
    '\r\n'.repeat(60) + '<p hidden>' + '存档\t'.repeat(65) + '同一句</p>'
  const pages = [{ id: 'one', path: 'index.html', title: '编辑', width: 800, height: 500 }]
  const snapshot = await service.createGlx(createGlxModel({ title: '可视化编辑', entry: 'index.html', files: {
    'index.html': Buffer.from(source),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: ['one'] }] })),
  } }))
  const session = service.registry.get(snapshot.documentId)
  const port = createGlxProjectSession(session, { actor: 'human' })
  const current = () => port.snapshot().files['index.html'] as string
  const views = new Map<string, Response>()
  async function view() {
    const { revision } = session.read()
    const url = await createGlxPreview(session, session.read(), { pageId: 'one', editing: true,
      webContentsId: 7, renderOffice: async () => '' })
    const previewUrl = 'https://preview.test/' + revision
    views.set(previewUrl, glxPreviewResponse(new Request(url))!)
    return { source: current(), revision, previewUrl }
  }
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } })
    page.setDefaultTimeout(3500)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.exposeFunction('commit', async (next: string, revision: number) => {
      const project = port.snapshot()
      project.files['index.html'] = next
      await port.commit(project, revision)
      return view()
    })
    await page.route('**/*', async route => {
      const response = views.get(route.request().url())
      if (!response) return route.abort()
      await route.fulfill({ body: await response.text(), headers: Object.fromEntries(response.headers) })
    })
    await page.setContent('<style>body{margin:0}main{height:100vh}</style><main></main>')
    await page.evaluate(initial => { Object.assign(window, { initial }) }, await view())
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const field = page.getByLabel('选中文字')
    expect(await field.inputValue()).toBe('同一句')
    await page.getByRole('button', { name: '数据联动' }).click()
    const seed = await page.evaluate(() => Reflect.get(window, 'bindingSeed'))
    expect(seed.targetPath).toBe('index.html')
    expect(seed.staged.before).toBe(source)
    expect(seed.staged.after).toContain('id="' + seed.targetField + '"')
    expect(current()).toBe(source)
    await field.fill('改按钮')
    await field.press('Enter')
    const frame = page.frameLocator('iframe')
    await frame.getByText('改按钮').waitFor()
    expect(current()).toContain('>改按钮</button><p>同一句</p>')
    const box = (await page.getByTestId('glx-source-pick').boundingBox())!
    const markers = page.locator('.glx-source-stage .glx-locators')
    await markers.locator('path[d]').waitFor()
    expect((await markers.boundingBox())!.width).toBeCloseTo(box.width, 1)
    const scale = box.width / 800
    const move = (x: number, y: number) => page.mouse.move(box.x + scale * x, box.y + scale * y)
    await move(90, 55)
    await page.mouse.down()
    await field.waitFor()
    await move(130, 75)
    await expect.poll(() => frame.getByText('改按钮').evaluate(el => el.getBoundingClientRect().x)).toBeCloseTo(40, 0)
    await page.mouse.up()
    await expect.poll(() => current()).toMatch(/translate:\s*40px 20px/)
    const apply = page.getByRole('button', { name: '应用修改' })
    await page.getByLabel('CSS 规则').selectOption('0')
    await page.getByLabel('CSS 属性').selectOption({ label: 'color' })
    await page.getByLabel('color').fill('teal')
    await apply.click()
    await expect.poll(() => current()).toContain('color:teal')
    const inline = (await frame.locator('math').first().boundingBox())!
    await page.mouse.click(inline.x + inline.width / 2, inline.y + inline.height / 2)
    await page.getByLabel('公式 LaTeX').fill('a^2+b^2')
    await apply.click()
    await expect.poll(() => current()).toContain('\\(a^2+b^2\\)')
    await page.getByLabel('选择公式').selectOption('1')
    await page.getByLabel('公式 LaTeX').fill('\\frac{c}{d}')
    expect(await page.evaluate(() => Reflect.get(window, 'flush')())).toBe(true)
    await frame.locator('math mfrac').waitFor()
    expect(current()).toContain('$$\\frac{c}{d}$$')
    const scriptText = (await frame.locator('#slot p').boundingBox())!
    await page.mouse.click(scriptText.x + 12, scriptText.y + 8)
    expect(await field.inputValue()).toBe('程序原文')
    await field.fill('程序新稿')
    await field.press('Enter')
    await frame.getByText('程序新稿', { exact: false }).waitFor()
    expect(current()).toContain('<p>程序新稿<br>保留第二行</p>')
    expect(current()).not.toMatch(/glx\.edit|<math|cw-html-authoring/)
    expect(session.read().undoDepth).toBe(6)
    const total = frame.locator('#total')
    const live = await total.evaluate(node => {
      const rect = node.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await move(live.x, live.y)
    await page.mouse.down()
    await page.mouse.up()
    const style = page.getByLabel('行内 CSS')
    expect(await style.inputValue()).toBe('color:orange')
    expect(await page.getByRole('alert').textContent()).toContain('无法唯一定位这处文字')
    expect(await field.count()).toBe(0)
    const beforeStyle = current()
    await style.fill('color:purple')
    expect(await page.getByRole('alert').count()).toBe(0)
    await apply.click()
    await expect.poll(() => current()).toBe(beforeStyle.replace('color:orange', 'color:purple'))
    await frame.locator('#total[style="color:purple"]').waitFor()
    expect(await total.textContent()).toBe('本轮 24 票')
    const zoom = frame.locator('#zoom')
    const bounds = () => zoom.evaluate(node => node.getBoundingClientRect().toJSON() as DOMRect)
    const original = await bounds()
    await move(original.x + original.width / 2, original.y + original.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    const handle = page.getByRole('button', { name: '等比缩放所选元素' })
    await handle.hover()
    const corner = (await handle.boundingBox())!
    const drag = async () => {
      await page.mouse.down()
      await page.mouse.move(corner.x + corner.width / 2 + original.width * scale / 2,
        corner.y + corner.height / 2 + original.height * scale / 2)
      await page.locator('.glx-resize-guide').waitFor()
    }
    const beforeZoom = current()
    await drag()
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator('.glx-resize-guide').waitFor({ state: 'hidden' })
    expect(current()).toBe(beforeZoom)
    await handle.hover()
    await drag()
    expect(current()).toBe(beforeZoom)
    await page.mouse.up()
    await frame.locator('#zoom[style*="scale: "]').waitFor()
    const expanded = await bounds()
    expect(expanded.width / original.width).toBeCloseTo(1.5, 1)
    expect(expanded.height / original.height).toBeCloseTo(1.5, 1)
    expect(current()).toContain('translate:5px 7px;transform-origin:0 0;transform:rotate(5deg)')
    expect(current()).not.toContain('glx-resize')
    await page.getByRole('button', { name: '运行交互' }).click()
    expect(await markers.count()).toBe(0)
    const newX = expanded.x + expanded.width * .84
    expect(newX).toBeGreaterThan(original.right)
    await move(newX, expanded.y + expanded.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    expect(await zoom.getAttribute('data-active')).toBe('1')
    await frame.getByText('改按钮').click()
    expect(await frame.getByText('改按钮').getAttribute('data-active')).toBe('1')
    await page.getByRole('button', { name: '点选编辑' }).click()
    await markers.locator('path[d]').waitFor()
    // Search twice in the same file. A collapsed pane must reopen at the
    // selected source span without replacing the running frame.
    await page.setViewportSize({ width: 370, height: 460 })
    await page.getByRole('button', { name: '收起源码' }).click()
    const code = page.getByLabel('原件源码')
    expect(await code.isVisible()).toBe(false)
    const from = current().lastIndexOf('同一句')
    const locate = () => page.evaluate(range => Reflect.get(window, 'locate')(range), { from, to: from + 3 })
    const selected = () => code.evaluate((area: HTMLTextAreaElement) => area.value.slice(area.selectionStart, area.selectionEnd))
    await locate()
    await expect.poll(selected).toBe('同一句')
    expect(await code.evaluate(node => node === document.activeElement && node.scrollLeft > 0 && node.scrollTop > 0)).toBe(true)
    await expect.poll(() => page.locator('.glx-source-text pre').textContent()).toContain('61')
    await code.press('Control+Home')
    expect(await selected()).toBe('')
    await locate()
    await expect.poll(selected).toBe('同一句')
    expect(await frame.getByText('改按钮').getAttribute('data-active')).toBe('1')
    await page.evaluate(() => {
      window.addEventListener('keydown', event => {
        if (event.ctrlKey && event.key === 's' && !event.defaultPrevented) {
          event.preventDefault()
          document.body.dataset.save = 'received'
        }
      })
    })
    await code.press('Control+s')
    expect(await page.locator('body').getAttribute('data-save')).toBe('received')
    await page.getByRole('button', { name: '收起源码' }).click()
    const pick = page.getByTestId('glx-source-pick')
    const prior = await pick.boundingBox()
    await page.getByLabel('选择公式').selectOption('1')
    await page.locator('.glx-source-selected').click()
    expect(await page.getByLabel('公式 LaTeX').evaluate(node => node === document.activeElement)).toBe(true)
    expect(await pick.boundingBox()).toEqual(prior)
    await page.getByRole('button', { name: '展开源码' }).click()
    await expect.poll(selected).toBe('\\frac{c}{d}')
    await page.setViewportSize({ width: 1200, height: 700 })
    await page.getByLabel('选择公式').selectOption('1')
    await page.getByLabel('公式 LaTeX').fill('\\frac{')
    expect(await page.evaluate(() => Reflect.get(window, 'flush')())).toBe(false)
    expect(await page.getByLabel('公式 LaTeX').inputValue()).toBe('\\frac{')
    expect(session.read().undoDepth).toBe(8)
    expect((await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch,
      baseRevision: session.read().revision, operationId: 'undo-scale', actor: 'human',
      mutation: { type: 'undo' } })).status).toBe('applied')
    expect(current()).toBe(beforeZoom)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)

function editorPicker(page: Page) {
  const frame = page.frameLocator('iframe')
  return async (selector: string, request: number, verify?: number) => {
    const point = await frame.locator(selector).evaluate(el => {
      const rect = el.getBoundingClientRect()
      return { x: (rect.x + 7) / innerWidth, y: (rect.y + 7) / innerHeight }
    })
    return page.evaluate(message => new Promise(resolve => {
      const target = document.querySelector('iframe')!.contentWindow!
      function receive(event: MessageEvent) {
        if (event.source !== target || event.data?.request !== message.request) return
        window.removeEventListener('message', receive)
        resolve(event.data)
      }
      window.addEventListener('message', receive)
      target.postMessage(message, '*')
    }), { type: 'glx.edit.activate', ...point, request, verify })
  }
}

it('在同文原件之间插入克隆项，不把克隆项当作原文末项', async () => {
  const path = 'index.html'
  const source = '<!doctype html><main><article><h2>图鉴</h2><small>早</small></article>' +
    '<script>const item=document.querySelector("article").cloneNode(true);' +
    'item.querySelector("small").textContent="午"; document.querySelector("main").appendChild(item)</script>' +
    '<article><h2>图鉴</h2><small>晚</small></article></main>'
  const app = await glxOfficeSession({ [path]: source })
  const browser = await launchTestChromium()
  try {
    const project = app.snapshot(), page = await browser.newPage()
    let body = await renderGlxSource(project, path, { editing: true, renderOffice: async () => '', mediaUrl: () => '' })
    await page.route('https://editor.test/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: route.request().url().endsWith('/preview') ? body : '<iframe width="640" height="450" sandbox="allow-scripts" src="/preview"></iframe>' }))
    await page.goto('https://editor.test/')
    const pick = editorPicker(page)
    const copy = editorHit.parse(await pick('article:nth-of-type(2) h2', 1))
    expect(copy.staticRun).toBe(false)
    const field = effectiveTextField(path, source, project.files, copy).field!
    project.files[path] = field.replace('午间图鉴')
    body = await renderGlxSource(project, path, { editing: false, renderOffice: async () => '', mediaUrl: () => '' })
    expect(body).not.toContain('__glxCopies')
    await page.reload()
    expect(await page.frameLocator('iframe').locator('h2').allInnerTexts()).toEqual(['图鉴','午间图鉴','图鉴'])
  } finally { await browser.close() }
}, 20_000)

it('首屏和重置分支同文时，只提交当前文字的真实来源，保存重开后两条分支各自生效', async () => {
  const path = 'index.html'
  const html = `<!doctype html><body><p id="line">出发</p><button>重置</button>
    <script>
      const rows = [{ label: "出发" }, { label: "出发" }]
      function say(value) { document.getElementById('line').textContent = value }
      document.querySelector('button').onclick = () => say(rows[1].label)
    </script>`
  const app = await glxOfficeSession({ [path]: html })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    const frame = page.frameLocator('iframe')
    const pick = editorPicker(page)
    let body = ''
    await page.route('https://editor.test/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: route.request().url().endsWith('/preview') ? body :
        '<iframe sandbox="allow-scripts" src="/preview"></iframe>',
    }))
    const display = async (project = app.snapshot(), editing = true) => {
      body = await renderGlxSource(project, path, { editing, renderOffice: async () => '', mediaUrl: () => '' })
      if (!editing) expect(body).not.toMatch(/__glxStaticText|__guolingText/)
      await page.goto('https://editor.test/')
      await frame.locator('#line').waitFor()
    }
    async function edit(value: string, request: number) {
      const project = app.snapshot(), pageId = project.deck.pages[0].id
      const source = project.files[path] as string, revision = app.session.revision
      const hit = editorHit.parse(await pick('#line', request))
      const verified = editorHit.parse(await pick('#line', request + 1, request))
      const { field } = effectiveTextField(path, source, project.files, hit)
      expect(field).toBeDefined()
      const program = field!.program && { path, ...field!.program }
      const placement = { path, source, pageId, revision } as InlinePlacement
      const draft = { placement, field: field!, hit, program, value, runs: [], composing: false }
      const current = { active: true, project, pageId, revision }
      if (hit.observedText) {
        const invalid = { ...hit, observedText: { ...hit.observedText, invalid: true } }
        expect(effectiveTextField(path, source, project.files, invalid).field).toBeUndefined()
        expect(() => prepareInlineEdit(draft, current, invalid)).toThrow('当前画面')
        const changed = { ...project, files: { [path]: source.replace('rows[1]', 'rows[0]') } }
        expect(() => prepareInlineEdit(draft, { ...current, revision: revision + 1, project: changed })).toThrow('当前画面')
      }
      project.files[path] = prepareInlineEdit(draft, current, verified).source
      await app.session.commit(project, revision)
      return hit
    }
    await display()
    expect(await edit('初次出发', 1)).toMatchObject({ staticRun: true })
    expect(app.snapshot().files[path]).toBe(html.replace('>出发<', '>初次出发<'))
    await display()
    await frame.locator('button').click()
    expect(await edit('再次出发', 3)).toMatchObject({ observedText: { record: 2 } })
    const saved = await app.save()
    expect(saved.files[path]).toContain('[{ label: "出发" }, { label: "再次出发" }]')
    await display(saved, false)
    expect(await frame.locator('#line').textContent()).toBe('初次出发')
    await frame.locator('button').click()
    expect(await frame.locator('#line').textContent()).toBe('再次出发')
  } finally { await browser.close() }
}, 20_000)

it('试玩中同步记录和原文，后续重绘、撤销仍使用当前稿，不重放页面动作', async () => {
  const path = 'index.html'
  const html = `<!doctype html><body><p id="title">原文</p><p id="line"></p><button>0</button><script>
    const station = { name: "东门" }
    const next = document.querySelector("button")
    function draw() { document.getElementById("line").textContent = station.name }
    next.onclick = () => { next.textContent = String(Number(next.textContent) + 1); draw() }
    draw()
  </script>`
  const app = await glxOfficeSession({ [path]: html })
  const project = app.snapshot()
  const preview = await renderGlxSource(project, path, { editing: true, renderOffice: async () => '', mediaUrl: () => '' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.route('https://editor.test/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: route.request().url().endsWith('/preview') ? preview :
        '<iframe sandbox="allow-scripts" src="/preview"></iframe>',
    }))
    await page.goto('https://editor.test/')
    const pick = editorPicker(page), frame = page.frameLocator('iframe')
    const patch = (before: string, after: string) => page.evaluate(patches => new Promise(resolve => {
      const target = document.querySelector('iframe')!.contentWindow!
      function receive(event: MessageEvent) {
        if (event.source !== target || event.data?.type !== 'glx.edit.result') return
        window.removeEventListener('message', receive)
        resolve(event.data)
      }
      window.addEventListener('message', receive)
      target.postMessage({ type: 'glx.edit.patch', request: 10, revision: 2, patches }, '*')
    }), framePatches(before, after, project, path))
    await frame.locator('button').click()
    const title = html.replace('原文', '新标题')
    expect(await patch(html, title)).toMatchObject({ ok: true })
    expect(await pick('#title', 1)).toMatchObject({ staticRun: true, text: '新标题' })
    const hit = editorHit.parse(await pick('#line', 2))
    const updated = effectiveTextField(path, title, project.files, hit).field!.replace('北门')
    expect(await patch(title, updated)).toMatchObject({ ok: true })
    expect(await pick('#line', 3)).toMatchObject({ text: '北门', observedText: hit.observedText })
    await frame.locator('button').click()
    expect(await frame.locator('#line').textContent()).toBe('北门')
    expect(await patch(updated, title)).toMatchObject({ ok: true })
    await frame.locator('button').click()
    expect(await frame.locator('#line').textContent()).toBe('东门')
    expect(await frame.locator('button').textContent()).toBe('3')
    await frame.locator('#title').evaluate(node => { (node.firstChild as Text).data = '新标题' })
    expect(await patch(title, html)).toMatchObject({ ok: false, unchanged: true })
    expect(await frame.locator('#title').textContent()).toBe('新标题')
  } finally { await browser.close() }
}, 20_000)

it('edits only the observed external record despite matching placeholders, unused templates and runtime sorting', async () => {
  const html = '<!doctype html><body><h1 id="title">东门</h1><h2 id="empty"></h2><h3 id="derived">东门</h3>' +
    '<h4 id="static">东门</h4><h5 id="changed">东门</h5><button>调序</button><script src="main.js"></script>' +
    '<script src="patch.js"></script><script>function mutateInside(row,key){row[key]="东门"}</script>'
  const js = `const items=[{id:'a',title:'东门'},{id:'b',title:'东门'}]
    function unused(){document.querySelector('#title').textContent='东门'}
    const overridden={name:'东门'}
    overridden.name='东门'
    document.querySelector('#changed').textContent=overridden.name
    function show(){
      const item=items.find(it=>it.id==='b')
      document.getElementById('title').textContent=item.title
      document.querySelector('#empty').innerText=item.title
      document.querySelector('#derived').textContent=item.title.trim()
    }
    document.querySelector('button').onclick=()=>{ items.reverse(); show() }
    show()
    window.stations=items
    window.redraw=show`
  const patch = `window.updateItem=(mode)=>{
    const row=window.stations.find(it=>it.id==='b')
    const key='title', changes={title:'东门'}
    switch(mode){
      case 'dynamic': {
        const fn=()=>{}
        fn()
        row[key]='东门'
        break
      }
      case 'assign': Object.assign(row, changes); break
      case 'reflect': Reflect.set(row,key,'东门'); break
      case 'after': row[key]='东门'; return
      case 'destructure': ({title:row.title}=changes); break
      case 'array': [row.title]=['东门']; break
      case 'define': Object.defineProperties(row,{title:{value:'东门'}}); break
      case 'inline': window.mutateInside(row,key); break
      case 'text': document.getElementById('title').firstChild.data='东门'; return
      case 'other': window.stations.find(it=>it.id==='a').title='东门'; break
    }
    window.redraw()
  }`
  const app = await glxOfficeSession({ 'index.html': html, 'main.js': js, 'patch.js': patch })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    const project = app.snapshot()
    const render = (editing = true) => renderGlxSource(project, 'index.html', {
      renderOffice: async () => '', mediaUrl: () => '', editing,
    })
    const frame = page.frameLocator('iframe')
    await page.route('https://editor.test/**', async route => {
      const body = route.request().url().endsWith('/preview') ? await render()
        : '<iframe width="650" height="460" sandbox="allow-scripts" src="/preview"></iframe>'
      await route.fulfill({ body, contentType: 'text/html; charset=utf-8' })
    })
    async function display() {
      await page.goto('https://editor.test/')
      await frame.locator('#empty').waitFor()
    }
    const pick = editorPicker(page)
    const resolve = (hit: EditorHit) => effectiveTextField('index.html', html, project.files, hit)
    for (const mode of ['dynamic', 'assign', 'destructure', 'array', 'define', 'reflect', 'after', 'inline', 'text', 'other']) {
      await display()
      await frame.locator('#title').evaluate((_, mode) => Reflect.get(window, 'updateItem')(mode), mode)
      const match = resolve(editorHit.parse(await pick('#title', 10)))
      if (mode === 'other') expect(match.record).toContain('b')
      else {
        expect(match.field, mode).toBeUndefined()
        expect(match.issue, mode).toMatch(/main\.js.*b.*title/)
      }
    }
    await display()
    const first = editorHit.parse(await pick('#title', 1))
    expect(first.text).toBe('东门')
    expect(resolve({ ...first, programWrite: undefined }).field).toBeUndefined()
    await frame.locator('button').click()
    expect(await pick('#title', 2, 1)).toMatchObject({ type: 'glx.edit.miss' })
    const actual = editorHit.parse(await pick('#title', 3))
    const verified = resolve(editorHit.parse(await pick('#title', 4, 3)))
    expect(verified).toMatchObject({ path: 'main.js', key: 'title', record: expect.stringContaining('b') })
    expect(programSourceAt('index.html', html, project.files, actual)).toEqual({
      path: 'main.js', from: verified.field!.from, to: verified.field!.to,
    })
    expect(resolve(editorHit.parse(await pick('#empty', 5))).record).toBe(verified.record)
    expect(resolve(editorHit.parse(await pick('#derived', 6))).issue).toContain('main.js · item.title.trim()')
    expect(resolve(editorHit.parse(await pick('#changed', 9))).issue).toContain('main.js')
    expect(resolve(editorHit.parse(await pick('#static', 7))).field?.replace('静态')).toBe(html.replace('id="static">东门', 'id="static">静态'))
    project.files[verified.path] = verified.field!.replace('西门')
    expect(project.files['main.js']).toBe(js.replace("id:'b',title:'东门'", 'id:\'b\',title:"西门"'))
    expect(project.files['index.html']).toBe(html)
    expect(resolve(first).field).toBeUndefined()
    await display()
    expect(await frame.locator('#title').textContent()).toBe('西门')
    expect(resolve(editorHit.parse(await pick('#empty', 8))).field?.value).toBe('西门')
    expect(await render(false)).not.toContain('__glxTextWriter')
  } finally { await browser.close() }
}, 20_000)

it('locates a reordered, repeated TSX row in the actual imported data by its visible key', () => {
  const html = '<main id="people"></main><script type="module" src="./App.tsx"></script>'
  const app = 'import { people } from "./records.ts"; export function App(){ return <ul id="list">{people.map(item=>' +
    '<li key={item.id} data-id={item.id}>{item.name}</li>)}</ul> }'
  const data = 'export const people = [{id:"a",name:"同名"},{id:"b",name:"同名"}]'
  const hit = { path: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'li', index: 1 }],
    list: { key: 'b', host: 'list', attribute: 'id', tag: 'li' }, text: '同名' } as EditorHit
  const locate = (text: string, template = app) => programSourceAt('src/index.html', html,
    { 'src/App.tsx': template, 'src/records.ts': text }, hit)
  expect(locate(data)).toEqual({ path: 'src/records.ts', from: data.lastIndexOf('"同名"'), to: data.lastIndexOf('"同名"') + 4 })
  const reordered = data.replace('"a"', '"temp"').replace('"b"', '"a"').replace('"temp"', '"b"')
  expect(locate(reordered)?.from).toBe(reordered.indexOf('"同名"'))
  expect(locate(data.replace('"a"', '"b"'))).toBeUndefined()
  expect(locate(data, app.replace('data-id={item.id}', 'data-id={item.name}'))).toBeUndefined()
  for (const list of ['people.slice().sort((a,b)=>a.id.localeCompare(b.id))', '[...people].sort((a,b)=>b.id.localeCompare(a.id))'])
    expect(locate(data, app.replace('people.map', list + '.map'))?.from).toBe(data.lastIndexOf('"同名"'))
  expect(locate(data, app.replace('people.map', 'people.slice().sort((a,b)=>mutate(a,b)).map'))).toBeUndefined()
  for (const alias of ['people.slice()', '[...people]']) {
    const template = app.replace('export function', 'const copy=' + alias + '; copy[1].name="同名"; export function')
    expect(locate(data, template)).toBeUndefined()
  }
  const native = { ...hit, path: hit.path.map(step => step.name === 'li' ? { ...step, id: 'b' } : step) }
  expect(programSourceAt('src/index.html', html, {
    'src/App.tsx': app.replace('data-id={item.id}', 'id={item.id}'), 'src/records.ts': data,
  }, native)?.from).toBe(data.lastIndexOf('"同名"'))
})

it('commits the displayed nested React field by call site and record key after filtering and sorting', async () => {
  const runtime = await build({ stdin: { contents: 'export { default as React } from "react"; export {createRoot} from "react-dom/client"',
    resolveDir: process.cwd() }, format: 'esm', write: false, bundle: true, minify: true, platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const html = '<!doctype html><html><head></head><body><main><div><ul></ul><ul><li>同名</li><li>同名</li></ul></div></main>' +
    '<script type="module" src="./Cards.tsx"></script></body></html>'
  const cards = `import {React,createRoot} from './runtime.js'
    import {people,heading} from './records'
    function Cards() { return <div>
      <ul>{people.filter(p=>p.active).sort((a,b)=>a.rank-b.rank).map(row=>
        <li key={row.id} id={row.id}><b>{row.group}</b><span><strong>{row.name}</strong></span></li>)}</ul>
      <p id="intro">名单</p><h2>{heading}</h2>
      <ul>{people.map(row=><li key={row.id}>{row.name}</li>)}</ul>
    </div> }
    createRoot(document.querySelector('main')).render(<Cards />)`
  const data = 'export const people=[{id:"a",name:"同名",group:"同名",rank:2,active:true},' +
    '{id:"b",name:"同名",group:"同名",rank:1,active:true},{id:"c",name:"同名",group:"同名",rank:0,active:false}];export const heading="名单"'
  const app = await glxOfficeSession({ 'index.html': html, 'Cards.tsx': cards, 'records.ts': data,
    'runtime.js': runtime.outputFiles[0].text })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage(), pick = editorPicker(page)
    page.setDefaultTimeout(3500)
    const project = app.snapshot()
    let editing = true
    await page.route('https://editor.test/**', async route => {
      const body = route.request().url().endsWith('/preview') ? await renderGlxSource(project, 'index.html', {
        editing, renderOffice: async () => '', mediaUrl: () => '',
      }) : '<iframe width="640" height="460" sandbox="allow-scripts" src="/preview"></iframe>'
      await route.fulfill({ body, contentType: 'text/html; charset=utf-8' })
    })
    await page.goto('https://editor.test/')
    const f = page.frameLocator('iframe')
    await f.locator('#b strong').waitFor()
    expect(await f.locator('ul:first-child li').evaluateAll(nodes => nodes.map(n => n.id))).toEqual(['b', 'a'])
    const select = async (selector: string, request: number) =>
      effectiveTextField('index.html', html, project.files, editorHit.parse(await pick(selector, request)))
    const selected = await select('#b strong', 1)
    expect(selected).toMatchObject({ path: 'records.ts', record: 'id:"b"', key: 'name' })
    expect((await select('ul:last-child li:nth-child(2)', 2)).field).toBeUndefined()
    const locate = async (selector: string, request: number) =>
      programSourceAt('index.html', html, project.files, editorHit.parse(await pick(selector, request)))
    expect(await locate('#intro', 3)).toEqual({ path: 'Cards.tsx', from: cards.indexOf('名单'), to: cards.indexOf('名单') + 2 })
    expect(await locate('h2', 4)).toEqual({ path: 'records.ts', from: data.indexOf('"名单"'), to: data.indexOf('"名单"') + 4 })
    const next = selected.field!.replace('改第二条')
    expect(next).toBe(data.replace('id:"b",name:"同名"', 'id:"b",name:"改第二条"'))
    project.files[selected.path] = next
    await app.session.commit(project, app.session.revision)
    expect((await app.history('undo')).files['records.ts']).toBe(data)
    expect((await app.history('redo')).files['records.ts']).toBe(next)
    expect((await app.save()).files).toMatchObject({ 'index.html': html, 'Cards.tsx': cards, 'records.ts': next })
    editing = false
    await page.goto('https://editor.test/')
    await f.locator('#b strong').waitFor()
    expect(await f.locator('ul:first-child strong').allTextContents()).toEqual(['改第二条', '同名'])
    expect(await f.locator('#b b').textContent()).toBe('同名')
    expect(await f.locator('[data-guoling-jsx-site]').count()).toBe(0)
  } finally { await browser.close() }
}, 30_000)

it('retains open source inputs across tabs and external updates, then applies files and entry together', async () => {
  const html = '<link rel="stylesheet" href="src/page.css"><p>欢迎</p><ul id="rows"></ul><script type="module" src="src/list.js"></script>'
  const list = 'const data=[{id:"b",name:"同名"},{id:"a",name:"同名"}];' +
    'document.getElementById("rows").innerHTML=data.map(item=>`<li data-id="${item.id}">${item.name}</li>`).join("")'
  const pages = ['index.html', 'other.html'].map((path, i) => ({ id: i ? 'other' : 'first', path, title: path, width: 800, height: 500 }))
  const app = await glxOfficeSession({ 'index.html': html, 'other.html': '<p>下一页</p>', 'src/page.css': 'p {color:red}', 'src/list.js': list,
    '.guoling/deck.json': JSON.stringify({ pages, toc: [{ pageIds: ['first', 'other'] }] }) })
  const bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import { createRef } from 'react'
    import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
    const root = createRoot(document.querySelector('main')), ref = createRef()
    window.read = () => ref.current.drafts()
    window.flush = () => ref.current.flush()
    window.show = ({project, revision, buildError}) => root.render(<GlxSourceEditor ref={ref} project={project} path="index.html"
      buildError={buildError}
      previewUrl="https://preview.test/entry" size={{width:800,height:500}}
      source={project.files['index.html']} revision={revision} onClose={()=>{}} onDirtyChange={v=>window.dirty=v}
      onCommitSources={async (change, base) => window.show(await window.send(change, base))} />)
    `, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, outdir: 'memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 630 } })
    page.setDefaultTimeout(3500)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    const view = () => ({ project: app.snapshot(), revision: app.session.revision })
    const display = () => page.evaluate(value => Reflect.get(window, 'show')(value), view())
    await page.exposeFunction('send', async (change: object, baseRevision: number) => {
      await operateGlx(app.host, undefined!, { ...change, documentId: app.documentId, epoch: app.epoch, baseRevision })
      return view()
    })
    const url = await createGlxPreview(app.owner, app.owner.read(), { pageId: 'first', editing: true,
      webContentsId: 7, renderOffice: async () => '' })
    const response = glxPreviewResponse(new Request(url))!
    await page.route('https://preview.test/entry', async route =>
      route.fulfill({ body: await response.text(), headers: Object.fromEntries(response.headers) }))
    await page.setContent('<style>body{margin:0}main{height:100vh}</style><main></main>')
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    await display()
    const code = page.getByLabel('原件源码', { exact: true })
    const item = page.frameLocator('iframe').locator('li[data-id=a]')
    // The original is scaled to fit. Project the actual text point onto
    // the pick surface instead of clicking blank space below the list.
    const point = await item.evaluate(el => {
      const box = el.getBoundingClientRect()
      return { x: (box.left + 4) / innerWidth, y: (box.top + box.height / 2) / innerHeight }
    })
    const pick = (await page.getByTestId('glx-source-pick').boundingBox())!
    await page.mouse.click(pick.x + point.x * pick.width, pick.y + point.y * pick.height)
    await page.getByRole('tab', { name: 'list.js', selected: true }).waitFor()
    expect(await code.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(list.lastIndexOf('"同名"'))
    await code.pressSequentially('"改第二项"')
    await page.getByRole('tab', { name: 'index.html' }).click()
    const changed = html.replace('欢迎', '早上好')
    await code.fill(changed)
    await code.press('Control+f')
    await page.getByLabel('本文件查找').fill('早上好')
    await page.getByLabel('本文件查找').press('Enter')
    await page.getByRole('button', { name: '入口与依赖' }).click()
    await page.getByRole('button', { name: 'src/page.css', exact: true }).click()
    await code.fill('p {color:blue}')
    await page.getByRole('tab', { name: 'index.html' }).click()
    expect(await page.getByLabel('本文件查找').inputValue()).toBe('早上好')
    expect(await code.evaluate((input: HTMLTextAreaElement) => input.value.slice(input.selectionStart, input.selectionEnd))).toBe('早上好')
    await page.getByRole('button', { name: '新建文件' }).click()
    await page.getByLabel('新文件相对路径').fill('src/data.js')
    await page.getByRole('button', { name: '新建', exact: true }).click()
    await code.fill('export const n = 7')
    await page.getByRole('tab', { name: 'index.html' }).click()
    const rewired = changed.replace('<link rel="stylesheet" href="src/page.css">', '<script type="module" src="src/data.js"></script>')
    await code.fill(rewired)
    await page.getByRole('button', { name: '入口与依赖' }).click()
    expect(await page.getByRole('button', { name: 'src/page.css', exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'src/data.js', exact: true }).click()
    expect(await code.inputValue()).toBe('export const n = 7')
    await page.getByRole('button', { name: '入口与依赖' }).click()
    await page.getByRole('tab', { name: 'page.css' }).click()
    await code.press('Control+z')
    expect(await code.inputValue()).toBe('p {color:red}')
    await code.press('Control+y')
    expect(await code.inputValue()).toBe('p {color:blue}')
    expect(await page.evaluate(() => Reflect.get(window, 'read')())).toEqual({
      'index.html': rewired, 'src/page.css': 'p {color:blue}', 'src/data.js': 'export const n = 7',
      'src/list.js': list.replace('id:"a",name:"同名"', 'id:"a",name:"改第二项"'),
    })
    expect(app.owner.read().undoDepth).toBe(0)
    const external = app.snapshot()
    external.files['src/page.css'] = 'p {color:purple}'
    await app.session.commit(external, app.session.revision)
    await display()
    await page.getByRole('button', { name: '入口与依赖' }).click()
    await page.getByLabel('工程入口页').selectOption('other')
    const flush = () => page.evaluate(() => Reflect.get(window, 'flush')())
    expect(await flush()).toBe(false)
    expect(await code.inputValue()).toBe('p {color:blue}')
    await page.getByRole('button', { name: '用本地输入作为草稿' }).click()
    expect(await flush()).toBe(true)
    expect(app.owner.read().undoDepth).toBe(2)
    const final = app.snapshot()
    expect(final.files).toMatchObject({ 'index.html': rewired, 'src/page.css': 'p {color:blue}', 'src/data.js': 'export const n = 7' })
    expect(final.files['src/list.js']).toContain('{id:"b",name:"同名"},{id:"a",name:"改第二项"}')
    expect(final.manifest.entry).toBe('other.html')
    expect(await app.history('undo')).toEqual(external)
    expect(await app.history('redo')).toEqual(final)
    expect(await app.save()).toEqual(final)
    const invalid = app.snapshot()
    invalid.files['src/list.js'] += '\nconst 示例 = ;'
    await app.session.commit(invalid, app.session.revision)
    const buildError = await createGlxPreview(app.owner, app.owner.read(), { pageId: 'first', editing: true,
      webContentsId: 7, renderOffice: async () => '' }).then(() => '', (e: Error) => e.message)
    expect(buildError).toContain('src/list.js:2:')
    await page.evaluate(value => Reflect.get(window, 'show')(value), { ...view(), buildError })
    await page.getByRole('button', { name: /查看错误位置/ }).click()
    expect(await code.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(';')
    expect(await item.isVisible()).toBe(true)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
