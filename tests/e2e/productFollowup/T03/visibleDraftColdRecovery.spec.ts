import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { action, active, bar, edit, filesFixture, heading, html, openFile, projectFile, save, saved, snapshot, withFiles } from '../../helpers/glxDesktopFiles'

async function selectPage(page: Page, index: number) {
  const pages = active(page).locator('.glx-page-rail .glx-rail-page')
  if (!await pages.first().isVisible()) await bar(page).getByTitle('页面与章节').click()
  await pages.nth(index).click()
  await expect(pages.nth(index)).toHaveAttribute('aria-current', 'page')
}

test('T03 取消关闭后保留输入，冷启动恢复到原网页并接续编辑，其他已存页不受影响', async ({}, info) => {
  test.setTimeout(100_000)
  const fixture = filesFixture(info)
  const file = join(fixture.workspace, 'drafts.glx')
  const projectId = await projectFile(file, '练习', ['第一节', '第二节'])
  const pending = html('第二节草稿') + '\n<!-- 后续补充 -->'
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    await openFile(desktop, file)
    await edit(page, '第一节定稿')
    await save(page)
    await selectPage(page, 1)
    await expect(heading(page)).toHaveText('第二节')
    await action(page, '编辑本页').click()
    const editor = page.getByRole('region', { name: '原件编辑' })
    await editor.getByLabel('原件源码').fill(pending)
    await app.evaluate(({ dialog }) => {
      const state = globalThis as typeof globalThis & { cancelledClose?: boolean }
      state.cancelledClose = false
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as { buttons: string[] }
        const response = options.buttons.indexOf('取消')
        if (response < 0) throw new Error('无法取消关闭 ' + options.buttons.join(','))
        state.cancelledClose = true
        return { response, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    await expect(editor.getByRole('button', { name: '应用修改', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: /^关闭 .*drafts\.glx$/ }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { cancelledClose?: boolean }).cancelledClose)).toBe(true)
    await expect(editor.getByLabel('原件源码')).toHaveValue(pending)
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(heading(page)).toHaveText('第二节草稿')
    expect(await snapshot(page, file)).toMatchObject({ dirty: true, undoDepth: 2 })
    // The harness closes only this isolated process without another save prompt.
  })
  expect(await saved(file)).toMatchObject({ projectId, source: html('第一节定稿') })
  expect((await saved(file, 1)).source).toBe(html('第二节'))

  await withFiles(fixture, async ({ page }) => {
    await page.getByRole('button', { name: /^恢复稿（\d+）$/ }).click()
    const panel = page.getByRole('complementary', { name: '未保存文档的恢复稿' })
    await expect(panel).toContainText('drafts.glx')
    await panel.getByRole('button', { name: '恢复并打开', exact: true }).click()
    await expect(bar(page)).toBeVisible()
    await selectPage(page, 1)
    await expect(heading(page)).toHaveText('第二节草稿')
    await action(page, '编辑本页').click()
    const editor = page.getByRole('region', { name: '原件编辑' })
    await expect(editor.getByLabel('原件源码')).toHaveValue(pending)
    await editor.getByLabel('原件源码').fill(html('第二节定稿'))
    await editor.getByRole('button', { name: '返回画布' }).click()
    await expect(heading(page)).toHaveText('第二节定稿')
    await bar(page).getByTitle('撤销', { exact: true }).click()
    await expect(heading(page)).toHaveText('第二节草稿')
    await bar(page).getByTitle('重做', { exact: true }).click()
    await expect(heading(page)).toHaveText('第二节定稿')
    await save(page)
    await selectPage(page, 0)
    await expect(heading(page)).toHaveText('第一节定稿')
  })
  expect(await saved(file)).toMatchObject({ projectId, source: html('第一节定稿') })
  expect((await saved(file, 1)).source).toBe(html('第二节定稿'))
})
