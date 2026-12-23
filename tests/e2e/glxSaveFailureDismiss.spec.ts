import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { action, active, filesFixture, openFile, projectFile, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

test('另存工程失败后可关闭提示，保留当前稿，重试另存不会覆盖原文件', async ({}, info) => {
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '原稿.glx'), copy = join(fixture.workspace, '另存稿.glx')
  await projectFile(original, '观察笔记')
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, original)
    const title = active(page).getByTitle('修改工程显示标题')
    await title.click()
    const rename = page.getByRole('dialog', { name: '修改工程显示标题' })
    await rename.getByLabel('工程显示标题').fill('手动修改后的观察笔记')
    await rename.getByRole('button', { name: '确定' }).click()
    await expect(title).toHaveText('手动修改后的观察笔记')
    // Only the native picker is substituted. The first parent is a regular file,
    // so the production save encounters a real filesystem error.
    const invalid = join(original, '无法写入.glx')
    await app.evaluate(({ dialog }, paths) => {
      dialog.showSaveDialog = async () => {
        const filePath = paths.shift() ?? ''
        return { canceled: !filePath, filePath }
      }
    }, [invalid, '', invalid, copy])
    await tab(page, original).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '另存为…', exact: true }).click()
    const alert = active(page).locator('.glx-banner')
    await expect(alert).toContainText('当前稿仍保留')
    await expect(alert.getByRole('button', { name: '重试另存' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('failed.png'), scale: 'css' })
    await alert.getByRole('button', { name: '关闭保存提示' }).click()
    await expect(alert).toHaveCount(0)
    await expect(title).toHaveText('手动修改后的观察笔记')
    expect((await snapshot(page, original)).dirty).toBe(true)
    await expect(action(page, '重试另存')).toBeVisible()
    await page.screenshot({ path: info.outputPath('dismissed.png'), scale: 'css' })
    // Cancel the picker, then intentionally try the same invalid path again.
    // A new failed action must be visible even after closing an identical alert.
    await action(page, '重试另存').click()
    await expect(alert).toHaveCount(0)
    expect((await snapshot(page, original)).dirty).toBe(true)
    await action(page, '重试另存').click()
    await expect(alert).toContainText('当前稿仍保留')
    await alert.getByRole('button', { name: '关闭保存提示' }).click()
    await action(page, '重试另存').click()
    await expect(tab(page, copy)).toHaveAttribute('aria-selected', 'true')
    await expect(action(page, '已保存')).toBeVisible()
    expect((await snapshot(page, copy)).dirty).toBe(false)
    await page.screenshot({ path: info.outputPath('saved.png'), scale: 'css' })
  })
  await withFiles(fixture, async desktop => {
    await openFile(desktop, copy)
    await expect(active(desktop.page).getByTitle('修改工程显示标题')).toHaveText('手动修改后的观察笔记')
    await openFile(desktop, original)
    await expect(active(desktop.page).getByTitle('修改工程显示标题')).toHaveText('观察笔记')
    await desktop.page.screenshot({ path: info.outputPath('reopened.png'), scale: 'css' })
  })
})
