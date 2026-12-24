// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { glxEditorBridgeScript } from '../../src/shared/html/v2/glxEditorBridge'
import { readGlxGestures, writeGlxGesture, type GlxGesture } from '../../src/shared/html/v2/glxGesture'
import { gestureCode } from '../../src/shared/html/v2/glxGestureCode'
import { assertGlxGestureAnimations, glxGestureAnimations } from '../../src/shared/html/v2/glxGestureMotion'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { launchTestChromium } from '../helpers/launchTestChromium'

const html = `<!doctype html><meta charset="utf-8"><style>
@keyframes rise {from{transform:translateY(4px)}to{transform:none}}
@keyframes loose {from{opacity:0}to{opacity:1}}
article .rise {animation:rise 30s linear both}
#replay {animation:rise .03s}
#endless {animation:rise 1s infinite}
</style><body><div id="trigger"><button id="go"><span>展开</span></button></div>
<article><p id="one">甲</p><p id="other">乙</p><p id="tail">说明</p>
<p id="two">丙</p><p id="three">丁</p><aside id="blocked" style="animation:none">静态</aside></article>
<p id="replay">自动进场</p><p id="endless">循环</p><button id="again">重播</button></body>`
const click: GlxGesture = { selector: '#go', trigger: { kind: 'click' }, branches: [{ actions: [
  { kind: 'animate', target: 'rise', element: '#one', reveal: true },
  { kind: 'animate', target: 'rise', element: '#other', reveal: true, parallel: true },
  { kind: 'show', target: '#tail', reveal: true },
  { kind: 'show', target: '#two', reveal: true, nextClick: true },
  { kind: 'show', target: '#three', reveal: true, nextClick: true },
] }] }
const replay: GlxGesture = { selector: '#again', trigger: { kind: 'click' }, branches: [{ actions: [
  { kind: 'animate', target: 'rise', element: '#replay' },
] }] }

it('shows initial entrance destinations without advancing their clocks or firing completion callbacks', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline:true, reducedMotion:'no-preference' })
  const source = `<style>
    @keyframes arrival {from{opacity:.25;transform:translateY(40px) scale(.9)}to{opacity:1;transform:none}}
    article{animation:arrival 10s linear 8s both}
    aside{animation:arrival 10s linear 8s infinite both}
    footer{animation:arrival 10s linear 8s reverse both}
  </style><body><article>开场说明</article><aside>循环</aside><footer>淡出</footer></body>`
  await page.setContent(source)
  await page.addScriptTag({content:glxEditorBridgeScript(source)})
  const result = await page.evaluate(async () => {
    const control = (playing:boolean) => dispatchEvent(new MessageEvent('message',{ source:window,
      data:{type:'glx.edit.control',playing,editable:!playing} }))
    const article = document.querySelector('article')!
    const animation = article.getAnimations()[0]
    const events:string[] = []
    for (const event of ['animationstart','animationend','animationcancel']) article.addEventListener(event,()=>events.push(event))
    void animation.finished.then(()=>events.push('finished'))
    const opacity = (selector:string) => Number(getComputedStyle(document.querySelector(selector)!).opacity)
    control(false)
    await animation.ready
    const initial = { opacity:opacity('article'), atRest:article.getBoundingClientRect().y === article.offsetTop,
      loop:opacity('aside'), exit:opacity('footer'), events:[...events] }
    const time = animation.currentTime
    control(false)
    control(true)
    const restored = { opacity:opacity('article'), time:animation.currentTime === time, easing:animation.effect?.getTiming().easing }
    animation.currentTime = 13000
    control(false)
    await animation.ready
    const halfway = opacity('article')
    control(true)
    return {initial,restored,events,halfway,playing:animation.playState}
  })
  expect(result.initial).toEqual({opacity:1,atRest:true,loop:.25,exit:1,events:[]})
  expect(result.restored).toEqual({opacity:.25,time:true,easing:'linear'})
  expect(result.events.filter(e => e !== 'animationstart')).toEqual([])
  expect(result.halfway).toBeCloseTo(.625,1)
  expect(result.playing).toBe('running')
})

it('binds actual scoped effects, rejects hidden sources and restores authored click groups including an older handler', () => {
  const source = writeGlxGesture(html, click)
  expect(readGlxGestures(source)).toEqual([click])
  expect(writeGlxGesture(source, null, click)).toBe(html)
  expect(glxGestureAnimations(source, '#one')).toEqual(['rise'])
  expect(glxGestureAnimations(source, html.indexOf('<p id="replay"'))).toEqual(['rise'])
  expect(glxGestureAnimations(source, '#two')).toEqual([])
  expect(glxGestureAnimations(source, '#endless')).toEqual([])
  expect(() => assertGlxGestureAnimations(source, click)).not.toThrow()
  for (const element of ['#blocked', '#again', '#endless']) {
    expect(() => assertGlxGestureAnimations(source, { ...click, branches: [{ actions: [
      { kind: 'animate', target: 'rise', element },
    ] }] })).toThrow('没有可播放')
  }
  for (const target of ['#go', '#trigger']) {
    expect(() => writeGlxGesture(html, { ...click, branches: [{ actions: [{ kind: 'show', target, reveal: true }] }] }))
      .toThrow('独立的触发对象')
  }
  expect(() => writeGlxGesture(html, { ...click, selector: 'body' })).toThrow('具体的单击对象')
  const earlier = html + '<script>' + gestureCode('#again', [replay], true) + '</script>'
  expect(readGlxGestures(earlier)).toEqual([replay])
})

it('loads an authored PPT sequence once and waits for successful steps before revealing its HTML hint',async()=>{
  const rule:GlxGesture={selector:'#title',trigger:{kind:'click'},branches:[{actions:[
    {kind:'pptStep',target:'lunar-readout',step:1},
    {kind:'pptStep',target:'lunar-readout',step:2,nextClick:true},
    {kind:'show',target:'#hint',reveal:true,nextClick:true},
  ]}]}
  const source=`<body><h2 id="title">月面漫游</h2><p id="hint">说明</p><output></output>
    <script>
      const log=document.querySelector('output')
      let retry=true
      window.reader={pptStep:async (id,n)=>{
        if(id!=='lunar-readout')throw Error('wrong placement')
        log.textContent+=n
        if(n===1&&retry){retry=false;return false}
        if(n===2)await new Promise(resolve=>window.addEventListener("release",resolve,{once:true}))
        return true
      }}
    </script></body>`
  const updated=writeGlxGesture(source,rule)
  expect(readGlxGestures(updated)).toEqual([rule])
  expect(writeGlxGesture(updated,{...rule,enabled:false},rule)).not.toContain('window.reader.pptStep("lunar-readout", 0)')
  expect(()=>writeGlxGesture(source,{...rule,branches:[{actions:[{kind:'pptStep',target:'lunar-readout',step:0}]}]}))
    .toThrow('PPT 放映步骤')
  const simultaneous=structuredClone(rule)
  simultaneous.branches[0].actions[1]={kind:'pptStep',target:'lunar-readout',step:2,parallel:true}
  expect(()=>writeGlxGesture(source,simultaneous)).toThrow('同一 PPT')
  simultaneous.branches[0].actions[1].target='second-placement'
  expect(readGlxGestures(writeGlxGesture(source,simultaneous))).toEqual([simultaneous])
  const browser=await launchTestChromium()
  onTestFinished(async()=>{await browser.close()})
  const page=await browser.newPage({offline:true})
  await page.setContent(updated)
  const click=()=>page.locator('#title').click()
  const log=()=>page.locator('output').textContent()
  const hint=()=>page.locator('#hint').isVisible()
  expect(await log()).toBe('0')
  expect(await hint()).toBe(false)
  await click()
  await click()
  expect(await log()).toBe('011')
  await page.evaluate(()=>{dispatchEvent(new Event('glx.pagehide'));dispatchEvent(new Event('glx.pageshow'))})
  await click()
  await click()
  expect(await log()).toBe('0112')
  expect(await hint()).toBe(false)
  await page.evaluate(()=>dispatchEvent(new Event('release')))
  await expect.poll(hint).toBe(true)
})

it('keeps targets selectable before trial, freezes in place, queues actual taps, waits for both effects and replays completed CSS offline', async () => {
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true, hasTouch: true, reducedMotion: 'no-preference' })
  const errors: string[] = []
  page.setDefaultTimeout(3000)
  page.on('pageerror', e => errors.push(e.message))
  const source = writeGlxGesture(writeGlxGesture(html, click), replay)
  const control = (playing: boolean) => page.evaluate(playing => {
    window.postMessage({ type: 'glx.edit.control', playing, editable: !playing }, '*')
  }, playing)
  const view = () => page.locator('article p').evaluateAll(rows => rows.map(row => getComputedStyle(row).visibility === 'visible'))
  const first = [true, true, false, false, false], none = first.map(() => false)
  await page.setContent(source.replace('<body>', '<body><script>' + glxEditorBridgeScript(source) + '</script>'))
  await control(false)
  expect(await view()).toEqual(first.map(() => true))
  expect(await page.locator('#three').evaluate(el => {
    const box = el.getBoundingClientRect()
    return document.elementFromPoint(box.x + 5, box.y + 5) === el
  })).toBe(true)
  await control(true)
  await expect.poll(view).toEqual(none)
  await page.mouse.click(600, 480)
  expect(await view()).toEqual(none)
  await page.locator('#go span').tap()
  await expect.poll(view).toEqual(first)
  await control(false)
  const state = () => page.locator('#one').evaluate(el => el.getAnimations()[0]?.playState)
  await expect.poll(state).toBe('paused')
  expect(await view()).toEqual(first)
  await control(true)
  await expect.poll(state).toBe('running')
  await page.locator('#go span').tap()
  await page.locator('#one').evaluate(el => el.getAnimations()[0].finish())
  expect(await view()).toEqual(first)
  await page.locator('#other').evaluate(el => el.getAnimations()[0].finish())
  await expect.poll(view).toEqual([true, true, true, true, false])
  await page.locator('#go span').tap()
  await expect.poll(view).toEqual(first.map(() => true))

  const { project } = glxObservationFixture('逐段', ['start'], ({ files, deck }) => {
    deck.navigation = 'authored'
    files['start.html'] = source
  })
  const delivery = await compileDelivery(project)
  await page.route('https://reveal.test/', route => route.fulfill({ contentType: 'text/html', body: delivery.html }))
  await page.goto('https://reveal.test/')
  expect(await view()).toEqual(none)
  await page.locator('#go span').tap()
  await expect.poll(view).toEqual(first)
  const target = page.locator('#replay')
  await expect.poll(() => target.evaluate(el => el.getAnimations().length)).toBe(0)
  await target.evaluate(el => el.addEventListener('animationend', () => el.setAttribute('data-end', 'yes')))
  await page.locator('#again').tap()
  await expect.poll(() => target.getAttribute('data-end')).toBe('yes')
  expect(errors).toEqual([])
})

