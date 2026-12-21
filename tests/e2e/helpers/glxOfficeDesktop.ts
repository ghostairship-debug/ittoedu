import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createBlankGlxBytes } from '../../../src/core/drivers/GlxV2Driver'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { closeM20, launchM20 } from './g20M20Harness'

export const actions = (page: Page) => page.locator('.glx-actions')
export const canvas = (page: Page) => page.locator('.glx-surface-page')
export const block = (page: Page, name: string) => canvas(page).locator('.glx-surface-block iframe[title="files/' + name + '"]')

async function pick(app: ElectronApplication, file: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, file)
}

export async function desktop(info: TestInfo, profile: 'author' | 'reopen', body: (page: Page, app: ElectronApplication) => Promise<void>) {
  const directory = info.outputPath(profile)
  const workspace = info.outputPath('workspace')
  const project = join(workspace, '原件编辑.glx')
  await mkdir(workspace, { recursive: true })
  await mkdir(directory, { recursive: true })
  if (profile === 'author') await writeFile(project, await createBlankGlxBytes('原件编辑', { width: 1280, height: 720 }))
  const { app, page } = await launchM20({ directory, workspace, profile: join(directory, 'profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    await pick(app, project)
    await page.getByRole('button', { name: '打开作品', exact: true }).click()
    await page.getByRole('button', { name: '选择本地文件', exact: true }).click()
    await expect(actions(page)).toBeVisible({ timeout: 20_000 })
    await body(page, app)
    expect(errors).toEqual([])
  } catch (error) {
    console.log(profile, await page.locator('.glx-workspace').innerText({ timeout: 1000 }).catch(() => ''), errors)
    throw error
  } finally { await closeM20(app) }
}

export async function insert(page: Page, app: ElectronApplication, file: string) {
  await pick(app, file)
  await actions(page).getByRole('button', { name: '插入原件', exact: true }).click()
}

export async function save(page: Page) {
  await actions(page).getByRole('button', { name: '保存', exact: true }).click()
  await expect(actions(page).getByRole('button', { name: '已保存', exact: true })).toBeVisible()
}

export async function deliver(page: Page, app: ElectronApplication, file: string, original?: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, file)
  await actions(page).getByRole('button', { name: '交付', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  if (original) {
    await dialog.getByLabel('单个原件').check()
    await dialog.getByLabel('选择原件').selectOption('files/' + original)
  } else await expect(dialog.getByLabel('安全档')).toBeChecked()
  await dialog.getByRole('button', { name: original ? '导出原件' : '导出网页' }).click()
  await expect(dialog.getByRole('status')).toContainText(file, { timeout: 40_000 })
  await dialog.getByRole('button', { name: '完成' }).click()
}

export async function offline(file: string, body: (page: Page) => Promise<void>) {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(10_000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(file).href)
    await body(page)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}
