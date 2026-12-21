import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace, m20Row } from './helpers/g20M20Harness'
import { edit, filesFixture, heading, html, openProject, projectFile, save, saved, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

test('S09 重命名后从最近工作空间切换，两个目录中的同名工程仍能各自打开', async ({}, info) => {
  const fixture = filesFixture(info), first = fixture.workspace, second = join(fixture.directory, '另一工作空间')
  const oldName = join(first, '初稿.glx'), renamed = join(first, '正式稿.glx'), other = join(second, '正式稿.glx')
  const projectId = await projectFile(oldName, '第一稿')
  await projectFile(other, '第二稿')
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, first)
    await openProject(page, '初稿.glx')
    await edit(page, '第一稿修订')
    const { documentId, epoch, undoDepth } = await snapshot(page, oldName)
    const row = m20Row(page, '初稿.glx')
    await row.click()
    await row.press('F2')
    const input = page.getByLabel('文件名称', { exact: true })
    await input.fill('正式稿.glx')
    await input.press('Enter')
    await expect(tab(page, renamed)).toHaveAttribute('aria-selected', 'true')
    expect(await snapshot(page, renamed)).toMatchObject({ documentId, epoch, undoDepth, dirty: true })
    await save(page)
    expect(existsSync(oldName)).toBe(false)
    expect(await saved(renamed)).toMatchObject({ projectId, source: html('第一稿修订') })
    await chooseM20Workspace(app, page, second)
    const switcher = page.getByLabel('切换工作空间', { exact: true })
    await expect(switcher).toHaveAttribute('title', second)
    await openProject(page, '正式稿.glx')
    await expect(heading(page)).toHaveText('第二稿')
    await switcher.click()
    const recent = page.getByRole('group', { name: '最近使用的工作空间' })
    await recent.getByTitle(first, { exact: true }).click()
    await expect(switcher).toHaveAttribute('title', first)
    await openProject(page, '正式稿.glx')
    await expect(heading(page)).toHaveText('第一稿修订')
    await expect(tab(page, renamed)).toHaveAttribute('aria-selected', 'true')
    expect((await saved(other)).source).toBe(html('第二稿'))
  })
})
