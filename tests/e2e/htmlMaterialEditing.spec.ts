import { chromium, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { Workbook } from 'exceljs'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { chooseM20Workspace, launchM20, m20Row } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

const name = '班级报名.html'
const source = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>班级报名</title>
<style>body{margin:32px;font:20px sans-serif}img{display:block;margin:12px 0}td,th{padding:6px 14px;border:1px solid #909cab}table{border-collapse:collapse}</style>
</head><body><h1>班级报名</h1>
<img alt="活动标记" width="76" height="76" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Ccircle cx='12' cy='12' r='11' fill='%23476ba6'/%3E%3C/svg%3E">
<table id="rates"><thead><tr><th>班级</th><th>报名率</th></tr></thead>
<tbody><tr><td>甲班</td><td>60.0%</td></tr><tr><td>乙班</td><td>68.3%</td></tr></tbody></table>
</body></html>`

// Seed a previously fetched image in the actual workspace store. No search or model request.
async function seedImage(app: ElectronApplication, page: Page, workspace: string) {
  const root = await page.evaluate(async path => (await window.desktopAPI.execution!.workspace(path)).workspace.rootPath, workspace)
  const png = readFileSync(resolve(__dirname, '../fixtures/backgroundComplexPaint20261017/left.png'))
  await app.evaluate(async ({ app }, { scope, pixels }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const { workbenchImageService } = load('./dist-electron/main/workbench/workbenchToolServices.js')
    await workbenchImageService().registerWorkspaceResource(scope,
      { bytes: Uint8Array.from(pixels), mimeType: 'image/png', filename: 'red.png' },
      { kind: 'open-library', title: '红色标记' })
  }, { scope: `workspace:${documentDigest({ root })}`, pixels: Array.from(png) })
}

async function expectImage(view: FrameLocator | Page, width: number) {
  const image = view.getByRole('img', { name: '活动标记', exact: true })
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(width)
}

async function expectRates(view: FrameLocator | Page, second: string, table = '#rates') {
  await expect(view.locator(table + ' tbody tr td:last-child')).toHaveText(['60.0%', second])
  const figure = view.locator(table + ' + figure'), meters = figure.getByRole('meter')
  await expect(figure.locator('output')).toContainText(second)
  const value = parseFloat(second)
  await expect(meters.nth(1)).toHaveAttribute('aria-valuenow', String(value))
  // Compare painted widths, not just the chart's labels. The offline browser may use a different viewport.
  const widths = await meters.locator('span').evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().width))
  expect(widths).toHaveLength(2)
  expect(widths[1] / widths[0]).toBeCloseTo(value / 60, 2)
}

test('HTML reuses a workspace image and keeps its table and chart together after save, cold open and offline export', async ({}, info) => {
  test.setTimeout(120_000)
  const directory = info.outputDir, workspace = info.outputPath('workspace'), delivery = info.outputPath('delivery')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(delivery)
  writeFileSync(join(workspace, name), source)
  const author = await launchM20({ directory, workspace, profile: info.outputPath('author') })
  try {
    const { app, page } = author
    await chooseM20Workspace(app, page, workspace)
    await seedImage(app, page, workspace)
    const editor = await openM23Html(page, name), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await expectImage(preview, 24)
    const button = (label: string) => editor.getByRole('button', { name: label, exact: true })
    const edit = async () => {
      await button('编辑').click()
      // Submit the hidden Electron iframe's hit-test surface before using the real mouse.
      await app.evaluate(async ({ BrowserWindow }) => {
        await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
      })
    }
    await edit()
    await preview.getByRole('img', { name: '活动标记' }).dblclick()
    const dialog = page.getByRole('dialog', { name: '图片编辑', exact: true })
    await dialog.getByRole('button', { name: '从图片成果选择' }).click()
    const library = dialog.getByRole('group', { name: '工作空间图片成果' })
    const choice = library.getByRole('button', { name: /^使用检索图 .*红色标记$/ })
    await expect.poll(() => choice.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await dialog.screenshot({ path: info.outputPath('materials-picker.png') })
    await choice.click()
    await expectImage(preview, 8)
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    await button('完成编辑').click()

    await button('表格作图').click()
    await button('插入图表和读数').click()
    await expectRates(preview, '68.3%')
    await edit()
    await preview.getByRole('cell', { name: '68.3%', exact: true }).dblclick()
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill('70.0%')
    await input.press('Escape')
    await expectRates(preview, '70.0%')
    await button('完成编辑').click()
    await button('保存').click()
    await expect(editor.locator('.lesson-document-status:visible')).toHaveText('已保存')
  } finally { await closeM23(author.app) }

  // This profile has neither the image store nor a draft journal from the editing process.
  const cold = await launchM20({ directory, workspace, profile: info.outputPath('cold') })
  const exported = join(delivery, name)
  try {
    await chooseM20Workspace(cold.app, cold.page, workspace)
    const editor = await openM23Html(cold.page, name)
    const preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await expectImage(preview, 8)
    await expectRates(preview, '70.0%')
    await editor.screenshot({ path: info.outputPath('materials-cold.png') })
    await cold.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, exported)
    await editor.getByRole('button', { name: '导出离线网页' }).click()
    await expect(editor.getByRole('status').filter({ hasText: name })).toBeVisible()
    expect(readdirSync(delivery)).toEqual([name])
  } finally { await closeM23(cold.app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const standalone = await browser.newPage({ offline: true })
    await standalone.goto(pathToFileURL(exported).href)
    await expectImage(standalone, 8)
    await expectRates(standalone, '70.0%')
    await standalone.screenshot({ path: info.outputPath('materials-offline.png') })
  } finally { await browser.close() }
})

test('Excel selection refresh updates the HTML table, chart and readout without replacing a manual heading', async ({}, info) => {
  test.setTimeout(90_000)
  const workspace = info.outputPath('workspace'), workbook = new Workbook(), sheet = workbook.addWorksheet('原表')
  const book = '报名.xlsx', html = '简报.html'
  mkdirSync(workspace, { recursive: true })
  sheet.addRows([['班级', '报名率'], ['甲班', 0.6], ['乙班', 0.683]])
  sheet.getCell('B2').numFmt = sheet.getCell('B3').numFmt = '0.0%'
  await workbook.xlsx.writeFile(join(workspace, book))
  writeFileSync(join(workspace, html), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:30px;font:20px sans-serif"><h1>报名简报</h1></body></html>')
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  try {
    await chooseM20Workspace(app, page, workspace)
    await m20Row(page, book).dblclick()
    const grid = page.locator('.office-sheet-editor')
    const cell = (ref: string) => grid.getByRole('textbox', { name: '原表!' + ref, exact: true })
    await expect(cell('B2')).toHaveValue('60.0%')
    await expect(cell('B3')).toHaveValue('68.3%')
    await cell('A1').click()
    await cell('B3').click({ modifiers: ['Shift'] })
    await expect(grid.locator('.office-xlsx-selection-status')).toHaveAttribute('title', 'A1:B3')

    const editor = await openM23Html(page, html), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    const chart = editor.getByRole('button', { name: '表格作图', exact: true })
    const dialog = editor.getByRole('dialog', { name: '表格作图' })
    await chart.click()
    await dialog.getByLabel('数据来源').selectOption({ label: '报名.xlsx · 原表!A1:B3' })
    await dialog.screenshot({ path: info.outputPath('xlsx-selection.png') })
    await dialog.getByRole('button', { name: '插入图表和读数' }).click()
    await expectRates(preview, '68.3%', 'table')
    await editor.getByRole('button', { name: '编辑', exact: true }).click()
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    await preview.getByRole('heading', { name: '报名简报' }).dblclick()
    const heading = '报名简报（修订）'
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill(heading)
    await input.press('Escape')
    await expect(preview.locator('h1')).toHaveText(heading)
    await editor.getByRole('button', { name: '完成编辑', exact: true }).click()

    await page.getByRole('tab', { name: /^报名\.xlsx/ }).click()
    await expect(grid).toBeVisible()
    await cell('B3').dblclick()
    await cell('B3').fill('0.7')
    await cell('B3').press('Enter')
    await expect(cell('B3')).toHaveValue('70.0%')
    await expect(grid).toHaveAttribute('aria-busy', 'false')
    // Refresh must use the original range in the open draft, even after the selection moves.
    await cell('A1').click()
    await expect(grid.locator('.office-xlsx-selection-status')).not.toHaveAttribute('title', 'A1:B3')
    await page.getByRole('tab', { name: /^简报\.html/ }).click()
    await expectRates(preview, '68.3%', 'table')
    await chart.click()
    const refresh = dialog.getByRole('button', { name: '从原选区刷新', exact: true })
    await expect(refresh).toBeEnabled()
    await dialog.screenshot({ path: info.outputPath('xlsx-source.png') })
    await refresh.click()
    await expectRates(preview, '70.0%', 'table')
    await expect(preview.locator('h1')).toHaveText(heading)
    await editor.screenshot({ path: info.outputPath('xlsx-refreshed.png') })
  } finally { await closeM23(app) }
})
