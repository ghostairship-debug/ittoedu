import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { active, bar, filesFixture, heading, html, openFile, projectFile, save, saved, snapshot, tab, withFiles } from './helpers/glxDesktopFiles'

test('GLX 默认聚焦首页，后台改第三页后可撤销、重做、切换、保存和冷开', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, '目录.glx'), other = join(fixture.workspace, '另一稿.glx')
  await projectFile(file, '目录', ['首页', '第二页', '第三页'])
  await projectFile(other, '另一稿')
  await withFiles(fixture, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    const rail = active(page).locator('.glx-rail-page')
    await expect(rail.first()).toHaveAttribute('aria-current', 'page')
    await expect(heading(page)).toHaveText('首页')
    const viewport = active(page).locator('.glx-surface-page')
    const geometry = await viewport.boundingBox()
    const { documentId, epoch, revision } = await snapshot(page, file)
    const changed = await page.evaluate(input => window.desktopAPI.glx!({ type: 'source', ...input }),
      { documentId, epoch, baseRevision: revision, path: 'p2.html', source: html('修改后的第三页') })
    expect(changed.revision).toBeGreaterThan(revision)
    await expect(bar(page).getByTitle('撤销')).toBeEnabled()
    await expect(rail.first()).toHaveAttribute('aria-current', 'page')
    await expect(heading(page)).toHaveText('首页')
    expect(await viewport.boundingBox()).toEqual(geometry)
    await rail.nth(2).click()
    await expect(heading(page)).toHaveText('修改后的第三页')
    await bar(page).getByTitle('撤销').click()
    await expect(heading(page)).toHaveText('第三页')
    await bar(page).getByTitle('重做').click()
    await expect(heading(page)).toHaveText('修改后的第三页')
    await openFile(desktop, other)
    await expect(heading(page)).toHaveText('另一稿')
    await tab(page, file).click()
    await expect(rail.nth(2)).toHaveAttribute('aria-current', 'page')
    await save(page)
    expect((await saved(file, 2)).source).toBe(html('修改后的第三页'))
  })
  await withFiles(fixture, async desktop => {
    await openFile(desktop, file)
    await expect(heading(desktop.page)).toHaveText('首页')
    await active(desktop.page).locator('.glx-rail-page').nth(2).click()
    await expect(heading(desktop.page)).toHaveText('修改后的第三页')
  })
})
