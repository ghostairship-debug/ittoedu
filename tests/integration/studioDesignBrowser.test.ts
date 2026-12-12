// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { expect, it } from 'vitest'

it('edits layers, persists images by workspace and round trips an editable design and PNG in Chromium', async () => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client'
      import './src/renderer/styles/variables.css'
      import './src/renderer/workbench/studio/studio.css'
      import { StudioDesign } from './src/renderer/workbench/studio/StudioDesign'
      import { loadDesign, saveDesign } from './src/renderer/workbench/studio/designStorage'
      window.desktopAPI = { exportBinary: async req => { window[req.extension] = Array.from(req.bytes); return {path: req.suggestedName} } }
      window.checkStorage = async () => {
        const first = await loadDesign('race')
        const second = await loadDesign('race')
        const snapshot = name => ({...first.desk, boards: [{...first.desk.boards[0], name}]})
        const writes = ['one','two','three'].map(name => saveDesign('race', first, snapshot(name)))
        const read = loadDesign('race')
        writes.push(saveDesign('race', first, snapshot('four')))
        await Promise.all(writes)
        let conflict = false
        try { await saveDesign('race', second, second.desk) } catch { conflict = true }
        return [(await read).desk.boards[0].name, (await loadDesign('race')).desk.boards[0].name, conflict]
      }
      createRoot(document.getElementById('app')).render(<StudioDesign workspaceId={location.search} onInsert={v => window.draft = v} />)
    ` },
    jsx: 'automatic', bundle: true, format: 'iife', write: false, outfile: 'design.js',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 760 } })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><dialog class="studio" open><div id="app" class="studio-other"></div></dialog>' }))
    const open = async (workspace: string) => {
      await page.goto('http://localhost/design?' + workspace)
      for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
        if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
      }
      await page.getByLabel('切换设计').waitFor()
    }
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const bytes = async (key: string) => {
      await page.waitForFunction(name => !!Reflect.get(window, name), key)
      return Buffer.from(await page.evaluate(name => Reflect.get(window, name) as number[], key))
    }
    const draft = async () => {
      await click('引用到消息')
      return page.evaluate(() => JSON.parse(String(Reflect.get(window, 'draft')).split('\n')[1]))
    }
    const image = async (background: string, name: string) => ({ name, mimeType: 'image/png',
      buffer: await sharp({ create: { width: 350, height: 280, channels: 4, background } }).png().toBuffer() })
    await open('one')
    expect(await page.evaluate(() => Reflect.get(window, 'checkStorage')())).toEqual(['three', 'four', true])
    await click('新画布')
    await click('方形')
    await click('矩形')
    await page.getByText('混合、描边和渐变').click()
    await page.getByLabel('混合模式').selectOption('multiply')
    await page.getByLabel('线性渐变').check()
    await page.getByLabel('内描边').fill('6')
    await page.getByLabel('内描边').press('Enter')
    expect((await draft()).layers[0]).toMatchObject({ blend: 'multiply', gradient: '#f5ca7e', borderWidth: 6 })
    await click('删除图层')
    await page.getByLabel('导入设计图片').setInputFiles([await image('#3452ef', '底图.png'), await image('#ffaa33', '前景.png')])
    await click('组合')
    await click('复制图层')
    await click('撤销设计')
    await click('重做设计')
    await click('文字')
    await page.getByLabel('图层文字').fill('创作记录')
    await click('画布设置')
    await page.getByText('已保存在本机').waitFor()
    const first = await draft()
    expect(first.layers).toHaveLength(5)
    expect(first.layers[0].group).not.toBe(first.layers[2].group)
    expect(first.layers[0]).not.toHaveProperty('image')
    await open('one')
    expect(await draft()).toEqual(first)
    await click('导出可编辑设计')
    const packed = await bytes('json')
    expect(JSON.parse(packed.toString()).assets).toHaveLength(2)
    await open('two')
    expect((await draft()).layers).toHaveLength(8)
    await page.getByLabel('打开设计文件').setInputFiles({ name: '海报.design.json', buffer: packed, mimeType: 'application/json' })
    await page.getByRole('button', { name: '前景.png', exact: true }).first().waitFor()
    const copy = await draft()
    expect(copy.id).not.toBe(first.id)
    expect(copy.layers[4].text).toBe('创作记录')
    expect(copy.layers[0].group).toBe(copy.layers[1].group)
    expect(copy.layers[0].group).not.toBe(first.layers[0].group)
    await click('导出 PNG')
    const png = sharp(await bytes('png'))
    expect(await png.metadata()).toMatchObject({ width: 1080, height: 1080, format: 'png' })
    const pixel = await png.extract({ left: 560, top: 610, width: 1, height: 1 }).raw().toBuffer()
    expect([...pixel]).toEqual([255, 170, 51, 255])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 60000)
