// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { installGlxBehaviorPreview } from '../../../src/shared/html/v2/glxBehaviorPreview'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { glxMotionTracks } from '../../../src/shared/html/v2/glxMotion'
import { glxBehaviorAt } from '../../../src/renderer/glx/glxBehavior'
import type { EditorHit } from '../../../src/renderer/glx/glxSourceEditing'

const source = `<!doctype html><style>#map { animation: fly 1s linear .25s both; }
@keyframes fly { 0% { opacity:.2 } 100% { opacity:1 } }
#key { animation: blink .6s linear }
@keyframes blink { 50% { opacity:.5 } }</style><button id="map">地图</button><span id="key">图例</span>`
const host = `
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxMotionTimeline } from './src/renderer/glx/GlxMotionTimeline'
import { GlxInlineBar } from './src/renderer/glx/GlxInlineBar'
import './src/renderer/glx/glxWorkspace.css'
import './src/renderer/glx/glxBehavior.css'
function Editor() {
  const [text, write] = useState(window.source)
  window.receiveSnapshot = next => { window.source = next; write(next) }
  const ref = useRef(null), frame = useRef(null), anchor = useRef(null)
  window.flush = () => ref.current.flush()
  return <div className="glx-canvas-stack">
    <div className="glx-sheet glx-surface-viewport">
      <div className="glx-live-host"><iframe ref={frame} sandbox="allow-scripts" src={'data:text/html;charset=utf-8,' + encodeURIComponent(window.preview)} />
        {window.quick && <>
          <div ref={anchor} style={{position:'absolute',top:100,left:100,width:80,height:36,pointerEvents:'none'}} />
          <GlxInlineBar anchor={anchor} hit={window.hit} label="网页对象工具">
            <button style={{width:140}} onClick={()=>window.quickClicked=true}>动画</button>
          </GlxInlineBar>
        </>}
      </div>
      <div className="glx-behavior-host">
        <section className="glx-behavior">
          <GlxMotionTimeline ref={ref} source={text} hit={window.hit} getFrame={() => frame.current}
            onDirtyChange={dirty => window.dirty = dirty} onError={message => {throw Error(message)}}
            onSource={next => { window.writes++; window.source = next; write(next) }} />
        </section>
      </div>
    </div>
    <div className="glx-pages-slot">页带</div>
  </div>
}
createRoot(document.querySelector('main')).render(<Editor/>)
`

it('edits the chosen endpoint when dragging a repeated animation in either direction', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 }, offline: true })
    page.setDefaultTimeout(3000)
    const source = `<!doctype html><style>
      div { position:absolute; left:60px; width:64px; height:40px }
      #red { top:40px; animation:slide 2s linear 2 both }
      #blue { top:110px; animation:back 2s linear 2 reverse both }
      #orange { top:180px; animation:turn 1s linear 1.5 alternate both }
      @keyframes slide { from{translate:0px} to{translate:240px} }
      @keyframes back { from{translate:0px} to{translate:240px} }
      @keyframes turn { from{translate:0px} to{translate:240px} }
    </style><div id="red">甲</div><div id="blue">乙</div><div id="orange">丙</div>`
    const preview = source + '<script>' + glxEditorBridgeScript(source) + '</script>'
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 60, y: 40, width: 64, height: 40 } }
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const doc = page.frameLocator('iframe')
    await doc.locator('#red').waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    for (const [i, id] of ['#red', '#blue', '#orange'].entries()) {
      if (id === '#orange') {
        await page.getByLabel('播放头').press('End')
        await expect.poll(() => doc.locator(id).evaluate(el => el.getBoundingClientRect().x)).toBe(180)
      }
      const diamond = page.locator('.glx-time-row').nth(i).locator('.glx-time-diamond').nth(i ? 0 : 1)
      await diamond.click()
      await page.getByLabel('拖动预演对象调整当前帧').waitFor()
      await expect.poll(() => doc.locator(id).evaluate(el => el.getBoundingClientRect().x)).toBe(i ? 60 : 300)
      const box = (await doc.locator(id).boundingBox())!
      await page.mouse.move(box.x + 9, box.y + 15)
      await page.mouse.down()
      await page.mouse.move(box.x + 39, box.y + 35)
      await page.mouse.up()
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'writes'))).toBe(i + 1)
      const track = glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))[i]
      expect(track.frames.map(f => f.values.translate)).toEqual(i ? ['30px 20px', '240px'] : ['0px', '270px 20px'])
      expect(await diamond.getAttribute('aria-pressed')).toBe('true')
    }
  } finally { await browser.close() }
}, 20_000)

it('drags the sampled pose after retiming, reversing or stopping partway through a lap', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 }, offline: true })
    page.setDefaultTimeout(3000)
    const source = `<!doctype html><style>
      div { position:absolute; left:60px; width:64px; height:40px }
      #red { top:40px; animation:slide 2s linear both }
      #blue { top:110px; animation:slow 2s linear both }
      #green { top:180px; animation:half 2s linear 0.5 both }
      #fast { top:250px; animation:loop 0.1s linear infinite }
      ${['slide', 'slow', 'half', 'loop'].map(name => '@keyframes ' + name + ' { from{translate:0px} to{translate:240px} }').join('\n')}
    </style><div id="red">甲</div><div id="blue">乙</div><div id="green">丙</div><div id="fast">丁</div>`
    const preview = source + '<script>' + glxEditorBridgeScript(source) + '</script>'
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 60, y: 40, width: 64, height: 40 } }
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const doc = page.frameLocator('iframe')
    await doc.locator('#red').waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    for (const [i, id] of ['#red', '#blue', '#green', '#fast'].entries()) {
      const actor = doc.locator(id)
      const position = () => actor.evaluate(el => Math.round(el.getBoundingClientRect().x))
      await page.locator('.glx-time-row').nth(i).locator('.glx-time-diamond').last().click()
      await page.getByLabel('拖动预演对象调整当前帧').waitFor()
      if (id === '#red') await page.getByLabel('播放方向').selectOption('reverse')
      if (id === '#blue') {
        await page.getByLabel('时长', { exact: true }).fill('4')
        await page.getByLabel('时长', { exact: true }).press('Enter')
      }
      const x = [60, 180, 180, 300][i]
      await expect.poll(position).toBe(x)
      const box = (await actor.boundingBox())!
      await page.mouse.move(box.x + 9, box.y + 15)
      await page.mouse.down()
      await page.mouse.move(box.x + 39, box.y + 35)
      await page.mouse.up()
      const track = async () => glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))[i]
      const target = [0, 50, 50, 100][i]
      await expect.poll(async () => {
        const translate = (await track()).frames.find(frame => frame.percent === target)?.values.translate
        return translate?.split(' ').map(value => Math.round(parseFloat(value)))
      }).toEqual([x - 60 + 30, 20])
      if (target !== 100) expect((await track()).frames.at(-1)?.values.translate).toBe('240px')
      await expect.poll(position).toBe(x + 30)
    }
  } finally { await browser.close() }
}, 20_000)

it('keeps the chosen loop endpoint through repeated drags and WAAPI easing', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 }, offline: true })
    page.setDefaultTimeout(3000)
    const source = `<!doctype html><style>
      div { position:absolute; left:60px; width:64px; height:40px }
      #fast { top:40px; animation:loop .1s linear infinite }
      @keyframes loop { from{translate:0px} to{translate:240px} }
      #stepped { top:220px; animation:stepsLoop 1s steps(1,end) infinite }
      @keyframes stepsLoop { from{translate:0px} to{translate:240px} }
      #ball { top:140px }
      #stair { top:300px }
      #half { top:380px }
    </style><div id="fast">甲</div><div id="stepped">丙</div><div id="ball">乙</div><div id="stair">丁</div><div id="half">戊</div><script>
      document.getElementById('ball').animate({translate:['0px','240px']},
        {duration:1000,iterations:Infinity,easing:'linear(0, 0 90%, 1)'})
      document.getElementById('stair').animate({translate:['0px','120px','240px']},
        {duration:1000,iterations:Infinity,easing:'steps(2,end)'})
      document.getElementById('half').animate({translate:['0px','120px','240px']},
        {duration:1000,iterations:Infinity,easing:'linear(0,.5)'})
    </script>`
    const preview = source + '<script>' + glxEditorBridgeScript(source) + '</script>'
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 60, y: 40, width: 64, height: 40 } }
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const doc = page.frameLocator('iframe')
    await doc.locator('#fast').waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    for (const [i, id] of ['#fast', '#stepped', '#ball', '#stair', '#half'].entries()) {
      const actor = doc.locator(id)
      const position = () => actor.evaluate(el => Math.round(el.getBoundingClientRect().x))
      await page.locator('.glx-time-row').nth(i).locator('.glx-time-diamond').last().click()
      await page.getByLabel('拖动预演对象调整当前帧').waitFor()
      await expect.poll(position).toBe(300)
      for (let n = 1; n <= 2; n++) {
        const box = (await actor.boundingBox())!
        await page.mouse.move(box.x + 9, box.y + 15)
        await page.mouse.down()
        await page.mouse.move(box.x + 39, box.y + 35)
        await page.mouse.up()
        await expect.poll(() => page.evaluate(() => Reflect.get(window, 'writes'))).toBe(i * 2 + n)
        await expect.poll(position).toBe(300 + 30 * n)
        const track = glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))[i]
        expect.soft(track.iterations).toBe(Infinity)
        const middle = id === '#stair' || id === '#half'
        expect.soft(track.frames.map(f => f.percent)).toEqual(middle ? [0, 50, 100] : [0, 100])
        if (middle) expect.soft(track.frames[1].values.translate).toBe('120px')
        if (id === '#half') expect.soft(track.easing).toBe('linear(0,.5)')
        expect.soft(track.frames.at(-1)?.values.translate?.split(' ').map(v => Math.round(parseFloat(v))))
          .toEqual([240 + 30 * n, 20 * n])
      }
    }
    await page.getByLabel('播放头').press('End')
    await expect.poll(() => doc.locator('#stair').evaluate(el => el.getBoundingClientRect().x)).toBe(60)
    await expect.poll(() => doc.locator('#half').evaluate(el => el.getBoundingClientRect().x)).toBe(90)
  } finally { await browser.close() }
}, 20_000)

it('drags a second actor on a paused frame, keeps the sampled pose after writing and resumes from that time', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
    page.setDefaultTimeout(3000)
    const source = `<!doctype html><style>
      #red, #blue, #green { position:absolute; left:60px; width:64px; height:40px; background:blue }
      #red { top:40px; animation:slide 4s linear both }
      #blue { top:110px; animation:slide 4s linear reverse both }
      #green { top:180px }
      @keyframes slide { from{translate:0px} to{translate:240px} }
    </style><div id="red">甲</div><div id="blue">乙</div><div id="green">丙</div>
      <script>document.getElementById("green").animate([{opacity:0.5},{opacity:1}],{duration:4000,id:"pulse"})</script>`
    const preview = source + '<script>' + glxEditorBridgeScript(source) + '</script>'
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 60, y: 40, width: 64, height: 40 } }
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const doc = page.frameLocator('iframe')
    const point = (id: string) => doc.locator(id).evaluate(node => {
      const r = node.getBoundingClientRect()
      return [Math.round(r.x), Math.round(r.y)]
    })
    await doc.locator('#blue').waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    const scrub = async () => {
      await page.getByLabel('播放头').evaluate(slider => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '1')
        slider.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await page.getByLabel('拖动预演对象调整当前帧').waitFor()
    }
    const drag = async (selector: string) => {
      const box = (await doc.locator(selector).boundingBox())!
      await page.mouse.move(box.x + 9, box.y + 15)
      await page.mouse.down()
      await page.mouse.move(box.x + 39, box.y + 35)
      if (selector === '#blue') {
        await expect.poll(() => point(selector)).toEqual([270, 130])
        expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toBe(0)
      }
      await page.mouse.up()
    }
    await scrub()
    expect(await point('#blue')).toEqual([240, 110])
    await drag('#blue')
    const tracks = async () => glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))
    await expect.poll(async () => (await tracks())[1]?.frames.find(f => f.percent === 75)?.values.translate).toBe('210px 20px')
    await expect.poll(() => point('#blue')).toEqual([270, 130])
    expect(await point('#red')).toEqual([120, 40])
    expect((await tracks())[0].frames).toHaveLength(2)
    await page.locator('.glx-time-diamond[aria-label$="75%"]').click()
    await expect.poll(() => page.locator('output').innerText()).toBe('1.00 s')
    expect(await point('#blue')).toEqual([270, 130])
    await page.getByRole('button', { name: '预演动画' }).click()
    await expect.poll(async () => (await point('#blue'))[0]).toBeLessThan(268)
    await page.getByRole('button', { name: '暂停预演' }).click()
    expect(parseFloat(await page.locator('output').innerText())).toBeGreaterThan(1)
    await page.locator('.glx-time-name').filter({ hasText: 'pulse' }).click()
    await scrub()
    await drag('#green')
    await expect.poll(async () => (await tracks()).find(t => t.kind === 'waapi')?.frames[1].values.translate).toBe('30px 20px')
    await expect.poll(() => point('#green')).toEqual([90, 200])
    expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toBe(2)
  } finally { await browser.close() }
}, 20_000)

it('finishes a retimed click once under reduced motion and replays once after cancelling a normal run', async () => {
  const hit = { path: [{ name: 'img', index: 0, className: '', id: '' }], imageIndex: 0 } as EditorHit
  const source = glxBehaviorAt('<img width="160" height="90" data-jump="B" alt="花灯">', hit)!.add!()
  const edited = glxMotionTracks(source)[0].write({ duration: 5 })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' })
    page.setDefaultTimeout(2500)
    await page.setContent(edited + '<output></output><script>window.reader = { go(id) { document.querySelector("output").value += id } }</script>')
    const image = page.locator('img'), output = page.locator('output')
    await image.click()
    await expect.poll(() => output.textContent()).toBe('B')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await image.click()
    expect(await image.evaluate(el => el.getAnimations()[0].effect?.getTiming().duration)).toBe(5000)
    await page.evaluate(() => window.dispatchEvent(new Event('glx.pagehide')))
    await expect.poll(() => image.evaluate(el => el.getAnimations().length)).toBe(0)
    expect(await output.textContent()).toBe('B')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await image.click()
    await expect.poll(() => output.textContent()).toBe('BB')
    expect(await image.evaluate(el => el.getAnimations().length)).toBe(0)
  } finally { await browser.close() }
}, 12_000)

it('remeasures another track on the next ready frame after a miss or a different box, then stops', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
    page.setDefaultTimeout(3000)
    const path = glxMotionTracks(source)[0].path
    const hit = { path, box: path, display: 'block', translate: 'none', inverse: [1, 0, 0, 1],
      rect: { x: 100, y: 100, width: 80, height: 36 } }
    const preview = `<body data-count="0"><script>
      addEventListener('message', ({data}) => {
        if (data.type !== 'glx.edit.activate') return
        const n = ++document.body.dataset.count
        const hit = ${JSON.stringify(hit)}
        parent.postMessage(n === 1 ? { type:'glx.edit.miss', request:data.request } : {
          ...hit, type:'glx.edit.hit', request:data.request, path:data.address,
          box:n === 2 ? hit.box : data.address, rect:{...hit.rect,x:300}
        }, '*')
      })
    </script>`
    await page.setContent('<style>main{height:100vh;display:flex}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const frame = page.frameLocator('iframe').locator('body')
    await frame.waitFor({ state: 'attached' })
    await page.getByRole('button', { name: '动画时间轴' }).click()
    await page.locator('.glx-time-name').filter({ hasText: 'blink' }).click()
    await page.getByRole('button', { name: '添加曲线' }).click()
    const control = page.locator('.glx-time-path circle[data-point="1"]')
    const readyAgain = () => page.locator('iframe').evaluate(el => {
      el.dataset.syncing = 'true'
      delete el.dataset.syncing
    })
    for (const n of ['1', '2']) {
      await expect.poll(() => frame.getAttribute('data-count')).toBe(n)
      expect(await control.count()).toBe(0)
      await readyAgain()
    }
    await control.waitFor()
    expect(await control.getAttribute('cx')).toBe('40')
    expect(await control.locator('xpath=../..').getAttribute('transform')).toContain('340 118')
    await readyAgain()
    expect(await frame.getAttribute('data-count')).toBe('3')
    expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toBe(1)
  } finally { await browser.close() }
}, 12_000)

it('only surfaces writable frame properties, keeping duration available for procedural animations', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
    page.setDefaultTimeout(3000)
    const source = '<div id="lamp">花灯</div><script>const lamp = document.querySelector("#lamp");' +
      'lamp.animate([{opacity:0},{opacity:1}],{duration:750,id:"点亮"}).finished.then(go);' +
      'lamp.animate(makeFrames(),{duration:500,id:"飘动"})</script>'
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 100, y: 100, width: 80, height: 36 } }
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview: '<div id="lamp">花灯</div>', writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    await page.getByRole('button', { name: '动画时间轴' }).click()
    await page.getByLabel('选取关键帧').selectOption('100')
    const field = page.getByLabel('属性值', { exact: true })
    expect(await field.inputValue()).toBe('1')
    expect(await page.getByLabel('关键帧属性').locator('option').count()).toBe(1)
    expect(await page.getByLabel('位置 %').count()).toBe(0)
    expect(await page.getByLabel('删除关键帧').count()).toBe(0)
    await field.fill('.7')
    await field.press('Enter')
    await page.getByRole('button', { name: '花灯 · 飘动' }).click()
    expect(await page.getByLabel('选取关键帧').count()).toBe(0)
    expect(await page.locator('.glx-time-row[data-selected=true] .glx-time-diamond').count()).toBe(0)
    expect(await page.getByRole('button', { name: '预演动画' }).isDisabled()).toBe(true)
    const duration = page.getByLabel('时长', { exact: true })
    await duration.fill('1.25')
    await duration.press('Enter')
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'source'))).toBe(
      source.replace('opacity:1', 'opacity:0.7').replace('duration:500', 'duration:1250'))
  } finally { await browser.close() }
}, 20_000)

it('edits source timing, keyframe stops and canvas points and samples the real frame without clicks or animation events', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
    page.setDefaultTimeout(2800)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 100, y: 100, width: 80, height: 36 } }
    const preview = `<!doctype html><style>button{position:absolute;top:100px;left:100px;width:80px;height:36px}</style>
      <button id="map">地图</button><span id="key">图例</span><script> (${installGlxBehaviorPreview.toString()})(()=>true)
      for (const type of ['click', 'animationend', 'animationstart']) addEventListener(type, () => document.body.dataset.event = type)
      </script>`
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source, hit, preview, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const button = page.frameLocator('iframe').locator('button')
    await button.waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    expect(await page.locator('.glx-pages-slot').isVisible()).toBe(false)
    const track = async (index = 0) => glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))[index]
    const seek = async (time: number) => page.getByLabel('播放头').evaluate((slider, value) => {
      const input = slider as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, time)
    await seek(.75)
    await expect.poll(() => button.evaluate(el => getComputedStyle(el).opacity)).toBe('0.6')
    const drag = async (selector: string, dx: number, dy = 0) => {
      const box = (await page.locator(selector).first().boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 3 })
      await page.mouse.up()
    }
    await drag('.glx-time-bar', 40)
    await expect.poll(async () => (await track()).delay).toBeGreaterThan(.25)
    await drag('.glx-time-bar [data-part=end]', 45)
    await expect.poll(async () => (await track()).duration).toBeGreaterThan(1)
    const before = await track()
    await drag('.glx-time-bar [data-part=start]', 25)
    await expect.poll(async () => (await track()).delay).toBeGreaterThan(before.delay!)
    const after = await track()
    expect(after.delay! + after.duration!).toBeCloseTo(before.delay! + before.duration!, 3)
    await page.getByLabel('时长', { exact: true }).fill('1.8')
    expect(await page.evaluate(() => Reflect.get(window, 'flush')())).toBe(true)
    expect((await track()).duration).toBe(1.8)
    await seek((await track()).delay! + .9)
    await page.getByRole('button', { name: '新增关键帧' }).click()
    await expect.poll(async () => (await track()).frames.length).toBe(3)
    await page.getByLabel('关键帧属性').selectOption('scale')
    await page.getByLabel('属性值').fill('1.16')
    await page.getByLabel('属性值').press('Enter')
    await page.getByRole('button', { name: 'fly 关键帧 50%' }).click()
    await expect.poll(() => button.evaluate(el => getComputedStyle(el).scale)).toBe('1.16')
    await drag('.glx-time-diamond:nth-of-type(2)', 42)
    await expect.poll(async () => (await track()).frames[1].percent).toBeGreaterThan(50)
    await page.getByRole('button', { name: '画布路径' }).click()
    await drag('.glx-time-path circle[data-current=true]', 32, 16)
    await expect.poll(async () => (await track()).frames[1].values.translate).toBe('32px 16px')
    await page.getByRole('button', { name: '删除关键帧' }).click()
    await expect.poll(async () => (await track()).frames.length).toBe(2)
    await page.getByRole('button', { name: '添加曲线' }).click()
    await expect.poll(async () => (await track()).curve?.d).toContain('C40 -72')
    await drag('.glx-time-path circle[data-point="1"]', 10, 12)
    await expect.poll(async () => (await track()).curve?.d).toContain('C50 -60')
    await seek((await track()).delay! + .9)
    await expect.poll(() => button.evaluate(el => getComputedStyle(el).offsetDistance)).toBe('50%')
    await expect.poll(() => button.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(140)
    await page.getByRole('button', { name: 'blink 关键帧 50%' }).click()
    await expect.poll(() => page.frameLocator('iframe').locator('#key').evaluate(el => getComputedStyle(el).opacity)).toBe('0.5')
    await page.getByLabel('对齐上一轨').selectOption('end')
    const first = await track()
    await expect.poll(async () => (await track(1)).delay).toBeCloseTo(first.delay! + first.duration!, 3)
    await page.getByRole('button', { name: '关闭时间轴' }).click()
    expect(await page.locator('.glx-pages-slot').isVisible()).toBe(true)
    expect(await page.evaluate(() => [Reflect.get(window, 'writes'), Reflect.get(window, 'dirty')])).toEqual([12, false])
    expect(await button.evaluate(el => el.ownerDocument.body.dataset.event)).toBeUndefined()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('draws directly from a selected object without any existing tracks and retimes the resulting trajectory', async () => {
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory',
    write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
    page.setDefaultTimeout(3000)
    const { path } = glxMotionTracks(source)[0]
    const hit = { path, box: path, translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 100, y: 100, width: 80, height: 36 } }
    const raw = '<!doctype html><button style="position:absolute;top:100px;left:100px;width:80px;height:36px" id="map" data-jump="other">地图</button>'
    await page.setContent('<style>main{height:100vh;display:flex}body{margin:0}iframe{width:100%;height:100%;border:0}</style><main></main>')
    await page.evaluate(init => { Object.assign(window, init) }, { source: raw, hit, preview: raw, writes: 0 })
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    await page.getByRole('button', { name: '画运动路径' }).click()
    await page.getByLabel('选择运动终点').click({ position: { x: 260, y: 158 } })
    const read = async () => glxMotionTracks(await page.evaluate(() => Reflect.get(window, 'source')))[0]
    await expect.poll(async () => (await read())?.curve?.d).toBe('M0 0 Q60 20 120 40')
    const duration = page.getByLabel('时长', { exact: true })
    await duration.fill('1.5')
    await duration.press('Enter')
    await expect.poll(async () => (await read()).duration).toBe(1.5)
    expect((await read()).brushStart).toBe('enter')
    expect(await page.evaluate(() => Reflect.get(window, 'source'))).toContain('data-jump="other"')
    // Revisit the curve after the workspace projects a history result. Grab
    // slightly off centre on the fitted canvas, not in a separate path view.
    await page.getByRole('button', { name: '关闭时间轴' }).click()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    await page.locator('.glx-live-host').evaluate(el => { el.style.transform = 'scale(.5)' })
    const control = page.locator('.glx-live-host .glx-time-path circle[data-point="1"]')
    await control.waitFor()
    const previous = await page.evaluate(() => Reflect.get(window, 'source'))
    await duration.fill('8')
    await duration.press('Enter')
    await expect.poll(async () => (await read()).duration).toBe(8)
    await page.evaluate(value => Reflect.get(window, 'receiveSnapshot')(value), previous)
    await expect.poll(() => duration.inputValue()).toBe('1.5')
    const box = (await control.boundingBox())!
    const x = box.x + box.width / 2 + 5, y = box.y + box.height / 2
    const writes = await page.evaluate(() => Reflect.get(window, 'writes'))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 15)
    expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toBe(writes)
    await page.mouse.up()
    await expect.poll(async () => (await read()).curve?.d).toBe('M0 0 Q60 -10 120 40')
    expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toBe(writes + 1)
    // A saved upward bend reopens under the normal position of the toolbar.
    // The handle and toolbar must both remain directly operable.
    await page.getByRole('button', { name: '关闭时间轴' }).click()
    await page.evaluate(value => {
      Reflect.set(window, 'quick', true)
      Reflect.get(window, 'receiveSnapshot')(value.replaceAll('Q60 20', 'Q60 -70'))
    }, previous)
    const quick = page.getByRole('button', { name: '动画', exact: true })
    await quick.waitFor()
    await page.getByRole('button', { name: '动画时间轴' }).click()
    await control.waitFor()
    await expect.poll(() => control.evaluate(node => {
      const r = node.getBoundingClientRect()
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === node
    })).toBe(true)
    await quick.click()
    expect(await page.evaluate(() => Reflect.get(window, 'quickClicked'))).toBe(true)
  } finally { await browser.close() }
}, 12_000)
