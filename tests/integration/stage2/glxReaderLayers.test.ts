// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { resolveGlxNavigation } from '../../../src/renderer/glx/glxNavigation'
import { glxObservationTarget } from '../../../src/shared/workbench/viewObservation'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const viewport = { width: 640, height: 360 }
function layers() {
  return glxObservationFixture('全局层', ['first', 'second', 'third'], ({ files, deck, canvas }) => {
    deck.pages.forEach(page => Object.assign(page, viewport))
    deck.background = { color: '#eabbcc', image: 'wall.svg' }
    deck.pages[0].background = { color: '#336699' }
    files['wall.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="100" height="360" fill="#11bb66"/></svg>'
    files['first.html'] = '<button data-state="closed">收起</button><button data-jump="second">第二页</button>'
    files['third.html'] = '<button data-camera="mark">回看</button>'
    files['item.html'] = '<body style="margin:0;background:blue">本页</body>'
    files['note.html'] = '<body style="margin:0;background:red">共享标记</body>'
    files['next.html'] = `<button onclick="window.reader.outlet('完成')">完成</button>`
    const common = { pageId: 'first', shared: true }
    const frame = { x: 40, y: 80, w: 120, h: 60, z: 1 }
    canvas.blocks = [
      { ...common, id: 'front', path: 'note.html', frame: { ...frame, z: -999 }, hidden: true, locked: true,
        rotation: 45, opacity: .5, global: { layer: 'front', mode: 'except', pageIds: ['third'] } },
      { ...common, id: 'hero', path: 'item.html', frame, initiallyHidden: true, fit: 'scale', sourceWidth: 240, sourceHeight: 120 },
      { ...common, id: 'back', path: 'note.html', frame: { ...frame, z: 999 }, global: { layer: 'back', mode: 'all' } },
      { ...common, id: 'go', path: 'next.html', frame: { ...frame, x: 240 }, fit: 'reflow', sourceWidth: 240,
        global: { layer: 'front', mode: 'only', pageIds: ['second'] }, outlets: [{ id: '完成', pageId: 'third' }] },
      { ...common, id: 'ghost', pageId: 'second', path: 'item.html', frame, initiallyHidden: true },
    ]
    canvas.states = [
      { id: 'open', pageId: 'first', name: '展开', initial: true, visibleBlockIds: ['hero'] },
      { id: 'closed', pageId: 'first', name: '收起', visibleBlockIds: [] },
    ]
    canvas.cameras = [{ id: 'mark', name: '回看', pageId: 'second', blockId: 'front' }]
  })
}

it('按全局项的实际适用范围定位观察目标和预览出口，排除页不能误用同一放置', () => {
  const { snapshot, project } = layers()
  expect(glxObservationTarget(snapshot, { path: 'next.html' })?.locationId).toBe('second')
  expect(glxObservationTarget(snapshot, { path: 'note.html' })).toBeUndefined()
  const from = (pageId: string) => resolveGlxNavigation(project, pageId, undefined, { outlet: '完成' }, 'go')
  expect(from('first')).toBeUndefined()
  expect(from('second')?.pageId).toBe('third')
})

it('断网成品按实际像素叠加底色、图、原页和各层，显隐与缩放保留读者语义', async () => {
  const { project } = layers()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport })
    page.setDefaultTimeout(3000)
    await page.setContent((await compileDelivery(project)).html)
    const active = page.locator('section:not([hidden])')
    const block = (id: string) => active.locator(`[data-block="${id}"]`)
    const order = () => active.locator('[data-block]:not([hidden])').evaluateAll(items => items.map(node => node.getAttribute('data-block')))
    expect(await order()).toEqual(['back', 'hero', 'front'])
    expect(await block('hero').frameLocator('iframe').locator('body').evaluate(node => node.ownerDocument.defaultView!.innerWidth)).toBe(240)
    expect((await block('hero').locator('iframe').boundingBox())?.width).toBe(120)
    expect(await block('front').evaluate(node => getComputedStyle(node).transform)).toContain('0.707107')
    const pixels = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer()
    const color = (x: number, y: number) => {
      const start = (y * viewport.width + x) * 3
      return [...pixels.subarray(start, start + 3)]
    }
    expect(color(20, 300)).toEqual([17, 187, 102])
    expect(color(420, 300)).toEqual([51, 102, 153])
    // Half-transparent red foreground over blue local content, above a red background layer.
    expect(color(100, 110).map(channel => Math.round(channel / 10))).toEqual([13, 0, 13])
    const original = active.frameLocator(':scope > iframe')
    await original.getByText('收起').click()
    expect(await order()).toEqual(['back', 'front'])
    await original.getByText('第二页').click()
    expect(await order()).toEqual(['back', 'front', 'go'])
    expect(await active.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(234, 187, 204)')
    const action = block('go').frameLocator('iframe').getByText('完成')
    expect(await action.evaluate(node => node.ownerDocument.defaultView!.innerWidth)).toBe(120)
    await action.click()
    expect(await active.getAttribute('data-page')).toBe('third')
    expect(await order()).toEqual(['back'])
    await original.getByText('回看').click()
    expect(await active.getAttribute('data-page')).toBe('second')
    expect((await block('front').boundingBox())?.height).toBeCloseTo(viewport.height, 1)
    expect(await page.locator('nav').count()).toBe(0)

    const single = glxObservationFixture('一页').project
    single.deck.background = { color: '#ab1207' }
    await page.goto('about:blank')
    await page.setContent((await compileDelivery(single)).html)
    expect(await active.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(171, 18, 7)')
  } finally { await browser.close() }
}, 15_000)
