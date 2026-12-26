// @vitest-environment node
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { launchTestChromium } from '../helpers/launchTestChromium'
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'

it('keeps the editor footer on the displayed slide throughout playback and return to editing', async () => {
  const fixture = process.env.GUOLING_PPTX_PLAYBACK_FIXTURE
  const deck = new PptxGenJS()
  if (!fixture) for (let i = 1; i <= 11; i++) deck.addSlide().addText(String(i), { x: 1, y: 1, w: 4, h: 1 })
  const bytes = fixture ? readFileSync(fixture) : Buffer.from(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer)
  const bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import './src/renderer/styles/variables.css'
    import './src/renderer/styles/editorChrome.css'
    import './src/renderer/documentFiles/office/officeLeafEditor.css'
    import { PptxFileEditor } from './src/renderer/documentFiles/office/PptxFileEditor'
    const readOnly = async () => { throw Error('Unexpected file operation') }
    fetch('/deck.pptx').then(res => res.arrayBuffer()).then(data => {
      const snapshot = { bytes: new Uint8Array(data), binding: { path: '/deck.pptx', bindingVersion: 1, fileVersion: 'one' } }
      createRoot(document.getElementById('app')).render(<PptxFileEditor name="放映页码.pptx" snapshot={snapshot}
        active onDirtyChange={() => {}} onCommit={readOnly} onUndo={readOnly} onRedo={readOnly} onReload={readOnly}
        onFocusChange={focus => { document.getElementById('app').dataset.focus = JSON.stringify(focus) }} />)
    })
  `, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, jsx: 'automatic', platform: 'browser', target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' }, write: false, outfile: 'deck.js', logLevel: 'silent' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 1344, height: 1024 } })
    page.setDefaultTimeout(15_000)
    await page.route('http://localhost/deck.pptx', route => route.fulfill({ body: bytes }))
    await page.route('http://localhost/view', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>body{font:14px "Microsoft YaHei"}body,html,#app{margin:0;height:100%}*{box-sizing:border-box}</style><div id="app"></div>' }))
    await page.goto('http://localhost/view')
    for (const file of bundle.outputFiles.filter(f => f.path.endsWith('.css'))) await page.addStyleTag({ content: file.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const footer = page.locator('.pptx-editor__footer')
    const focus = async () => JSON.parse(await page.locator('#app').getAttribute('data-focus') ?? '{}')
    await page.getByRole('tab', { name: '放映', exact: true }).click()
    await button('从当前页播放').click()
    const checkPage = async (index: number) => {
      const label = '第 ' + index + ' / 11 页'
      await page.getByLabel('幻灯片导航', { exact: true }).getByText(label, { exact: true }).waitFor()
      expect(await footer.innerText()).toContain(label)
      expect(await focus()).toMatchObject({ page: index - 1, shapeIds: [] })
    }
    for (let index = 1; index <= 11; index++) {
      if (index === 3) await page.keyboard.press('PageDown')
      else if (index > 1) await button('下一步').click()
      await checkPage(index)
      const screenshot = process.env.GUOLING_PPTX_SCREENSHOT
      if (screenshot && [4, 11].includes(index)) await page.screenshot({ path: screenshot.replace(/\.png$/, '-' + index + '.png') })
    }
    await page.keyboard.press('ArrowLeft')
    await checkPage(10)
    await button('上一步').click()
    await checkPage(9)
    await page.keyboard.press('Space')
    await checkPage(10)
    const tabToNext = async () => {
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      expect(await button('下一步').evaluate(el => el === document.activeElement)).toBe(true)
    }
    await tabToNext()
    await page.keyboard.press('Enter')
    await checkPage(11)
    expect(await page.locator('.pptx-file-preview__viewport').evaluate(el => el === document.activeElement)).toBe(true)
    await page.keyboard.press('ArrowLeft')
    await checkPage(10)
    await page.keyboard.press('Escape')
    await page.locator('[aria-label="幻灯片 10"][aria-current="page"]').waitFor()
    expect(await footer.innerText()).toContain('第 10 / 11 页')
    await page.keyboard.press('PageUp')
    await page.locator('[aria-label="幻灯片 9"][aria-current="page"]').waitFor()
    expect((await focus()).page).toBe(8)
    await button('播放').click()
    await checkPage(9)
    await tabToNext()
    await page.keyboard.press('Enter')
    await checkPage(10)
    expect(await button('下一步').evaluate(el => el === document.activeElement)).toBe(true)
    await page.keyboard.press('Escape')
    await page.locator('[aria-label="幻灯片 10"][aria-current="page"]').waitFor()
    await button('播放').click()
    await checkPage(10)
    await button('切到静态预览').click()
    await page.getByText('原演示文稿 · 静态预览').waitFor()
    await button('返回编辑').click()
    await page.locator('[aria-label="幻灯片 10"][aria-current="page"]').waitFor()
    await page.keyboard.press('PageDown')
    await page.locator('[aria-label="幻灯片 11"][aria-current="page"]').waitFor()
  } finally { await browser.close() }
}, 60_000)
