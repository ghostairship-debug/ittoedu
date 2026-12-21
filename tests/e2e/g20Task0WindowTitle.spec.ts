import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { APP_NAME } from '../../src/shared/constants'
import { edit, filesFixture, heading, openFile, projectFile, save, tab, withFiles } from './helpers/glxDesktopFiles'

test('G20 window title stays fixed across dirty GLX edits and editor focus', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, 'private-title.glx')
  await projectFile(file, '不应出现在窗口标题中的内容')
  await withFiles(fixture, async desktop => {
    const { page, app } = desktop
    const check = async () => {
      await expect(page).toHaveTitle(APP_NAME)
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle())).toBe(APP_NAME)
    }
    await check()
    await openFile(desktop, file)
    await edit(page, '私人草稿')
    await expect(tab(page, file).getByLabel('未保存')).toBeVisible()
    await check()
    await heading(page).click()
    await check()
    await save(page)
    await check()
  })
})
