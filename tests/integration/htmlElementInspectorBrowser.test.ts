// @vitest-environment node
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

async function withInspector(source: string, test: (input: {
  page: Page; filename: string; root: string; host: DocumentHostService; initial: DocumentSnapshot; read(): Promise<DocumentSnapshot>
}) => Promise<void>) {
  const [bundle, agent] = await Promise.all(['tests/helpers/htmlShortcutBrowserHarness.tsx', 'src/shared/html/preview/htmlPreviewAgent.ts']
    .map((file, i) => build({ entryPoints: [path.resolve(file)], bundle: true, format: 'iife', platform: 'browser',
      globalName: i ? undefined : 'HtmlShortcutFixture', target: 'es2022', write: false, outfile: 'fixture.js',
      loader: { '.css': 'css' }, logLevel: 'silent' })))
  const browser = await launchTestChromium()
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-inspect-'))
  try {
    const page = await browser.newPage({ viewport: { width: 1050, height: 720 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(6000)
    const filename = path.join(root, 'inspect.html')
    await fs.writeFile(filename, source)
    const host = new DocumentHostService(path.join(root, 'journal')), initial = await host.open(filename)
    if (initial.binding.kind !== 'file') throw new Error('Expected HTML file')
    const lease = { leaseId: 'inspector', loadId: 'test', documentId: initial.documentId, epoch: initial.epoch,
      revision: initial.revision, bindingVersion: initial.binding.bindingVersion, url: 'http://preview.test/frame' }
    const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
      execute: op => host.internalAPI.dispatch(op), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
    const read = () => host.internalAPI.read(initial.documentId)
    await page.route('http://localhost/workbench', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>html,body,#editor,.html-preview-pane{margin:0;width:100%;height:100%}</style><div id="editor"></div>' }))
    await page.route(lease.url + '**', async route => {
      const { model } = await read()
      if (model.kind !== 'text') throw new Error('Expected text source')
      await route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><script>' + agent.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>' + model.source })
    })
    await page.exposeFunction('htmlShortcutCall', async (request: HtmlPreviewRequest) => {
      const context = { lease, tabId: 'shortcut-tab', snapshot: await read(),
        bindingPath: filename, rootRealPath: root, entryRealPath: filename }
      if (request.type !== 'html-preview.edit-source' && request.type !== 'html-preview.resolve-target' &&
          request.type !== 'html-preview.edit') throw new Error('Unexpected request ' + request.type)
      const response = request.type === 'html-preview.resolve-target' ? await service.resolveTarget(request, context)
        : request.type === 'html-preview.edit' ? await service.edit(request, context) : await service.editSource(request, context)
      return { response, snapshot: await read() }
    })
    await page.exposeFunction('htmlShortcutHistory', async (type: 'undo' | 'redo') => {
      const current = await read()
      await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type } })
      return read()
    })
    await page.goto('http://localhost/workbench')
    await page.addStyleTag({ content: await fs.readFile('src/renderer/styles/variables.css', 'utf8') })
    for (const item of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: item.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const mountInput: { initial: unknown; lease: unknown } = { initial, lease }
    await page.evaluate(({ initial, lease }) => {
      ;(window as any).htmlInspector = (window as any).HtmlShortcutFixture.mountHtmlShortcutHarness(document.getElementById('editor'), initial, lease, true)
    }, mountInput)
    await test({ page, host, initial, read, root, filename })
    expect(errors).toEqual([])
  } finally {
    await browser.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function beginPick(page: Page) {
  await page.getByRole('button', { name: '拾取元素' }).click()
  await page.getByLabel('从预览拾取元素').waitFor()
}

it('HTML 编辑时可点选没有文字字段的绘制内容，保留控件层级且不改写源码', async () => {
  const source = `<style>
    button { width:200px; height:90px }
    i { display:block; width:40px; height:40px; margin:auto }
    i::after { content:""; display:block; width:100%; height:100%; background:orange }
    #badge { width:12vw; height:48px; margin:60px; box-shadow:inset 0 0 0 30px teal }
  </style><body><button aria-label="播放" onclick="this.remove()"><i></i></button>
  <script>const badge = document.createElement('div'); badge.id = 'badge'; document.body.append(badge)</script>
  <p>可改文字</p></body>`
  await withInspector(source, async ({ page, read }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const outline = page.getByLabel('HTML 对象选框')
    const tools = page.getByRole('toolbar', { name: 'HTML 对象快捷工具条' })
    await frame.locator('i').click()
    await tools.getByRole('button', { name: 'AI 修改' }).waitFor()
    expect((await outline.boundingBox())!.width).toBeCloseTo((await frame.locator('button').boundingBox())!.width, 0)
    await tools.getByRole('button', { name: '查看元素来源' }).click()
    expect(await page.getByLabel('元素层级').locator('[aria-pressed=true]').innerText()).toContain('button')
    await page.getByRole('button', { name: '关闭元素面板' }).click()
    const badge = frame.locator('#badge')
    await badge.click()
    await tools.getByRole('button', { name: '查看元素来源' }).waitFor()
    await badge.evaluate(el => { el.style.transform = 'translateX(35px)' })
    await expect.poll(async () => Math.abs(((await outline.boundingBox())?.x ?? 0) - (await badge.boundingBox())!.x)).toBeLessThan(1)
    await page.setViewportSize({ width: 960, height: 660 })
    await expect.poll(async () => Math.abs(((await outline.boundingBox())?.width ?? 0) - (await badge.boundingBox())!.width)).toBeLessThan(1)
    await page.keyboard.press('Escape')
    await outline.waitFor({ state: 'hidden' })
    await frame.locator('p').click({ position: { x: 12, y: 10 } })
    await page.getByRole('button', { name: '文字颜色' }).waitFor()
    expect((await read()).dirty).toBe(false)
  })
})

it('HTML 编辑可 Ctrl 切换整句和图形，也可从空白拖出虚线框选择多个对象', async () => {
  const source = `<style>
    p { position:absolute; top:120px; left:65px; margin:0; width:220px; font:22px/30px Arial }
    svg { position:absolute; top:100px; left:340px; width:80px; height:80px }
    button { position:absolute; top:125px; left:480px }
  </style><body><p>Try <b>this</b> example.</p>
    <svg viewBox="0 0 80 80"><g><rect width="50" height="70" fill="orange"/><circle r="20" cx="55" cy="45"/></g></svg>
    <button>Outside</button></body>`
  await withInspector(source, async ({ page, read }) => {
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    const outline = page.getByLabel('HTML 对象选框')
    const multi = page.getByRole('toolbar', { name: 'HTML 多选工具条' })
    const sentence = frame.locator('p'), shape = frame.locator('rect')
    await sentence.click({ position: { x: 12, y: 12 } })
    await outline.waitFor()
    await shape.click({ modifiers: ['Control'] })
    await multi.waitFor()
    expect(await outline.count()).toBe(2)
    // Hold Ctrl first so hit testing goes through the group drag surface.
    await page.keyboard.down('Control')
    await frame.locator('b').click()
    await page.keyboard.up('Control')
    await multi.waitFor({ state: 'hidden' })
    await expect.poll(async () => (await outline.boundingBox())?.width).toBeCloseTo((await frame.locator('svg').boundingBox())!.width, 0)
    const a = (await sentence.boundingBox())!, b = (await frame.locator('svg').boundingBox())!
    await page.mouse.move(a.x - 25, b.y - 14)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width + 20, b.y + b.height + 16, { steps: 5 })
    await frame.locator('[data-html-marquee]').waitFor()
    await page.mouse.up()
    await multi.waitFor()
    expect(await outline.count()).toBe(2)
    expect(await outline.evaluateAll(nodes => nodes.map(el => el.getAttribute('title')))).toContain('Try this example.')
    await page.keyboard.press('Escape')
    await outline.first().waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '缩小画布' }).click()
    const edge = (await page.locator('iframe[title="HTML 预览"]').boundingBox())!
    // Chromium returns child-frame coordinates before the iframe's CSS scale.
    const scale = edge.width / await frame.locator('html').evaluate(el => el.clientWidth)
    const svg = await frame.locator('svg').evaluate(el => el.getBoundingClientRect().toJSON())
    await page.mouse.move(edge.x - 12, edge.y + svg.top * scale - 18)
    await page.mouse.down()
    await page.mouse.move(edge.x + svg.right * scale + 12, edge.y + svg.bottom * scale + 12, { steps: 5 })
    await page.locator('[data-html-marquee]').waitFor()
    await page.mouse.up()
    await multi.waitFor()
    expect(await outline.count()).toBe(2)
    await multi.getByRole('button', { name: '取消多选' }).click()
    await page.mouse.dblclick(edge.x + (svg.left + 20) * scale, edge.y + (svg.top + 20) * scale)
    const editor = page.getByRole('dialog', { name: '图片编辑', exact: true })
    await editor.getByRole('button', { name: '向右旋转90°' }).waitFor()
    await editor.getByRole('region', { name: '图片原件画布' }).waitFor()
    await editor.getByRole('button', { name: '查看课件' }).click()
    await editor.getByRole('button', { name: '返回图片编辑' }).click()
    expect(await page.getByLabel('元素属性与定位').count()).toBe(0)
    expect((await read()).dirty).toBe(false)
  })
}, 25000)

it('HTML 多选整组移动与缩放保留相对位置，批量改字色和字号可整组撤销并离线重开', async () => {
  const source = `<style>
    p { position:absolute; left:100px; top:120px; width:180px; margin:0; color:navy; font:20px/40px Arial }
    #second { left:320px; top:180px; font-size:16px }
  </style><p id="first">A <b style="color:purple">bold</b> word</p><p id="second">An <i>italic</i> word</p>`
  await withInspector(source, async ({ page, read, host, initial, filename }) => {
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    await frame.locator('#first').click({ position: { x: 8, y: 20 } })
    await page.getByLabel('HTML 对象选框').waitFor()
    await frame.locator('#second').click({ position: { x: 8, y: 20 }, modifiers: ['Control'] })
    const tools = page.getByRole('toolbar', { name: 'HTML 多选工具条' })
    const size = tools.getByRole('spinbutton', { name: '字号' })
    expect(await size.getAttribute('placeholder')).toBe('混合')
    await size.fill('24')
    await size.press('Enter')
    const sizes = () => frame.locator('p,b,i').evaluateAll(nodes => nodes.map(el => getComputedStyle(el).fontSize))
    const colors = () => frame.locator('p,b,i').evaluateAll(nodes => nodes.map(el => getComputedStyle(el).color))
    await expect.poll(sizes).toEqual(Array(4).fill('24px'))
    const original = await colors()
    expect(original[1]).toBe('rgb(128, 0, 128)')
    expect((await read()).undoDepth).toBe(1)
    await tools.getByRole('button', { name: '文字颜色' }).click()
    await tools.getByRole('radio', { name: '红色' }).click()
    await expect.poll(colors).toEqual(Array(4).fill('rgb(239, 68, 68)'))
    await page.keyboard.press('Control+z')
    await expect.poll(colors).toEqual(original)
    expect(await sizes()).toEqual(Array(4).fill('24px'))
    const drag = async (name: string, dx: number, dy: number) => {
      await tools.waitFor()
      const target = (await page.getByLabel(name).first().boundingBox())!
      const x = target.x + target.width / 2, y = target.y + target.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 4 })
      await page.mouse.up()
    }
    const frames = (view: Pick<Page, 'locator'> = frame) => view.locator('p').evaluateAll(nodes => nodes.map(el => {
      const { x, y, width } = el.getBoundingClientRect()
      return [x, y, width].map(Math.round)
    }))
    await drag('HTML 对象选框', 30, 20)
    await expect.poll(() => frames()).toEqual([[130, 140, 180], [350, 200, 180]])
    await expect.poll(async () => (await read()).undoDepth).toBe(2)
    await drag('缩放 HTML 多选 se', 80, 20)
    await expect.poll(() => frames()).toEqual([[130, 140, 216], [394, 212, 216]])
    await expect.poll(async () => (await read()).undoDepth).toBe(3)
    await host.internalAPI.save(initial.documentId)
    const reopened = await page.context().browser()!.newPage({ offline: true })
    await reopened.setContent(await fs.readFile(filename, 'utf8'))
    expect(await frames(reopened)).toEqual(await frames())
    expect(await reopened.locator('b').evaluate(el => getComputedStyle(el).fontSize)).toBe('24px')
    expect(await reopened.locator('b').evaluate(el => getComputedStyle(el).color)).toBe(original[1])
  })
}, 25000)

it('HTML 段首文字删空后续改第一个同文片段，保存位置与预览一致', async () => {
  const source = '<style>p{font:24px/40px Arial}</style><body><p>blue <b>big</b> bird<i>dark</i> bird</p>'
  await withInspector(source, async ({ page, host, initial, filename }) => {
    const paragraph = page.frameLocator('iframe[title="HTML 预览"]').locator('p')
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const input = page.getByRole('textbox', { name: '编辑此处文字' })
    for (const text of ['big birddark bird', 'big wingdark bird']) {
      await paragraph.locator('b').dblclick({ position: { x: 7, y: 10 } })
      await input.waitFor()
      await page.keyboard.press('Control+A')
      await page.keyboard.insertText(text)
      await page.keyboard.press('Escape')
      await input.waitFor({ state: 'hidden' })
      await expect.poll(() => paragraph.textContent()).toBe(text)
    }
    await host.internalAPI.save(initial.documentId)
    expect(await fs.readFile(filename, 'utf8')).toContain('<p><b>big</b> wing<i>dark</i> bird</p>')
  })
}, 25000)

it('HTML 连续文字跨样式和换行只显示一个选框，双击一次可跨段编辑，按整句撤销并保存', async () => {
  const source = `<style>p{width:420px;font:24px/36px Arial}span{color:purple}</style>
    <body><template id="intro"><div><button aria-label="朗读" data-text="The boy who is holding a basketball is Leo."></button></div>
    <p>The boy <span>who is holding <br>a basketball</span> is Leo.</p></template>
    <main></main><script>document.querySelector('main').replaceChildren(document.querySelector('#intro').content.cloneNode(true))</script>`
  await withInspector(source, async ({ page, host, initial, filename }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]'), paragraph = frame.locator('p')
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const markers = frame.locator('[data-html-preview-edit-target]')
    await expect.poll(() => markers.count()).toBe(1)
    await paragraph.click({ position: { x: 14, y: 16 } })
    const outline = page.getByLabel('HTML 对象选框')
    await outline.waitFor()
    expect(await markers.count()).toBe(0)
    const box = (await paragraph.boundingBox())!
    expect((await outline.boundingBox())!.width).toBeCloseTo(box.width, 0)
    await paragraph.dblclick({ position: { x: 28, y: 54 } })
    const input = page.getByRole('textbox', { name: '编辑此处文字' })
    await input.waitFor()
    expect(await input.textContent()).toBe('The boy who is holding\na basketball is Leo.')
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('basketball')
    await page.keyboard.insertText('football')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+Shift+ArrowRight')
    await page.keyboard.insertText('That ')
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText('!')
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => paragraph.innerText()).toBe('That boy who is holding\na football is Leo!')
    const speech = () => frame.locator('main button').getAttribute('data-text')
    expect(await speech()).toBe('That boy who is holding a football is Leo!')
    await page.keyboard.press('Control+z')
    await expect.poll(() => paragraph.innerText()).toBe('The boy who is holding\na basketball is Leo.')
    expect(await speech()).toBe('The boy who is holding a basketball is Leo.')
    await page.keyboard.press('Control+y')
    await expect.poll(() => paragraph.innerText()).toBe('That boy who is holding\na football is Leo!')
    expect(await speech()).toBe('That boy who is holding a football is Leo!')
    await host.internalAPI.save(initial.documentId)
    const reopened = await page.context().browser()!.newPage({ offline: true })
    await reopened.setContent(await fs.readFile(filename, 'utf8'))
    expect(await reopened.locator('p').innerText()).toBe('That boy who is holding\na football is Leo!')
    expect(await reopened.locator('main button').getAttribute('data-text')).toBe('That boy who is holding a football is Leo!')
    expect(await reopened.locator('span').evaluate(el => getComputedStyle(el).color)).toBe('rgb(128, 0, 128)')
  })
}, 25000)

it('句尾按钮独立，嵌套着色和卡片内的连续文字共享输入框，保留原按钮交互', async () => {
  const source = `<style>main,button{font:24px/1.4 Arial}.card{display:flex;flex-direction:column}</style>
    <main>The <mark>boy</mark> <span style="color:purple"><b>who</b> is reading</span> is here.<button onclick="this.textContent='OK'">Play</button></main>
    <button class="card"><span>说明</span><span><b>boy</b> 是一个名词。</span></button>`
  await withInspector(source, async ({ page, host, initial, filename, read }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await frame.locator('mark').dblclick()
    const input = page.getByRole('textbox', { name: '编辑此处文字' })
    await input.waitFor()
    expect(await input.textContent()).toBe('The boy who is reading is here.')
    await input.fill('That kid who is running is there.')
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => frame.locator('mark').innerText()).toBe('kid')
    expect(await frame.locator('main span').innerText()).toBe('who is running')
    expect((await read()).undoDepth).toBe(1)
    await frame.locator('.card b').dblclick()
    await input.waitFor()
    expect(await input.textContent()).toBe('boy 是一个名词。')
    await page.keyboard.press('Control+Enter')
    await input.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await page.getByLabel('HTML 对象选框').waitFor({ state: 'hidden' })
    await frame.locator('mark').click()
    const size = page.getByRole('spinbutton', { name: '字号' })
    await size.fill('22')
    await size.press('Enter')
    await expect.poll(async () => (await read()).undoDepth).toBe(2)
    await expect.poll(() => frame.locator('main,mark,main span,main b').evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).fontSize))).toEqual(Array(4).fill('22px'))
    expect(await frame.locator('main button').evaluate(node => getComputedStyle(node).fontSize)).toBe('24px')
    await host.internalAPI.save(initial.documentId)
    const reopened = await page.context().browser()!.newPage({ offline: true })
    await reopened.setContent(await fs.readFile(filename, 'utf8'))
    await reopened.locator('main button').click()
    expect(await reopened.locator('main').innerText()).toBe('That kid who is running is there.OK')
  })
}, 25000)

it.each(['原生','脚本生成'])('HTML %s独立段落末尾回车后续写，保存、撤销和重做都保留真实换行与原样式', async kind => {
  const source = '<article><p style="color:teal">同一段</p>' + (kind === '原生' ? '<p style="color:teal">同一段</p>' :
    '<main></main><script>document.querySelector("main").innerHTML = "<p class=title style=color:teal>同一段</p>"</script>') + '</article>'
  await withInspector(source, async ({ page, host, initial, filename, read }) => {
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const frame = page.frameLocator('iframe[title="HTML 预览"]'), field = frame.locator('p').last()
    await field.dblclick({ position: {x: 16,y: 9} })
    const input = page.getByRole('textbox', { name: '编辑此处文字' })
    await input.waitFor()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('第二行')
    const written = '同一段\n第二行'
    expect(await input.textContent()).toBe(written)
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => field.innerText()).toBe(written)
    expect((await read()).undoDepth).toBe(1)
    await page.keyboard.press('Control+z')
    await expect.poll(() => field.innerText()).toBe('同一段')
    await expect.poll(() => field.getAttribute('style')).toBe('color:teal')
    await page.keyboard.press('Control+y')
    await expect.poll(() => field.innerText()).toBe(written)
    await host.internalAPI.save(initial.documentId)
    const reopened = await page.context().browser()!.newPage({ offline: true })
    await reopened.setContent(await fs.readFile(filename, 'utf8'))
    expect(await reopened.locator('p').allInnerTexts()).toEqual(['同一段', written])
    if (kind === '脚本生成') {
      await field.dblclick({ position: {x: 16,y: 9} })
      await input.fill('替换为一行')
      await page.keyboard.press('Control+Enter')
      await expect.poll(() => field.innerText()).toBe('替换为一行')
      await expect.poll(() => field.evaluate(el => getComputedStyle(el).whiteSpace)).toBe('normal')
      expect((await read()).model).toMatchObject({ source: expect.not.stringContaining('gl-live-style') })
    }
  })
}, 25000)

it.each(['HTML', 'SVG'])('动态 %s 原生选词样式保留交互、重挂、撤销重做和离线结果', async kind => {
  const label = kind === 'SVG' ? '<svg width=550 height=80><text id=target x=20 y=46>春日散步</text></svg>'
    : '<p id=target>春日散步<br>看看小溪</p>'
  const word = kind === 'SVG' ? 'tspan' : 'span'
  await withInspector(`<style>#target{font:400 28px sans-serif}</style><input><main></main>
    <script>function paint(){document.querySelector("main").innerHTML=${JSON.stringify(label)}}paint()</script>`,
    async ({ page, host, initial, filename }) => {
      const frame = page.frameLocator('iframe[title="HTML 预览"]'), field = frame.locator('#target')
      await frame.locator('input').fill('保留我')
      await page.getByRole('button', {name:'编辑',exact:true}).click()
      await field.dblclick({position:{x:14,y:14}})
      const input = page.getByRole('textbox',{name:'编辑此处文字'})
      await input.waitFor()
      await page.keyboard.press('Control+Home')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await page.getByText('选中文字',{exact:true}).waitFor()
      await page.keyboard.press('Control+b')
      const selected = field.locator(word)
      await expect.poll(() => selected.allTextContents()).toEqual(['春日'])
      expect(await selected.evaluate(el => getComputedStyle(el).fontWeight)).toBe('700')
      expect(await field.evaluate(el => getComputedStyle(el).fontWeight)).toBe('400')
      await field.evaluate(() => Reflect.get(window,'paint')())
      await expect.poll(() => selected.allTextContents()).toEqual(['春日'])
      expect(await frame.locator('input').inputValue()).toBe('保留我')
      await field.evaluate(el => el.remove())
      await page.locator('.html-preview-pane').focus()
      await page.keyboard.press('Control+z')
      await expect.poll(async () => (await host.internalAPI.read(initial.documentId)).undoDepth).toBe(0)
      await frame.locator('main').evaluate(() => Reflect.get(window,'paint')())
      await expect.poll(() => selected.count()).toBe(0)
      await page.keyboard.press('Control+y')
      await expect.poll(() => selected.allTextContents()).toEqual(['春日'])
      await host.internalAPI.save(initial.documentId)
      const reopened = await page.context().browser()!.newPage({offline:true})
      await reopened.setContent(await fs.readFile(filename, 'utf8'))
      expect(await reopened.locator('#target ' + word).allTextContents()).toEqual(['春日'])
      if (kind === 'HTML') expect(await reopened.locator('#target').innerText()).toBe('春日散步\n看看小溪')
    })
}, 25000)

it('从 HTML 画面为脚本生成的同文实例缩字、设排版和改颜色，保存后只作用于本条', async () => {
  const source = `<style>p{width:137px;height:52px;font:32px/42px sans-serif;overflow:hidden;padding:6px}</style>
    <main></main><script>document.querySelector('main').innerHTML=['one','two'].map(k=>
      '<p data-key="'+k+'">这一个街角有几只快乐的小鸟？</p>').join('')</script>`
  await withInspector(source, async ({ page, host, initial, filename }) => {
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const field = page.frameLocator('iframe[title="HTML 预览"]').locator('p').last()
    await field.click()
    await page.getByRole('button', { name: '文字框排版' }).click()
    await page.getByLabel('段落行距').selectOption('1.25')
    await page.getByLabel('段落对齐').selectOption('center')
    await page.getByLabel('段落溢出').selectOption('shrink')
    await page.getByRole('button', { name: '应用到文字框' }).click()
    await expect.poll(() => field.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true)
    await field.click()
    await page.getByRole('button', { name: '文字颜色' }).click()
    const red = page.getByRole('radio', { name: '红色', exact: true })
    const color = await red.evaluate(el => getComputedStyle(el).backgroundColor)
    await red.click()
    await expect.poll(() => field.evaluate(el => getComputedStyle(el).color)).toBe(color)
    await host.internalAPI.save(initial.documentId)
    const reopened = await page.context().browser()!.newPage({ offline: true })
    await reopened.setContent(await fs.readFile(filename, 'utf8'))
    expect(await reopened.locator('p').evaluateAll(els => els.map(el => {
      const css = getComputedStyle(el)
      return [el.scrollHeight <= el.clientHeight, css.textAlign, css.webkitTextFillColor]
    }))).toEqual([[false,'start','rgb(0, 0, 0)'],[true,'center',color]])
  })
}, 25000)

it('commits the pointer delta immediately at the active breakpoint without replaying the page', async () => {
  const source = `<html><head><style>
    .scene { position:relative; width:560px; height:480px }
    .note { position:absolute; left:14%; bottom:16%; width:166px; height:104px; transform:rotate(-8deg);
      transition:all 30s; animation:pulse 3s infinite }
    @keyframes pulse { to { opacity:.8 } }
    @media(max-width:720px) { .note { left:8%; bottom:12% } }
  </style></head><body><section class="scene">
    <button class="note" id="note" onclick="this.dataset.hit=1"><b>一张洇了水的便签</b></button>
  </section></body></html>`
  await withInspector(source, async ({ page, read }) => {
    const target = page.frameLocator('iframe[title="HTML 预览"]').locator('#note')
    await beginPick(page)
    const before = (await target.boundingBox())!
    await target.evaluate(el => { el.dataset.live = 'yes' })
    const x = before.x + before.width / 2, y = before.y + before.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 40, y + 32, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await read()).undoDepth).toBe(1)
    await expect.poll(() => target.evaluate(el => el.style.left)).not.toBe('')
    await expect.poll(async () => Math.round((await target.boundingBox())!.x - before.x)).toBe(-40)
    expect(Math.round((await target.boundingBox())!.y - before.y)).toBe(32)
    expect(await target.getAttribute('data-live')).toBe('yes')
    expect(await target.evaluate(el => el.getAnimations().filter(a => a instanceof CSSAnimation).length)).toBe(1)
    await target.click()
    expect(await target.getAttribute('data-hit')).toBe('1')
  })
}, 30000)

it('controls only the live animation picked on the stage and leaves its replacement alone', async () => {
  const source = '<style>@keyframes glow{50%{opacity:.5}}div{width:140px;height:90px;background:teal;animation:glow 2s infinite}</style>' +
    '<div id="first"></div><div id="second" style="animation-play-state:paused"></div>'
  await withInspector(source, async ({ page, read }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    const target = frame.locator('#first')
    const playback = () => target.evaluate(el => {
      const motion = el.getAnimations()[0]!
      return { state: motion.playState, time: Number(motion.currentTime) }
    })
    await beginPick(page)
    const box = await target.boundingBox()
    if (!box) throw new Error('No hit area')
    await page.mouse.click(box.x + 20, box.y + 20)
    await page.getByRole('button', { name: '暂停此动画' }).click()
    const step = page.getByRole('button', { name: '前进 0.1 秒' })
    await step.waitFor()
    const paused = await playback()
    expect(paused.state).toBe('paused')
    await step.click()
    await expect.poll(async () => (await playback()).time - paused.time).toBeCloseTo(100)
    await target.evaluate(el => el.replaceWith(el.cloneNode(true)))
    await step.click()
    await page.getByText(/无法控制刚才的动画/).waitFor()
    expect((await playback()).state).toBe('running')
    await page.getByRole('button', { name: '关闭元素面板' }).click()
    expect(await frame.locator('#second').evaluate(el => el.getAnimations()[0]?.playState)).toBe('paused')
    expect((await read()).undoDepth).toBe(0)
  })
}, 20000)

it('applies inspected links, hands the updated element to a visible AI card and preserves a runnable program across history and cold open', async () => {
  const script = '<script>const tip = document.createElement("p");tip.id="daily";tip.textContent="Live";document.body.append(tip)</script>'
  const source = '<html><head><style>.action{display:block;width:180px;padding:18px;background:#eef}</style></head><body>' +
    '<main><a class="action" href="#start">Go</a><a class="action" href="#keep">Go</a></main>' + script + '</body></html>'
  await withInspector(source, async ({ page, host, initial, read, root, filename }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    const pick = async (selector: string) => {
      const box = await frame.locator(selector).boundingBox()
      if (!box) throw new Error('No hit area')
      await page.mouse.click(box.x + 12, box.y + 10)
    }
    await beginPick(page)
    await pick('#daily')
    await page.getByText(/运行时元素或结构已变化/).waitFor()
    expect(await page.getByRole('button', { name: '应用到元素' }).count()).toBe(0)
    await page.getByLabel('修改范围').selectOption('0')
    expect(await page.getByRole('button', { name: 'AI 修改' }).isEnabled()).toBe(true)
    await pick('a:first-child')
    await page.getByLabel('链接地址').fill('#next')
    await page.getByLabel('文字', { exact: true }).fill('Go & Read')
    await page.getByLabel('圆角').fill('14px')
    await page.getByRole('button', { name: '应用到元素' }).click()
    await expect.poll(async () => (await read()).undoDepth).toBe(1)
    await frame.getByText('Go & Read').waitFor()
    expect(await frame.locator('a:first-child').evaluate(el => getComputedStyle(el).borderRadius)).toBe('14px')
    expect(await frame.locator('a:nth-child(2)').getAttribute('href')).toBe('#keep')
    expect(await fs.readFile(filename, 'utf8')).toBe(source)
    await beginPick(page)
    await pick('a:nth-child(2)')
    await page.getByLabel('链接地址').fill('javascript:void(0)')
    const applyAndOpen = page.getByRole('button', { name: '应用并交给 AI' })
    await applyAndOpen.click()
    await page.getByRole('alert').filter({ hasText: '请填写网页链接' }).waitFor()
    expect(await page.getByRole('dialog').count()).toBe(0)
    await page.getByLabel('链接地址').fill('#second-longer')
    await page.getByLabel('文字', { exact: true }).fill('New & Longer')
    await applyAndOpen.click()
    await frame.getByText('New & Longer').waitFor()
    await page.getByRole('dialog', { name: /AI 修改/ }).waitFor()
    expect(await page.getByLabel('元素属性与定位').count()).toBe(0)
    await page.getByLabel('AI 修改要求').fill('继续调整这一项')
    const applied = await read()
    if (applied.model.kind !== 'text') throw new Error('Expected HTML')
    const changed = '<a class="action" href="#second-longer">New &amp; Longer</a>'
    const from = applied.model.source.indexOf(changed)
    expect(from).toBeGreaterThan(0)
    expect(applied.undoDepth).toBe(2)
    expect(await page.evaluate(() => (window as any).htmlInspector.cards())).toMatchObject([{
      documentId: initial.documentId, epoch: initial.epoch, draft: '继续调整这一项', entries: [],
      pickedElement: true, target: { kind: 'markdown-range', from, to: from + changed.length },
    }])
    await host.internalAPI.dispatch({ documentId: applied.documentId, epoch: applied.epoch, baseRevision: applied.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
    for (const type of ['undo', 'redo'] as const) {
      const current = await read()
      await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type } })
      if (type === 'undo') expect((await read()).model).toMatchObject({ source })
    }
    await host.internalAPI.save(initial.documentId)
    const cold = await new DocumentHostService(path.join(root, 'restart')).open(filename)
    if (cold.model.kind !== 'text') throw new Error('Not HTML')
    expect(cold.model.source).toContain('href="#next"')
    expect(cold.model.source).toContain('border-radius: 14px;')
    expect(cold.model.source).toContain('Go &amp; Read')
    expect(cold.model.source).toContain(script)
  })
}, 60000)

it('moves the nearest SVG group and transformed HTML box in pointer coordinates, with cancel and editable SVG text', async () => {
  const source = '<html><body><svg width="540" height="320" viewBox="0 0 270 160">' +
    '<g transform="rotate(15 100 80)"><g id="group" transform="translate(40 40) scale(1.2)" style="translate:2% -3px">' +
    '<rect width="58" height="30" fill="teal"/><text x="2" y="52">Original</text></g></g></svg>' +
    '<div style="scale:1.2;transform-origin:0 0"><button id="box" onclick="this.dataset.hit=1" ' +
    'style="width:150px;height:55px;background:orange;transform:rotate(4deg);translate:10% 0"><span>Box</span></button></div></body></html>'
  await withInspector(source, async ({ page, read }) => {
    const frame = page.frameLocator('iframe[title="HTML 预览"]')
    const box = async (selector: string) => (await frame.locator(selector).boundingBox())!
    const start = async (selector: string) => {
      const { x, y, width, height } = await box(selector)
      await page.mouse.move(x + width / 2, y + height / 2)
      await page.mouse.down()
      await page.mouse.move(x + width / 2 + 64, y + height / 2 + 28, { steps: 3 })
    }
    const moved = async (selector: string, from: { x: number; y: number }) => {
      await expect.poll(async () => Math.round((await box(selector)).x - from.x)).toBe(64)
      expect(Math.round((await box(selector)).y - from.y)).toBe(28)
    }
    await beginPick(page)
    const rect = await box('rect'), label = await box('text')
    await start('rect')
    await moved('text', label)
    expect((await read()).undoDepth).toBe(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(async () => (await box('text')).x).toBe(label.x)
    await start('rect')
    await page.mouse.up()
    await expect.poll(async () => (await read()).undoDepth).toBe(1)
    await frame.locator('#group[style*="calc"]').waitFor()
    await moved('rect', rect)
    await moved('text', label)
    expect(await frame.locator('#group').getAttribute('transform')).toBe('translate(40 40) scale(1.2)')
    await beginPick(page)
    const text = await box('text')
    await page.mouse.click(text.x + text.width / 2, text.y + text.height / 2)
    await page.getByLabel('文字', { exact: true }).fill('New & longer')
    await start('rect')
    await page.mouse.up()
    await page.getByRole('alert').filter({ hasText: '请先应用或重置当前属性' }).waitFor()
    expect(await page.getByLabel('文字', { exact: true }).inputValue()).toBe('New & longer')
    await page.getByRole('button', { name: '应用到元素' }).click()
    await frame.getByText('New & longer').waitFor()
    await beginPick(page)
    const html = await box('#box')
    await page.mouse.click(html.x + html.width / 2, html.y + html.height / 2)
    await page.getByLabel('元素属性与定位').waitFor()
    await start('#box')
    await moved('#box', html)
    await page.mouse.up()
    await frame.locator('#box[style*="calc"]').waitFor()
    await moved('#box', html)
    await frame.getByText('Box').click()
    expect(await frame.locator('#box').getAttribute('data-hit')).toBe('1')
    const result = await read()
    expect(result.undoDepth).toBe(3)
    if (result.model.kind !== 'text') throw new Error('Expected HTML')
    expect(result.model.source).toContain('transform:rotate(4deg)')
    expect(result.model.source).toContain('New &amp; longer')
    expect(result.model.source).toContain('calc(10%')
  })
}, 60000)
