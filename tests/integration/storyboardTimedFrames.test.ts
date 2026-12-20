// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('exports the frames inside each retimed cut even when a display tick misses the entire cut', async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      export { playStory } from './src/renderer/workbench/studio/storyboardMedia'
      export { Output, BufferTarget, WebMOutputFormat, CanvasSource, Input, BlobSource, WEBM, CanvasSink } from 'mediabunny'
    ` },
    bundle: true, write: false, format: 'iife', globalName: 'storyTest', target: 'es2022',
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ offline: true })
    await page.route('https://story.invalid/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('https://story.invalid/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const frames = await page.evaluate(async () => {
      const api = Reflect.get(window, 'storyTest')
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
      canvas.width = canvas.height = 64
      const target = new api.BufferTarget(), output = new api.Output({ format: new api.WebMOutputFormat(), target })
      const source = new api.CanvasSource(canvas, { codec: 'vp8', bitrate: 100_000 })
      output.addVideoTrack(source)
      await output.start()
      for (const [i, color] of ['#000', '#f00', '#0f0', '#00f', '#fff'].entries()) {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 64, 64)
        await source.add(i / 5, .2)
      }
      await output.finalize()
      const media = new Map([['clip', new Blob([target.buffer], { type: 'video/webm' })]])
      const shots = [[.65, .75, .5], [.2, .4, 2], [.4, .6, 2]].map(([start, end, rate]) => ({
        asset: 'clip', duration: 1, muted: true, caption: '', fit: 'contain', start, end, rate,
      }))
      window.requestAnimationFrame = fn => window.setTimeout(() => fn(performance.now()), 300)
      const bytes = await api.playStory(canvas, { media, story: { shots } }, 0, true, () => {}, new AbortController().signal)
      const input = new api.Input({ formats: [api.WEBM], source: new api.BlobSource(new Blob([bytes])) })
      const colors = []
      try {
        for await (const frame of new api.CanvasSink(await input.getPrimaryVideoTrack()).canvases()) {
          const [r, g, b] = frame.canvas.getContext('2d').getImageData(32, 32, 1, 1).data
          colors.push([r, g, b].map(c => Number(c > 128)).join(''))
        }
      } finally { input.dispose() }
      return colors
    })
    expect(frames).toEqual([...Array(6).fill('001'), ...Array(3).fill('100'), ...Array(3).fill('010')])
  } finally { await browser.close() }
}, 15000)
