import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace } from './helpers/g20M20Harness'
import { filesFixture, openFile, withFiles } from './helpers/glxDesktopFiles'
import { openNote, preset, switcher } from './r19ChatSpecSupport'

test('F08 路径 A 从工作空间编辑 Markdown，重启后保留正文、布局与会话', async ({}, info) => {
  const fixture = filesFixture(info)
  const name = '备课笔记.md', note = join(fixture.workspace, name)
  writeFileSync(note, '# 备课笔记\n\n原始一行\n')
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, fixture.workspace)
    const editor = await openNote(page, name)
    const body = editor.getByRole('textbox', { name: '正文编辑', exact: true })
    await expect(body).toContainText('原始一行')
    await body.press('Control+End')
    await body.press('Enter')
    await expect(body).toBeFocused()
    await page.keyboard.insertText('教师补充的第二行')
    await body.press('Control+s')
    await expect.poll(() => readFileSync(note, 'utf8')).toContain('教师补充的第二行')
    await preset(page, '标准工作台')
    const assistant = page.locator('.workspace-region--assistant')
    await expect(assistant).toHaveAttribute('data-dock', 'bottom')
    await expect(page.getByRole('region', { name: '会话管理区' }).locator('button[aria-current="page"]')).toBeVisible()
    await preset(page, '内容＋果铃AI')
    await expect(assistant).toHaveAttribute('data-dock', 'right')
    await expect(page.locator('.workspace-grid')).toHaveAttribute('data-nav-collapsed', 'true')
  })
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await expect(switcher(page)).toHaveAttribute('title', fixture.workspace)
    await openFile(desktop, note)
    await expect(page.locator('.workspace-region--assistant')).toHaveAttribute('data-dock', 'right')
    await expect(page.locator('.workspace-grid')).toHaveAttribute('data-nav-collapsed', 'true')
    const body = page.getByRole('textbox', { name: '正文编辑', exact: true })
    await expect(body).toContainText('原始一行')
    await expect(body).toContainText('教师补充的第二行')
    await preset(page, '标准工作台')
    await expect(page.getByRole('region', { name: '会话管理区' }).locator('button[aria-current="page"]')).toBeVisible()
  })
})
