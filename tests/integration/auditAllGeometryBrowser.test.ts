// @vitest-environment node
import { build } from 'esbuild'
import type { Browser, Locator, Page } from 'playwright'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { prepareGlxImage, prepareGlxImageDisplay } from '../../src/core/v2/glxImage'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { loadAuditHtml } from '../helpers/nativePreviewAudit'

const host = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxSurface } from './src/renderer/glx/GlxSurface'
import { GlxImageCrop } from './src/renderer/glx/GlxImageCrop'
import './src/renderer/styles/variables.css'
export { createDomAuthoring } from './src/shared/html/preview/authoringDom'
export { LocalAuthorTransformGesture } from './src/shared/html/authorTransform'

export function mountSurface(initial) {
  function App() {
    const [{project, revision}, update] = useState(initial)
    const [selected, onSelect] = useState([])
    const [view, setView] = useState({preview:false})
    window.view = setView
    return <div style={{height:'100vh'}} data-revision={revision}>
      <GlxSurface project={project} pageId="start" selected={selected} onSelect={onSelect}
        onEdit={async operations => update(await window.saveBatch({operations, expectedRevision:revision}))}
        onError={error => document.body.dataset.error=error} {...view}
        onOpen={(path, point) => document.body.dataset.open=JSON.stringify({path, point})}
        renderFile={(path,id) => <iframe title={id ?? 'page'} srcDoc={project.files[path]}/>}/>
    </div>
  }
  createRoot(document.getElementById('fixture')).render(<App/>)
}
export function mountCrop() {
  createRoot(document.getElementById('fixture')).render(
    <GlxImageCrop anchor={new DOMRect(100,100,200,240)} crop={{left:0,top:0,right:0,bottom:0}}
      renderWhole={(width,height) => <div style={{width,height,background:'blue'}}/>}
      onApply={crop => window.crop = crop} onCancel={() => {}}/>)
}
`

let browser: Browser
let script: string, css: string
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    write: false, bundle: true, outdir: 'out', jsx: 'automatic', target: 'es2022', globalName: 'api',
    define: { 'process.env.NODE_ENV': '"production"' } })
  script = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await launchTestChromium()
}, 30_000)
afterAll(async () => { await browser?.close() })

async function current() {
  const page = await browser.newPage({ offline: true, viewport: { width: 888, height: 490 } })
  page.setDefaultTimeout(5000)
  await loadAuditHtml(page, '<!doctype html><body style="margin:0"><div id="fixture" style="width:100vw;height:100vh"></div></body>', 'geometry')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: script })
  return page
}

it('CA341/376/075 respects hidden ancestors, paint order and occlusion when locating the editable object', async () => {
  const page = await current()
  try {
    const result = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('#fixture')!
      root.innerHTML = `<style>.card{position:absolute;left:30px;top:30px;width:200px;height:60px;background:white;font:30px sans-serif}</style>
        <div class="card" style="z-index:2">FRONT</div><div class="card" style="z-index:1;background:blue">BACK</div>
        <aside style="visibility:hidden"><p>HIDDEN</p><img alt="hidden" style="width:40px;height:40px"></aside>`
      const adapter = Reflect.get(window, 'api').createDomAuthoring(root, { records: () => ({}) })
      const observations = adapter.scan(), hit = () => adapter.hit(55, 60), winner = hit()
      const cover = document.createElement('div')
      cover.className = 'card'
      cover.style.zIndex = '3'
      root.append(cover)
      const covered = document.elementFromPoint(55, 60) === cover, blocked = hit()?.initialValue
      cover.style.pointerEvents = 'none'
      // A pointer-transparent but opaque decoration still hides the text from the author.
      const obscured = hit()?.initialValue
      cover.style.background = 'transparent'
      return { values: observations.map((value: { initialValue: string }) => value.initialValue), winner: winner?.initialValue,
        key: winner?.authorKey, covered, blocked, obscured, through: hit()?.initialValue }
    })
    expect(result.values).toEqual(['FRONT', 'BACK'])
    expect(result.key).toMatch(/^dom-/)
    expect(result.winner).toBe('FRONT')
    expect(result.covered).toBe(true)
    expect(result.blocked).toBeUndefined()
    expect(result.obscured).toBeUndefined()
    expect(result.through).toBe('FRONT')
  } finally { await page.close() }
}, 30_000)

it('CA230/292/311 real CSS calc translate percentages and own zoom keep drag and resize anchors', async () => {
  const page = await current()
  try {
    const result = await page.evaluate(() => {
      const api = Reflect.get(window, 'api'), root = document.querySelector<HTMLElement>('#fixture')!
      root.innerHTML = '<div style="position:absolute;left:20px;top:30px;width:100px;height:80px;translate:calc(50% + 10px) calc(25% + 8px);zoom:2;background:#d9bf73">Resize text</div>'
      const adapter = api.createDomAuthoring(root, { records: () => ({}) }), observed = adapter.scan()[0], node = root.firstElementChild as HTMLElement, before = node.getBoundingClientRect()
      const gesture = new api.LocalAuthorTransformGesture({ geometry: observed.geometry, kind: 'text', mode: 'resize', handle: 'e', rootToSurface: [1,0,0,1,0,0], surfaceToPointer: [1,0,0,1,0,0], pointer: {x:before.right,y:before.top+before.height/2} })
      const change = gesture.update({x:before.right+80,y:before.top+before.height/2}).geometry;adapter.previewGeometry(observed.authorKey,change)
      const resized = node.getBoundingClientRect();adapter.previewGeometry(observed.authorKey,null)
      const fresh = adapter.scan()[0], start = node.getBoundingClientRect(), drag = new api.LocalAuthorTransformGesture({geometry:fresh.geometry,kind:'text',mode:'drag',rootToSurface:[1,0,0,1,0,0],surfaceToPointer:[1,0,0,1,0,0],pointer:{x:start.left,y:start.top}})
      const moved = drag.update({x:start.left+40,y:start.top+20}).geometry;adapter.previewGeometry(fresh.authorKey,moved);const after=node.getBoundingClientRect()
      return {before:{x:before.left,y:before.top,width:before.width},resized:{x:resized.left,y:resized.top,width:resized.width},change,moved,delta:{x:after.left-start.left,y:after.top-start.top},hasGeometry:Boolean(observed.geometry)}
    })
    expect(result.hasGeometry).toBe(true); expect(result.resized.x).toBeCloseTo(result.before.x, 1); expect(result.resized.y).toBeCloseTo(result.before.y, 1)
    expect(result.resized.width - result.before.width).toBeCloseTo(80, 1); expect(result.delta.x).toBeCloseTo(40, 1); expect(result.delta.y).toBeCloseTo(20, 1)

  } finally { await page.close() }
}, 30_000)

const textHtml = `<!doctype html><style>
  *{margin:0}p{font:20px/24px Arial;height:100px;overflow:hidden;overflow-wrap:anywhere}
</style><p>${'Measure every line of this text, '.repeat(4)}</p>`
const shapeHtml = `<!doctype html><style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>
<svg viewBox="0 0 100 80" preserveAspectRatio="none">
  <defs><linearGradient id="fill"><stop stop-color="white"/><stop offset="1" stop-color="blue"/></linearGradient></defs>
  <rect x="10" y="10" width="80" height="60" fill="url(#fill)" stroke="red" stroke-width="4" vector-effect="non-scaling-stroke"/>
</svg>`
const buttonHtml = `<!doctype html><body style="margin:0"><button style="width:100vw;height:100vh"
  onclick="this.textContent=event.isTrusted?'Clicked':'Synthetic'">Front</button></body>`

async function mount(page: Page) {
  const model = createGlxModel({ title: 'Geometry', entry: 'index.html', canvas: { width: 840, height: 400 }, files: {
    'index.html': Buffer.from('<!doctype html><title>Canvas</title>'), 'text.html': Buffer.from(textHtml),
    'shape.html': Buffer.from(shapeHtml), 'front.html': Buffer.from(buttonHtml), 'back.html': Buffer.from('<p>Behind</p>'),
  } })
  const data = modelToProjectData(model)
  const block = (id: string, x: number, y: number, w: number, h: number, z: number) =>
    ({ id, pageId: 'start', path: id + '.html', shared: false, frame: { x, y, w, h, z } })
  data.canvas.blocks.push(block('text', 60, 60, 200, 100, 1), block('shape', 340, 60, 100, 80, 2),
    block('front', 600, 70, 160, 100, 4), block('back', 600, 70, 160, 100, 3))
  data.canvas.cameras.push({ id: 'zoom', pageId: 'start', name: 'Front', blockId: 'front' })
  data.canvas.states.push({ id: 'show', pageId: 'start', name: 'Show', initial: true, visibleBlockIds: ['text', 'shape', 'front'] })
  const session = new ProjectEditSession(data)
  const currentState = () => ({ project: session.snapshot(), revision: session.revision })
  await page.exposeFunction('saveBatch', (input: Omit<ProjectEditInput, 'operationId'>) => {
    session.edit({ ...input, operationId: 'edit-' + session.revision })
    return currentState()
  })
  await page.evaluate(initial => Reflect.get(window, 'api').mountSurface(initial), currentState())
  await page.locator('[data-block-id="text"]').waitFor()
  const reopen = async () => {
    const saved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(session.snapshot(), model)))
    const reader = await compileDelivery(modelToProjectData(saved))
    await page.setViewportSize({ width: 840, height: 510 })
    await loadAuditHtml(page, reader.html, 'saved')
  }
  return { session, reopen }
}

async function beginDrag(page: Page, handle: Locator, dx: number, dy: number) {
  const box = await handle.boundingBox()
  if (!box) throw new Error('Missing drag handle')
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
}

it('CA073/332/220 keeps Shift selection and zoom aligned, then opens the foreground original on double click', async () => {
  const page = await current()
  try {
    const { session } = await mount(page)
    const text = page.locator('[data-block-id="text"]')
    const front = page.locator('[data-block-id="front"]')
    const selection = page.locator('.glx-surface-selection')
    await page.mouse.click(380, 110)
    await page.keyboard.down('Shift')
    await page.mouse.click(100, 110)
    await page.keyboard.up('Shift')
    expect(await page.locator('[data-selected=true]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-block-id')))).toEqual(['text', 'shape'])
    expect(await selection.boundingBox()).toMatchObject({ x: 84, y: 84, width: 380, height: 100 })
    await page.mouse.dblclick(704, 144)
    expect(JSON.parse((await page.locator('body').getAttribute('data-open'))!)).toMatchObject({
      path: 'front.html', point: { blockId: 'front', x: .5, y: .5, width: 160, height: 100 },
    })
    expect(await text.getAttribute('data-selected')).toBe('false')
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await expect.poll(async () => (await front.boundingBox())?.width).toBe(200)
    expect(await selection.boundingBox()).toEqual(await front.boundingBox())
    expect(session.undoDepth).toBe(0)
  } finally { await page.close() }
}, 30_000)

it('CA026/288/075 ignores a hidden block in preview, and focuses without disabling native clicks', async () => {
  const page = await current()
  try {
    await mount(page)
    const back = page.locator('[data-block-id="back"]')
    const front = page.locator('[data-block-id="front"]')
    expect(await back.isVisible()).toBe(true)
    await page.evaluate(() => Reflect.get(window, 'view')({ preview: true }))
    await back.waitFor({ state: 'hidden' })
    const width = (await front.boundingBox())!.width
    await page.evaluate(() => Reflect.get(window, 'view')({ preview: true, cameraId: 'zoom' }))
    await expect.poll(async () => (await front.boundingBox())?.width).toBeGreaterThan(width * 2)
    const button = front.locator('iframe').contentFrame().locator('button')
    await button.click()
    expect(await button.innerText()).toBe('Clicked')
    expect(await back.isVisible()).toBe(false)
    expect(await page.locator('.glx-surface-selection').count()).toBe(0)
  } finally { await page.close() }
}, 30_000)

function layout(paragraph: Locator) {
  return paragraph.evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const lines = range.getClientRects().length
    range.setEnd(el.firstChild!, 1)
    const glyph = range.getBoundingClientRect()
    return { lines, glyph: [glyph.width, glyph.height], width: el.clientWidth, height: el.clientHeight, contentHeight: el.scrollHeight }
  })
}

it('reflows text live before one commit, preserves glyph size and reopens at the same layout in the reader', async () => {
  const page = await current()
  try {
    const { session, reopen } = await mount(page)
    const paragraph = page.frameLocator('iframe[title="text"]').locator('p')
    const before = await layout(paragraph)
    expect(before.width).toBe(200)
    await page.mouse.click(100, 110)
    await beginDrag(page, page.locator('[data-resize="e"]'), -80, 0)
    await expect.poll(async () => (await layout(paragraph)).width).toBe(120)
    const live = await layout(paragraph)
    expect(live.lines).toBeGreaterThan(before.lines)
    expect(live.glyph).toEqual(before.glyph)
    expect(live.height).toBe(before.height)
    expect(live.contentHeight).toBeGreaterThan(live.height)
    expect(session.undoDepth).toBe(0)
    await page.mouse.up()
    await page.locator('[data-revision="1"]').waitFor()
    expect(session.undoDepth).toBe(1)
    expect(session.snapshot().canvas.blocks[0]!.frame).toMatchObject({ x: 60, y: 60, w: 120, h: 100 })
    expect(await layout(paragraph)).toEqual(live)
    await reopen()
    const frame = page.locator('[data-block="text"] iframe')
    expect(await layout(frame.contentFrame().locator('p'))).toEqual(live)
    const canvas = await page.locator('[data-page="start"]').boundingBox()
    expect(canvas).toMatchObject({ width: 840, height: 400 })
    expect(await frame.boundingBox()).toMatchObject({ x: canvas!.x + 60, y: canvas!.y + 60, width: 120, height: 100 })
  } finally { await page.close() }
}, 30_000)

async function checkStroke(frame: Locator, width: number) {
  await frame.contentFrame().locator('rect').waitFor()
  const { data, info } = await sharp(await frame.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width, height: 80, channels: 3 })
  const pixel = (x: number, y: number) => (y * width + x) * 3
  const red = (i: number) => data[i]! > 200 && data[i + 1]! < 35 && data[i + 2]! < 35
  const horizontal = Array.from({ length: width }, (_, x) => pixel(x, 40)).filter(red)
  const vertical = Array.from({ length: 80 }, (_, y) => pixel(width / 2, y)).filter(red)
  expect(horizontal).toHaveLength(8)
  expect(vertical).toHaveLength(8)
  expect(red(pixel(width / 10, 40))).toBe(true)
  expect(data[pixel(width * .2, 40)]).toBeGreaterThan(210)
  expect(data[pixel(width * .8, 40)]).toBeLessThan(50)
  expect(data[pixel(width * .8, 40) + 2]).toBe(255)
}

it('CA184/322/359/222 stretches an SVG live while preserving its gradient and non-scaling strokes after reopening', async () => {
  const page = await current()
  try {
    const { session, reopen } = await mount(page)
    const frame = page.locator('iframe[title="shape"]')
    await checkStroke(frame, 100)
    await page.mouse.click(380, 110)
    await beginDrag(page, page.locator('[data-resize="e"]'), 100, 0)
    await expect.poll(async () => (await frame.boundingBox())?.width).toBe(200)
    await checkStroke(frame, 200)
    expect(session.undoDepth).toBe(0)
    await page.mouse.up()
    await page.locator('[data-revision="1"]').waitFor()
    expect(session.undoDepth).toBe(1)
    await reopen()
    await checkStroke(page.locator('[data-block="shape"] iframe'), 200)
  } finally { await page.close() }
}, 30_000)

it('CA312 maps independent crop axes on a rotated image and preserves the kept origin in the saved project', async () => {
  const page = await current()
  try {
    const model = createGlxModel({ title: 'Crop', entry: 'index.html', canvas: { width: 800, height: 500 },
      files: { 'index.html': Buffer.from('<!doctype html><title>Crop</title>') } })
    const bytes = await sharp({ create: { width: 240, height: 200, channels: 3, background: 'blue' } }).png().toBuffer()
    const image = prepareGlxImage(model, { pageId: 'start', frame: { x: 135, y: 180, width: 80, height: 100 } },
      { width: 240, height: 200, mimeType: 'image/png', bytes }, 'photo')
    const target = { pageId: 'start', blockId: 'photo' }
    const rotated = prepareGlxImageDisplay(image, target, { kind: 'display', patch: { rotation: 90 } })
    // The screen overlay spans 200×240 pixels for this 100×80 logical frame.
    expect(modelToProjectData(rotated).canvas.blocks[0]!.frame).toMatchObject({ x: 125, y: 190, w: 100, h: 80 })
    await page.evaluate(() => Reflect.get(window, 'api').mountCrop())
    const box = page.getByTestId('image-crop-box')
    await beginDrag(page, box.locator('[data-handle="nw"]'), 50, 30)
    await page.mouse.up()
    expect(await box.boundingBox()).toMatchObject({ x: 150, y: 130, width: 150, height: 210 })
    expect(await page.locator('.image-crop__whole').boundingBox()).toMatchObject({ x: 100, y: 100, width: 200, height: 240 })
    await page.getByRole('button', { name: '完成' }).click()
    const crop = await page.evaluate(() => Reflect.get(window, 'crop'))
    expect(crop).toEqual({ left: .25, top: .125, right: 0, bottom: 0 })
    const cropped = prepareGlxImageDisplay(rotated, target, { kind: 'crop', crop })
    const saved = modelToProjectData(await readGlxModel(await createGlxBytes(cropped)))
    expect(saved.canvas.blocks[0]).toMatchObject({
      frame: { x: 150, y: 200, w: 75, h: 70 }, image: { crop, rotation: 90 },
    })
    const reader = await compileDelivery(saved)
    await page.setViewportSize({ width: 800, height: 500 })
    await loadAuditHtml(page, reader.html, 'crop')
    expect(await page.locator('[data-block="photo"]').boundingBox()).toMatchObject({ x: 150, y: 200, width: 75, height: 70 })
  } finally { await page.close() }
}, 30_000)

it('CA072/086/215 fits a fractional portrait page once and honors overlapping block order in the reader', async () => {
  const canvas = { width: 600.5, height: 1200.25 }
  const model = createGlxModel({ title: 'Portrait', canvas, entry: 'index.html', files: {
    'index.html': Buffer.from('<!doctype html><title>Portrait</title>'),
    'front.html': Buffer.from(buttonHtml), 'back.html': Buffer.from('<p>Back</p>'),
  } })
  const project = modelToProjectData(model)
  for (const [id, z] of [['front', 2], ['back', 1]] as const) {
    project.canvas.blocks.push({ id, pageId: 'start', path: id + '.html', shared: false,
      frame: { x: 120, y: 480, w: 300, h: 180, z } })
  }
  const saved = await readGlxModel(await createGlxBytes(projectDataToGlxModel(project, model)))
  const reader = await compileDelivery(modelToProjectData(saved))
  const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 720 } })
  page.setDefaultTimeout(5000)
  try {
    await loadAuditHtml(page, reader.html, 'portrait')
    const pageView = page.locator('[data-page="start"]')
    const frame = page.locator('[data-block="front"] iframe')
    const button = frame.contentFrame().locator('button')
    await button.waitFor()
    const box = (await frame.boundingBox())!
    const zoom = 720 / canvas.height
    expect((await pageView.boundingBox())!.width).toBeCloseTo(canvas.width * zoom, 2)
    expect(box.x).toBeCloseTo((900 - canvas.width * zoom) / 2 + 120 * zoom, 2)
    expect(box.y).toBeCloseTo(480 * zoom, 2)
    expect(box.width).toBeCloseTo(300 * zoom, 2)
    expect(await button.evaluate(el => [el.getBoundingClientRect().width, innerWidth, innerHeight])).toEqual([300, 300, 180])
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    expect(await button.innerText()).toBe('Clicked')
    await page.setViewportSize({ width: 300, height: 900 })
    await expect.poll(async () => (await pageView.boundingBox())?.width).toBeCloseTo(300, 2)
    expect((await frame.boundingBox())!.width).toBeCloseTo(300 * 300 / canvas.width, 2)
    expect(await button.innerText()).toBe('Clicked')
  } finally { await page.close() }
}, 30_000)

it('CA375/182/133 preserves vertical text, clipped fixed columns and a linked anchor after nested reflow', async () => {
  const text = '纵向文字反复填入用于检查列增长。'.repeat(6)
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    @font-face{font-family:GeometrySC;src:url("https://native-preview.test/fixture.otf")}
    .columns{writing-mode:vertical-rl;font:18px/24px GeometrySC;height:140px}
    #fixed{width:50px;overflow:hidden}p{margin:0;padding-top:6px}
    #destination{margin-top:900px;height:100px}
  </style><button onclick="document.querySelector('header').style.height='100px'">Expand</button>
  <main><section><header></header><p><a href="#destination">Open answer</a></p></section></main>
  <div class="columns" id="auto">${text}</div><div class="columns" id="fixed">${text}</div>
  <section id="destination">Answer</section>`
  const model = createGlxModel({ title: 'Vertical text', files: { 'index.html': Buffer.from(html) } })
  const reader = await compileDelivery(modelToProjectData(await readGlxModel(await createGlxBytes(model))))
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  try {
    // Supply the same CJK vertical metrics on hosts without a Chinese system font.
    await page.route('https://native-preview.test/fixture.otf', route => route.fulfill({
      path: 'public/vendor/compute-runtime/fonts/NotoSansSC-Regular.otf', contentType: 'font/otf',
    }))
    await loadAuditHtml(page, reader.html, 'columns')
    const [auto, fixed] = await page.locator('.columns').evaluateAll(async nodes => {
      const [font] = await document.fonts.load('18px GeometrySC', '纵向文字')
      if (font?.status !== 'loaded') throw new Error('Missing CJK fixture font')
      await document.fonts.ready
      return nodes.map(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return { columns: new Set([...range.getClientRects()].map(r => r.left)).size,
          width: el.clientWidth, height: el.clientHeight, scrollWidth: el.scrollWidth, overflow: getComputedStyle(el).overflowX }
      })
    })
    expect(auto.columns).toBeGreaterThan(2)
    expect(auto.width).toBe(auto.columns * 24)
    expect(auto.width).toBeGreaterThan(50)
    expect(auto.height).toBe(140)
    // Glyphs may overhang a line box. Compare both contents with the same metric.
    expect(fixed).toEqual({ columns: auto.columns, width: 50, height: 140, scrollWidth: auto.scrollWidth, overflow: 'hidden' })
    expect(fixed.scrollWidth).toBeGreaterThan(fixed.width)
    const link = page.getByRole('link', { name: 'Open answer' })
    const anchor = () => link.evaluate(el => {
      const top = el.getBoundingClientRect().top
      return { top, offset: top - el.closest('p')!.getBoundingClientRect().top }
    })
    const before = await anchor()
    expect(before.offset).toBeGreaterThan(0)
    expect(before.offset).toBeLessThan(10)
    await page.getByRole('button', { name: 'Expand' }).click()
    expect(await anchor()).toEqual({ top: before.top + 100, offset: before.offset })
    await link.click()
    await expect.poll(() => page.url()).toMatch(/#destination$/)
    expect(await page.locator('#destination').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
  } finally { await page.close() }
}, 30_000)
