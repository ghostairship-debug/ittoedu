// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { openStoryArchive } from '../../src/renderer/workbench/studio/storyboard'

it('edits local stills and video, restores an isolated draft in IndexedDB, and records playable WebM in Chromium', async () => {
  const bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import './src/renderer/styles/variables.css'
    import './src/renderer/workbench/studio/studio.css'
    import { StudioStoryboard } from './src/renderer/workbench/studio/StudioStoryboard'
    import { loadDesign, saveDesign } from './src/renderer/workbench/studio/designStorage'
    window.addArtwork = async () => {
      const { desk, revision } = await loadDesign('primary')
      desk.boards[0].name = '海岸封面'
      await saveDesign('primary', { revision }, desk)
    }
    window.output = {}
    window.desktopAPI = { exportBinary: async ({ extension, bytes, suggestedName }) => {
      window.output[extension] = Array.from(bytes)
      return { path: suggestedName }
    }}
    createRoot(document.getElementById('app')).render(<StudioStoryboard workspaceId={location.search || 'primary'}
      onInsert={text => window.draft = text} />)
  `, resolveDir: process.cwd(), loader: 'tsx' }, jsx: 'automatic', bundle: true, format: 'iife', platform: 'browser',
    target: 'es2022', write: false, outfile: 'studio.js', loader: { '.css': 'css' }, logLevel: 'silent' })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  try {
    const page = await browser.newPage({ viewport: { width: 1140, height: 766 } })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(11000)
    await page.route('http://localhost/studio*', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><style>body{font:14px sans-serif;margin:0}*{box-sizing:border-box}</style><div class="studio" style="display:flex;margin:3vh auto"><div id="app" class="studio-other"></div></div>' }))
    async function open(id = '') {
      await page.goto('http://localhost/studio' + id)
      for (const asset of bundle.outputFiles.filter(f => f.path.endsWith('.css'))) await page.addStyleTag({ content: asset.text })
      await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
      await page.getByText('已保存在本机', { exact: false }).waitFor()
    }
    await open()
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 180
      const ctx = canvas.getContext('2d')!
      const fill = ctx.createLinearGradient(0, 15, 230, 160)
      fill.addColorStop(0, '#2d7b86')
      fill.addColorStop(1, '#093b4c')
      ctx.fillStyle = fill
      ctx.fillRect(0, 0, 320, 180)
      ctx.fillStyle = '#FFD075'
      ctx.beginPath()
      ctx.arc(220, 72, 36, 0, Math.PI * 2)
      ctx.fill()
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const toolbar = async (name: string) => {
      if (!await button(name).isVisible()) await page.locator('.story-toolbar').getByRole('button', { name: '更多' }).click()
      await button(name).click()
    }
    const field = page.getByLabel('添加本机素材')
    await field.setInputFiles({ name: '日出.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') })
    await page.getByLabel('停留时长（秒）').fill('0.5')
    await page.getByLabel('停留时长（秒）').blur()
    const cursor = page.getByLabel('播放位置')
    // Start the real recorder cold and use its short output as the next source.
    await button('导出 WebM').click()
    await page.getByText('视频已导出', { exact: false }).waitFor()
    const clip = await page.evaluate(() => Reflect.get(window, 'output').webm as number[])
    await cursor.press('End')
    await cursor.press('PageDown')
    await cursor.press('PageDown')
    expect(await cursor.inputValue()).toBe('0.4')
    await page.getByLabel('画面适配').selectOption('cover')
    expect(await cursor.inputValue()).toBe('0.4')
    // 40 separate white bars should all be present on this dark 720p frame.
    await page.getByLabel('镜头字幕').fill(Array(40).fill('一').join('\n'))
    const visibleRows = await page.locator('canvas[data-rendered]').evaluate((frame: HTMLCanvasElement) => {
      const ctx = frame.getContext('2d')!
      const strip = ctx.getImageData(frame.width / 2, 0, 1, frame.height).data
      let rows = 0
      for (let i = 0; i < strip.length; i += 4) if (strip[i] > 120 && (i === 0 || strip[i - 4] <= 120)) rows++
      return rows
    })
    expect(visibleRows).toBe(40)
    await page.getByText('字幕占画面较多', { exact: false }).waitFor()
    expect(await button('分割').isEnabled()).toBe(true)
    await button('分割').click()
    expect(await page.getByLabel('停留时长（秒）').inputValue()).toBe('0.1')
    await button('撤销分镜编辑').click()
    await page.getByLabel('镜头字幕').fill('追着晨光出发')
    expect(await page.getByText('字幕占画面较多', { exact: false }).count()).toBe(0)
    await field.setInputFiles({ name: '航拍.webm', mimeType: 'video/webm', buffer: Buffer.from(clip) })
    await page.getByLabel('入点（秒）').or(page.getByRole('alert')).first().waitFor({ timeout: 18000 })
    expect(await page.getByRole('alert').allTextContents()).toEqual([])
    await page.getByLabel('入点（秒）').fill('0.1')
    await page.getByLabel('入点（秒）').blur()
    await page.getByLabel('镜头字幕').fill('穿过绿色的山谷')
    await button('前移').click()
    await page.getByText('已保存在本机 · 2 个镜头').waitFor()
    await button('分镜写入草稿').click()
    expect(await page.evaluate(() => Reflect.get(window, 'draft'))).toContain('原片 00:00.10')
    await toolbar('导出工程')
    await page.getByText('工程与素材已打包', { exact: false }).waitFor()
    const zip = Buffer.from(await page.evaluate(() => Reflect.get(window, 'output').zip as number[]))
    expect(openStoryArchive(zip).story.shots.map(s => s.name)).toEqual(['航拍.webm', '日出.png'])
    await open('?secondary')
    await page.getByText('已保存在本机 · 0 个镜头').waitFor()
    await page.getByLabel('选择分镜工程').setInputFiles({ name: '旅行.zip', mimeType: 'application/zip', buffer: zip })
    await page.getByText('已保存在本机 · 2 个镜头').waitFor()
    await open()
    await page.getByLabel('镜头字幕').waitFor()
    expect(await page.getByLabel('镜头字幕').inputValue()).toBe('穿过绿色的山谷')
    await button('后移').click()
    await button('回到片头').click()
    await expect.poll(async () => page.locator('canvas').getAttribute('data-rendered')).toBe(openStoryArchive(zip).story.shots[1].id)
    if (process.env.GUOLING_STORY_SCREENSHOT) await page.screenshot({ path: process.env.GUOLING_STORY_SCREENSHOT })
    await button('播放').click()
    await button('暂停').click()
    await button('导出 WebM').click()
    await page.getByText('视频已导出', { exact: false }).waitFor()
    const movie = await page.evaluate(async () => {
      const bytes = Uint8Array.from(Reflect.get(window, 'output').webm)
      const video = document.createElement('video')
      video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }))
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = reject })
      URL.revokeObjectURL(video.src)
      return [video.videoWidth, video.videoHeight]
    })
    expect(movie).toEqual([1280, 720])
    await page.evaluate(() => Reflect.get(window, 'addArtwork')())
    await toolbar('加入当前设计')
    await page.getByText('已保存在本机 · 3 个镜头').waitFor()
    await toolbar('导出工程')
    await page.getByText('工程与素材已打包', { exact: false }).waitFor()
    const assembled = openStoryArchive(Buffer.from(await page.evaluate(() => Reflect.get(window, 'output').zip as number[])))
    const last = assembled.story.shots.at(-1)!
    expect(last.name).toEqual('海岸封面.png')
    const png = Buffer.from(await assembled.media.get(last.asset)!.arrayBuffer())
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1440, 960])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 60000)
