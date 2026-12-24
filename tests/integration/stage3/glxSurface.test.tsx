// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { ProjectEditSession, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const host = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxSurface } from './src/renderer/glx/GlxSurface'
import './src/renderer/styles/variables.css'

function App() {
  const [{project, revision}, update] = useState(window.initial)
  const [selected, onSelect] = useState([])
  const [view, setView] = useState({preview:false})
  window.view = args => setView(args.direct ? { ...args,
    onOriginalPointer(event, path, point, empty) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      if (!point.blockId) event.currentTarget.addEventListener('pointerup', last => {
        // An iframe may reply after the user has already finished a short drag.
        setTimeout(() => empty(last, true), 0)
      }, {once:true})
      return true
    },
    onOriginalDoubleClick(event, path, point) {
      document.body.dataset.inner=JSON.stringify({path, point})
      return true
    }
  } : args)
  window.updateProject = update
  return <div style={{height:'100vh'}} data-revision={revision}>
    <GlxSurface project={project} pageId="one" selected={selected} onSelect={onSelect}
      onEdit={async operations => update(await window.saveBatch({operations, expectedRevision:revision}))}
      onCamera={cameraId => setView({preview:false, cameraId})}
      onContextInsert={point => document.body.dataset.insert=JSON.stringify(point)}
      onBehavior={(id, mode) => document.body.dataset.behavior=JSON.stringify([id, mode])}
      onError={error => document.body.dataset.error=error} {...view}
      onOpen={(path, point) => document.body.dataset.open=JSON.stringify({path, point})}
      renderFile={(path,id) => <iframe title={id ?? 'page'} srcDoc={project.files[path]}/>}/>
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
`

async function openSurface(session: ProjectEditSession, browser: Awaited<ReturnType<typeof launchTestChromium>>) {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
  outdir: 'out', write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const page = await browser.newPage({ viewport: { width: 888, height: 490 } })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const current = () => ({ project: session.snapshot(), revision: session.revision })
  await page.exposeFunction('saveBatch', (input: Omit<ProjectEditInput, 'operationId'>) => {
    session.edit({ ...input, operationId: 'test-' + session.revision })
    return current()
  })
  await page.route('https://canvas.test/', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><body style="margin:0"><div id="root"></div>' }))
  await page.goto('https://canvas.test/')
  await page.evaluate(initial => Object.assign(window, { initial }) && true, current())
  await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
  await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
  const ready = (revision: number) => page.locator('[data-revision="' + revision + '"]').waitFor()
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 4 })
    await page.mouse.up()
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const view = (preview: boolean, cameraId?: string, stateId?: string, direct = false) => page.evaluate(
    args => (window as any).view(args), { preview, cameraId, stateId, direct, showAllLayers: !preview && !stateId })
  const block = (id: string) => page.locator('[data-block-id="' + id + '"]')
  const selected = () => page.locator('.glx-surface-block[data-selected=true]').evaluateAll(
    nodes => nodes.map(node => node.getAttribute('data-block-id')))
  await ready(0)
  return { page, ready, button, drag, block, selected, current, errors, view }
}

it('网页取景能点中标题并保留跟随，来回路线以两端放置为目标', async () => {
  const pages = [{id:'one',path:'index.html',title:'近景',width:840,height:400}]
  const source = '<h1 id="heading" style="position:absolute;left:100px;top:70px;margin:0;width:180px;height:56px">跟随标题</h1>'
  const session = new ProjectEditSession({
    manifest:{schemaVersion:2,projectId:'lens',title:'近景',entry:'index.html'},
    deck:{pages,toc:buildToc(pages)},bindings:{links:[]},
    canvas:{cameras:[],states:[],blocks:['a','b'].map((id,i)=>({
      id,pageId:'one',name:'站点 '+id,path:id+'.html',frame:{x:320+i*220,y:190,w:120,h:100,z:i},
    }))},
    files:{'index.html':source+'<script>'+glxEditorBridgeScript(source)+'</script>', 'a.html':'站点 A','b.html':'站点 B'},
  })
  const browser = await launchTestChromium()
  try {
    const {page, button, ready, block, selected, errors, drag} = await openSurface(session,browser)
    page.setDefaultTimeout(2600)
    const frame = page.locator('iframe[title=page]')
    await frame.evaluate(el=>el.classList.add('glx-frame'))
    const title = (await frame.contentFrame().locator('h1').boundingBox())!
    await button('取景').click()
    await page.getByLabel('网页近景').selectOption('follow')
    await page.mouse.click(title.x+20,title.y+22)
    await expect.poll(()=>session.snapshot().canvas.cameras[0]?.follow?.rect).toMatchObject({w:180,h:56})
    await ready(1)
    await page.getByLabel('近景取景范围').selectOption('3')
    await button('更新留幅').click()
    await ready(2)
    expect(session.snapshot().canvas.cameras[0].follow?.factor).toBe(3)
    await button('结束取景').click()
    await block('a').click()
    await block('b').click({modifiers:['Shift']})
    await expect.poll(selected).toEqual(['a','b'])
    await button('取景').click()
    await page.getByLabel('连接所选对象').selectOption('round')
    await ready(3)
    const {routes,cameras} = session.snapshot().canvas
    expect(routes?.[0].stops.map(stop=>cameras.find(c=>c.id===stop.cameraId)?.blockId)).toEqual(['a','b','a'])
    const start = page.locator('.glx-camera-frame[data-camera-id="'+routes![0].stops[0].cameraId+'"]')
    const startX = (await start.boundingBox())!.x
    await button('结束取景').click()
    await page.mouse.click(80,285)
    const origin = (await block('a').boundingBox())!
    await drag(origin.x+24,origin.y+32,60,0)
    await ready(4)
    await button('取景').click()
    const moved = (await start.boundingBox())!
    expect(moved.x).toBeGreaterThan(startX+50)
    expect(moved.x).toBeCloseTo((await block('a').boundingBox())!.x,1)
    expect(errors).toEqual([])
  } finally { await browser.close() }
})

it('嵌套组合后逐层选择，解散外层仍能单独移动第一组', async () => {
  const pages = [{ id: 'one', path: 'index.html', title: '分层组合', width: 840, height: 400 }]
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'groups', title: '分层组合', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: {
      blocks: ['a', 'b', 'c'].map((id, i) => ({ id, path: 'card.html', pageId: 'one',
        frame: { x: 40 + i * 180, y: 120, w: 120, h: 80, z: i } })),
      cameras: [], states: [],
    },
    files: { 'index.html': '<p>底图</p>', 'card.html': '<p>卡片</p>' },
  })
  const browser = await launchTestChromium()
  try {
    const { page, ready, button, drag, selected } = await openSurface(session, browser)
    await drag(40, 90, 340, 190)
    expect(await selected()).toEqual(['a', 'b'])
    await button('组合').click()
    await ready(1)
    await page.keyboard.down('Shift')
    await page.mouse.click(484, 184)
    await page.keyboard.up('Shift')
    await button('组合').click()
    await ready(2)
    await page.mouse.click(124, 184)
    expect(await selected()).toEqual(['a'])
    await page.keyboard.press('Escape')
    expect(await selected()).toEqual(['a', 'b'])
    await page.keyboard.press('Escape')
    expect(await selected()).toEqual(['a', 'b', 'c'])
    await button('取消组合').click()
    await ready(3)
    await page.mouse.click(124, 184)
    await page.keyboard.press('Escape')
    expect(await selected()).toEqual(['a', 'b'])
    await page.keyboard.press('ArrowRight')
    await ready(4)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([41, 221, 400])
  } finally { await browser.close() }
})

it('组内框选只取完整包含的同层后代，右键排列和找回隐藏仍作用在指定对象', async () => {
  const pages = [{ id: 'one', path: 'index.html', title: '交错图层', width: 840, height: 400 }]
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'scope', title: '交错图层', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: {
      blocks: ['a', 'b', 'c', 'd'].map((id, i) => ({ id, name: id, path: 'card.html', pageId: 'one',
        groupId: 'outer', subgroups: [i % 2 ? 'blue' : 'red'],
        frame: { x: 40 + i * 180, y: 120, w: 120, h: 80, z: i } })),
      cameras: [], states: [],
    },
    files: { 'index.html': '<p>底图</p>', 'card.html': '<p>卡片</p>' },
  })
  const browser = await launchTestChromium()
  try {
    const { page, ready, button, drag, selected, view, block, errors } = await openSurface(session, browser)
    await page.mouse.click(124, 184)
    await view(false, undefined, undefined, true)
    // Fully cover a and b, touching c. The active subgroup contains a and c.
    await drag(44, 120, 436, 130)
    expect(await selected()).toEqual(['a'])
    await page.keyboard.press('Control+a')
    expect(await selected()).toEqual(['a', 'c'])
    await page.keyboard.press('Escape')
    expect(await selected()).toEqual(['a', 'b', 'c', 'd'])
    await drag(44, 120, 436, 130)
    expect(await selected()).toEqual(['a', 'b'])
    await page.mouse.click(484, 184, { button: 'right' })
    await button('置于顶层').click()
    await ready(1)
    expect(session.snapshot().canvas.blocks.find(b => b.id === 'c')!.frame.z).toBe(3)
    await page.mouse.click(484, 184, { button: 'right' })
    await button('编辑时隐藏').click()
    await ready(2)
    expect(await block('c').isVisible()).toBe(false)
    await page.mouse.click(124, 184, { button: 'right' })
    await button('找回 c').click()
    await ready(3)
    await expect.poll(selected).toEqual(['c'])
    expect(await block('c').isVisible()).toBe(true)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('edits grouped geometry in one transaction and runs real iframe controls at the new position', async () => {
  const pages = [
    { id: 'one', path: 'index.html', title: '对齐与拖动', width: 840, height: 400 },
    { id: 'two', path: 'two.html', title: '共享后景', width: 840, height: 400 },
  ]
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'surface', title: '测试画布', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: {
      blocks: ['a', 'b'].map((id, i) => ({ id, path: 'card.html', pageId: 'one',
        frame: { x: 40 + i * 160, y: 60 + i * 40, w: 120, h: 80, z: i + 1 } })),
      cameras: [{ id: 'focus', name: '局部', pageId: 'one', blockId: 'a' }],
      states: [{ id: 'only-a', name: '单张', pageId: 'one', initial: true, visibleBlockIds: ['a'] }],
    },
    files: { 'two.html': '第二页',
      'cutout.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><path d="M40 0H80V120H40Z"/></svg>', 'paper.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
      'index.html': '<body style="margin:0">底图</body>',
      'card.html': '<body style="margin:0"><button style="width:100%;height:100%" onclick="this.innerText=event.isTrusted?1:0">点我</button>' },
  })
  const browser = await launchTestChromium()
  try {
    const { page, ready, button, drag, block, selected, current, errors, view } = await openSurface(session, browser)
    expect(await block('a').boundingBox()).toMatchObject({ x: 64, y: 84, width: 120, height: 80 })
    expect(await block('b').isVisible()).toBe(false)
    await page.mouse.click(284, 164)
    expect(await selected()).toEqual([])
    // Switch to “显示全部” explicitly before working with both placements.
    await view(false, undefined, undefined, true)
    await block('b').waitFor({ state: 'visible' })
    await page.locator('[data-inner-edit=true]').first().waitFor()
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.style.position = 'fixed'
      document.body.append(input)
      input.focus({ preventScroll: true })
    })
    await page.mouse.dblclick(124, 124)
    expect(JSON.parse((await page.locator('body').getAttribute('data-inner'))!)).toMatchObject({
      path: 'card.html', point: { blockId: 'a', x: .5, y: .5, width: 120, height: 80 },
    })
    expect(await page.locator('body').getAttribute('data-open')).toBeNull()
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')
    await drag(40, 50, 186, 190) // covers A, only two pixels of B
    await expect.poll(selected).toEqual(['a'])
    // HTML offers these actions on the actual inner target, never on the outer frame.
    expect(await button('互动').count()).toBe(0)
    expect(await button('动画').count()).toBe(0)
    await view(false)
    await page.locator('[data-inner-edit=false]').first().waitFor()
    await page.mouse.dblclick(124, 124)
    expect(JSON.parse((await page.locator('body').getAttribute('data-open'))!)).toMatchObject({
      path: 'card.html', point: { x: .5, y: .5, width: 120, height: 80 },
    })
    await drag(40, 50, 340, 190)
    await button('顶对齐').click()
    await ready(1)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.y)).toEqual([60, 60])
    await button('组合').click()
    await ready(2)
    const group = session.snapshot().canvas.blocks.map(b => b.groupId)
    expect(group[0]).toBeTruthy()
    expect(group[1]).toBe(group[0])
    await view(false, undefined, 'only-a')
    await block('b').waitFor({ state: 'hidden' })
    await drag(40, 50, 340, 190)
    await view(false)
    await block('b').waitFor({ state: 'visible' })
    expect(await selected()).toEqual(['a'])
    await page.mouse.move(124, 124)
    await page.mouse.down()
    await page.mouse.move(145, 149)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(await block('a').boundingBox()).toMatchObject({ x: 64, y: 84 })
    expect(session.undoDepth).toBe(2)
    await page.mouse.click(50, 300)
    await drag(40, 50, 186, 190)
    expect(await selected()).toEqual(['a'])
    await page.keyboard.down('Shift')
    await page.mouse.click(284, 124)
    expect(await selected()).toEqual(['a', 'b'])
    await page.mouse.click(284, 124)
    await page.keyboard.up('Shift')
    expect(await selected()).toEqual(['a'])
    await page.keyboard.press('Escape')
    expect(await selected()).toEqual(['a', 'b'])
    await drag(144, 84, 400, 0) // group frame, not the individual member
    await ready(3)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([440, 600])
    // Resize around the opposite corner. Both items move/resize in one undo.
    await drag(744, 164, 70, 20)
    await ready(4)
    expect(session.snapshot().canvas.blocks.map(b => [b.frame.x, b.frame.w, b.frame.h])).toEqual([[440, 150, 100], [640, 150, 100]])
    expect(session.undoDepth).toBe(4)
    session.undo()
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(5)
    // Even inside the four-pixel guide tolerance the vertical motion is real.
    await drag(524, 124, 22, 2)
    await ready(6)
    expect(session.snapshot().canvas.blocks.map(b => [b.frame.x, b.frame.y])).toEqual([[462, 62], [600, 60]])
    expect(await selected()).toEqual(['a'])
    session.undo()
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(7)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([440, 600])
    await button('缩小').click()
    await page.mouse.move(460, 228)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(490, 238)
    await page.mouse.up({ button: 'middle' })
    const position = await block('a').boundingBox()
    await view(true)
    await block('b').waitFor({ state: 'hidden' })
    expect(await block('a').boundingBox()).toEqual(position)
    await view(false)
    await block('b').waitFor({ state: 'visible' })
    expect(await block('a').boundingBox()).toEqual(position)
    await button('适应窗口').click()
    await view(true)
    await block('b').waitFor({ state: 'hidden' })
    const hit = page.frameLocator('iframe[title=a]').locator('button')
    await page.mouse.click(84, 104)
    expect(await hit.innerText()).toBe('点我')
    await page.mouse.click(500, 100)
    expect(await hit.innerText()).toBe('1')
    await view(true, 'focus')
    await page.waitForFunction(() => document.querySelector('[data-block-id=a]')!.getBoundingClientRect().width > 600)
    expect(await hit.innerText()).toBe('1')
    await view(false)
    await block('b').waitFor({ state: 'visible' })
    await button('取消组合').click()
    await ready(8)
    await page.mouse.click(60, 300)
    await page.mouse.click(500, 120)
    await button('置于顶层').click()
    await ready(9)
    const [a, b] = session.snapshot().canvas.blocks
    expect(a.frame.z).toBeGreaterThan(b.frame.z)
    await button('缩小').click()
    await drag(485, 149, 40, -80)
    await ready(10)
    expect(session.snapshot().canvas.blocks[0].frame).toMatchObject({ x: 490, y: -40 })
    await page.keyboard.press('Delete')
    await button('确认移出画布').click()
    await ready(11)
    expect(session.snapshot().canvas.cameras).toEqual([])
    expect(session.snapshot().canvas.blocks.map(b => b.id)).toEqual(['b'])
    // Shared placements keep their layer when the originating page is not active.
    session.edit({ expectedRevision: session.revision, operationId: 'layers', operations: [
      { op: 'page.update', pageId: 'one', patch: { background: { color: '#123456' } },
        projectBackground: { color: '#fff', image: 'paper.svg' } },
      { op: 'block.place', block: { path: b.path, shared: true, id: 'base', pageId: 'two', locked: true,
        global: { layer: 'back', mode: 'all' }, frame: { x: 200, y: 60, w: 120, h: 80, z: 50 } } },
      { op: 'block.place', block: { path: b.path, shared: true, id: 'front', pageId: 'two', hidden: true,
        global: { layer: 'front', mode: 'all' }, frame: { x: 40, y: 60, w: 120, h: 80, z: -2 } } },
      { op: 'block.place', block: { path: b.path, shared: true, id: 'card', pageId: 'one', opacity: .7,
        frame: { x: 440, y: 60, w: 120, h: 80, z: 3 } } },
      { op: 'block.update', blockId: 'b', patch: { fit: 'scale', sourceWidth: 240, sourceHeight: 160 } },
    ] })
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(12)
    await button('适应窗口').click()
    const surface = page.locator('.glx-surface-page')
    expect(await surface.evaluate(n => getComputedStyle(n).backgroundColor)).toBe('rgb(18, 52, 86)')
    expect(await surface.evaluate(n => getComputedStyle(n).backgroundImage)).toContain('blob:')
    expect(await block('card').evaluate(n => getComputedStyle(n).opacity)).toBe('0.7')
    expect(await block('base').evaluate(n => getComputedStyle(n).zIndex)).toBe('1')
    expect(await block('front').isVisible()).toBe(false)
    await view(true)
    await block('front').waitFor()
    expect(await block('front').evaluate(n => getComputedStyle(n).zIndex)).toBe('4')
    await view(false)
    await block('front').waitFor({ state: 'hidden' })
    await drag(40, 50, 760, 156)
    await expect.poll(selected).toEqual(['b', 'card']) // locked and editor-hidden placements stay out
    const rotate = (await page.locator('[data-rotate]').boundingBox())!
    const handleX = rotate.x + rotate.width / 2, handleY = rotate.y + rotate.height / 2
    await page.keyboard.down('Shift')
    await drag(handleX, handleY, 65, 65)
    await page.keyboard.up('Shift')
    await ready(13)
    const changed = session.snapshot().canvas.blocks
    expect(changed.map(item => item.rotation)).toEqual([90, undefined, undefined, 90])
    expect(changed.map(item => item.frame.x)).toEqual([520, 200, 40, 520])
    expect(changed.map(item => item.frame.y)).toEqual([140, 60, 60, -20])
    await view(false, undefined, undefined, true)
    await page.locator('[data-inner-edit=true]').first().waitFor()
    await page.mouse.dblclick(604, 234)
    expect(JSON.parse((await page.locator('body').getAttribute('data-inner'))!)).toMatchObject({
      path: 'card.html', point: { blockId: 'b', x: .75, y: .5, width: 240, height: 160 },
    })
    await view(false)
    await page.locator('[data-inner-edit=false]').first().waitFor()
    // Zoom around a screen point, pan while holding Space, and restore this page's exact viewport.
    await surface.evaluate(node => node.dispatchEvent(new WheelEvent('wheel', {
      ctrlKey: true, clientX: 444, clientY: 124, deltaY: -100, bubbles: true, cancelable: true,
    })))
    await page.waitForFunction(() => document.querySelector('.glx-surface-page')!.getBoundingClientRect().width > 900)
    const zoomed = (await surface.boundingBox())!
    expect(zoomed.x + zoomed.width / 2).toBeCloseTo(444, 3)
    expect(zoomed.y + zoomed.height / 4).toBeCloseTo(124, 3)
    await page.keyboard.down('Space')
    await drag(400, 250, 30, 40)
    await page.keyboard.up('Space')
    const shifted = (await surface.boundingBox())!
    expect(shifted.x - zoomed.x).toBeCloseTo(30, 3)
    expect(shifted.y - zoomed.y).toBeCloseTo(40, 3)
    await page.evaluate(() => (window as any).view({ pageId: 'two', preview: false }))
    await page.locator('[data-page-id=two]').waitFor()
    expect((await surface.boundingBox())!.width).toBe(840)
    await view(false)
    await page.locator('[data-page-id=one]').waitFor()
    expect(await surface.boundingBox()).toEqual(shifted)
    await button('适应窗口').click()
    session.edit({ expectedRevision: session.revision, operationId: 'cutout', operations: [
      { op: 'block.place', block: { path: 'cutout.svg', shared: true, pageId: 'one', id: 'cutout',
        frame: { x: 540, y: 120, w: 80, h: 120, z: 30 } } },
    ] })
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(14)
    await page.mouse.click(624, 204)
    await expect.poll(selected).toEqual(['cutout'])
    await button('互动').click()
    expect(await page.locator('body').getAttribute('data-behavior')).toBe('["cutout","action"]')
    await button('动画').click()
    expect(await page.locator('body').getAttribute('data-behavior')).toBe('["cutout","animation"]')
    await page.mouse.click(584, 204)
    await expect.poll(selected).toEqual(['b'])
    await page.mouse.click(624, 204, { button: 'right' })
    await page.locator('.glx-surface-overlap').getByText('cutout.svg').click()
    await expect.poll(selected).toEqual(['cutout'])
    // An explicitly clickable transparent placement is still an editable target.
    session.edit({ expectedRevision: session.revision, operationId: 'hotspot', operations: [
      { op: 'block.update', blockId: 'cutout', patch: { opacity: 0, onClick: { pageId: 'two' } } },
    ] })
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(15)
    await page.mouse.click(300, 270)
    await page.mouse.click(584, 204)
    await expect.poll(selected).toEqual(['cutout'])
    expect(await block('cutout').getAttribute('data-transparent-target')).toBe('true')
    await view(true)
    await page.locator('.glx-surface[data-preview=true]').waitFor()
    expect(await button('互动').count()).toBe(0)
    expect(await block('cutout').getAttribute('data-transparent-target')).toBeNull()
    await view(false)
    await button('放大').click()
    const beforeFraming = (await surface.boundingBox())!
    const tools = page.getByRole('group', { name: '画布工具' })
    await tools.getByRole('button', { name: '取景', exact: true }).click()
    await button('当前视口存为镜头').click()
    await ready(16)
    const first = session.snapshot().canvas.cameras[0]
    expect(first.viewport).toEqual({ x: 64.8, y: 20.8, w: 710.4, h: 358.4 })
    await button('框选取景').click()
    await drag(300, 130, 160, 100)
    await ready(17)
    const second = () => session.snapshot().canvas.cameras[1]
    expect(second().viewport).toEqual({ x: 304.8, y: 124.8, w: 128, h: 80 })
    const active = page.locator('.glx-camera-frame[data-active=true]')
    expect(await page.locator('.glx-camera-route').count()).toBe(1)
    await button('显示镜头路径').click()
    expect(await page.locator('.glx-camera-route').count()).toBe(0)
    const handle = (await active.locator('[data-camera-resize=se]').boundingBox())!
    await drag(handle.x + handle.width / 2, handle.y + handle.height / 2, 25, 15)
    await ready(18)
    expect(second().viewport).toEqual({ x: 304.8, y: 124.8, w: 148, h: 92 })
    const label = (await active.locator('.glx-camera-label').boundingBox())!
    await page.mouse.move(label.x + 12, label.y + 10)
    await page.mouse.down()
    await page.mouse.move(label.x + 37, label.y + 20)
    await page.locator('.glx-surface-guide').first().waitFor()
    await page.mouse.up()
    await ready(19)
    expect(second().viewport).toEqual({ x: 324.8, y: 132.8, w: 148, h: 92 })
    await page.getByLabel('取景跟随目标').selectOption('b')
    await ready(20)
    expect(second().blockId).toBe('b')
    expect(second().viewport).toBeUndefined()
    await page.getByLabel('取景跟随目标').selectOption('')
    await ready(21)
    expect(second().viewport).toMatchObject({ x: 540, y: 120, w: expect.closeTo(80), h: expect.closeTo(120) })
    await button('适应窗口').click()
    await button('用当前视口更新镜头').click()
    await ready(22)
    expect(second().viewport).toEqual({ x: -24, y: -24, w: 888, h: 448 })
    await button('结束取景').click()
    expect(await selected()).toEqual(['cutout'])
    expect(await surface.boundingBox()).toEqual(beforeFraming)
    session.edit({ expectedRevision: session.revision, operationId: 'initial', operations: [
      { op: 'camera.update', cameraId: first.id, patch: { initial: true } },
      { op: 'page.update', pageId: 'one', patch: { transition: { seconds: .4, effect: 'fade' } } },
    ] })
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(23)
    await view(true)
    const world = page.locator('.glx-surface-world')
    await expect.poll(() => world.getAttribute('data-camera-id')).toBe(first.id)
    expect(await button('取景').count()).toBe(0)
    await view(true, second().id)
    await expect.poll(() => world.getAttribute('data-camera-id')).toBe(second().id)
    await view(true, '')
    await expect.poll(() => world.getAttribute('data-camera-id')).toBeNull()
    await page.evaluate(id => (window as any).view({ preview: false, showAllLayers: true, frameCamera: { id } }), first.id)
    await active.waitFor()
    expect(await active.getAttribute('data-camera-id')).toBe(first.id)
    await page.keyboard.press('Escape')
    await active.waitFor({ state: 'detached' })
    expect(await surface.boundingBox()).toEqual(beforeFraming)
    // Two independent gestures share a drop zone. Redirect one and detach the other in one undo.
    const gesture = { trigger: 'drop' as const, dropBlockId: 'cutout', pageId: 'two', emphasis: { seconds: .3 } }
    session.edit({ expectedRevision: session.revision, operationId: 'shared-drop', operations: [
      { op: 'block.place', block: { path: 'cutout.svg', name: '青鸟', shared: true, pageId: 'one', id: 'blue',
        frame: { x: 40, y: 60, w: 80, h: 120, z: 31 }, onClick: gesture } },
      { op: 'block.place', block: { path: 'cutout.svg', name: '红鸟', shared: true, pageId: 'one', id: 'red',
        frame: { x: 180, y: 60, w: 80, h: 120, z: 32 }, onClick: gesture } },
    ] })
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(24)
    await page.keyboard.press('Delete')
    const reroute = page.getByLabel('为青鸟改接落点')
    await reroute.selectOption('card')
    expect(await reroute.locator('option[value=blue], option[value=cutout]').count()).toBe(0)
    expect(await page.getByLabel('为红鸟改接落点').inputValue()).toBe('')
    await button('确认移出画布').click()
    await ready(25)
    const item = (id: string) => session.snapshot().canvas.blocks.find(b => b.id === id)
    expect(item('cutout')).toBeUndefined()
    expect(item('blue')!.onClick).toEqual({ ...gesture, dropBlockId: 'card' })
    expect(item('red')!.onClick).toBeUndefined()
    session.undo()
    expect(item('cutout')).toBeDefined()
    expect(item('blue')!.onClick).toEqual(gesture)
    expect(item('red')!.onClick).toEqual(gesture)
    expect(await page.locator('body').getAttribute('data-error')).toBeNull()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 25_000)

it('pans and zooms trial space independently of editing, leaving authored gestures and scrolling alone', async () => {
  const pages = [{ id: 'one', path: 'index.html', title: '讲解', width: 840, height: 400 }]
  const source = '<style>html,body{height:100%;margin:0}aside{height:60px;width:150px;overflow:auto}</style>' +
    '<button>0</button><aside><p style="height:400px">说明</p></aside><div style="height:240px" data-opens="0"></div>' +
    '<script>document.querySelector("div").addEventListener("click", function() { this.dataset.opens++ })</script>' +
    '<script>document.querySelector("button").addEventListener("click", function() { this.textContent=Number(this.textContent)+1 })</script>'
  const playable = (html: string) => html + '<script>' + glxEditorBridgeScript(html) + '</script>'
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'talk', title: '讲解', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] }, canvas: { blocks: [], cameras: [], states: [] },
    files: { 'index.html': playable(source) },
  })
  const browser = await launchTestChromium()
  try {
    const { page, button, drag, errors, view } = await openSurface(session, browser)
    const surface = page.locator('.glx-surface-page')
    const frame = page.locator('iframe[title=page]')
    const play = () => frame.evaluate(element => (element as HTMLIFrameElement).contentWindow!.postMessage(
      { type: 'glx.edit.control', playing: true, editable: false }, '*'))
    const saved = await surface.boundingBox()
    await view(true)
    await page.locator('.glx-surface[data-preview=true]').waitFor()
    await play()
    const counter = frame.contentFrame().locator('button')
    await counter.click()
    expect(await counter.innerText()).toBe('1')
    const article = frame.contentFrame().locator('aside')
    await article.hover()
    await page.mouse.wheel(0, 100)
    await expect.poll(() => article.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(await surface.boundingBox()).toEqual(saved)
    await page.mouse.move(234, 224)
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await surface.boundingBox())!.width).toBeGreaterThan(900)
    const zoomed = (await surface.boundingBox())!
    expect(zoomed.x + zoomed.width / 4).toBeCloseTo(234, 1)
    const tile = frame.contentFrame().locator('[data-opens]')
    await page.mouse.click(320, 210)
    expect(await tile.getAttribute('data-opens')).toBe('1')
    await drag(320, 210, 60, 40)
    await expect.poll(async () => (await surface.boundingBox())!.x - zoomed.x).toBeCloseTo(60, 1)
    expect((await surface.boundingBox())!.y - zoomed.y).toBeCloseTo(40, 1)
    expect(await tile.getAttribute('data-opens')).toBe('1')
    await page.mouse.click(380, 250)
    expect(await tile.getAttribute('data-opens')).toBe('2')
    expect(await counter.innerText()).toBe('1')
    await view(false)
    await page.locator('.glx-surface[data-preview=false]').waitFor()
    expect(await surface.boundingBox()).toEqual(saved)
    await view(true)
    await button('适应窗口').click()
    expect(await surface.boundingBox()).toEqual(saved)
    const custom = source + '<script>document.body.addEventListener("pointerdown", () => document.body.dataset.drag = "1")</script>'
    await frame.evaluate((el, html) => { (el as HTMLIFrameElement).srcdoc = html }, playable(custom))
    await frame.contentFrame().locator('button').getByText('0').waitFor()
    await play()
    await drag(340, 180, 50, 40)
    expect(await frame.contentFrame().locator('body').getAttribute('data-drag')).toBe('1')
    expect(await surface.boundingBox()).toEqual(saved)
    const grip = (await button('平移画布').boundingBox())!
    await drag(grip.x + 16, grip.y + 12, 50, -60)
    expect((await surface.boundingBox())!.x).toBeCloseTo(saved!.x + 50, 1)
    expect(session.revision).toBe(0)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('edits and revisits a rotated off-page shot with the same pointer geometry at different zooms', async () => {
  const pages = [{ id: 'one', path: 'index.html', title: '扩展画布', width: 840, height: 400 }]
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'space', title: '取景', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: {
      blocks: [
        { id: 'outside', pageId: 'one', shared: true, path: 'card.html', initiallyHidden: true, rotation: 90,
          frame: { x: -130, y: -100, w: 80, h: 60, z: 1 } },
        { id: 'note', pageId: 'one', shared: true, path: 'card.html', anchorId: 'outside',
          frame: { x: -90, y: -144, w: 20, h: 20, z: 2 } },
      ],
      cameras: [
        { id: 'page', name: '本页', pageId: 'one', viewport: { x: 0, y: 0, w: 840, h: 400 } },
        { id: 'off', name: '画外', pageId: 'one', viewport: { x: -170, y: -170, w: 260, h: 260 } },
      ],
      routes: [{ id: 'trip', name: '探索', initial: true, stops: [
        { cameraId: 'off', label: '出发' }, { cameraId: 'page' }, { cameraId: 'off', label: '回访' },
      ] }],
      states: [],
    },
    files: { 'index.html': '<body>底图</body>', 'card.html': '<body><button>画外</button></body>' },
  })
  const browser = await launchTestChromium()
  try {
    const { page, ready, button, drag, block, errors, selected } = await openSurface(session, browser)
    const surface = page.locator('.glx-surface-page')
    const before = await surface.boundingBox()
    await page.evaluate(() => (window as any).view({ preview: false, frameCamera: { id: 'off' } }))
    const active = page.locator('.glx-camera-frame[data-active=true]')
    const grip = (await active.locator('[data-camera-rotate]').boundingBox())!
    expect(await active.innerText()).toContain('1·3')
    expect(await active.innerText()).toContain('出发')
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
    await page.keyboard.down('Shift')
    await drag(x, y, 444 - (y - 224) - x, 224 + (x - 444) - y)
    await page.keyboard.up('Shift')
    await ready(1)
    expect(session.snapshot().canvas.cameras[1].rotation).toBe(90)
    await button('展开此镜头').click()
    await page.locator('.glx-surface-world[data-rotation="-90"]').waitFor()
    await page.mouse.click(440, 224, { button: 'right' })
    const insertion = JSON.parse((await page.locator('body').getAttribute('data-insert'))!)
    expect(insertion.x).toBeCloseTo(-40)
    expect(insertion.y).toBeCloseTo(-40 - 4 * 260 / 448)
    for (const size of ['适应窗口', '放大']) {
      await button(size).click()
      const r = (await block('outside').boundingBox())!
      const sx = Math.round(r.x + r.width * .75), sy = Math.round(r.y + r.height / 2)
      await page.mouse.dblclick(sx, sy)
      const hit = JSON.parse((await page.locator('body').getAttribute('data-open'))!)
      expect(hit.point.blockId).toBe('outside')
      expect(hit.point.x).toBeCloseTo((sx - r.x) / r.width, 4)
      expect(hit.point.y).toBeCloseTo((sy - r.y) / r.height, 4)
      expect(await selected()).toEqual(['outside'])
    }
    const r = (await block('outside').boundingBox())!
    const shift = 32 * 80 / r.width
    await page.keyboard.down('Alt')
    await drag(r.x + r.width / 2, r.y + r.height / 2, 32, 0)
    await page.keyboard.up('Alt')
    await ready(2)
    const [outer, note] = session.snapshot().canvas.blocks
    expect(outer.frame.y).toBeCloseTo(-100 + shift, 2)
    expect(note.frame.y).toBeCloseTo(-144 + shift, 2)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+d')
    await ready(3)
    const copied = session.snapshot().canvas.blocks.slice(2)
    expect(copied[1].anchorId).toBe(copied[0].id)
    expect(await selected()).toEqual(copied.map(b => b.id))
    await button('返回原视野').click()
    await expect.poll(() => surface.boundingBox()).toEqual(before)
    await page.evaluate(() => (window as any).view({ preview: true, cameraId: 'off', shownBlockIds: ['outside'], hiddenBlockIds: ['note'] }))
    await block('note').waitFor({ state: 'hidden' })
    expect(await block('outside').isVisible()).toBe(true)
    await page.evaluate(() => (window as any).view({ preview: true, cameraId: 'off' }))
    await block('outside').waitFor({ state: 'hidden' })
    expect(await block('note').isVisible()).toBe(true)
    expect(await page.locator('body').getAttribute('data-error')).toBeNull()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)
