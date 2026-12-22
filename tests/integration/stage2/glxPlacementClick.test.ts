// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { resolveGlxNavigation } from '../../../src/renderer/glx/glxNavigation'
import { wavFixture } from '../../helpers/glxMediaResources'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const viewport = { width: 800, height: 450 }
const renderOffice = async () => '<iframe srcdoc="<button>内部按钮</button><p>正文</p>"></iframe>'

function example() {
  return glxObservationFixture('整件点击', ['start', 'detail', 'end'], ({ deck, manifest, files, canvas }) => {
    deck.pages.forEach(page => Object.assign(page, viewport))
    files['start.html'] = '<button data-jump="end">跳过</button>'
    files['end.html'] = files['detail.html'] = '<button data-jump="start">返回</button>'
    files['badge.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="45" fill="red"/></svg>'
    files['report.docx'] = new Uint8Array([1])
    manifest.media = ['clip.mp4', 'audio.wav']
    const base = { pageId: 'start', shared: true, onClick: { pageId: 'end' } }
    const frame = { x: 25, y: 70, w: 130, h: 140, z: 1 }
    canvas.blocks = [
      { ...base, id: 'badge', path: 'badge.svg', frame, onClick: { pageId: 'detail', cameraId: 'close', emphasis: { seconds: 1 } } },
      { ...base, id: 'plain', path: 'badge.svg', frame: { ...frame, x: 170 }, onClick: undefined },
      { ...base, id: 'doc', path: 'report.docx', frame: { ...frame, x: 365, w: 330, h: 200 } },
      { ...base, id: 'video', path: 'clip.mp4', frame: { ...frame, y: 250, w: 280 } },
      { ...base, id: 'audio', path: 'audio.wav', frame: { ...frame, x: 350, y: 285, w: 300, h: 120 } },
    ]
    canvas.cameras = [{ id: 'close', pageId: 'detail', name: '局部', viewport: { x: 0, y: 0, w: 400, h: 220 } }]
  }).project
}

it('断网实点只对目标放置强调，结束后才跳镜头，切页取消旧回调，媒体及 Office 控件独立', async () => {
  const data = example()
  expect(resolveGlxNavigation(data, 'detail', undefined, { pageId: 'detail', cameraId: 'close' }))
    .toMatchObject({ reset: false, cameraId: 'close' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport, reducedMotion: 'no-preference' })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const { html } = await compileDelivery(data, { renderOffice, media: url => ({ url, mime: url.endsWith('.mp4') ? 'video/mp4' : 'audio/wav' }) })
    await page.route('https://reader.test/', route => route.fulfill({ contentType: 'text/html', body: html }))
    await page.route('https://reader.test/audio.wav', route => route.fulfill({ contentType: 'audio/wav', body: Buffer.from(wavFixture()) }))
    await page.goto('https://reader.test/')
    expect(errors).toEqual([])
    const active = page.locator('section:not([hidden])')
    const original = active.frameLocator(':scope > iframe')
    const block = (id: string) => page.locator(`[data-block="${id}"]`)
    const image = block('badge')
    await block('plain').click()
    await image.click()
    const motion = await image.evaluateHandle(node => {
      const animation = node.getAnimations()[0]
      animation.pause()
      return animation
    })
    await image.click()
    expect(await image.evaluate(node => node.getAnimations().length)).toBe(1)
    expect(await motion.evaluate(a => a.effect?.getTiming().duration)).toBe(1000)
    expect(await active.getAttribute('data-page')).toBe('start')
    await original.getByText('跳过').click()
    expect(await motion.evaluate(a => a.playState)).toBe('idle')
    await original.getByText('返回').click()
    await image.click()
    await image.evaluate(node => node.getAnimations()[0].finish())
    expect(await active.getAttribute('data-camera')).toBe('close')
    await original.getByText('返回').click()

    const nested = block('doc').frameLocator('iframe').frameLocator('iframe')
    await nested.getByText('内部按钮').click()
    await block('audio').locator('audio').click({ position: { x: 24, y: 27 } })
    await page.waitForFunction(() => document.querySelector('audio')!.currentTime > 0)
    await block('video').locator('video').click({ position: { x: 20, y: 120 } })
    expect(await active.getAttribute('data-page')).toBe('start')
    await nested.getByText('正文').click()
    expect(await active.getAttribute('data-page')).toBe('end')
    await original.getByText('返回').click()
    await block('audio').click({ position: { x: 10, y: 5 } })
    expect(await active.getAttribute('data-page')).toBe('end')
    await original.getByText('返回').click()
    await block('video').locator('video').click({ position: { x: 50, y: 10 } })
    expect(await active.getAttribute('data-page')).toBe('end')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('试运行不从原件接收目的地，只报告当前放置手势，嵌入 Office 自用控件不触发', async () => {
  const project = example()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport })
    page.setDefaultTimeout(3000)
    await page.route('https://preview.test/', route => route.fulfill({
      contentType: 'text/html', body: '<iframe sandbox="allow-scripts" width="500" height="300"></iframe>',
    }))
    await page.goto('https://preview.test/')
    for (const [blockId, path] of [['badge', 'badge.svg'], ['doc', 'report.docx']]) {
      const source = await renderGlxSource(project, path, { pageId: 'start', blockId, renderOffice, mediaUrl: path => path })
      await page.locator('iframe').evaluate((frame: HTMLIFrameElement, source) => {
        document.title = ''
        window.onmessage = event => { if (event.source === frame.contentWindow) document.title += JSON.stringify(event.data) }
        frame.srcdoc = source
      }, source)
      const root = page.frameLocator('iframe')
      if (blockId === 'badge') await root.locator('img').click()
      else {
        const child = root.frameLocator('iframe')
        await child.getByText('内部按钮').click()
        await child.getByText('正文').click()
      }
      await page.waitForFunction(() => !!document.title)
      expect(JSON.parse(await page.title())).toEqual({ type: 'glx.navigate', placement: true, input: 'mouse', trigger: 'click' })
    }
  } finally { await browser.close() }
}, 15_000)
