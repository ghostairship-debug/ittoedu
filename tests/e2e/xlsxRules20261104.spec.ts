import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'
import { expectXlsxPreservedParts } from './helpers/xlsxPreservation'

test('native Excel validation and conditional colors use final calculated values and preserve the original complex workbook', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/excel-rules-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '带规则的预算.xlsx', file = join(workspace, name)
  copyFileSync(resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.xlsx'), file)
  const original = readFileSync(file), originalParts = unzipSync(original), facts: Record<string, unknown> = { directory, file, status: 'running', phase: 'open' }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), file)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected XLSX snapshot')
    return { ...result, inspection: result.inspection }
  }
  const data = async () => (await snapshot()).inspection.sheets.find(sheet => sheet.name === 'Data')!
  const idle = async () => expect(page.locator('.office-sheet-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  const select = async (range: string) => { const input = page.getByRole('textbox', { name: '转到单元格', exact: true }); await input.fill(range); await input.press('Enter'); await expect(page.locator('.office-xlsx-selection-status')).toContainText(range) }
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-sheet-editor').filter({ visible: true })
    await editor.getByRole('button', { name: 'Data', exact: true }).click(); await idle()
    await expect(page.getByRole('textbox', { name: 'Data!B2', exact: true })).toHaveValue('10.00', { timeout: 45000 })
    await editor.getByRole('tab', { name: '数据', exact: true }).click()
    facts.phase = 'number-rule-and-rejected-input'
    await select('F2:F4'); await editor.getByLabel('数据验证类型', { exact: true }).selectOption('number')
    await editor.getByLabel('数据验证最小值', { exact: true }).fill('0'); await editor.getByLabel('数据验证最大值', { exact: true }).fill('100')
    await editor.getByRole('button', { name: '设置数据验证', exact: true }).click(); await idle()
    expect((await data()).dataValidations).toContainEqual(expect.objectContaining({ ranges: ['F2:F4'], supported: true, enforce: true }))
    await select('F2'); const formula = editor.getByRole('textbox', { name: '单元格内容或公式', exact: true })
    await formula.fill('150'); await expect(formula).toHaveAttribute('aria-invalid', 'true')
    await formula.press('Enter'); await idle()
    await expect(editor.getByRole('alert')).toContainText('0 至 100')
    expect((await data()).cells.find(cell => cell.cell === 'F2')?.value ?? null).toBeNull()
    await expect(formula).toHaveValue('150')
    await formula.fill('=21*2'); await formula.press('Enter'); await idle()
    expect((await data()).cells.find(cell => cell.cell === 'F2')).toMatchObject({ formula: '21*2', value: 42, validation: { state: 'valid' } })
    await expect(editor.getByRole('alert')).toHaveCount(0)
    facts.phase = 'list-choice'
    await select('G2:G4'); await editor.getByLabel('数据验证类型', { exact: true }).selectOption('list')
    await editor.getByLabel('数据验证列表选项', { exact: true }).fill('待处理\n进行中\n已完成')
    await editor.getByRole('button', { name: '设置数据验证', exact: true }).click(); await idle()
    await select('G2'); await editor.getByLabel('当前单元格列表选项', { exact: true }).selectOption('1'); await idle()
    expect((await data()).cells.find(cell => cell.cell === 'G2')).toMatchObject({ value: '进行中', validation: { state: 'valid' } })
    facts.phase = 'conditional-color-and-history'
    await select('F2:F4'); await editor.getByLabel('条件格式条件', { exact: true }).selectOption('greaterThan')
    await editor.getByLabel('条件格式阈值', { exact: true }).fill('40'); await editor.getByLabel('条件格式底纹颜色', { exact: true }).fill('#fff2cc')
    const before = (await snapshot()).history.undoDepth
    await editor.getByRole('button', { name: '设置条件格式', exact: true }).click(); await idle()
    expect((await snapshot()).history.undoDepth).toBe(before + 1)
    await expect(page.getByRole('textbox', { name: 'Data!F2', exact: true })).toHaveCSS('background-color', 'rgb(255, 242, 204)')
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await idle()
    expect((await data()).conditionalFormats ?? []).toEqual([])
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await idle()
    expect((await data()).conditionalFormats).toHaveLength(1)
    expect(readFileSync(file)).toEqual(original)
    facts.phase = 'save-and-cold-open'
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const saved = inspectOfficeContent(readFileSync(file), 'xlsx'), savedParts = unzipSync(readFileSync(file)), dataPart = (await data()).part!
    expectXlsxPreservedParts(originalParts, savedParts, [dataPart, 'xl/styles.xml'])
    await page.screenshot({ path: join(directory, 'rules-saved.png'), fullPage: true })
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-sheet-editor').filter({ visible: true }); await editor.getByRole('button', { name: 'Data', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Data!F2', exact: true })).toHaveValue('42', { timeout: 45000 })
    await expect(page.getByRole('textbox', { name: 'Data!F2', exact: true })).toHaveCSS('background-color', 'rgb(255, 242, 204)')
    expect((await snapshot()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
