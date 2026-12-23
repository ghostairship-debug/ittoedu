// @vitest-environment node
import type { Browser, Page } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxGestures, writeGlxGesture, type GlxGesture, type GlxTrigger } from '../../src/shared/html/v2/glxGesture'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { wavFixture } from '../helpers/glxMediaResources'
import { glxMotionTracks } from '../../src/shared/html/v2/glxMotion'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { mayKeepRunning, prepareGesturePreview } from '../../src/shared/html/v2/glxGesturePreview'
import { legacyGestureScript } from '../fixtures/glxGestureLegacy'
import { placementPlayer } from '../../src/shared/workbench/glxPlacementAction'

const viewport = { width: 800, height: 450 }
let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

function authored(body: string, rules: GlxGesture[]) {
  const html = rules.reduce((source, rule) => writeGlxGesture(source, rule),
    '<!doctype html><html><head><meta charset="utf-8"></head><body>' + body + '</body></html>')
  expect(readGlxGestures(html)).toHaveLength(rules.length)
  return html
}

async function open(html: string) {
  const page = await browser.newPage({ offline: true, viewport, hasTouch: true, reducedMotion: 'no-preference' })
  const errors: string[] = []
  onTestFinished(async () => { await page.close(); expect(errors).toEqual([]) })
  page.setDefaultTimeout(3000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('https://gestures.test/', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('https://gestures.test/')
  return page
}

// Record the calls made by native pointer input. The last case below loads
// the actual exported reader, including the destination camera and history.
const log = `<output id="calls"></output><script>
window.reader = {go: id => document.getElementById('calls').append(id + ' ')};
</script>`
const calls = (page: Page) => page.locator('#calls').textContent()
function go(selector: string, trigger: GlxTrigger, target: string): GlxGesture {
  return { selector, trigger, branches: [{ actions: [{ kind: 'page', target }] }] }
}
async function drag(page: Page, x: number, y: number, toX: number, toY: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(toX, toY, { steps: 6 })
  await page.mouse.up()
}

it('试运行暂停只停受管时钟，旧稿、排队点击及单双击仲裁按剩余时间各恢复一次，离页作废', async () => {
  const old = legacyGestureScript.replace('after(visit, 0, true', 'after(visit, 0.3, true')
  const manual = old.replace('window.reader.go', 'custom.go')
  expect(prepareGesturePreview(manual)).toBe(manual)
  expect(mayKeepRunning(manual)).toBe(true)
  const generated = authored(log + `<button id="run">运行</button><button id="mix">单/双击</button>
    <button id="卡片">旧稿</button><p id="ok" hidden>成功</p>`, [
    { selector: '#run', trigger: { kind: 'click' }, branches: [{ actions: [
      { kind: 'show', target: '#ok', delay: .3 }, { kind: 'page', target: 'first' },
      { kind: 'page', target: 'queued', nextClick: true },
    ] }] },
    go('#mix', { kind: 'click' }, 'single'), go('#mix', { kind: 'dblclick' }, 'double'),
  ])
  const before = generated.replace('</body>', old + '</body>')
  expect(mayKeepRunning(before)).toBe(false)
  const { project } = glxObservationFixture('暂停续放')
  project.files['start.html'] = before
  const page = await open(await renderGlxSource(project, 'start.html', {
    editing: true, pageId: 'start', renderOffice: async () => '', mediaUrl: path => path,
  }))
  expect(project.files['start.html']).toBe(before)
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'))
  const play = (playing: boolean) => page.evaluate(playing => window.dispatchEvent(new MessageEvent('message', {
    source: window, data: { type: 'glx.edit.control', playing, editable: !playing },
  })), playing)
  await play(true)
  await page.evaluate(() => {
    for (const id of ['run', 'run', 'mix', '卡片']) document.getElementById(id)!.click()
    setTimeout(() => document.body.dataset.custom = 'ok', 240)
  })
  await page.clock.runFor(120)
  await play(false)
  await page.clock.runFor(1000)
  await play(false)
  await page.clock.runFor(2000)
  expect(await page.locator('body').getAttribute('data-custom')).toBe('ok')
  expect(await calls(page)).toBe('')
  expect(await page.locator('#ok').isHidden()).toBe(true)
  await play(true)
  await play(true)
  await page.clock.runFor(170)
  expect(await calls(page)).toBe('')
  await page.clock.runFor(30)
  expect(await page.locator('#ok').isHidden()).toBe(false)
  const result = (await calls(page))!
  expect(result.trim().split(' ').sort()).toEqual(['first', 'next', 'queued', 'single'])
  expect(result.indexOf('first')).toBeLessThan(result.indexOf('queued'))
  await page.evaluate(() => {
    document.getElementById('mix')!.click()
    document.getElementById('卡片')!.click()
    dispatchEvent(new Event('glx.pagehide'))
    dispatchEvent(new Event('glx.pageshow'))
  })
  await page.clock.runFor(1000)
  expect(await calls(page)).toBe(result)
})

it('画布放置的强调动作保持播放位置，恢复继续跳转，重启不重放旧跳转', async () => {
  const page = await open('<body><button>卡片</button></body>')
  await page.addScriptTag({ content: `{ const __name = fn => fn; window.player = (${placementPlayer.toString()})() }` })
  const result = await page.evaluate(async () => {
    const player: ReturnType<typeof placementPlayer> = Reflect.get(window, 'player')
    const node = document.querySelector('button')!
    const log: string[] = []
    const begin = (pageId: string) => {
      player.runPlacementClick(node, { pageId, emphasis: { seconds: 3 } }, target => log.push(target.pageId!))
      const [animation] = node.getAnimations()
      animation.currentTime = 1000
      return { animation, release: player.pausePlacementClicks(document.body) }
    }
    const { animation, release } = begin('next')
    await animation.ready
    const held = animation.currentTime
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const frozen = animation.playState === 'paused' && held === animation.currentTime && Number(held) >= 1000
    release(() => true)
    const resumed = animation.playState === 'running'
    animation.finish()
    await animation.finished
    const pending = begin('stale')
    pending.release()
    return { frozen, resumed, log, canceled: pending.animation.playState }
  })
  expect(result).toEqual({ frozen: true, resumed: true, log: ['next'], canceled: 'idle' })
})

it('双击只走双击，拖错与取消不补发滑动或点击，重试落在目标子元素仍成功', async () => {
  const page = await open(authored(log + `
    <style>div { position:absolute; width:100px; height:80px; top:40px; user-select:none }
      #source { left:40px } #drop { left:320px } #swipe { left:40px; top:210px } span { display:block; height:100% }</style>
    <div id="source">起点</div><div id="drop"><span>目标内容</span></div><div id="swipe">独立滑动</div>`, [
    go('#source', { kind: 'click' }, 'single'),
    go('#source', { kind: 'dblclick' }, 'double'),
    go('#source', { kind: 'swipe', direction: 'right' }, 'wrong'),
    go('#source', { kind: 'drop', target: '#drop' }, 'drop'),
    go('#swipe', { kind: 'swipe', direction: 'right' }, 'swipe'),
  ]))
  expect(await page.locator('#swipe').evaluate(node => getComputedStyle(node).touchAction)).toBe('pan-y')
  await page.locator('#source').dblclick()
  await expect.poll(() => calls(page)).toBe('double ')
  await drag(page, 85, 75, 220, 75)
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 85, y: 75 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 365, y: 75 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  await touch.detach()
  await drag(page, 85, 75, 365, 75)
  await drag(page, 85, 240, 205, 240)
  await page.locator('#source').click()
  await expect.poll(() => calls(page)).toBe('double drop swipe single ')
})

it('直接点按钮内的字、双击链接内的图并拖到目标，内嵌的独立按钮和输入仍不触发父级', async () => {
  const page = await open(authored(log + `
    <button id="cta"><span>继续</span></button>
    <a id="link" href="#"><img width="92" height="52" alt="拖动此图" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"></a>
    <div id="zone" style="position:absolute;left:320px;top:50px;width:90px;height:80px"></div>
    <div id="row"><button><span>内部动作</span></button><input></div>`, [
    go('#cta', { kind: 'click' }, 'continue'),
    go('#link', { kind: 'dblclick' }, 'inspect'),
    go('#link', { kind: 'drop', target: '#zone' }, 'placed'),
    go('#row', { kind: 'click' }, 'wrong'),
  ]))
  await page.locator('#cta span').click()
  await page.locator('#link img').dblclick()
  const image = await page.locator('#link img').boundingBox()
  await drag(page, image!.x + 30, image!.y + 20, 365, 85)
  await page.locator('#row span').click()
  await page.locator('#row input').click()
  expect(await calls(page)).toBe('continue inspect placed ')
})

it('按页面真实答案选择优先分支，失败后可重试，事件数据和拖动连续值可单独控制反馈', async () => {
  const page = await open(authored(log + `
    <div id="row"><input id="answer" type="number" value="1"><input id="agree" type="checkbox"><button id="check">判断</button></div>
    <button id="post">发布</button><output id="result"></output><div id="high" hidden>高</div>
    <div id="slider" style="position:absolute;left:40px;top:200px;width:100px;height:60px;touch-action:none;user-select:none">调节</div>
    <script>document.getElementById('post').onclick = () => document.getElementById('result').dispatchEvent(
      new CustomEvent('answer', { bubbles:true, detail:{score:8} }));</script>`, [
    go('#row', { kind: 'click' }, 'unexpected'),
    { selector: '#check', trigger: { kind: 'click' }, branches: [
      { match: 'all', when: [{ source: 'checked', target: '#agree', op: '==', value: true },
        { source: 'value', target: '#answer', op: '>=', value: 5 }], actions: [{ kind: 'page', target: 'pass' }] },
      { match: 'any', when: [{ source: 'checked', target: '#agree', op: '==', value: true },
        { source: 'value', target: '#answer', op: '>=', value: 5 }], actions: [{ kind: 'page', target: 'partial' }] },
      { actions: [{ kind: 'page', target: 'retry' }] },
    ] },
    { selector: '#result', trigger: { kind: 'event', name: 'answer' }, branches: [
      { when: [{ source: 'event', target: 'score', op: '>', value: 7 }], actions: [{ kind: 'page', target: 'event' }] },
    ] },
    { selector: '#slider', trigger: { kind: 'drag' }, branches: [
      { when: [{ source: 'event', target: 'dx', op: '>', value: 80 }], actions: [{ kind: 'show', target: '#high' }] },
      { actions: [{ kind: 'hide', target: '#high' }] },
    ] },
  ]))
  await page.locator('#check').click()
  await page.locator('#answer').fill('6')
  await page.locator('#check').click()
  await page.locator('#agree').check()
  await page.locator('#check').click()
  await page.locator('#post').click()
  await expect.poll(() => calls(page)).toBe('retry partial pass event ')
  await page.mouse.move(80, 225)
  await page.mouse.down()
  await page.mouse.move(198, 225, { steps: 5 })
  await page.locator('#high').waitFor({ state: 'visible' })
  await page.mouse.move(120, 225, { steps: 4 })
  await page.locator('#high').waitFor({ state: 'hidden' })
  await page.mouse.up()
})

it('离线首屏与再次进入分别触发一次，切页取消目标动画并阻止旧跳转', async () => {
  const { project } = glxObservationFixture('跨页取消', ['start', 'detail'], ({ files, deck }) => {
    deck.navigation = 'authored'
    files['start.html'] = authored(`<style>.reveal { animation:reveal 10s linear both }
      @keyframes reveal { from{opacity:0}to{opacity:1} }</style>
      <button id="run">播放</button><button id="go">去详情</button>
      <span id="entered" hidden>进入</span><span id="line" hidden>显示段落</span>`, [
      { selector: '#entered', trigger: { kind: 'enter' }, branches: [{ actions: [{ kind: 'toggle', target: '#entered' }] }] },
      { selector: '#run', trigger: { kind: 'click' }, branches: [{ actions: [
        { kind: 'animate', element: '#line', target: 'reveal' }, { kind: 'page', target: 'detail' },
      ] }] },
      go('#go', { kind: 'click' }, 'detail'),
    ])
    files['detail.html'] = authored('<button id="return" hidden>回到原页</button>', [
      { selector: '#return', trigger: { kind: 'enter' }, branches: [{ actions: [{ kind: 'toggle', target: '#return' }] }] },
      go('#return', { kind: 'click' }, 'start'),
    ])
  })
  const page = await open((await compileDelivery(project)).html)
  const start = page.frameLocator('section[data-page="start"] > iframe')
  await start.locator('#entered').waitFor({ state: 'visible' })
  await start.locator('#run').click()
  const line = start.locator('#line')
  await expect.poll(() => line.evaluate(node => node.getAnimations().length)).toBe(1)
  await start.locator('#go').click()
  await page.frameLocator('section[data-page="detail"] > iframe').locator('#return').click()
  await start.locator('#go').waitFor({ state: 'visible' })
  await expect.poll(() => line.evaluate(node => [node.hasAttribute('hidden'), node.getAnimations().length])).toEqual([true, 0])
  expect(await start.locator('#entered').isHidden()).toBe(true)
})

it('离线媒体跨过时间轴改写的同步点，原生图表系列沿曲线播放，结束后才执行接续动作', async () => {
  const { project } = glxObservationFixture('讲解动画', ['start'], ({ files, deck }) => {
    deck.navigation = 'authored'
    const wave = Buffer.from(wavFixture()).toString('base64')
    const raw = authored(`<audio id="guide" muted src="data:audio/wav;base64,${wave}"></audio>
      <button onclick="document.querySelector('audio').play()">开始讲解</button>
      <style>.rise{animation:rise .25s linear forwards}@keyframes rise{from{opacity:0}to{opacity:1}}</style>
      <svg width="320" height="180"><g id="north" data-series="北部"><rect width="15" height="28"/></g></svg>
      <p id="done" hidden>完成</p>`, [
      { selector: '#guide', trigger: { kind: 'time', seconds: 5 }, branches: [{ actions: [
        { kind: 'animate', target: 'rise', element: '#north' }, { kind: 'show', target: '#done' },
      ] }] },
    ])
    const timed = glxMotionTracks(raw)[0].cue!.write(.2)
    files['start.html'] = glxMotionTracks(timed)[0].curve!.write('M0 0 Q40 40 100 0')
  })
  const view = await open((await compileDelivery(project)).html)
  const series = view.locator('#north')
  const before = await series.evaluate(node => node.getBoundingClientRect().left)
  await series.evaluate(el => {
    el.addEventListener('animationstart', () => {
      el.setAttribute('data-cue', String(document.querySelector('audio')!.currentTime))
    }, { once: true })
    new MutationObserver(() => el.setAttribute('data-finished', String(el.getAnimations()[0]?.playState)))
      .observe(document.querySelector('#done')!, { attributes: true, attributeFilter: ['hidden'] })
  })
  await view.getByRole('button', { name: '开始讲解' }).click()
  await view.locator('#done').waitFor({ state: 'visible' })
  expect(await series.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(before + 100)
  expect(Number(await series.getAttribute('data-cue'))).toBeGreaterThanOrEqual(.2)
  expect(await series.getAttribute('data-finished')).toBe('finished')
})

it('离线读者由实际路径动画结束触发出口，进入指定镜头并返回真实来处', async () => {
  const { project } = glxObservationFixture('互动手势', ['start', 'detail'], ({ files, deck, canvas }) => {
    for (const page of deck.pages) Object.assign(page, viewport)
    deck.navigation = 'authored'
    deck.pages[0]!.outlets = [{ id: 'exit', pageId: 'detail', cameraId: 'close' }]
    canvas.cameras = [{ id: 'close', name: '细节', pageId: 'detail', viewport: { x: 0, y: 0, w: 400, h: 225 } }]
    files['start.html'] = authored(`<style>#runner{width:24px;height:24px;background:#369;offset-path:path("M30 90 Q150 5 300 90")}
      @keyframes travel{from{offset-distance:0%}to{offset-distance:100%}}.travel{animation:travel .35s linear forwards}</style>
      <button id="runner" aria-label="开始移动"></button>`, [
      { selector: '#runner', trigger: { kind: 'click' }, branches: [{ actions: [{ kind: 'animate', target: 'travel' }] }] },
      { selector: '#runner', trigger: { kind: 'animationend', name: 'travel' },
        branches: [{ actions: [{ kind: 'outlet', target: 'exit' }] }] },
    ])
    files['detail.html'] = authored('<button id="return">返回来处</button>', [
      { selector: '#return', trigger: { kind: 'click' }, branches: [{ actions: [{ kind: 'back' }] }] },
    ])
  })
  const page = await open((await compileDelivery(project)).html)
  const active = page.locator('section:not([hidden])')
  const original = active.frameLocator(':scope > iframe')
  await original.locator('#runner').click()
  const motion = await original.locator('#runner').evaluateHandle(node => {
    const animation = node.getAnimations()[0]!
    animation.pause()
    animation.currentTime = 175
    return animation
  })
  expect(await active.getAttribute('data-page')).toBe('start')
  const middle = await original.locator('#runner').evaluate(node => node.getBoundingClientRect().x)
  expect(middle).toBeGreaterThan(90)
  expect(middle).toBeLessThan(235)
  await motion.evaluate(animation => animation.play())
  await expect.poll(() => active.getAttribute('data-page')).toBe('detail')
  expect(await active.getAttribute('data-camera')).toBe('close')
  await original.locator('#return').click()
  await expect.poll(() => active.getAttribute('data-page')).toBe('start')
})
