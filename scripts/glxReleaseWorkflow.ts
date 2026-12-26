import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { expect, type Browser, type ElectronApplication, type Page } from '@playwright/test'
import { readGlxModel } from '../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../src/core/v2/glxDocumentModel'
import { byOrder, canvas, lab, pages } from '../tests/fixtures/glx-v2/blueDescent'
import type { GlxOutputPaths } from './glxReleaseFixture'

type Desktop = { application: ElectronApplication; page: Page }
const workspace = (page: Page) => page.locator('.glx-workspace[data-active="true"]')
const rail = (page: Page) => workspace(page).locator('.glx-page-rail')
const rows = (page: Page) => rail(page).locator('.glx-rail-page')
const action = (page: Page, name: string) => workspace(page).locator('.glx-actions').getByRole('button', { name, exact: true })
const surface = (page: Page) => workspace(page).locator('.glx-page-session:not([hidden]) .glx-surface-page')
const which = (page: Page, id: string) => expect(surface(page))
  .toHaveAttribute('data-page-id', id, { timeout: 25_000 })

async function menu(page: Page, item: string) {
  await page.getByLabel('新建标签页', { exact: true }).click({ timeout: 30_000 })
  const popover = page.locator('.lesson-new-tab-popover')
  await popover.getByRole('button', { name: item, exact: true }).click()
}

export async function enterPackagedEditor(page: Page) {
  await menu(page, '新建 果铃工程')
  await expect(rows(page)).toHaveCount(1, { timeout: 30_000 })
  await surface(page).waitFor({ state: 'visible' })
}

async function chooseSavePath(application: ElectronApplication, filename: string) {
  await application.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, filename)
}

export async function createPackagedProject({ application, page }: Desktop, filename: string) {
  await enterPackagedEditor(page)
  await rail(page).getByRole('button', { name: '添加空白页', exact: true }).click()
  await expect(rows(page)).toHaveCount(2)
  await chooseSavePath(application, filename)
  await action(page, '保存').click()
  await action(page, '已保存').waitFor()
  const project = modelToProjectData(await readGlxModel(filename))
  assert.equal(project.deck.pages.length, 2, '新建工程未保存两页')
  assert.notEqual(project.deck.pages[0].path, project.deck.pages[1].path)
}

export async function openPackagedProject({ application, page }: Desktop, filename: string, count: number) {
  await application.evaluate(({ dialog, BrowserWindow }, source) => {
    BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
  }, filename)
  await menu(page, '打开文件')
  await expect(rows(page)).toHaveCount(count, { timeout: 30_000 })
  await surface(page).waitFor({ state: 'visible' })
}

export async function reorderAndSave(page: Page) {
  const entry = (index: number) => rail(page).getByTitle(pages[index].title, { exact: true })
  const overview = rail(page).getByRole('button', { name: '页面总览', exact: true })
  await which(page, 'opening')
  await entry(7).click()
  await which(page, 'pressure')
  await overview.click()
  await entry(7).scrollIntoViewIfNeeded()
  await entry(4).scrollIntoViewIfNeeded()
  await entry(7).dragTo(entry(4), { targetPosition: { x: 15, y: 15 }, timeout: 25_000 })
  await expect(rows(page).nth(4)).toHaveAttribute('title', pages[7].title)
  await overview.click()
  await which(page, 'pressure')
  await entry(0).click()
  await action(page, '试运行').click()
  await which(page, 'opening')
  await action(page, '固定跳转').click()
  await which(page, 'pressure')
  await action(page, '下一页').click()
  await which(page, 'colour')
  await action(page, '上一页').click()
  await which(page, 'pressure')
  await action(page, '固定跳转').click()
  await which(page, 'evidence')
  await action(page, '返回编辑').click()
  await action(page, '保存').click()
  await action(page, '已保存').waitFor({ timeout: 30_000 })
}

export async function exportPackagedProject({ application, page }: Desktop, files: GlxOutputPaths) {
  await expect(rows(page).nth(4)).toHaveAttribute('title', pages[7].title)
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  for (const destination of [files.original, files.html, files.zip]) {
    await chooseSavePath(application, destination)
    await action(page, '交付').click()
    if (destination === files.original) {
      await dialog.getByRole('radio', { name: '单个原件' }).check()
      await dialog.getByLabel('选择原件').selectOption(lab)
      await dialog.getByRole('button', { name: '导出原件' }).click()
    } else {
      await dialog.getByRole('radio', { name: /读者网页/ }).check()
      await expect(dialog.getByRole('radio', { name: '安全档' })).toBeChecked()
      await dialog.getByRole('button', { name: '导出网页' }).click()
    }
    await expect(dialog.getByRole('status')).toContainText(destination, { timeout: 45_000 })
    await dialog.getByRole('button', { name: '完成' }).click()
  }
}

export function watchPage(page: Page) {
  const errors: string[] = []
  const externalRequests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('request', request => { if (/^(?:https?|wss?):/i.test(request.url())) externalRequests.push(request.url()) })
  page.on('websocket', socket => externalRequests.push(socket.url()))
  return () => {
    assert.deepEqual(errors, [], '页面或控制台出现错误：' + errors.join('\n'))
    assert.deepEqual(externalRequests, [], '离线验证产生外部请求：' + externalRequests.join('\n'))
    return externalRequests
  }
}

export async function verifyOfflinePage(browser: Browser, filePath: string, screenshotPath: string) {
  const page = await browser.newPage({ offline: true, viewport: canvas })
  try {
    const verify = watchPage(page)
    await page.goto(pathToFileURL(filePath).href)
    const current = page.locator('section[data-page]:not([hidden])')
    const active = (id: string) => expect(current).toHaveAttribute('data-page', id)
    await active('opening')
    const order = await page.locator('#toc [data-jump]').evaluateAll(items => items.map(item => item.getAttribute('data-jump')))
    assert.deepEqual(order, byOrder, '读者网页目录未跟随编辑后的页序')
    await page.locator('#jump').click()
    await active('pressure')
    const frame = current.locator('[data-block="lab"]').frameLocator('iframe')
    await frame.locator('[data-depth="4000"]').click()
    await expect(frame.locator('#mpa')).toHaveText('40.3')
    await expect(frame.locator('#atm')).toHaveText('398')
    await page.screenshot({ path: screenshotPath, fullPage: true })
    await page.locator('#next').click()
    await active('colour')
    await page.locator('#back').click()
    await active('pressure')
    await page.locator('#jump').click()
    await active('evidence')
    const quiz = current.frameLocator('iframe')
    await quiz.locator('button[data-answer="observation"]').click()
    await expect(quiz.locator('aside p:first-child:visible')).toHaveText('这是可以记录的观察。')
    await page.locator('#toc summary').click()
    await page.locator('#toc').getByRole('button', { name: pages[11].title, exact: true }).click()
    await active('crossota')
    const video = current.frameLocator('iframe').frameLocator('main iframe').locator('video')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
      [v.videoWidth, v.videoHeight, Math.round(v.duration), v.readyState >= 2, v.error?.message ?? null]),
    { timeout: 15_000 }).toEqual([1920, 1080, 11, true, null])
    return verify()
  } finally { await page.close() }
}
