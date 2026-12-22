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

