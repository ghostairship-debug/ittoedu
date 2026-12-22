// @vitest-environment node
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createGlxPreview } from '../../../src/main/workbench/glx/GlxPreview'
import { glxPreviewResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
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
    const scale = box.width / 800
    const move = (x: number, y: number) => page.mouse.move(box.x + scale * x, box.y + scale * y)
    await move(90, 55)
    await page.mouse.down()
    await field.waitFor()
    await move(130, 75)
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
    const newX = expanded.x + expanded.width * .84
    expect(newX).toBeGreaterThan(original.right)
    await move(newX, expanded.y + expanded.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    expect(await zoom.getAttribute('data-active')).toBe('1')
    await frame.getByText('改按钮').click()
    expect(await frame.getByText('改按钮').getAttribute('data-active')).toBe('1')
    await page.getByRole('button', { name: '点选编辑' }).click()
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
