import { expect, test, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { action, active, filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, hit, writeCanvas } from './helpers/glxLiveCanvas'
import { deliver, offline } from './helpers/glxOfficeDesktop'

test.use({ trace: 'off', video: 'off' })

async function sample(file: string) {
  const html = (title: string, body: string) => ({
    title, source: '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:110px;font:24px sans-serif}' +
      'button{font:inherit;padding:20px;margin-right:30px}</style></head><body><h1>' + title + '</h1>' + body + '</body></html>',
  })
  const pages = [
    { id: 'A', ...html('山脚', '<button id="direct" data-jump="B">直达</button><button id="via" data-jump="D">绕行</button>') },
    { id: 'B', ...html('旧路', '<p>道路封闭</p>') },
    { id: 'C', ...html('观景台', '<button id="back" onclick="reader.back(event)">返回来处</button>') },
    { id: 'D', ...html('林间小径', '<button id="climb" data-jump="C">登高</button>') },
  ]
  const deck = {
    pages: pages.map(({ id, title }, index) => ({ id, title, path: id + '.html', width: 1280, height: 720,
      chapter: index < 2 ? '山下' : '山上' })),
    toc: [{ chapter: '山下', pageIds: ['A', 'B'] }, { chapter: '山上', pageIds: ['C', 'D'] }],
    navigation: 'authored', showControls: false, showToc: false,
  }
  await writeCanvas(file, pages, [], { '.guoling/deck.json': Buffer.from(JSON.stringify(deck)) })
}

async function capture(page: Page) {
  const tools = active(page).getByRole('group', { name: '画布工具' })
  const button = (name: string) => tools.getByRole('button', { name, exact: true })
  await button('放大').click()
  await button('放大').click()
  await button('取景').click()
  await active(page).getByRole('button', { name: '当前视口存为镜头' }).click()
  const frame = active(page).locator('.glx-camera-frame[data-active=true]')
  await expect(frame).toBeVisible()
  await active(page).getByLabel('取景视野').selectOption('camera')
  await page.screenshot({ path: test.info().outputPath('camera.png'), scale: 'css' })
  await active(page).getByRole('button', { name: '结束取景' }).click()
  await expect(frame).toBeHidden()
  await button('适应窗口').click()
}

async function center(item: Locator) {
  await expect(item).toBeInViewport()
  const box = (await item.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function drag(page: Page, start: { x: number; y: number }, end: typeof start) {
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 12 })
  await page.mouse.up()
}

const graph = (page: Page) => page.locator('.glx-flow')
const route = (page: Page, to: string) => graph(page).locator('.glx-flow-route[data-from="A"][data-to="' + to + '"]')

async function redirect(page: Page) {
  await page.getByRole('button', { name: '编排树', exact: true }).click()
  const card = (id: string) => graph(page).locator('.glx-flow-node[data-flow-page="' + id + '"] .glx-flow-thumb')
  await expect(graph(page).locator('.glx-flow-node')).toHaveCount(4)
  const before = await center(card('D'))
  const revision = await active(page).getAttribute('data-revision')
  await drag(page, before, { ...before, x: before.x + 38 })
  await expect(active(page)).not.toHaveAttribute('data-revision', revision!)
  expect((await center(card('D'))).x).toBeGreaterThan(before.x + 15)
  const end = route(page, 'B').locator('[data-end="to"]')
  await drag(page, await center(end), await center(card('C')))
  await expect(route(page, 'C').locator('.glx-flow-trigger')).toBeVisible()
  await expect(route(page, 'B')).toHaveCount(0)
  await expect(route(page, 'D')).toHaveCount(1)
  await expect(route(page, 'C')).toHaveAttribute('data-chosen', 'true')
  await page.screenshot({ path: test.info().outputPath('flow.png'), scale: 'css' })
  await graph(page).getByRole('button', { name: '从此处试走', exact: true }).click()
  await expect(active(page)).toHaveAttribute('data-preview', 'true')
}

// Two real entrances to C distinguish return-to-source from a fixed link home.
async function walk(owner: Locator) {
  const heading = owner.contentFrame().locator('h1')
  await expect(heading).toHaveText('山脚')
  for (const [selector, title] of [
    ['#direct', '观景台'], ['#back', '山脚'], ['#via', '林间小径'], ['#climb', '观景台'], ['#back', '林间小径'],
  ]) {
    await hit(owner, selector)
    await expect(heading).toHaveText(title)
  }
}

test('编排树拖卡不改页序，改接一条出线后试走、冷开与断网读者按实际来处返回', async ({}, info) => {
  test.setTimeout(180_000)
  const files = filesFixture(info), file = join(files.workspace, '山路.glx'), web = join(files.directory, '山路.html')
  await sample(file)
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    await expect(canvasFrame(page).contentFrame().locator('h1')).toHaveText('山脚')
    await capture(page)
    await redirect(page)
    await walk(canvasFrame(page))
    await action(page, '返回编辑').click()
    await expect(active(page)).toHaveAttribute('data-active-page', 'D')
    await expect(active(page)).toHaveAttribute('data-preview', 'false')
    const paused = await canvasFrame(page).contentFrame().locator('h1').elementHandle()
    await page.getByRole('button', { name: '编排树', exact: true }).click()
    await expect(route(page, 'C')).toHaveAttribute('data-chosen', 'true')
    await graph(page).getByRole('button', { name: '本次经过', exact: true }).click()
    await expect(graph(page).locator('.glx-flow-inspector .glx-flow-link b')).toHaveText([
      '山脚 → 观景台', '观景台 → 山脚', '山脚 → 林间小径', '林间小径 → 观景台', '观景台 → 林间小径',
    ])
    await graph(page).getByRole('button', { name: '返回画布', exact: true }).click()
    await expect(active(page)).toHaveAttribute('data-active-page', 'D')
    expect(await paused!.evaluate(title => title.isConnected)).toBe(true)
    await save(page)
  })

  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.deck.pages.map(p => p.id)).toEqual(['A', 'B', 'C', 'D'])
  expect(saved.deck.pages[3].flowPosition?.x).toBeGreaterThan(0)
  expect(saved.files['A.html']).toContain('data-jump="C"')
  expect(saved.files['A.html']).toContain('data-jump="D"')
  expect(saved.canvas.cameras).toHaveLength(1)
  const [camera] = saved.canvas.cameras
  expect(camera.pageId).toBe('A')
  expect(camera.viewport!.w < 1280 || camera.viewport!.h < 720).toBe(true)

  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    const { page, app } = desktop
    await openFile(desktop, file)
    await page.getByRole('button', { name: '编排树', exact: true }).click()
    await expect(route(page, 'C').locator('.glx-flow-trigger')).toBeVisible()
    await expect(route(page, 'B')).toHaveCount(0)
    await route(page, 'C').locator('.glx-flow-trigger').click()
    await graph(page).getByRole('button', { name: '编辑互动', exact: true }).click()
    await expect(active(page).getByLabel('单击跳转到')).toHaveValue('C')
    await expect(active(page).getByLabel('添加触发')).toBeVisible()
    await deliver(page, app, web)
  })
  await offline(web, async page => {
    await expect(page.locator('nav, button, details')).toHaveCount(0)
    await walk(page.locator('section[data-page]:not([hidden]) > iframe'))
  })
})
