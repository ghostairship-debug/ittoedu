import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGlxKey, writeGlx } from '../../src/core/glx/container'
import { serializeProjectDocuments } from '../../src/core/v2/guolingProject'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { blueDescent, byOrder, canvas, evidence, lab, movie, movieSource, pages } from '../fixtures/glx-v2/blueDescent'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeM20, launchM20 } from './helpers/g20M20Harness'

// A scaled, inert iframe receives pointer input through the canvas until
// preview is active. Use its rendered text bounds for the actual mouse hit.
async function hit(page: Page, frame: Locator, target: Locator, double = false) {
  await expect(frame).toBeVisible()
  await expect(target).toBeVisible()
  // Closing the page overview resizes the canvas. Let the host apply its
  // ResizeObserver projection before translating a child frame position.
  await frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const point = await target.evaluate(async element => {
    await document.fonts.ready
    const rect = element.getBoundingClientRect()
    return { x: (rect.left + rect.width / 2) / window.innerWidth, y: (rect.top + rect.height / 2) / window.innerHeight }
  })
  const box = await frame.boundingBox()
  if (!box) throw new Error('画布内的原件不可见')
  const x = box.x + point.x * box.width, y = box.y + point.y * box.height
  // In a hidden Electron window the child frame may be laid out before
  // Chromium routes input to it. Wait for the actual button, then click once.
  if (!double) await expect.poll(async () => {
    await page.mouse.move(x, y)
    return target.evaluate(element => element.matches(':hover'))
  }, { timeout: 15_000 }).toBe(true)
  if (double) await page.mouse.dblclick(x, y)
  else await page.mouse.click(x, y)
}

async function editText(page: Page, path: string, before: string, after: string) {
  const frame = page.locator('.glx-page-session:not([hidden]) iframe[title="' + path + '"]')
  await hit(page, frame, frame.contentFrame().getByText(before, { exact: true }), true)
  const input = page.getByLabel('原位编辑文字', { exact: true })
  await expect(input).toHaveValue(before)
  await expect(input).toBeFocused()
  await input.fill(after)
  await input.press('Enter')
  await expect(input).toHaveCount(0)
  await expect(frame.contentFrame().getByText(after, { exact: true })).toBeVisible()
  // Open the same original explicitly. Its source and applied state must match the canvas edit.
  const inspector = page.getByLabel('画布检查器')
  await inspector.getByLabel('工程原件', { exact: true }).selectOption(path)
  await inspector.getByRole('button', { name: '打开原件' }).click()
  const editor = page.getByRole('region', { name: '原件编辑' })
  await expect(editor.locator('strong')).toHaveText(path)
  expect(await editor.getByLabel('原件源码').inputValue()).toContain(after)
  await expect(editor.getByRole('button', { name: '应用修改' })).toBeDisabled()
  await editor.getByRole('button', { name: '返回画布' }).click()
  await expect(editor).toBeHidden()
  await expect(frame.contentFrame().getByText(after, { exact: true })).toBeVisible()
}

const pressureTitle = '总压读数 · 近似'
const quizTitle = '镜头拍到哪些证据？'

async function pressure(frame: Locator, page?: Page) {
  const labFrame = frame.contentFrame()
  await expect(labFrame.locator('.small')).toHaveText(pressureTitle)
  for (const [depth, mpa, atm] of [['0', '0.10', '1'], ['1000', '10.2', '100'], ['4000', '40.3', '398']]) {
    const button = labFrame.locator('[data-depth="' + depth + '"]')
    if (page) await hit(page, frame, button)
    else await button.click()
    await expect(labFrame.locator('#mpa')).toHaveText(mpa)
    await expect(labFrame.locator('#atm')).toHaveText(atm)
  }
}

async function answers(frame: Locator, page?: Page) {
  const quiz = frame.contentFrame()
  await expect(quiz.getByText(quizTitle, { exact: true })).toBeVisible()
  for (const [id, feedback] of [
    ['interpretation', '“一定”超出了现有证据。'], ['question', '这是可继续调查的问题。'], ['observation', '这是可以记录的观察。'],
  ]) {
    const button = quiz.locator('button[data-answer="' + id + '"]')
    if (page) await hit(page, frame, button)
    else await button.click()
    await expect(quiz.locator('aside p:first-child:visible')).toHaveText(feedback)
  }
}

async function checkMovie(parent: Locator) {
  const film = parent.frameLocator('iframe').frameLocator('main iframe')
  const video = film.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, Math.round(v.duration)]))
    .toEqual([1920, 1080, 11])
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  expect(await video.evaluate((v: HTMLVideoElement) => v.error?.message)).toBeUndefined()
}

test('深蓝之下 · 页面与原件经桌面编辑、保存、冷开和网页交付后仍可操作', async ({}, info) => {
  test.setTimeout(240_000)
  const workspace = info.outputPath('workspace')
  await mkdir(workspace, { recursive: true })
  const source = join(workspace, '深蓝之下.glx')
  const reader = join(workspace, '深蓝之下.html')
  const project = blueDescent().snapshot()
  // Named states remain editable on legacy pages that already use them.
  project.canvas.states.push({ id: 'original-experiment', pageId: 'pressure', name: '原始实验' })
  const key = await createGlxKey()
  const clip = await AttachmentService.importSelectedMedia(movieSource, { directory: info.outputDir, key })
  try {
    const files = { ...serializeProjectDocuments(project), ...project.files }
    const { storageRef, size, digest } = clip.ref
    await writeGlx(source, key, [
      ...Object.entries(files).map(([id, value]) => ({ id, data: typeof value === 'string' ? Buffer.from(value) : value })),
      { id: storageRef, size, digest, previous: clip.previous },
    ], undefined, { revision: 0, media: { [movie]: clip.ref } })
  } finally { await clip.previous.close() }

  async function launch(name: string) {
    const fixture = { directory: info.outputDir, workspace, profile: info.outputPath(name) }
    const { app, page } = await launchM20(fixture, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
    page.setDefaultTimeout(15_000)
    try {
      await app.evaluate(({ dialog, BrowserWindow }, paths) => {
        BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false)
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.source] })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.reader })
      }, { source, reader })
      await page.getByRole('button', { name: '打开文件', exact: true }).click()
      const rail = page.locator('.glx-page-rail')
      const rows = rail.locator('.glx-rail-page')
      await expect(rows).toHaveCount(20)
      const bar = page.locator('.glx-actions')
      const current = page.locator('.glx-page-session:not([hidden]) .glx-surface-page')
      const which = (id: string) => expect(current).toHaveAttribute('data-page-id', id)
      const entry = (n: number) => rail.getByTitle(pages[n - 1].title, { exact: true })
      const action = (name: string) => bar.getByRole('button', { name, exact: true }).click()
      return { app, page, rail, rows, bar, current, which, entry, action }
    } catch (error) {
      await closeM20(app)
      throw error
    }
  }

  const { app, page, rail, rows, bar, current, which, entry, action } = await launch('author')
  try {
    await test.step('核对开场图层和第十二幕真实科考视频', async () => {
      await which('opening')
      const cover = current.frameLocator('iframe').locator('main img')
      await expect(cover).toHaveCount(2)
      await expect.poll(() => cover.evaluateAll((items: HTMLImageElement[]) => items.map(item => item.naturalWidth)))
        .toEqual([1672, 1600])
      await entry(12).click()
      await action('试运行')
      await which('crossota')
      await checkMovie(current)
      await action('返回编辑')
      await entry(1).click()
    })
    await test.step('新建、复制水压实验页，再分别删除', async () => {
      const command = (name: string) => rail.getByRole('button', { name, exact: true }).click()
      await command('添加空白页')
      await expect(rows).toHaveCount(21)
      const blank = await rail.locator('[aria-current="page"]').getAttribute('title')
      await entry(8).click()
      await which('pressure')
      await command('复制页面')
      await expect(rows).toHaveCount(22)
      await expect(current.locator('[data-block-id]')).toHaveCount(1)
      await expect(rail.locator('[aria-current="page"]')).toHaveAttribute('title', /副本/)
      await command('删除页面')
      await expect(rows).toHaveCount(21)
      await rail.getByTitle(blank!, { exact: true }).click()
      await command('删除页面')
      await expect(rows).toHaveCount(20)
    })
    await test.step('第八幕拖至第五幕，双击实验和第十八幕标题直接编辑', async () => {
      // The narrow strip can scroll the start card away while finding the end.
      const overview = rail.getByRole('button', { name: '页面总览', exact: true })
      await entry(8).click()
      await overview.click()
      await entry(8).scrollIntoViewIfNeeded()
      await entry(5).scrollIntoViewIfNeeded()
      await entry(8).dragTo(entry(5), { targetPosition: { x: 15, y: 15 }, timeout: 25_000 })
      await expect(rows.nth(4)).toHaveAttribute('title', pages[7].title)
      await overview.click()
      await which('pressure')
      await editText(page, lab, '环境总压 · 近似', pressureTitle)
      await entry(18).click()
      await which('evidence')
      await editText(page, evidence, '镜头拍到了什么？', quizTitle)
    })
    await test.step('新增聚焦镜头和两种命名状态', async () => {
      await entry(8).click()
      const inspector = page.getByLabel('画布检查器')
      const use = (name: string) => inspector.getByRole('button', { name, exact: true }).click()
      const labBlock = current.locator('[data-block-id="lab"]')
      const world = page.locator('.glx-page-session:not([hidden]) .glx-surface-world')
      const overview = await world.getAttribute('style')
      await use('新增镜头')
      await inspector.getByLabel('镜头名称').fill('压力仪表')
      await inspector.getByLabel('镜头目标').selectOption('lab')
      await use('保存镜头')
      await expect(inspector.getByTitle('压力仪表', { exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(world).not.toHaveAttribute('style', overview!)
      await use('全景')
      await expect(world).toHaveAttribute('style', overview!)
      await use('新增状态')
      await inspector.getByLabel('状态名称').fill('实验')
      await inspector.getByLabel('设为初始状态').check()
      await use('保存状态')
      await expect(inspector.getByTitle('实验', { exact: true })).toHaveAttribute('aria-pressed', 'true')
      await use('新增状态')
      await inspector.getByLabel('状态名称').fill('先预测')
      await inspector.locator('[name="visible"]').uncheck()
      await use('保存状态')
      await expect(labBlock).toBeHidden()
      await inspector.getByTitle('实验', { exact: true }).click()
      await expect(labBlock).toBeVisible()
    })
    await test.step('从开场试运行固定与相对跳转及两处原稿交互', async () => {
      await entry(1).click()
      await action('从本页试运行')
      await which('opening')
      await action('固定跳转')
      await which('pressure')
      await action('上一页')
      await which('twilight')
      await action('下一页')
      await which('pressure')
      await pressure(current.locator('[data-block-id="lab"] iframe'), page)
      await action('固定跳转')
      await which('evidence')
      await answers(current.locator('iframe'), page)
      await action('返回编辑')
      await action('保存')
      await expect(bar.getByRole('button', { name: '已保存', exact: true })).toBeVisible()
    })
  } finally { await closeM20(app) }

  await test.step('换空白配置冷开刚保存的 GLX，经交付中心导出安全档网页', async () => {
    const cold = await launch('reopen')
    try {
      await expect(cold.rows.nth(4)).toHaveAttribute('title', pages[7].title)
      await cold.entry(8).click()
      await cold.which('pressure')
      await expect(cold.page.getByTitle('压力仪表', { exact: true })).toBeVisible()
      await expect(cold.page.getByTitle('先预测', { exact: true })).toBeVisible()
      await expect(cold.current.frameLocator('[data-block-id="lab"] iframe').locator('.small')).toHaveText(pressureTitle)
      await cold.entry(18).click()
      await expect(cold.current.frameLocator('iframe').getByText(quizTitle, { exact: true })).toBeVisible()
      await cold.action('交付')
      const dialog = cold.page.getByRole('dialog', { name: '交付中心' })
      await expect(dialog.getByRole('radio', { name: '安全档' })).toBeChecked()
      await dialog.getByRole('button', { name: '导出网页' }).click()
      await expect(dialog.getByRole('status')).toContainText(reader, { timeout: 20_000 })
      await dialog.getByRole('button', { name: '完成' }).click()
    } finally { await closeM20(cold.app) }
  })

  await test.step('独立浏览器断网冷开成品，按目录、相对顺序和固定目标游览', async () => {
    const browser = await launchTestChromium({ h264: true })
    try {
      const web = await browser.newPage({ offline: true, viewport: canvas })
      const errors: string[] = []
      web.on('pageerror', error => errors.push(error.message))
      web.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
      await web.goto(pathToFileURL(reader).href)
      const active = web.locator('section[data-page]:not([hidden])')
      const view = (id: string) => expect(active).toHaveAttribute('data-page', id)
      const choose = async (menu: string, name: string) => {
        await web.locator(menu + ' summary').click()
        await web.locator(menu).getByRole('button', { name, exact: true }).click()
      }
      await view('opening')
      expect(await web.locator('#toc [data-jump]').evaluateAll(items => items.map(item => item.getAttribute('data-jump')))).toEqual(byOrder)
      await web.locator('#jump').click()
      await view('pressure')
      const overview = await active.getAttribute('style')
      await choose('#cameras', '压力仪表')
      await expect(active).not.toHaveAttribute('style', overview!)
      const block = active.locator('[data-block="lab"]')
      await choose('#states', '先预测')
      await expect(block).toBeHidden()
      await choose('#states', '实验')
      await expect(block).toBeVisible()
      await pressure(block.locator('iframe'))
      await web.locator('#next').click()
      await view('colour')
      await web.locator('#back').click()
      await view('pressure')
      await web.locator('#jump').click()
      await view('evidence')
      await answers(active.locator('iframe'))
      await choose('#toc', pages[11].title)
      await view('crossota')
      await checkMovie(active)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
