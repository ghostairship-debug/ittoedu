import { expect, test } from '@playwright/test'
import { Workbook } from 'exceljs'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace, m20Row } from './helpers/g20M20Harness'
import { filesFixture, openFile, tab, withFiles } from './helpers/glxDesktopFiles'

type SaveDialogs = typeof globalThis & { workbookChoices?: number }

async function inspect(file: string) {
  const book = new Workbook()
  await book.xlsx.readFile(file)
  const sheet = book.getWorksheet('采样')!
  return { count: sheet.getCell('B2').value, formula: sheet.getCell('C2').formula, cached: sheet.getCell('C2').result,
    note: book.getWorksheet('备注')!.getCell('A1').value }
}

test('外来工作簿手改后另存误选原件，取消重试不覆盖原件，副本重开保留公式', async ({}, info) => {
  test.setTimeout(150_000)
  const fixture = filesFixture(info)
  const original = join(fixture.workspace, '湖岸采样.xlsx'), copy = join(fixture.workspace, '复核采样.xlsx')
  const book = new Workbook()
  book.addWorksheet('采样').addRows([['地点', '每次样本', '三次总数'], ['北岸', 12, { formula: 'B2*3', result: 36 }]])
  book.addWorksheet('备注').getCell('A1').value = '保留原始表'
  await book.xlsx.writeFile(original)
  await withFiles(fixture, async desktop => {
    const { app, page } = desktop
    const grid = page.locator('.office-sheet-editor:visible')
    const count = grid.getByRole('textbox', { name: '采样!B2', exact: true })
    const total = grid.getByRole('textbox', { name: '采样!C2', exact: true })
    const status = grid.locator('.office-leaf-status')
    const choices = () => app.evaluate(() => (globalThis as SaveDialogs).workbookChoices ?? 0)
    const facts: Record<string, unknown> = {}
    async function observe(stage: string) {
      facts[stage] = { choices: await choices(), original: await inspect(original), copy: existsSync(copy) ? await inspect(copy) : null,
        name: await status.getAttribute('title'), status: await status.innerText(), count: await count.inputValue(), total: await total.inputValue() }
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(facts, null, 2))
      await page.screenshot({ path: info.outputPath(stage + '.png'), scale: 'css' })
    }
    await chooseM20Workspace(app, page, fixture.workspace)
    await m20Row(page, '湖岸采样.xlsx').dblclick()
    await expect(count).toHaveValue('12', { timeout: 45_000 })
    await expect(total).toHaveValue('36')
    await expect(grid.getByRole('switch', { name: '自动保存' })).not.toBeChecked()
    await app.evaluate(({ dialog }, paths) => {
      const probe = globalThis as SaveDialogs
      probe.workbookChoices = 0
      dialog.showSaveDialog = async () => {
        const index = probe.workbookChoices ?? 0
        probe.workbookChoices = index + 1
        const filePath = paths[index] ?? ''
        return { canceled: !filePath, filePath }
      }
    }, [original, '', copy])
    await count.fill('16')
    await expect(status).toHaveText('有未保存修改')
    await page.keyboard.press('Control+Shift+s')
    const alert = page.getByRole('alert').filter({ hasText: '所选文件就是原件' })
    await expect(alert).toBeVisible({ timeout: 45_000 })
    await expect(alert).toContainText('请换一个文件名或位置')
    await expect(alert.getByRole('button', { name: '重试另存' })).toBeVisible()
    await expect(total).toHaveValue('48')
    await expect(grid.getByRole('button', { name: '保存原件' })).toBeEnabled()
    await grid.getByRole('switch', { name: '自动保存' }).check()
    await expect(grid.getByRole('switch', { name: '自动保存已暂停' })).toBeChecked()
    // Cross the 800 ms Office autosave delay while retry is pending.
    await page.waitForTimeout(1000)
    await observe('rejected')
    expect((await inspect(original)).count).toBe(12)
    await page.keyboard.press('Control+s')
    await expect.poll(choices).toBe(2)
    await expect(page.locator('.office-file-view[inert]')).toHaveCount(0)
    await expect(grid.getByRole('button', { name: '重试另存' })).toBeEnabled()
    await observe('cancelled')
    expect((await inspect(original)).count).toBe(12)
    await expect(status).toHaveText('有未保存修改')
    await page.keyboard.press('Control+s')
    await expect(tab(page, copy)).toHaveAttribute('aria-selected', 'true')
    await expect(status).toHaveText('已保存')
    await expect(alert).toHaveCount(0)
    await expect(grid.getByRole('button', { name: '保存', exact: true })).toBeVisible()
    await observe('saved')
    expect(await inspect(original)).toMatchObject({ count: 12, formula: 'B2*3', cached: 36 })
    expect(await inspect(copy)).toMatchObject({ count: 16, formula: 'B2*3', cached: 48, note: '保留原始表' })
    await page.getByRole('button', { name: '关闭 复核采样.xlsx', exact: true }).click()
    await expect(tab(page, copy)).toHaveCount(0)
    await openFile(desktop, copy)
    await expect(count).toHaveValue('16')
    await expect(total).toHaveValue('48')
    await expect(status).toHaveText('已保存')
    await observe('reopened')
  })
})
