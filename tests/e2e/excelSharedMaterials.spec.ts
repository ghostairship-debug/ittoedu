import { expect, test, type Page } from '@playwright/test'
import { Workbook } from 'exceljs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBlankGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { block, insert, save } from './helpers/glxOfficeDesktop'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { m23Editor, openM23Html } from './helpers/g20M23Harness'

test('HTML refreshes its original Excel range and GLX reopens an independent, editable copy after restart', async ({}, info) => {
  test.setTimeout(220_000)
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  const book = '报名.xlsx', html = '简报.html', glx = '讲演.glx'
  const workbook = new Workbook()
  const sheet = '周一报名明细', label = book + ' · ' + sheet + '!A1:B3'
  workbook.addWorksheet(sheet).addRows([['班级', '人数'], ['甲班', 35], ['乙班', 42]])
  await workbook.xlsx.writeFile(join(workspace, book))
  writeFileSync(join(workspace, html), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:30px;font:20px sans-serif"><h1>报名简报</h1></body></html>')
  writeFileSync(join(workspace, glx), await createBlankGlxBytes('讲演'))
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
    const tab = (name: string) => page.locator('.workspace-document-tabs').getByRole('tab').filter({ hasText: name })
    const slide = block(page, book)
    const checkSlide = async (first: string, second: string) => {
      await expect(slide).toBeInViewport()
      const grid = slide.contentFrame()
      for (const [ref, text] of [['A1', '班级'], ['B1', '人数'], ['A2', '甲班'], ['B2', first], ['A3', '乙班'], ['B3', second]])
        await expect(grid.locator('[data-cell="' + ref + '"]')).toHaveText(text)
    }
    const editSlide = async (ref: string, before: string, after: string) => {
      const target = slide.contentFrame().locator('[data-cell="' + ref + '"]')
      await expect(target).toBeVisible()
      const position = await target.evaluate(cell => {
        const box = cell.getBoundingClientRect()
        return { x: (box.x + box.width / 2) / innerWidth, y: (box.y + box.height / 2) / innerHeight }
      })
      const bounds = (await slide.boundingBox())!
      await page.mouse.dblclick(bounds.x + position.x * bounds.width, bounds.y + position.y * bounds.height)
      const original = page.getByRole('region', { name: '原件编辑' })
      const input = original.getByLabel('单元格内容或公式')
      await expect(input).toHaveValue(before)
      await input.fill(after)
      await original.getByRole('button', { name: '完成', exact: true }).click()
      await expect(original).toHaveCount(0)
    }
    return { grid, cell, range, editor, preview, chart, dialog, checkHtml, checkSlide, editSlide, tab }
  }
  const fixture = { directory: info.outputDir, workspace, profile: info.outputPath('profile') }
  const author = await launchM20(fixture, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const authorProcess = author.app.process()
  try {
    const { app, page } = author
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    const { cell, range, editor, preview, chart, dialog, checkHtml, checkSlide, editSlide, tab } = views(page)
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

    await m20Row(page, glx).dblclick()
    await insert(page, app, join(workspace, book))
    await checkSlide('35', '42')
    await editSlide('B2', '35', '37')
    await checkSlide('37', '42')
    await save(page)
    await tab(html).click()
    await checkHtml('36', '42')
    for (const name of [html, glx, book]) {
      await page.getByRole('button', { name: '关闭 ' + name, exact: true }).click()
      await expect(tab(name)).toHaveCount(0)
    }
  } finally { await closeM20(author.app) }
  await expect.poll(() => authorProcess.exitCode).not.toBeNull()

  const htmlText = readFileSync(join(workspace, html), 'utf8')
  expect(htmlText).toContain('乙班')
  for (const source of [book, sheet, encodeURIComponent(book), encodeURIComponent(sheet), workspace, workspace.replaceAll('\\', '/')])
    expect(htmlText).not.toContain(source)
  const embedded = async () => {
    const glxModel = await readGlxModel(join(workspace, glx))
    expect(glxModel.source).not.toContain(workspace)
    const copy = new Workbook()
    await copy.xlsx.load(Uint8Array.from(glxModel.resources.assets['files/' + book]).buffer)
    const cells = copy.getWorksheet(sheet)!
    return [cells.getCell('B2').value, cells.getCell('B3').value]
  }
  expect(await embedded()).toEqual([37, 42])
  const cold = await launchM20(fixture, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  try {
    const { app, page } = cold
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    expect(app.process().pid).not.toBe(authorProcess.pid)
    const { grid, cell, range, editor, chart, dialog, checkHtml, checkSlide, editSlide } = views(page)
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
    await chart.click()
    await expect(dialog).toContainText(label)
    await dialog.getByRole('button', { name: '从原选区刷新', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText('第 2 行第 2 列')
    await dialog.getByRole('button', { name: '关闭作图' }).click()
    await checkHtml('36', '48')
    await editor.screenshot({ path: info.outputPath('cold-refreshed-html.png') })

    await chart.click()
    await dialog.getByRole('button', { name: '取消本机关联' }).click()
    await expect(dialog.getByRole('button', { name: '从原选区刷新' })).toHaveCount(0)
    await dialog.getByRole('button', { name: '关闭作图' }).click()
    await checkHtml('36', '48')

    await m20Row(page, glx).dblclick()
    await checkSlide('37', '42')
    await editSlide('B3', '42', '47')
    await checkSlide('37', '47')
    await save(page)
    expect(await embedded()).toEqual([37, 47])
    const original = new Workbook()
    await original.xlsx.readFile(join(workspace, book))
    expect(original.getWorksheet(sheet)!.getCell('B2').value).toBe(35)
    expect(original.getWorksheet(sheet)!.getCell('B3').value).toBe(42)
  } finally { await closeM20(cold.app) }
})
