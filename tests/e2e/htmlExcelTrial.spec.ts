import { chromium, expect, test, type ElectronApplication, type FrameLocator, type Locator, type Page, type TestInfo } from '@playwright/test'
import { Workbook } from 'exceljs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, closeM20, launchM20, m20Row } from './helpers/g20M20Harness'
import { openM23Html } from './helpers/g20M23Harness'

const book = '报名.xlsx', html = '出行试算.html'
type Count = '23' | '24'

async function checkTrial(view: FrameLocator | Page, original: Count, count: Count = original) {
  const [result, second, total] = count === '23' ? ['暂缓', '57.5%', '68.3%'] : ['成行', '60.0%', '70.0%']
  await expect(view.getByRole('spinbutton', { name: '试算 C3', exact: true })).toHaveValue(count)
  await expect(view.getByText('原值 ' + original, { exact: true })).toBeVisible()
  await expect(view.locator('table thead th')).toHaveText(['班级', result])
  await expect(view.locator('table tbody td')).toHaveText(['甲班', '90.0%', '乙班', second, '合计', total])
  await expect(view.locator('figure figcaption strong')).toHaveText(result)
  await expect(view.locator('figure figcaption output')).toHaveText('合计 ' + total)
  await expect(view.getByRole('meter', { name: '乙班' })).toHaveAttribute('aria-valuetext', second)
  await expect(view.getByRole('meter', { name: '合计' })).toHaveAttribute('aria-valuetext', total)
}

async function exerciseTrial(view: FrameLocator | Page, original: Count, onChanged: () => Promise<unknown>) {
  await checkTrial(view, original)
  const changed = original === '23' ? '24' : '23'
  await view.getByRole('spinbutton', { name: '试算 C3', exact: true }).fill(changed)
  await checkTrial(view, original, changed)
  await onChanged()
  await view.getByRole('button', { name: '恢复原值', exact: true }).click()
  await checkTrial(view, original)
}

async function createTrial(info: TestInfo) {
  const workspace = info.outputPath('workspace'), delivery = info.outputPath('delivery')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(delivery)
  const exported = join(delivery, html)
  const workbook = new Workbook(), sheet = workbook.addWorksheet('原表')
  sheet.addRows([
    ['班级', '人数', '已报名', null, '成行线', 0.7, null, '班级', { formula: 'IF(I4>=$F$1,"成行","暂缓")', result: '暂缓' }],
    ['甲班', 20, 18, null, null, null, null, '甲班', { formula: 'C2/B2', result: 18 / 20 }],
    ['乙班', 40, 23, null, null, null, null, '乙班', { formula: 'C3/B3', result: 23 / 40 }],
    [null, null, null, null, null, null, null, '合计', { formula: 'SUM(C2:C3)/SUM(B2:B3)', result: 41 / 60 }],
  ])
  sheet.getCell('C3').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 40], showErrorMessage: true }
  sheet.getCell('F1').numFmt = '0%'
  for (const ref of ['I2', 'I3', 'I4']) sheet.getCell(ref).numFmt = '0.0%'
  await workbook.xlsx.writeFile(join(workspace, book))
  writeFileSync(join(workspace, html), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:24px;font:18px sans-serif"><h1>乙班再报一人，能成行吗？</h1></body></html>')

  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  return { app, page, workspace, exported, sheet }
}

async function selectTrial(app: ElectronApplication, page: Page, workspace: string) {
  await chooseM20Workspace(app, page, workspace)
  await m20Row(page, book).dblclick()
  const grid = page.locator('.office-sheet-editor')
  const cell = (ref: string) => grid.getByRole('textbox', { name: '原表!' + ref, exact: true })
  const checkSource = async () => {
    await expect(cell('C3')).toHaveValue('23')
    await expect(cell('I1')).toHaveValue('暂缓')
    await expect(cell('I4')).toHaveValue('68.3%')
  }
  await checkSource()
  await cell('H1').click()
  await cell('I4').click({ modifiers: ['Shift'] })
  await expect(grid.locator('.office-xlsx-selection-status')).toHaveAttribute('title', 'H1:I4')
  return { grid, cell, checkSource }
}

async function insertTrial(page: Page, takeaway = false) {
  const editor = await openM23Html(page, html)
  const chart = editor.getByRole('button', { name: '表格作图', exact: true })
  const dialog = editor.getByRole('dialog', { name: '表格作图' })
  await chart.click()
  await dialog.getByLabel('数据来源').selectOption({ label: '报名.xlsx · 原表!H1:I4' })
  await expect(dialog.getByRole('checkbox', { name: '首行是表头' })).toBeChecked()
  await dialog.getByRole('checkbox', { name: '允许读者试算' }).check()
  if (takeaway) await dialog.getByRole('checkbox', { name: '允许读者带走试算结果' }).check()
  await dialog.getByRole('button', { name: '插入图表和读数' }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  return { editor, chart, dialog, preview: editor.frameLocator('iframe[title="HTML 预览"]') }
}

async function exportTrial(app: ElectronApplication, editor: Locator, exported: string) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, exported)
  await editor.getByRole('button', { name: '导出离线网页' }).click()
  await expect(editor.getByRole('status').filter({ hasText: html })).toBeVisible()
}

async function withOfflineTrial(exported: string, run: (offline: Page) => Promise<void>) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const offline = await browser.newPage({ offline: true })
    await offline.goto(pathToFileURL(exported).href)
    await run(offline)
  } finally { await browser.close() }
}

test('an Excel decision can be put in a draft and tried in preview and a standalone offline page', async ({}, info) => {
  test.setTimeout(150_000)
  const { app, page, workspace, exported, sheet } = await createTrial(info)
  try {
    const { checkSource } = await selectTrial(app, page, workspace)

    // Build a real unsent draft before creating the separate editable page. No model or provider is needed.
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    const message = assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
    await assistant.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitem', { name: '添加 Excel 试算', exact: true }).click()
    const trial = page.getByRole('dialog', { name: '添加 Excel 试算', exact: true })
    await expect(trial.getByLabel('试算输入')).toHaveValue('C3')
    await expect(trial.getByRole('checkbox', { name: '附上可操作的试算网页' })).toBeChecked()
    await page.screenshot({ path: info.outputPath('trial-dialog.png'), scale: 'css' })
    await trial.getByRole('button', { name: '放入消息', exact: true }).click()
    await expect(trial).toBeHidden({ timeout: 60_000 })
    await expect(message).toHaveValue(/试算输入 C3，原值 23/)
    const draft = await message.inputValue()
    expect(draft).toMatch(/23\t暂缓\t.*68\.3%/)
    expect(draft).toMatch(/24\t成行\t.*70\.0%/)
    expect(draft).toContain('直接嵌入“试算-C3.html”作为试算区')
    await page.screenshot({ path: info.outputPath('trial-draft.png'), scale: 'css' })
    await assistant.getByRole('button', { name: /^查看引用与附件 · 试算-C3\.html/ }).click()
    const refs = page.getByRole('dialog', { name: '引用与附件', exact: true })
    await expect(refs.getByText('试算-C3.html', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('trial-message.png'), scale: 'css' })
    await refs.getByRole('button', { name: '关闭引用与附件', exact: true }).click()
    await page.getByRole('button', { name: '收起对话', exact: true }).click()
    await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
    await checkSource()

    const { editor, preview } = await insertTrial(page)
    await exerciseTrial(preview, '23', () => editor.screenshot({ path: info.outputPath('trial-preview.png') }))
    await exportTrial(app, editor, exported)
    await page.getByRole('tab', { name: /^报名\.xlsx/ }).click()
    await checkSource()
  } catch (error) {
    await page.screenshot({ path: info.outputPath('trial-failure.png'), scale: 'css' }).catch(() => {})
    throw error
  } finally { await closeM20(app) }

  await withOfflineTrial(exported, offline =>
    exerciseTrial(offline, '23', () => offline.screenshot({ path: info.outputPath('trial-offline.png'), fullPage: true })))

  const reopened = new Workbook()
  await reopened.xlsx.readFile(join(workspace, book))
  const original = reopened.getWorksheet('原表')!
  for (const ref of ['B2', 'B3', 'C2', 'C3', 'F1', 'I1', 'I2', 'I3', 'I4'])
    expect(original.getCell(ref).value).toEqual(sheet.getCell(ref).value)
  expect(original.getCell('C3').dataValidation).toMatchObject({ type: 'whole', formulae: [0, 40] })
})

test('an Excel trial refreshes from its original range and the offline reader can download a new result', async ({}, info) => {
  test.setTimeout(180_000)
  const { app, page, workspace, exported } = await createTrial(info)
  try {
    const { grid, cell } = await selectTrial(app, page, workspace)
    const { editor, preview, chart, dialog } = await insertTrial(page, true)
    await checkTrial(preview, '23')
    await page.getByRole('tab', { name: /^报名\.xlsx/ }).click()
    await cell('C3').dblclick()
    await cell('C3').fill('24')
    await cell('C3').press('Enter')
    await expect(cell('C3')).toHaveValue('24')
    await expect(grid).toHaveAttribute('aria-busy', 'false')
    await expect(grid.locator('.office-xlsx-selection-status')).not.toHaveAttribute('title', 'H1:I4')

    // The original workbook on disk still has 23. Refresh must use the open draft, without reselecting H1:I4.
    const stored = new Workbook()
    await stored.xlsx.readFile(join(workspace, book))
    expect(stored.getWorksheet('原表')!.getCell('C3').value).toBe(23)
    await page.getByRole('tab', { name: /^出行试算\.html/ }).click()
    await checkTrial(preview, '23')
    await chart.click()
    await dialog.getByRole('button', { name: '从原选区刷新', exact: true }).click()
    await expect(dialog).toBeHidden({ timeout: 60_000 })
    await checkTrial(preview, '24')
    await editor.screenshot({ path: info.outputPath('trial-refreshed.png'), scale: 'css' })
    await exportTrial(app, editor, exported)
  } catch (error) {
    await page.screenshot({ path: info.outputPath('trial-refresh-failure.png'), scale: 'css' }).catch(() => {})
    throw error
  } finally { await closeM20(app) }

  await withOfflineTrial(exported, async offline => {
    const copy = offline.getByRole('textbox', { name: '本次试算结果', exact: true })
    await exerciseTrial(offline, '24', async () => {
      const [download] = await Promise.all([
        offline.waitForEvent('download', { timeout: 10_000 }),
        offline.getByRole('link', { name: '带走试算结果', exact: true }).click(),
      ])
      const path = info.outputPath('trial-result.txt')
      await download.saveAs(path)
      const result = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
      await expect(copy).toHaveValue(result)
      expect(result).toContain('原值 24')
      expect(result).toMatch(/试算 C3\s+23/)
      expect(result).toMatch(/班级\s+暂缓/)
      expect(result).toMatch(/合计\s+68\.3%/)
      expect(result).not.toMatch(/报名\.xlsx|file:|[a-z]:[\\/]|workspace[\\/]/i)
      await offline.screenshot({ path: info.outputPath('trial-takeaway.png'), fullPage: true })
    })
    await expect(copy).toBeHidden()
  })
})
