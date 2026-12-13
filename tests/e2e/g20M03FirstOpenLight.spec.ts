import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { addSlideText, editSlideText, launchGlx, readGlx, slideText } from './helpers/g20M03Glx'
import { closeM20 } from './helpers/g20M20Harness'

test('M03-T01 GLX opens directly in the workbench for ordinary edits and saving', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'The first-open review uses Windows Electron.')
  test.setTimeout(90_000)
  const project = createBlankCourseProjectV10('首次打开')
  const item = 'first-open-text'
  addSlideText(project, item, '点击后修改这段文字')
  const { app, page, frame, tools, directory, filename, pageErrors, open } = await launchGlx(project, 'm03/first-open')
  try {
    const documentId = await open()
    await expect(frame.getByTestId('canvas-stage')).toBeVisible()
    await expect(frame.locator('.canvas-viewport')).toHaveAttribute('data-observation-ready', 'true')
    await expect(page.locator('.lesson-workspace-toolbar')).toBeVisible()
    await expect(page.locator('.workspace-document-tabs')).toBeVisible()
    await expect(frame.getByTestId('top-toolbar')).toHaveCount(1)
    await expect(tools.getByRole('button', { name: '插入', exact: true })).toBeVisible()
    await expect(tools.getByRole('button', { name: '页面', exact: true })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('button', { name: /^(在编辑器中打开|深度编辑|返回工作台)$/ })).toHaveCount(0)
    await expect(frame.getByRole('tablist', { name: '编辑工具' })).toBeVisible()
    await expect(frame.getByRole('navigation', { name: '场景与页面导航' })).toBeVisible()
    await expect(page.getByRole('region', { name: '资源管理器' })).toBeVisible()
    await expect(page.getByRole('region', { name: '会话管理区' })).toBeVisible()
    await expect(page.locator('.workspace-region--assistant[data-dock=bottom]').getByLabel('给果铃AI发消息')).toBeVisible()
    const initialScreenshot = join(directory, 'first-open.png')
    await page.screenshot({ path: initialScreenshot })
    await info.attach('M03 first open', { path: initialScreenshot, contentType: 'image/png' })

    await editSlideText(page, item, '普通手改已完成')
    await expect.poll(async () => slideText((await readGlx(page, documentId)).project, item)).toBe('普通手改已完成')
    await tools.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await readGlx(page, documentId)).dirty).toBe(false)
    const saved = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(slideText(saved.project, item)).toBe('普通手改已完成')
    expect(pageErrors).toEqual([])
  } catch (error) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    throw error
  } finally { await closeM20(app) }
})
