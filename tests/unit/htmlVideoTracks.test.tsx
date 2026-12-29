// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('按成片时间选择与定位，倍速片段拖动入出点仅在松手时提交原片秒数', async () => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client'
      import { HtmlVideoTracks } from './src/renderer/documentFiles/html/HtmlVideoTracks'
      import './src/renderer/styles/variables.css'
      const timeline = {
        segments: [{ start: 1, end: 9, rate: 2 }, { start: 0, end: 4, rate: 1, source: 'B' }],
        sources: { B: { name: '片尾.mp4' } },
        captions: [{ start: 1, end: 3, text: '字幕内容' }],
        annotations: [{ start: 5, end: 8, text: '标注内容' }],
      }
      const events = window.events = { trim: [] }
      createRoot(document.body).render(<HtmlVideoTracks timeline={timeline} sourceDurations={[10, 5]} time={2}
        selected={{ kind: 'segments', index: 0 }} disabled={false} onSeek={t => events.time = t}
        onSelect={s => events.selected = s} onTrim={(i,p) => events.trim.push([i,p])} />)
    ` },
    bundle: true, write: false, outfile: 'tracks.js', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 520, height: 160 } })
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const events = () => page.evaluate(() => (window as any).events)
    const ruler = page.getByRole('slider', { name: '播放头' })
    const { x, y, width } = (await ruler.boundingBox())!
    await page.mouse.move(x + width / 4, y + 10)
    await page.mouse.down()
    await page.mouse.move(x + width * .75, y + 10)
    await page.mouse.up()
    expect((await events()).time).toBeCloseTo(6, 1)
    await page.getByRole('button', { name: '视频片段 2' }).click()
    expect((await events()).selected).toEqual({ kind: 'segments', index: 1 })
    await page.getByRole('button', { name: /字幕 1/ }).click()
    expect((await events()).selected).toEqual({ kind: 'captions', index: 0 })
    await page.getByRole('button', { name: /标注 1/ }).click()
    expect((await events()).selected).toEqual({ kind: 'annotations', index: 0 })
    const grip = (await page.getByTitle('拖动调整片段 1 的入点').boundingBox())!
    await page.mouse.move(grip.x + 5, grip.y + 10)
    await page.mouse.down()
    await page.mouse.move(grip.x + 5 + width / 8, grip.y + 10, { steps: 3 })
    expect((await events()).trim).toEqual([])
    await page.mouse.up()
    const { trim } = await events()
    expect(trim).toHaveLength(1)
    expect(trim[0][1].start).toBeCloseTo(3, 1)
    const end = (await page.getByTitle('拖动调整片段 1 的出点').boundingBox())!
    await page.mouse.move(end.x + 5, end.y + 10)
    await page.mouse.down()
    await page.mouse.move(end.x + 5 + width / 8, end.y + 10)
    await page.mouse.up()
    expect((await events()).trim[1]).toEqual([0, { end: 10 }])
    await page.getByRole('button', { name: '放大时间轴' }).click()
    expect((await ruler.boundingBox())!.width).toBeCloseTo(width * 2)
  } finally { await browser.close() }
}, 15000)
