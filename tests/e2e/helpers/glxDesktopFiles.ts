import { expect, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { closeM20, launchM20, m20Row, m20Snapshot } from './g20M20Harness'

export type Desktop = Awaited<ReturnType<typeof launchM20>>
export function filesFixture(info: TestInfo) {
  const directory = info.outputPath('case'), workspace = join(directory, 'workspace')
  mkdirSync(workspace, { recursive: true })
  return { directory, workspace, profile: join(directory, 'profile') }
}
export function launchFiles(fixture: ReturnType<typeof filesFixture>) {
  return launchM20(fixture, { runtimeRoot: process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT })
}
export async function withFiles(fixture: ReturnType<typeof filesFixture>, body: (desktop: Desktop) => Promise<void>) {
  const desktop = await launchFiles(fixture)
  const errors: string[] = []
  desktop.page.on('pageerror', error => errors.push(error.message))
  try {
    await body(desktop)
    expect(errors).toEqual([])
  } finally { await closeM20(desktop.app) }
}

export const html = (title: string) => '<!doctype html><meta charset="utf-8"><h1>' + title + '</h1>'
export async function projectFile(file: string, title: string, titles = [title]) {
  mkdirSync(dirname(file), { recursive: true })
  const pages = titles.map((name, index) => ({ id: 'p' + index, path: 'p' + index + '.html', title: name, width: 1280, height: 720 }))
  const model = createGlxModel({ title, entry: pages[0].path, files: {
    ...Object.fromEntries(pages.map(p => [p.path, Buffer.from(html(p.title))])),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: pages.map(p => p.id) }] })),
    '笔记.txt': Buffer.from(title),
  } })
  writeFileSync(file, await createGlxBytes(model))
  return JSON.parse(model.source).projectId as string
}
export async function saved(file: string, index = 0) {
  const model = await readGlxModel(file)
  if (model.kind !== 'text' || !model.resources.glx) throw new Error('未读取到 GLX 工程')
  const manifest = JSON.parse(model.source)
  const assets = model.resources.assets
  return { projectId: manifest.projectId as string, source: Buffer.from(assets[index ? 'p' + index + '.html' : manifest.entry]).toString(),
    notes: assets['笔记.txt'] && Buffer.from(assets['笔记.txt']).toString() }
}
export function tabs(page: Page) { return page.getByRole('tablist', { name: '打开的文件' }).getByRole('tab') }
export function tab(page: Page, file: string) { return tabs(page).and(page.getByTitle(file, { exact: true })) }
export function active(page: Page) { return page.locator('.glx-workspace[data-active="true"]') }
export function bar(page: Page) { return active(page).locator('.glx-actions') }
export function action(page: Page, name: string) { return bar(page).getByRole('button', { name, exact: true }) }
export function frame(page: Page) {
  return active(page).frameLocator('.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
}
export function heading(page: Page) { return frame(page).locator('h1') }
export async function newTab(page: Page, name: string) {
  await page.getByLabel('新建标签页', { exact: true }).click()
  const menu = page.locator('.lesson-new-tab-popover')
  if (name === '新建 MD 文档' || name === '新建 TXT 文档') await menu.getByRole('button', { name: '更多格式', exact: true }).click()
  await menu.getByRole('button', { name, exact: true }).click()
}
export async function openFile({ app, page }: Desktop, file: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, file)
  await newTab(page, '打开文件')
  await expect(tab(page, file)).toHaveAttribute('aria-selected', 'true')
}
export async function openProject(page: Page, name: string) {
  await m20Row(page, name).dblclick()
  await expect(tabs(page).and(page.locator('[aria-selected="true"]'))).toContainText(name)
  await expect(bar(page)).toBeVisible()
}
export async function edit(page: Page, title: string) {
  await action(page, '编辑本页').click()
  const editor = page.getByRole('region', { name: '原件编辑' })
  await editor.getByLabel('原件源码').fill(html(title))
  await editor.getByRole('button', { name: '返回画布' }).click()
  await expect(heading(page)).toHaveText(title)
  await expect(action(page, '保存')).toBeVisible()
}
export async function save(page: Page) {
  await action(page, '保存').click()
  await expect(action(page, '已保存')).toBeVisible()
}
export async function saveAs({ app, page }: Desktop, file: string, copy = false) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await action(page, '交付').click()
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  const types = dialog.getByRole('radiogroup', { name: '交付内容' })
  await expect(types.getByRole('radio')).toHaveCount(3)
  await types.getByRole('radio', { name: '可编辑工程', exact: true }).check()
  if (copy) await dialog.getByRole('radio', { name: '独立副本', exact: true }).check()
  await dialog.getByRole('button', { name: copy ? '另存独立副本' : '另存工程', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText(file)
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
}
export async function snapshot(page: Page, file: string) {
  const result = await m20Snapshot(page, file)
  if (!result) throw new Error('未绑定文件 ' + file)
  return result
}
export async function showAssistant(page: Page) {
  const composer = page.getByLabel('给果铃AI发消息', { exact: true })
  if (!await composer.isVisible()) {
    await page.getByLabel('布局', { exact: true }).click()
    await page.getByRole('button', { name: '标准工作台', exact: true }).click()
  }
  await expect(composer).toBeVisible()
  const expand = page.getByRole('button', { name: '展开对话', exact: true })
  if (await expand.isVisible()) await expand.click()
  const pin = page.getByRole('button', { name: '固定到右侧', exact: true })
  if (await pin.isVisible()) await pin.click()
}
