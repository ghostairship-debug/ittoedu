// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const harness = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { GlxInsertMenu } from './src/renderer/glx/GlxInsertMenu'
import { GlxSvgEditor } from './src/renderer/glx/GlxSvgEditor'
import './src/renderer/glx/glxWorkspace.css'
function App() {
  const [point, anchor] = useState()
  const [item, select] = useState()
  const page = { id:'A', path:'A.html', width:1000, height:600 }
  const project = { files: {}, deck: { pages:[page] }, bindings:{ links:[] }, canvas:{ blocks:[] }, manifest:{} }
  if (item) {
    project.files[item.block.path] = item.source
    project.canvas.blocks.push(item.block)
    return <GlxSvgEditor {...item} project={project} revision={6} onClose={() => select()} onImage={() => {}}
      onWrite={async changes => window.source = changes[0].after} />
  }
  return <div className="glx-actions" style={{height:600}} onContextMenu={event => {
    event.preventDefault()
    anchor({clientX:event.clientX, clientY:event.clientY, x:410, y:215})
  }}>
    <GlxInsertMenu page={page} project={project} disabled={false} point={point}
      onInsert={(path, source, block) => { window.placement = block; select({block,source}) }}/>
  </div>
}
createRoot(document.body).render(<App />)
`

it('inserts an SVG at the requested point, drags its endpoint and bend and keeps the marker', async () => {
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 700 } })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('https://glx-svg.invalid/', route => route.fulfill({ contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><body></body>' }))
    await page.goto('https://glx-svg.invalid/')
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    await page.locator('.glx-actions').click({ button: 'right', position: { x: 310, y: 300 } })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('箭头').click()
    expect(errors).toEqual([])
    expect(await page.evaluate(() => Reflect.get(window, 'placement').frame)).toMatchObject({ x: 280, y: 183 })
    const stage = page.locator('.svg-source-stage')
    const rect = (await stage.boundingBox())!
    async function move(index: number, dx: number, dy: number) {
      const node = button('图形节点 ' + index)
      await node.waitFor()
      const box = (await node.boundingBox())!
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx * rect.width / 260, y + dy * rect.height / 64, { steps: 4 })
      await page.mouse.up()
    }
    await move(2, -40, 8)
    await button('添加折点').click()
    await move(2, 0, -16)
    await button('更新原件').click()
    await page.waitForFunction(() => Reflect.has(window, 'source'))
    const data = await page.evaluate(() => {
      const svg = new DOMParser().parseFromString(Reflect.get(window, 'source'), 'image/svg+xml')
      const line = svg.querySelector('polyline')!
      return { marker: line.getAttribute('marker-end'), points: line.getAttribute('points')!.split(/[ ,]/).map(Number) }
    })
    expect(data.marker).toBe('url(#arrow)')
    expect(data.points.map(n => Math.round(n))).toEqual([8, 32, 107, 20, 206, 40])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)
