// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { indexHtmlElements } from '../../../src/shared/html/htmlSourceScanner'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const shot = { name: '旋转', pageId: 'a', id: 'turn', initial: true, rotation: 30,
  viewport: { x: 0, y: 0, w: 640, h: 360 } }
const host = `
import { useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxSurface } from './src/renderer/glx/GlxSurface'
import { GlxLiveFrame } from './src/renderer/glx/GlxLiveFrame'
import { useGlxPresenter } from './src/renderer/glx/GlxPresenter'
function App() {
  const {project, urls} = window.example
  const root = useRef(null), [pageId,onPage] = useState('a'), [cameraId,camera] = useState(), [preview,play] = useState(false)
  const report = issue => { document.title = issue }
  const run = useGlxPresenter({project, root, preview, pageId, cameraId, onPage, camera, scene(){}, onRoute(){},
    report, begin(start) { play(true); start() }})
  return <div ref={root}>
    {run.remote}
    {run.controls ?? <><button onClick={() => run.start('course')}>讲解</button>
      {!preview && <button onClick={() => run.start('hidden')}>隐藏目标</button>}</>}
    <div className="glx-sheet" style={{position:'relative'}}>
    {project.deck.pages.filter(p => p.id===pageId || run.pages.includes(p.id)).map(p => {
      const visible = p.id===pageId
      return <div hidden={!visible} key={p.id} style={{width:800,height:492}}>
        <GlxSurface project={project} pageId={p.id} selected={[]} onSelect={()=>{}} onEdit={async()=>{}}
          onError={report} cameraId={cameraId} preview={visible && preview} onOpen={()=>{}}
          hiddenBlockIds={run.hiddenBlockIds} shownBlockIds={run.shownBlockIds}
          renderFile={(path,id,shown) => <GlxLiveFrame source={project.files[path]} project={project} pageId={p.id}
            url={urls[path]} path={path} revision={0} active={visible} playing={visible && preview && shown}
            livePage={visible && preview && shown || run.isLive(p.id,id)} onError={report}/>}/>
      </div>
    })}</div>
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
`

it('讲解逐项展开和退回，跨页回访、跳过和重播保留原程序与输入焦点，未触发重复入场', async () => {
  const { project } = glxObservationFixture('讲解', ['a', 'b'], ({ deck, canvas, files }) => {
    deck.pages[0].width = 640; deck.pages[0].height = 360
    deck.teacher = {corner:'top',theme:'dark',collapsed:false,buttons:['previous','next']}
    files['b.html'] = '<div id="heading" style="position:absolute;left:30px;top:80px;width:150px;height:60px">第二站</div>'
    files['a.html'] = files['card.html'] = `<input><output>0</output><script>
      addEventListener('glx.pageshow', () => document.querySelector('output').value++)</script>`
    canvas.blocks = ['red', 'blue'].map((id, i) => ({ id, pageId: 'a', path: 'card.html', shared: true,
      initiallyHidden: i > 0, frame: { x: 150 + i * 170, y: 130, w: 150, h: 70, z: 1 } }))
    canvas.cameras = [shot, { ...shot, id: 'other', pageId: 'b', rotation:0,
      follow:{selector:'#heading',rect:{x:30,y:80,w:150,h:60},factor:2} },
      { id: 'hidden', blockId: 'blue', pageId: 'a', name: '隐藏' }]
    canvas.routes = [{ id: 'course', name: '课程', stops: [{ cameraId: 'turn', revealBlockIds: ['red', 'blue'] },
      { cameraId: 'other' }, { cameraId: 'turn', label: '回看' }] },
      { id: 'hidden', name: '不可见', stops: [{ cameraId: 'hidden' }] }]
  })
  const urls: Record<string, string> = {}
  for (const path of ['a.html', 'b.html', 'card.html']) {
    const html = await renderGlxSource(project, path, { mediaUrl: path => path, renderOffice: async () => '' })
    urls[path] = 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
  }
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'out', write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('https://present.test/', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><body style="margin:0"><div id="root"></div>' }))
    await page.goto('https://present.test/')
    await page.evaluate(data => { Reflect.set(window, 'example', data) }, { project, urls })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const count = () => page.locator('[data-page-id="a"] [data-block-id]:not([hidden])').count()
    const frame = page.locator('[title="a.html"]')
    const input = frame.contentFrame().locator('input')
    await click('隐藏目标')
    expect(await page.title()).toContain('目标当前不可见')
    expect(await page.getByRole('button', { name: '隐藏目标' }).isVisible()).toBe(true)
    await click('讲解')
    await frame.contentFrame().getByText('1').waitFor()
    expect(await count()).toBe(0)
    await input.fill('原输入')
    await input.press('ArrowLeft')
    expect(await count()).toBe(0)
    await click('下一步')
    expect(await count()).toBe(1)
    expect(await input.evaluate(node => node === document.activeElement)).toBe(true)
    const original = await frame.elementHandle()
    const card = page.frameLocator('[data-block-id="red"] iframe')
    await card.getByText('1').waitFor()
    await page.getByRole('group',{name:'教师控制台'}).getByText('前进').click()
    expect(await count()).toBe(2)
    await click('上一步')
    expect(await count()).toBe(1)
    await click('重播本页')
    expect(await count()).toBe(0)
    await click('跳过本页')
    await page.locator('[title="b.html"]').waitFor()
    const heading = page.frameLocator('[title="b.html"]').locator('#heading')
    const projectedX = async () => {
      const frame = (await page.locator('[title="b.html"]').boundingBox())!
      const left = await heading.evaluate(e=>e.getBoundingClientRect().left/innerWidth)
      return frame.x + frame.width*left
    }
    const initial = await projectedX()
    await heading.evaluate(node=>{node.style.left='350px'})
    await expect.poll(projectedX).toBeCloseTo(initial,1)
    await click('上一步')
    expect(await count()).toBe(2)
    expect(await input.inputValue()).toBe('原输入')
    expect(await original!.evaluate(node => node === document.querySelector('[title="a.html"]'))).toBe(true)
    expect(await card.locator('output').innerText()).toBe('1')
    expect(await frame.contentFrame().locator('output').innerText()).toBe('1')
    await page.locator('.glx-presenter').press('PageDown')
    await page.locator('[title="b.html"]').waitFor()
    await click('下一步')
    expect(await count()).toBe(2)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('离线旋转镜头与画布共用投影，实际拖入跟随指针，命名路线不产生读者按钮', async () => {
  const { project } = glxObservationFixture('倾斜', ['a', 'b'], ({ deck, canvas, files }) => {
    deck.pages[0].width = 640; deck.pages[0].height = 360
    files['tile.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100" fill="blue"/></svg>'
    canvas.blocks = ['source', 'target'].map((id, i) => ({ id, pageId: 'a', path: 'tile.svg', shared: true,
      frame: { x: 150 + i * 210, y: 150, w: 80, h: 60, z: 1 },
      onClick: i ? undefined : { trigger: 'drop', dropBlockId: 'target', pageId: 'b' } }))
    canvas.cameras = [shot]
    canvas.routes = [{ id: 'course', name: '讲者私有标题', initial: true, stops: [{ cameraId: 'turn' }] }]
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 960, height: 540 } })
    const { html } = await compileDelivery(project)
    expect(html).not.toContain('讲者私有标题')
    await page.setContent(html)
    expect(await page.locator('nav').count()).toBe(0)
    const current = page.locator('section:not([hidden])')
    expect(await current.evaluate(node => (node as HTMLElement).style.transform)).toContain('rotate(-30deg)')
    const center = async (id: string) => {
      const box = await page.locator('[data-block="' + id + '"]').boundingBox()
      return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    }
    const start = await center('source'), end = await center('target')
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 4 })
    const at = await center('source')
    expect(Math.hypot(at.x - end.x, at.y - end.y)).toBeLessThan(2)
    await page.mouse.up()
    expect(await current.getAttribute('data-page')).toBe('b')
  } finally { await browser.close() }
}, 12_000)

it('打印按画幅输出单页，并保证多页同版时共享播放器每页都有实际内容', async () => {
  const single = glxObservationFixture('一页').project
  const print = await compileDelivery(single, { forceShell: true })
  expect(indexHtmlElements(print.html).elements.filter(e => e.name === 'section')).toHaveLength(1)
  const { project } = glxObservationFixture('共享视频', ['a', 'b'], ({ manifest, canvas }) => {
    manifest.media = ['video.mp4']
    canvas.blocks = [{ id: 'clip', pageId: 'a', path: 'video.mp4', shared: true, global: { layer: 'front', mode: 'all' },
      frame: { x: 30, y: 20, w: 100, h: 70, z: 1 } }]
  })
  const pages = await compileDelivery(project, { forceShell: true, media: url => ({ url, mime: 'video/mp4' }) })
  expect(indexHtmlElements(pages.html).elements.filter(e => e.name === 'video')).toHaveLength(2)
})
