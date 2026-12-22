// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { previewNavigation, readerNavigation } from '../../../src/core/delivery/navigation'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { buildToc, parseProject } from '../../../src/core/v2/guolingProject'
import { resolveGlxNavigation } from '../../../src/renderer/glx/glxNavigation'
import { launchTestChromium } from '../../helpers/launchTestChromium'

function example() {
  const data = modelToProjectData(createGlxModel({ title: '共用入口' }))
  const { deck, canvas, files } = data
  const start = deck.pages[0]
  start.chapter = '第一页'
  deck.pages.push({ ...start, id: 'menu', chapter: '第二章', outlets: [{ id: '选中', pageId: 'start' },
    { id: '定位右侧', pageId: 'menu', cameraId: 'right-side' }] },
    { ...start, id: 'detail', path: 'detail.html', chapter: '第二章' })
  deck.entryPageId = 'menu'
  deck.toc = buildToc(deck.pages)
  files['index.html'] = `<button onclick="window.reader.outlet('选中')">前往首页</button>
    <button onclick="window.reader.outlet('定位右侧')">定位右侧</button>
    <button data-jump="menu">返回</button><button data-state="hide">收起</button><button data-state="show">展开</button>`
  files['detail.html'] = '<button data-jump="menu">返回</button>'
  files['item.html'] = `<a href="detail.html" onclick="window.reader.outlet('选中')">选中</a>
    <script>addEventListener('glx.pagehide', () => document.title = '已离开')</script>`
  const frame = { x: 30, y: 100, w: 160, h: 90, z: 1 }
  canvas.blocks = [
    { id: 'left', pageId: 'menu', path: 'item.html', shared: true, frame, outlets: [{ id: '选中', pageId: 'start' }] },
    { id: 'right', pageId: 'menu', path: 'item.html', shared: true, frame: { ...frame, x: 300 },
      outlets: [{ id: '选中', pageId: 'detail', cameraId: 'close' }] },
  ]
  canvas.cameras = [{ id: 'close', name: '近景', pageId: 'detail', viewport: { x: 0, y: 0, w: 600, h: 400 } },
    { id: 'right-side', name: '右侧', pageId: 'menu', blockId: 'right' }]
  canvas.states = [{ id: 'hide', name: '收起', pageId: 'menu', visibleBlockIds: [] },
    { id: 'show', name: '展开', pageId: 'menu', initial: true }]
  return parseProject(data)
}

it('新作不随章节、镜头或旧状态自动增加按钮，作者可分别启用目录、镜头状态和翻页', () => {
  const data = example()
  const controls = () => readerNavigation(data, []).controls
  expect(data.deck).toMatchObject({ navigation: 'authored', showToc: false, showControls: false })
  expect(controls()).toBe('')
  data.deck.showToc = true
  expect(controls()).toContain('id="toc"')
  expect(controls()).not.toMatch(/id="(cameras|states|next)"/)
  data.deck.showToc = false
  data.deck.showControls = true
  expect(controls()).toContain('id="cameras"')
  expect(controls()).toContain('id="states"')
  expect(controls()).not.toMatch(/id="(toc|next)"/)
  data.deck.showControls = false
  data.deck.navigation = 'linear'
  expect(controls()).toContain('id="next"')
  expect(controls()).not.toMatch(/id="(toc|cameras|states)"/)
})

it('预览从发送帧定位出口，未接线的放置不借用页面出口，重启能区分同路径两页', () => {
  const data = example()
  const messages: unknown[] = []
  const run = new Function('window', 'parent', 'document', previewNavigation(data, 'menu') + 'window.reader.outlet("选中")')
  run({}, { postMessage: (message: unknown) => messages.push(message) }, { addEventListener() {} })
  const command = { type: 'glx.navigate', outlet: '选中' }
  expect(messages).toEqual([command])
  const from = (blockId?: string) => resolveGlxNavigation(data, 'menu', undefined, command, blockId)
  expect(from()?.pageId).toBe('start')
  expect(from('left')?.pageId).toBe('start')
  expect(from('right')).toMatchObject({ pageId: 'detail', cameraId: 'close' })
  expect(resolveGlxNavigation(data, 'menu', 'hide', { outlet: '定位右侧' })).toBeUndefined()
  delete data.canvas.blocks[1].outlets
  expect(from('right')).toBeUndefined()
  expect(resolveGlxNavigation(data, 'detail', undefined, { restart: true })?.pageId).toBe('menu')
})

it('断网实点同一原件两处，接手的锚点不重复跳转，没有默认控件也能切镜头和显隐', async () => {
  const data = example()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setContent((await compileDelivery(data)).html)
    const current = page.locator('section:not([hidden])')
    const background = current.frameLocator(':scope > iframe')
    const block = (id: string) => page.frameLocator(`[data-block="${id}"] iframe`)
    expect(await current.getAttribute('data-page')).toBe('menu')
    expect(await page.locator('nav').count()).toBe(0)
    await background.getByText('收起').click()
    expect(await page.locator('[data-block="right"]').isHidden()).toBe(true)
    await background.getByText('定位右侧').click()
    expect(await current.getAttribute('data-camera')).toBeNull()
    await background.getByText('展开').click()
    await block('left').getByText('选中').click()
    expect(await current.getAttribute('data-page')).toBe('start')
    expect(await block('left').locator('title').textContent()).toBe('已离开')
    await background.getByText('返回').click()
    await block('right').getByText('选中').click()
    expect(await current.getAttribute('data-page')).toBe('detail')
    expect(await current.getAttribute('data-camera')).toBe('close')
    await background.getByText('返回').click()
    await background.getByText('前往首页').click()
    expect(await current.getAttribute('data-page')).toBe('start')

    // An unconnected standalone original must keep running after the call.
    const single = modelToProjectData(createGlxModel({ title: '无去向' }))
    single.files['index.html'] = `<button onclick="window.reader.outlet('选中');this.textContent='继续'">选中</button>`
    await page.goto('about:blank')
    await page.setContent((await compileDelivery(single)).html)
    expect(await page.locator('iframe, nav').count()).toBe(0)
    await page.getByText('选中').click()
    expect(await page.locator('button').textContent()).toBe('继续')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)
