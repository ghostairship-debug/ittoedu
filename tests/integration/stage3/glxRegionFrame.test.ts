// @vitest-environment node
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { visualRegionSchema } from '../../../src/shared/workbench/visualRegion'

const host = `
  import { createRoot } from 'react-dom/client'
  import { GlxLiveFrame } from './src/renderer/glx/GlxLiveFrame'
  import { freezeRegionTargets, prepareRegionTargets, releaseRegionTargets, resolveRegionTargets }
    from './src/renderer/workbench/regions/regionTargets'
  import { regionMask, selectionBounds } from './src/renderer/workbench/regions/regionGeometry'
  const container = document.querySelector('main'), root = createRoot(container)
  const viewport = { x: 0, y: 0, width: 900, height: 700 }
  const project = { files: {} }
  const card = { position:'absolute', inset:0 }
  let anchors = []
  window.show = (url,source,playing,glass) => {
    project.files['card.html'] = source
    root.render(<div className="glx-workspace" data-active="true" data-revision="2" data-active-page="A">
      <div className="glx-surface-world" data-rotation="11" data-zoom=".9"
        style={{ width:300,height:260,position:'absolute',top:100,left:130,transform:'scale(.9) rotate(11deg)' }}>
        <div className="glx-surface-page" data-page-id="A" data-source-path="A.html" style={card}>
          <div className="glx-surface-block" data-block-id="behind" style={{...card,zIndex:1}} />
          <div className="glx-surface-block" data-block-id="front" data-rotation="16" data-source-path="card.html"
            style={{...card,zIndex:2,transform:'rotate(16deg)'}}>
            <div className="glx-surface-original"><div className="glx-live-host">
              <GlxLiveFrame active playing={playing} path="card.html" url={url} source={source} project={project}
                pageId="A" revision={2} blockId="front" onError={console.error}/>
            </div></div>
          </div>
          <div className="glx-surface-block" data-block-id="transparent" data-transparent-target="true"
            style={{...card,zIndex:3}} />
          {glass && <div className="glx-surface-block" data-block-id="glass" data-rotation="16" data-source-path="glass.html"
            style={{...card,zIndex:4,transform:'rotate(16deg)'}}>
            <div className="glx-surface-original"><div className="glx-live-host">
              <GlxLiveFrame active playing={false} path="glass.html" url={glass.url} source={glass.source} project={project}
                pageId="A" revision={2} blockId="glass" onError={console.error}/>
            </div></div>
          </div>}
        </div>
      </div>
    </div>)
  }
  window.freeze = async () => {
    releaseRegionTargets(anchors)
    anchors = freezeRegionTargets(container, viewport)
    await prepareRegionTargets(anchors)
  }
  window.probe = async points => {
    const marks = points.map(p => ({mode:'brush',points:[p],size:6}))
    const crop = selectionBounds(marks,viewport)
    return resolveRegionTargets(anchors, viewport, regionMask(marks,crop).mask)
  }
`
const source = `<!doctype html><style>
  body{margin:0} input{height:20px} #dialog{width:300px;height:180px;overflow:auto;background:white}
  #dialog div{height:42px;line-height:42px} #title{color:#235e65;font-weight:700}
  #legend{color:#806052;font-weight:400} #overlay{position:absolute;inset:0;opacity:0;pointer-events:none}
  input:placeholder-shown ~ #dialog #title, input:out-of-range ~ #dialog #title{visibility:hidden}
</style><body><input placeholder="请输入"><div id="dialog" role="dialog">
  <div>滚动区开头</div><div id="title">经营标题</div><div id="gap">笔画间隙</div><div id="legend">渠道图例</div>
  <div>余量</div><div>底部</div>
</div><div id="overlay">隐形遮挡</div></body>`

it('只取同一现场的前景文字和样式，滚动、旋转、输入及换帧后绝不混合新画面', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 700 } })
  page.setDefaultTimeout(4000)
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  await page.setContent('<!doctype html><main></main><style>iframe{width:300px;height:260px;border:0}</style>')
  await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
  const url = (html: string) => 'data:text/html;charset=utf-8,' + encodeURIComponent(html + '<script>' + glxEditorBridgeScript() + '</script>')
  const show = (playing: boolean, glass?: string) => page.evaluate(data => Reflect.get(window, 'show')(...data),
    [url(source), source, playing, glass && { url: url(glass), source: glass }])
  const freeze = () => page.evaluate(() => Reflect.get(window, 'freeze')())
  const probe = (points: { x: number; y: number }[]) => page.evaluate(value => Reflect.get(window, 'probe')(value), points)
  const frame = page.frameLocator('iframe[title="card.html"]')
  await show(true)
  await frame.locator('input').fill('临时输入')
  const boot = await frame.locator('#dialog').evaluate(el => new Promise<number>(resolve => {
    el.addEventListener('scroll', () => resolve(performance.timeOrigin), { once: true }); el.scrollTop = 38
  }))
  await show(false)
  await page.locator('iframe[inert]:not([data-syncing])').waitFor()
  await frame.locator('#overlay').evaluate(el => { (el as HTMLElement).style.pointerEvents = 'auto' })
  const points = await frame.locator('#title,#legend').evaluateAll(items => items.map(el => {
    const r = el.getBoundingClientRect(), dx = 20 - 150, dy = r.y + r.height / 2 - 130
    const theta = 27 * Math.PI / 180
    return { x: 280 + .9 * (dx * Math.cos(theta) - dy * Math.sin(theta)),
      y: 230 + .9 * (dx * Math.sin(theta) + dy * Math.cos(theta)) }
  }))
  await freeze()
  const result = await probe(points)
  const { candidates } = visualRegionSchema.parse({ ...result, mode: 'brush', capturedAt: 1,
    viewport: { width: 900, height: 700 }, crop: { x: 0, y: 0, width: 900, height: 700 } })
  expect(candidates.map(c => c.id).sort()).toEqual(['#legend', '#title', 'front'])
  expect(candidates.find(c => c.id === '#title')).toMatchObject({ text: '经营标题', role: 'hit', blockId: 'front', pageId: 'A',
    sourcePath: 'card.html', style: { color: 'rgb(35, 94, 101)', fontWeight: '700' } })
  const legend = candidates.find(c => c.id === '#legend')!
  expect(legend).toMatchObject({ text: '渠道图例', style: { color: 'rgb(128, 96, 82)', fontWeight: '400' } })
  expect(source.slice(legend.from, legend.to)).toBe('渠道图例')
  expect(candidates.find(c => c.id === 'front')?.role).toBe('container')
  // A screenshot can be historical even while its HTML renderer still responds to hit tests.
  const owner = page.locator('.glx-live-host').first()
  await owner.evaluate(node => node.setAttribute('data-stale', 'true'))
  await freeze()
  await owner.evaluate(node => node.removeAttribute('data-stale'))
  const previous = await probe(points)
  expect({ revision: 2, ...previous }).toHaveProperty('revision', undefined)
  expect(previous.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: '#legend', blockId: 'front', text: '渠道图例', role: 'candidate' }),
  ]))
  for (const item of previous.candidates) {
    expect(item.role).toBe('candidate')
    for (const key of ['record', 'key', 'from', 'to']) expect(item).not.toHaveProperty(key)
  }
  await show(false, '<!doctype html><body style="margin:0"><section style="height:100vh">' +
    '<div id="bar" style="height:90px;background:white">遮住标题</div></section></body>')
  await page.locator('iframe[title="glass.html"]:not([data-syncing])').waitFor()
  await freeze()
  const ids = async (p: { x: number; y: number }[]) => (await probe(p)).candidates.map((c: { id: string }) => c.id)
  expect.soft((await ids(points)).sort()).toEqual(['#bar', '#legend', 'front', 'glass'])
  await show(false)
  await page.locator('iframe[title="glass.html"]').waitFor({ state: 'detached' })
  await freeze()
  const stale = async () => expect((await probe(points)).candidates).toEqual([expect.objectContaining({ id: 'front', role: 'candidate' })])
  // A script can switch what is visible without firing input or changing attributes.
  await frame.locator('input').evaluate(el => { (el as HTMLInputElement).value = '' })
  await stale()
  await frame.locator('input').evaluate(el => { (el as HTMLInputElement).value = '临时输入' })
  await stale()
  await freeze()
  expect(await ids(points)).toContain('#title')
  // Empty and out-of-range are both invalid, but CSS can distinguish them.
  await frame.locator('input').evaluate(el => {
    el.removeAttribute('placeholder')
    Object.assign(el, { type: 'number', required: true, min: '1', max: '5', value: '' })
  })
  await freeze()
  expect(await ids(points)).toContain('#title')
  await frame.locator('input').evaluate(el => { (el as HTMLInputElement).value = '9' })
  await stale()
  await frame.locator('input').evaluate(el => { Object.assign(el, { type: 'text', value: '临时输入' }) })
  await freeze()
  await frame.locator('input').evaluate(el => el.dispatchEvent(new Event('input')))
  await stale()
  await freeze()
  await frame.locator('#dialog').evaluate(el => new Promise<void>(resolve => {
    el.addEventListener('scroll', () => resolve(), { once: true }); el.scrollTop = 0
  }))
  await stale()
  await freeze()
  await frame.locator('#title').evaluate(el => { el.outerHTML = '<button>切换后的按钮</button>' })
  await stale()
  await show(true)
  await expect.poll(() => frame.locator('input').inputValue()).toBe('临时输入')
  expect(await frame.locator('input').evaluate(() => performance.timeOrigin)).toBe(boot)
  // An edge can cross most of the view. Its large enclosing rectangle and
  // invisible pointer stroke must not cause spurious matches.
  await page.evaluate(() => {
    document.querySelector('main')!.insertAdjacentHTML('beforeend',
      '<section class="glx-flow"><div class="glx-flow-field"><div class="glx-flow-world">' +
      '<svg width="200" height="200" style="position:absolute;left:0;top:0">' +
      '<g data-edge="e" data-from="p0" data-to="p2"><path d="M 10 10 L 190 190" stroke-width="19" stroke="transparent"/>' +
      '<path d="M 10 10 L 190 190" stroke-width="2" stroke="black"/></g></svg></div></div></section>')
  })
  await freeze()
  expect((await probe([{ x: 90, y: 100 }])).candidates).toEqual([])
  expect((await probe([{ x: 90, y: 90 }])).candidates.map((c: { id: string }) => c.id)).toEqual(['e', 'p0', 'p2'])
  await page.locator('.glx-flow-world').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<div data-flow-page="over" style="position:absolute;left:70px;top:70px;width:40px;height:40px;background:white"></div>'))
  await freeze()
  expect(await ids([{ x: 90, y: 90 }])).toEqual(['over'])
  expect.soft(await ids([{ x: 90, y: 90 }, { x: 120, y: 120 }])).toContain('e')
  await page.locator('.glx-flow').evaluate(el => { (el as HTMLElement).hidden = true })
  await freeze()
  expect.soft(await ids(points)).toContain('front')
}, 25_000)
