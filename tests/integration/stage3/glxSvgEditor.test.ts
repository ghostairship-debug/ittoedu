// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { glxOfficeSession, projectModel } from '../../helpers/glxOfficeSession'
import { compileDelivery } from '../../../src/core/delivery'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { editorHit, replaceHitImage, type EditorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { inspectHtmlSource } from '../../../src/shared/html/htmlSourceStructure'
import { glxImageUsage } from '../../../src/core/v2/glxImage'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'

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

it('counts a background as a second placement for a single SVG block', () => {
  const path = 'label.svg'
  const project = modelToProjectData(projectModel({ [path]: '<svg xmlns="http://www.w3.org/2000/svg"/>' }))
  project.canvas.blocks.push({ id: 'art', path, shared: true, pageId: 'start', frame: { x: 0, y: 0, w: 30, h: 30, z: 1 } })
  project.deck.background = { image: path }
  expect(glxImageUsage(project, path)).toMatchObject({ count: 2, indirect: 1 })
})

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

it('opens the picked inline SVG, moves the transformed click group, reopens and clicks both positions in the reader', async () => {
  const html = '<!doctype html><style>body{margin:0}</style><body><output>0</output>' +
    '<svg width="600" height="300" viewBox="0 0 300 150" style="display:block">' +
    '<defs><clipPath id="cut"><rect width="100" height="45"/></clipPath><circle id="dot" r="6"/></defs>' +
    '<use id="east" x="45" y="115" href="#dot"/><use id="west" x="245" y="115" href="#dot"/>' +
    '<g transform="translate(20 18)" role="button" clip-path="url(#cut)" onclick="document.querySelector(\'output\').textContent++">' +
    '<rect width="100" height="45" fill="transparent"/><text id="label" font-size="18" x="10" y="30">点击</text></g></svg><p>保留</p>'
  const draft = await glxOfficeSession({ 'index.html': html })
  const contents = `
    import { createRoot } from 'react-dom/client'
    import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
    import './src/renderer/glx/glxWorkspace.css'
    createRoot(document.querySelector('main')).render(<GlxSourceEditor source={window.html} path="index.html" revision={1}
      previewUrl="https://svg.test/page" size={{width:800,height:500}} onClose={()=>{}} onDirtyChange={()=>{}}
      onCommit={async next=>{ window.saved=next }} />)
  `
  const bundle = await build({ stdin: { contents, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 760 } })
    page.setDefaultTimeout(4000)
    await page.route('https://svg.test/page', route => route.fulfill({ contentType: 'text/html',
      body: html + '<script>' + glxEditorBridgeScript(html) + '</script>' }))
    await page.setContent('<style>main{height:100vh}</style><main></main>')
    await page.evaluate(html => Object.assign(window, { html }) && true, html)
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
      if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    }
    const item = await page.frameLocator('iframe').locator('#label').boundingBox()
    await page.mouse.click(item!.x + item!.width / 2, item!.y + item!.height / 2)
    await page.getByRole('button', { name: '编辑 SVG', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑内联图形' })
    expect(await editor.getByLabel('图层文字').inputValue()).toBe('点击')
    await editor.getByRole('button', { name: '实例 east' }).click()
    expect(await editor.innerText()).toContain('引用 #dot，共 2 处')
    const stage = editor.locator('.svg-source-stage')
    const box = (await stage.boundingBox())!
    const label = (await editor.frameLocator('iframe').locator('#label').boundingBox())!
    const x = label.x + label.width / 2, y = label.y + label.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + box.width / 2, y, { steps: 6 })
    await page.mouse.up()
    await editor.getByRole('button', { name: '应用到网页' }).click()
    await editor.waitFor({ state: 'detached' })
    const after: string = await page.evaluate(() => Reflect.get(window, 'saved'))
    expect(after).toContain('translate(20 18)')
    expect(after).toContain('clip-path="url(#cut)"')
    expect(after).toContain('</svg><p>保留</p>')
    const project = draft.snapshot()
    project.files['index.html'] = after
    await draft.session.commit(project, draft.session.revision)
    const cold = await draft.save()
    await page.setContent((await compileDelivery(cold)).html)
    const newItem = (await page.locator('#label').boundingBox())!
    const svg = (await page.locator('svg').boundingBox())!
    expect(newItem.x - svg.x).toBeGreaterThan(svg.width / 2)
    await page.mouse.click(svg.x + svg.width * .23, svg.y + svg.height * .25)
    expect(await page.locator('output').innerText()).toBe('0')
    await page.mouse.click(svg.x + svg.width * .77, svg.y + svg.height * .25)
    expect(await page.locator('output').innerText()).toBe('1')
  } finally { await browser.close() }
}, 20000)

it('preserves other srcset candidates, fallback, crop and action until all sizes are explicitly chosen', () => {
  const source = '<a href="#go"><picture><source media="(max-width: 600px)" srcset="small.png 1x, data:image/png;base64,abcd 2x">' +
    '<img srcset="wide.png 2x" src="fallback.png" style="object-fit:cover" alt="站点"></picture></a>'
  const tree = inspectHtmlSource(source)
  const hit = { path: [{ name: 'img' }], imageIndex: 0,
    rendition: { media: '(max-width: 600px)', source: 0, candidate: 1, descriptors: '* 1x, * 2x' } } as EditorHit
  const next = replaceHitImage(source, tree, hit, 'new.png')
  expect(next).toBe(source.replace('data:image/png;base64,abcd', 'new.png'))
  expect(() => replaceHitImage(source, tree, { ...hit, rendition: null }, 'new.png')).toThrow('当前尺寸')
  const all = replaceHitImage(source, tree, { ...hit, rendition: null }, 'new.png', true)
  expect(all).toBe(source.replace(/small\.png|data:image\/png;base64,abcd|wide\.png|fallback\.png/g, 'new.png'))
})

it('follows the actual narrow picture candidate under Chromium and leaves wide and high-density images in place', async () => {
  const url = (w: number) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="100"/>')
  const html = '<picture><source media="(max-width: 600px)" srcset="' + url(120) + ' 1x, ' + url(240) + ' 2x">' +
    '<img data-guoling-source-image="0" src="' + url(480) + '"></picture>'
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 500, height: 450 } })
    await page.setContent('<iframe style="width:100%;height:200px"></iframe>')
    const frame = page.frameLocator('iframe')
    await page.locator('iframe').evaluate((node: HTMLIFrameElement, src) => { node.srcdoc = src },
      html + '<script>' + glxEditorBridgeScript(html) + '</script>')
    const img = frame.locator('img')
    await expect.poll(() => img.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120)
    const active = await img.evaluate((img: HTMLImageElement) => img.currentSrc)
    const candidate = [url(120), url(240)].indexOf(active)
    expect(candidate).toBeGreaterThanOrEqual(0)
    const observed = await page.evaluate(() => new Promise(resolve => {
      const child = document.querySelector('iframe')!.contentWindow!
      window.addEventListener('message', e => { if (e.source === child && e.data?.request === 1) resolve(e.data) })
      child.postMessage({ type: 'glx.edit.activate', request: 1, x: .1, y: .1 }, '*')
    }))
    const parsed = editorHit.parse(observed)
    expect(parsed.rendition).toMatchObject({ source: 0, candidate })
    const replacement = url(180 * (candidate + 1))
    const next = replaceHitImage(html, inspectHtmlSource(html), parsed, replacement)
    expect(next).toBe(html.replace(active, replacement))
    await page.setContent(next)
    const src = () => page.locator('img').evaluate((img: HTMLImageElement) => img.currentSrc)
    await expect.poll(src).toBe(replacement)
    await page.setViewportSize({ width: 920, height: 450 })
    await expect.poll(src).toBe(url(480))
  } finally { await browser.close() }
}, 15000)
