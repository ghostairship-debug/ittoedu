// @vitest-environment node
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('视频剪辑预览按成片时间播放，分割、字幕、标注、封面和拼接经同一文档回写', async () => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { HtmlVideoStudio } from './src/renderer/documentFiles/html/HtmlVideoStudio'
      import './src/renderer/styles/variables.css'
      function Test() {
        const [timeline, setTimeline] = useState()
        const target = { report: { handle: 'id', rect: { width: 640, height: 360 }, video: { timeline } },
          resolved: { status: 'editable', locator: { videoEditable: true } } }
        return <HtmlVideoStudio src={window.source} target={target} onChange={async change => {
          if (change.poster) window.cover = change.poster.bytes.length
          if (change.timeline !== undefined) setTimeline(window.plan = change.timeline)
          return { status: 'applied' }
        }}/>
      }
      createRoot(document.body).render(<Test/>)
    ` },
    bundle: true, write: false, outfile: 'studio.js', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 880, height: 625 } })
    page.setDefaultTimeout(4000)
    await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }))
    await page.goto('http://localhost/')
    await page.evaluate(bytes => {
      const blob = new Blob([Uint8Array.from(bytes)], { type: 'video/webm' })
      ;(window as any).source = URL.createObjectURL(blob)
      ;(window as any).desktopAPI = { selectVideo: async () => ({ name: '第二段.webm', mimeType: 'video/webm',
        bytes: new Uint8Array(await blob.arrayBuffer()) }) }
    }, Array.from(readFileSync('tests/fixtures/r18CommonTasks/materials/motion.webm')))
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text + 'body{height:100vh;margin:0}' })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const ruler = page.getByRole('slider', { name: '播放头' })
    const plan = () => page.evaluate(() => (window as any).plan)
    const input = async (name: string, value: string) => {
      const field = page.getByLabel(name, { exact: true })
      await field.fill(value)
      await field.press('Enter')
    }
    await button('视频片段 1').waitFor()
    const video = page.locator('video')
    expect((await video.boundingBox())!.height).toBeGreaterThan(100)
    await ruler.click()
    await button('分割').click()
    await button('视频片段 2').waitFor()
    await input('倍速', '1.5')
    expect((await plan()).segments[1].rate).toBe(1.5)
    await input('音量（%）', '30')
    expect((await plan()).segments[1].volume).toBe(.3)
    await page.getByText('声音与配音').click()
    await page.getByLabel('音量均衡').check()
    expect((await plan()).audio.normalize).toBe(true)
    await page.getByText('声音与配音').click()
    await button('字幕').click()
    await input('字幕内容', '你好')
    expect((await plan()).captions[0].text).toBe('你好')
    await button('标注').click()
    await input('标注内容', '关键')
    const marker = (await button('关键').boundingBox())!
    await page.mouse.move(marker.x + 4, marker.y + 5)
    await page.mouse.down()
    await page.mouse.move(marker.x + 54, marker.y + 30, { steps: 3 })
    await page.mouse.up()
    expect((await plan()).annotations[0].x).toBeGreaterThan(50)
    await button('当前帧设为封面').click()
    await page.waitForFunction(() => (window as any).cover > 10)
    await button('拼接').click()
    await button('视频片段 3').waitFor()
    expect(Object.values((await plan()).sources)).toMatchObject([{ name: '第二段.webm' }])
    await ruler.press('Home')
    await button('播放预览').click()
    await page.waitForFunction(() => document.querySelector('video')?.currentSrc.startsWith('data:video/webm'))
    await button('播放预览').waitFor()
    await button('删除选中项').click()
    expect((await plan()).segments).toHaveLength(2)
    expect((await plan()).sources).toBeUndefined()
    await button('重置剪辑').click()
    expect(await plan()).toBeNull()
  } finally { await browser.close() }
}, 20_000)
