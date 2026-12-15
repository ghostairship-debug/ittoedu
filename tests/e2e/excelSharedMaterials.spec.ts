import { expect, test, type Page } from '@playwright/test'
import { Workbook } from 'exceljs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chooseM20Workspace, closeM20, launchM20, m20OpenFile, m20Row } from './helpers/g20M20Harness'
import { m23Editor, openM23Html } from './helpers/g20M23Harness'

test('HTML and GLX refresh their original Excel range after an Electron restart without publishing source names', async ({}, info) => {
  test.setTimeout(150_000)
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  const book = '报名.xlsx', html = '简报.html', glx = '讲演.glx'
  const workbook = new Workbook()
  const sheet = '周一报名明细', label = book + ' · ' + sheet + '!A1:B3'
  workbook.addWorksheet(sheet).addRows([['班级', '人数'], ['甲班', 35], ['乙班', 42]])
  await workbook.xlsx.writeFile(join(workspace, book))
  writeFileSync(join(workspace, html), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:30px;font:20px sans-serif"><h1>报名简报</h1></body></html>')
  writeFileSync(join(workspace, glx), createCourseProjectV10Archive({
    project: createBlankCourseProjectV10('讲演'), resources: { assets: {}, components: {} },
  }))
  function views(page: Page) {
    const grid = page.locator('.office-sheet-editor')
    const cell = (ref: string) => grid.getByRole('textbox', { name: sheet + '!' + ref, exact: true })
    const range = grid.locator('.office-xlsx-selection-status')
    const editor = m23Editor(page, html)
    const preview = editor.frameLocator('iframe[title="HTML 预览"]')
    const chart = editor.getByRole('button', { name: '表格作图', exact: true })
    const dialog = editor.getByRole('dialog', { name: '表格作图' })
    const checkHtml = async (first: string, second: string) => {
      await expect(preview.locator('table tbody td')).toHaveText(['甲班', first, '乙班', second])
      await expect(preview.getByRole('meter', { name: '甲班' })).toHaveAttribute('aria-valuenow', first)
      await expect(preview.getByRole('meter', { name: '乙班' })).toHaveAttribute('aria-valuenow', second)
      await expect(preview.locator('figure output')).toHaveText('乙班 ' + second)
    }
    const slide = page.locator('.course-editor-frame:visible')
    const rail = slide.getByRole('complementary', { name: '编辑面板' })
    const painted = slide.getByTestId('canvas-stage').locator('[data-table-cell-id]')
    const checkSlide = (first: string, second: string) =>
      expect(painted).toHaveText(['班级', '人数', '甲班', first, '乙班', second])
    const table = rail.getByTestId('table-properties')
    const count = (row: number) => table.getByLabel('单元格 第 ' + row + ' 行，第 2 列', { exact: true })
    const properties = rail.getByRole('tab', { name: '属性', exact: true })
    // This toolbar is mounted on document.body, outside the hidden slide editor.
    const slideToolbar = page.getByRole('toolbar', { name: '选中对象快捷工具', exact: true })
    const tab = (name: string) => page.locator('.workspace-document-tabs').getByRole('tab').filter({ hasText: name })
    return { grid, cell, range, editor, preview, chart, dialog, checkHtml, slide, rail, painted, checkSlide,
      properties, table, count, slideToolbar, tab }
  }
  const fixture = { directory: info.outputDir, workspace, profile: info.outputPath('profile') }
  const author = await launchM20(fixture)
  const authorProcess = author.app.process()
  try {
    const { app, page } = author
    const { cell, range, editor, preview, chart, dialog, checkHtml, slide, rail, checkSlide,
      properties, table, count, slideToolbar, tab } = views(page)
    await chooseM20Workspace(app, page, workspace)
    await m20Row(page, book).dblclick()
    await cell('A1').click()
    await cell('B3').click({ modifiers: ['Shift'] })
    await expect(range).toHaveAttribute('title', 'A1:B3')

    await openM23Html(page, html)
    await chart.click()
    await dialog.getByLabel('数据来源').selectOption({ label })
    await dialog.getByRole('button', { name: '插入图表和读数' }).click()
    await checkHtml('35', '42')
    await editor.getByRole('button', { name: '编辑', exact: true }).click()
    // Submit the iframe's hit-test surface in the background Electron window.
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    await preview.getByRole('cell', { name: '35', exact: true }).dblclick()
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill('36')
    await input.press('Escape')
    await checkHtml('36', '42')
    await editor.getByRole('button', { name: '完成编辑', exact: true }).click()
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator('.lesson-document-status:visible')).toHaveText('已保存')

    await m20OpenFile(page, glx, 'course')
    await rail.getByRole('tab', { name: '元素', exact: true }).click()
    await rail.getByRole('tab', { name: '常用', exact: true }).click()
    await rail.getByLabel('Excel 选区', { exact: true }).selectOption({ label })
    await expect(rail.getByRole('checkbox', { name: '首行是表头' })).toBeChecked()
    await rail.getByRole('button', { name: '从 Excel 选区插入表格' }).click()
    await checkSlide('35', '42')
    if (await properties.getAttribute('aria-expanded') !== 'true') await properties.click()
    await expect(table).toContainText(label)
    await count(2).fill('37')
    await count(2).blur()
    await checkSlide('37', '42')
    await expect(slideToolbar).toBeVisible()
    await slide.getByRole('button', { name: '保存', exact: true }).click()
    await expect(slide.locator('.workspace-document-status')).toHaveAttribute('data-save-state', 'saved')

    await tab(html).click()
    await expect(slideToolbar).toBeHidden()
    for (const name of [html, glx, book]) {
      await page.getByRole('button', { name: '关闭 ' + name, exact: true }).click()
      await expect(tab(name)).toHaveCount(0)
    }
  } finally { await closeM20(author.app) }
  await expect.poll(() => authorProcess.exitCode).not.toBeNull()

  // Check the saved webpage and the contents of the actual GLX archive, including any metadata.
  const archived = unzipSync(readFileSync(join(workspace, glx)))
  const htmlText = readFileSync(join(workspace, html), 'utf8')
  const glxText = Object.entries(archived).map(([name, data]) => name + '\n' + strFromU8(data)).join('\n')
  for (const content of [htmlText, glxText]) {
    expect(content).toContain('乙班')
    for (const source of [book, sheet, encodeURIComponent(book), encodeURIComponent(sheet), workspace, workspace.replaceAll('\\', '/')]) {
      expect(content).not.toContain(source)
    }
  }

  const cold = await launchM20(fixture)
  try {
    const { app, page } = cold
    expect(app.process().pid).not.toBe(authorProcess.pid)
    const { grid, cell, range, editor, chart, dialog, checkHtml, slide, painted, checkSlide,
      properties, table, count, slideToolbar } = views(page)
    if (!await m20Row(page, book).isVisible()) await chooseM20Workspace(app, page, workspace)
    // Reopening the workbook must not require the user to reselect A1:B3.
    await m20Row(page, book).dblclick()
    await expect(cell('B2')).toHaveValue('35')
    await expect(cell('B3')).toHaveValue('42')
    for (const [ref, value] of [['B2', '39'], ['B3', '48']]) {
      await cell(ref).dblclick()
      await cell(ref).fill(value)
      await cell(ref).press('Enter')
      await expect(cell(ref)).toHaveValue(value)
      await expect(grid).toHaveAttribute('aria-busy', 'false')
    }
    await cell('A1').click()
    await expect(range).not.toHaveAttribute('title', 'A1:B3')

    await openM23Html(page, html)
    await checkHtml('36', '42')
    await expect(slideToolbar).toBeHidden()
    await chart.click()
    await expect(dialog).toContainText(label)
    await dialog.getByRole('button', { name: '从原选区刷新', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText('第 2 行第 2 列')
    await dialog.getByRole('button', { name: '关闭作图' }).click()
    await checkHtml('36', '48')
    await expect(slideToolbar).toBeHidden()
    await editor.screenshot({ path: info.outputPath('cold-refreshed-html.png') })

    await m20OpenFile(page, glx, 'course')
    await checkSlide('37', '42')
    // The native table's selection layer receives the click above its painted cells.
    const box = await painted.nth(2).boundingBox()
    if (!box) throw new Error('重开后讲演中的表格不可见')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(slideToolbar).toBeVisible()
    if (await properties.getAttribute('aria-expanded') !== 'true') await properties.click()
    await expect(table).toContainText(label)
    await table.getByRole('button', { name: '从原选区刷新', exact: true }).click()
    await checkSlide('37', '48')
    await expect(count(2)).toHaveValue('37')
    await expect(count(3)).toHaveValue('48')
    await expect(table.getByRole('status')).toContainText('第 2 行第 2 列')
    await slide.screenshot({ path: info.outputPath('cold-refreshed-glx.png') })
    await table.getByRole('button', { name: '取消本机关联', exact: true }).click()
    await expect(table.getByRole('button', { name: '从原选区刷新', exact: true })).toHaveCount(0)
    await checkSlide('37', '48')
    await expect(count(2)).toHaveValue('37')
    await expect(count(3)).toHaveValue('48')
  } finally { await closeM20(cold.app) }
})
