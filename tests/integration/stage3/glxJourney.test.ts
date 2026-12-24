// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { createGlxHistory } from '../../../src/renderer/glx/glxNavigation'
import { wavFixture } from '../../helpers/glxMediaResources'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const viewport = { width: 640, height: 360 }

function example() {
  return glxObservationFixture('返回来处', ['start', 'detail', 'end'], ({ deck, files, canvas }) => {
    deck.pages.forEach(page => Object.assign(page, viewport))
    deck.pages[1].transition = { effect: 'slide', seconds: 1 }
    deck.pages[1].outlets = [{ id: 'return', back: true }, { id: 'stop', pageId: 'end', disabled: true }]
    files['start.html'] = '<button data-camera="close">近看</button><button data-jump="detail">展开</button>'
    files['detail.html'] = `<button onclick="reader.outlet('return')">回看</button><button data-jump="end">离开</button>
      <button onclick="reader.outlet('stop')">已停用</button>
      <script>for(const name of ['pageshow','pagehide']) addEventListener('glx.'+name,()=>document.body.dataset.last=name)</script>`
    files['end.html'] = '<button onclick="reader.back(event)">返回</button>'
    files['song.wav'] = wavFixture()
    canvas.blocks = [{ id: 'song', pageId: 'start', path: 'song.wav', shared: true,
      frame: { x: 15, y: 160, w: 310, h: 65, z: 1 }, global: { layer: 'front', mode: 'except', pageIds: ['end'] } }]
    const shot = { name: '首镜头', initial: true, viewport: { x: 0, y: 0, w: 640, h: 360 } }
    canvas.cameras = [
      { ...shot, id: 'start0', pageId: 'start' }, { ...shot, id: 'detail0', pageId: 'detail' },
      { id: 'close', pageId: 'start', name: '近看', seconds: 1, easing: 'ease-in-out', viewport: { x: 0, y: 0, w: 480, h: 300 } },
    ]
  }).project
}

it('试运行仅记录实际到达，空返回有诊断，明确全景与页面首镜头分离', () => {
  const project = example()
  const { resolve } = createGlxHistory()
  const issues: string[] = []
  const back = () => resolve(project, 'start', undefined, '', { back: true }, undefined, message => issues.push(message))
  expect(resolve(project, 'start', undefined, '', { pageId: 'absent' })).toBeUndefined()
  expect(back()).toBeUndefined()
  expect(issues[0]).toContain('没有可返回的来处')
  resolve(project, 'start', undefined, '', { cameraId: 'close' })
  resolve(project, 'start', undefined, 'close', { cameraId: 'close' })
  resolve(project, 'start', undefined, 'close', { pageId: 'detail' })
  expect(resolve(project, 'detail', undefined, undefined, { outlet: 'stop' })).toBeUndefined()
  expect(resolve(project, 'detail', undefined, undefined, { outlet: 'return' })).toMatchObject({ pageId: 'start', cameraId: 'close' })
  expect(resolve(project, 'start', undefined, 'close', { back: true })).toMatchObject({ pageId: 'start', cameraId: '' })
  expect(back()).toBeUndefined()
})

it('离线按实走镜头返回，跨页保留同一播放器，超出范围暂停，返回只恢复原先在播的音频', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport, reducedMotion: 'no-preference' })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setContent((await compileDelivery(example())).html)
    const current = page.locator('section:not([hidden])')
    const frame = current.frameLocator('iframe')
    const last = () => page.frameLocator('[data-page="detail"] iframe').locator('body').getAttribute('data-last')
    expect(await page.locator('[data-page="detail"] iframe').count()).toBe(0)
    expect(await current.getAttribute('data-camera')).toBe('start0')
    const audio = await page.locator('audio').evaluateHandle(async (node: HTMLAudioElement) => {
      node.loop = true
      await node.play()
      return node
    })
    await page.waitForFunction(node => node.currentTime > 0, audio)
    const timing = () => current.evaluate(node => {
      const animation = node.getAnimations()[0]
      const timing = animation?.effect?.getTiming()
      animation?.finish()
      return timing
    })
    await frame.getByText('近看').click()
    expect(await current.getAttribute('data-camera')).toBe('close')
    expect(await timing()).toMatchObject({ duration: 1000, easing: 'ease-in-out' })
    await frame.getByText('展开').click()
    await expect.poll(last).toBe('pageshow')
    expect(await current.getAttribute('data-camera')).toBe('detail0')
    expect(await timing()).toMatchObject({ duration: 1000, easing: 'ease-out' })
    expect(await audio.evaluate(node => !node.paused && !!node.closest('[data-page="detail"]'))).toBe(true)
    await frame.getByText('已停用').click()
    await frame.getByText('离开').click()
    expect(await last()).toBe('pagehide')
    expect(await audio.evaluate(node => node.paused)).toBe(true)
    await frame.getByText('返回').click()
    await timing()
    expect(await audio.evaluate(node => node.paused)).toBe(false)
    await audio.evaluate(node => node.pause())
    await frame.getByText('回看').click()
    expect(await current.getAttribute('data-camera')).toBe('close')
    expect(await audio.evaluate(node => node.paused && !!node.closest('[data-page="start"]'))).toBe(true)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('整件图片拖错能重来，断网和缩放试运行都命中真实目标，双击和触摸滑动不补发单击', async () => {
  const project = glxObservationFixture('图片手势', ['start', 'detail', 'end'], ({ deck, files, canvas }) => {
    deck.pages.forEach(page => Object.assign(page, viewport))
    files['badge.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100" fill="blue"/></svg>'
    files['detail.html'] = files['end.html'] = '<button onclick="reader.back(event)">返回</button>'
    const image = { pageId: 'start', path: 'badge.svg', shared: true }
    const frame = (x: number) => ({ x, y: 60, w: 110, h: 110, z: 1 })
    canvas.blocks = [
      { ...image, id: 'drag', frame: frame(20), onClick: { trigger: 'drop', dropBlockId: 'goal', pageId: 'detail',
        cameraId: 'shot', emphasis: { seconds: 1 } } },
      { ...image, id: 'goal', frame: frame(230), onClick: { trigger: 'dblclick', pageId: 'end' } },
      { ...image, id: 'swipe', frame: frame(450), onClick: { trigger: 'swipe-left', pageId: 'detail' } },
    ]
    canvas.cameras = [{ id: 'shot', pageId: 'detail', name: '命中', viewport: { x: 0, y: 0, w: 320, h: 180 } }]
  }).project
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport, hasTouch: true, reducedMotion: 'no-preference' })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const drag = async (x: number, scale = 1) => {
      await page.mouse.move(70 * scale, 100 * scale)
      await page.mouse.down()
      await page.mouse.move(x * scale, 100 * scale, { steps: 5 })
      await page.mouse.up()
    }
    await page.setContent((await compileDelivery(project)).html)
    const active = page.locator('section:not([hidden])')
    const source = page.locator('[data-block="drag"]')
    await drag(190)
    expect(await source.evaluate(node => node.getAnimations().length)).toBe(0)
    await drag(290)
    expect(errors).toEqual([])
    expect(await active.getAttribute('data-page')).toBe('start')
    await source.evaluate(node => node.getAnimations()[0].finish())
    expect(await active.getAttribute('data-camera')).toBe('shot')
    await active.frameLocator('iframe').getByText('返回').click()
    const goal = page.locator('[data-block="goal"]')
    await goal.click()
    expect(await active.getAttribute('data-page')).toBe('start')
    await goal.click()
    expect(await active.getAttribute('data-page')).toBe('end')
    await active.frameLocator('iframe').getByText('返回').click()
    const touch = await page.context().newCDPSession(page)
    for (const x of [590, 380]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 490, y: 100 }] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 100 }] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      expect(await active.getAttribute('data-page')).toBe(x > 490 ? 'start' : 'detail')
    }

    const frames = await Promise.all(project.canvas.blocks.map(async ({ path, id, frame }) => ({
      id, x: frame.x, srcdoc: await renderGlxSource(project, path, { pageId: 'start', blockId: id,
        renderOffice: async () => '', mediaUrl: path => path }),
    })))
    const bundle = await build({ entryPoints: ['src/shared/workbench/glxPlacementAction.ts'], bundle: true,
      write: false, format: 'iife', globalName: 'actions', platform: 'browser' })
    await page.route('https://preview.test/', route => route.fulfill({ contentType: 'text/html',
      body: '<style>body{margin:0;width:640px;transform-origin:0 0;transform:scale(.8)}</style><body></body>' }))
    await page.goto('https://preview.test/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate(({ frames, blocks }) => {
      for (const { id, x, srcdoc } of frames) {
        const item = document.createElement('div')
        item.dataset.blockId = id
        item.style.cssText = 'position:absolute;top:60px;left:' + x + 'px;width:110px;height:110px'
        const frame = document.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.style.cssText = 'width:100%;height:100%;border:none'
        frame.srcdoc = srcdoc
        item.append(frame)
        document.body.append(item)
      }
      const api: typeof import('../../../src/shared/workbench/glxPlacementAction') = Reflect.get(window, 'actions')
      api.listenPlacementGestures(document.body, blocks, event => {
        if (event.source === document.querySelector('iframe')!.contentWindow)
          document.title += event.data.trigger + '/' + event.data.input
      })
    }, { frames, blocks: project.canvas.blocks })
    await drag(190, .8)
    await drag(290, .8)
    expect(await page.title()).toBe('drop/mouse')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)
