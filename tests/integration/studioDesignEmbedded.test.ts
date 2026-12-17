// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { expect, it } from 'vitest'

it('edits a host-owned board with the Studio tools, flushes input and never opens the independent design store', async () => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client'
      import { createRef } from 'react'
      import './src/renderer/styles/variables.css'
      import { EmbeddedStudioDesign } from './src/renderer/workbench/studio/StudioDesign'
      import { newDesign, newLayer } from './src/renderer/workbench/studio/designBoard'
      const title = newLayer('text', { name:'站名', text:'公园', x:200, y:100, width:500, height:160 })
      const board = { ...newDesign(), layers:[title, newLayer('ellipse', { x:100, y:600, name:'路线' })] }
      const root = createRoot(document.querySelector('main')), ref = createRef()
      const before = [], after = []
      function render(current) {
        window.board = current
        root.render(<EmbeddedStudioDesign ref={ref} workspaceId="unchanged" board={current}
          initialSelection={[title.id]} canUndo={!!before.length} canRedo={!!after.length}
          onChange={(next, key) => {
            if (!key || key !== before.at(-1)?.key) before.push({ board: current, key })
            after.length=0
            render(next)
          }}
          onUndo={() => { after.push(current); render(before.pop().board) }}
          onRedo={() => { before.push({ board:current }); render(after.pop()) }}
        />)
      }
      window.flush = () => ref.current.flush()
      window.depth = () => before.length
      render(board)
    ` },
    jsx: 'automatic', bundle: true, format: 'iife', write: false, outfile: 'embedded.js',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    const page = await browser.newPage({ viewport: { width: 940, height: 680 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><main style="display:flex;flex-direction:column;height:640px"></main>' }))
    await page.goto('http://localhost/embedded-design')
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    const layer = () => page.evaluate(() => Reflect.get(window, 'board').layers[0])
    const depth = () => page.evaluate(() => Reflect.get(window, 'depth')())
    const flush = () => page.evaluate(() => Reflect.get(window, 'flush')())
    const label = (name: string) => page.getByLabel(name, { exact: true })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const input = label('图层文字')
    await input.waitFor()
    expect(await label('切换设计').count()).toBe(0)
    expect(await depth()).toBe(0)
    await input.focus()
    await input.dispatchEvent('compositionstart')
    await input.fill('bei')
    expect(await flush()).toBe(false)
    expect((await layer()).text).toBe('公园')
    await input.fill('北')
    await input.dispatchEvent('compositionend', { data: '北' })
    await input.fill('北门')
    expect((await layer()).text).toBe('北门')
    expect(await depth()).toBe(1)
    await label('旋转').fill('15')
    expect(await flush()).toBe(true)
    expect((await layer()).rotation).toBe(15)
    expect(await flush()).toBe(true)
    expect(await depth()).toBe(2)
    const box = (await page.locator('.design-hit').first().boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2, { steps: 4 })
    expect(await flush()).toBe(false)
    await page.mouse.up()
    const moved = (await layer()).x
    expect(moved).toBeGreaterThan(200)
    await click('撤销设计')
    expect((await layer()).x).toBe(200)
    await click('重做设计')
    expect((await layer()).x).toBe(moved)
    await page.getByLabel('不透明度').press('ArrowLeft')
    expect((await layer()).opacity).toBe(.99)
    await page.getByRole('button', { name: '路线', exact: true }).click({ modifiers: ['Shift'] })
    await click('组合')
    expect((await layer()).group).toBeTruthy()
    const image = async (background: string) => ({ name: 'photo.png', mimeType: 'image/png',
      buffer: await sharp({ create: { width: 80, height: 60, channels: 4, background } }).png().toBuffer() })
    await label('导入设计图片').setInputFiles(await image('red'))
    await label('替换图片').setInputFiles(await image('blue'))
    await page.waitForFunction(() => Reflect.get(window, 'depth')() === 7)
    expect(await page.evaluate(() => Reflect.get(window, 'board').layers.length)).toBe(3)
    expect(await page.evaluate(() => indexedDB.databases())).toEqual([])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)
