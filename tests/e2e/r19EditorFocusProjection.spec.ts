import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { filesFixture, withFiles } from './helpers/glxDesktopFiles'
import { openNote, preset } from './r19ChatSpecSupport'

test('专注内容扩大编辑区，恢复标准布局后保留同一输入区及已保存的正文', async ({}, info) => {
  const fixture = filesFixture(info)
  const name = '课堂观察.md', path = join(fixture.workspace, name)
  const current = '# 课堂观察\n\n补充一段说明。\n'
  writeFileSync(path, '# 课堂观察\n')
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, fixture.workspace)
    const editor = await openNote(page, name)
    await preset(page, '标准工作台')
    const grid = page.locator('.workspace-grid')
    const width = () => page.locator('.workspace-region--content').evaluate(el => el.getBoundingClientRect().width)
    await expect(grid).toHaveAttribute('data-nav-collapsed', 'false')
    const before = await width()
    const input = page.getByLabel('给果铃AI发消息', { exact: true })
    await expect(input).toBeVisible()
    const instance = await input.elementHandle()
    await preset(page, '专注内容')
    await expect(grid).toHaveAttribute('data-chat-closed', 'true')
    await expect(grid).toHaveAttribute('data-nav-collapsed', 'true')
    await expect.poll(width).toBeGreaterThan(before + 100)
    await expect(input).toBeHidden()
    await editor.getByRole('button', { name: '源码', exact: true }).click()
    const source = editor.getByRole('textbox', { name: '正文源文编辑' })
    await source.press('Control+a')
    await page.keyboard.insertText(current)
    await source.press('Control+s')
    await expect.poll(() => readFileSync(path, 'utf8')).toBe(current)
    await preset(page, '标准工作台')
    await expect(grid).toHaveAttribute('data-nav-collapsed', 'false')
    await expect.poll(async () => Math.abs(await width() - before)).toBeLessThanOrEqual(2)
    await expect(input).toBeVisible()
    expect(await input.evaluate((el, original) => el === original, instance)).toBe(true)
    await expect(source).toContainText('补充一段说明。')
  })
})
