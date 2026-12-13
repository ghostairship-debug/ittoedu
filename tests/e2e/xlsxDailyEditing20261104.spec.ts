import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('Excel daily controls use the real Electron shared owner, preserve formulas and cold-open the saved original', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const folder = resolve('output/office-complete-20261104/excel-daily-ui'); mkdirSync(folder, { recursive: true })
  const directory = mkdtempSync(join(folder, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '日常预算.xlsx', file = join(workspace, name)
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [['项目', '数值', '倍数'], ['one', 10, { formula: 'B2*2' }], ['two', 20], ['three', 30]] },
    { name: 'Sort', rows: [['group', 'value'], ['b', 20], ['a', 10], ['b', 30]] },
    { name: 'Keep', rows: [['untouched']] },
  ] })
  const parts = unzipSync(initial.bytes); parts['customXml/opaque.bin'] = Uint8Array.of(0, 255, 47, 13)
  parts['[Content_Types].xml'] = strToU8(strFromU8(parts['[Content_Types].xml']).replace('</Types>', '<Override PartName="/customXml/opaque.bin" ContentType="application/octet-stream"/></Types>'))
  const original = zipSync(parts); writeFileSync(file, original)
  const errors: string[] = [], facts: Record<string, unknown> = { directory, file, status: 'running', phase: 'open',
    boundary: 'Real Electron file owner and direct grid controls; no simulated save or History, actual model/native Office are separate gates.' }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  if (process.env.GUOLING_OFFICE_CALC_TRACE === '1') await app.evaluate(({ app }) => {
    const trace: unknown[] = []; (globalThis as any).__officeCalcTrace = trace
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')
    const root = app.getAppPath(), base = load('node:path').join(root, 'dist-electron/main/workbench/office')
    const worker = load(load('node:path').join(base, 'officeContentWorker.js'))
    const service = load(load('node:path').join(base, 'OfficeFileService.js')).OfficeFileService.prototype
    for (const [owner, names] of [[worker, ['applyOfficeContentOffThread', 'inspectOfficeContentOffThread', 'mergeOfficeDraftOffThread']],
      [service, ['edit', 'stageContent', 'recordDraft', 'history', 'inspect']]] as [any, string[]][]) {
      for (const name of names) {
        const original = owner[name]
        owner[name] = async function (...args: unknown[]) {
          const start = Date.now(); trace.push({ name, phase: 'start', time: start })
          try { const result = await original.apply(this, args); trace.push({ name, phase: 'end', ms: Date.now() - start }); return result }
          catch (error) { trace.push({ name, phase: 'error', ms: Date.now() - start, error: String(error) }); throw error }
        }
      }
    }
  })
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), file)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected current XLSX')
    return result
  }
  const view = async () => (await snapshot()).inspection as Extract<ReturnType<typeof inspectOfficeContent>, { format: 'xlsx' }>
  const cellValue = async (sheet: string, cell: string) => (await view()).sheets.find(value => value.name === sheet)!.cells.find(value => value.cell === cell)
  const idle = () => expect(page.locator('.office-sheet-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  const select = async (range: string) => {
    const input = page.getByRole('textbox', { name: '转到单元格', exact: true })
    await input.fill(range); await input.press('Enter')
    await expect(page.locator('.office-xlsx-selection-status')).toContainText(range)
  }
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    const editor = page.locator('.office-sheet-editor').filter({ visible: true })
    await expect(page.getByRole('textbox', { name: 'Data!C2', exact: true })).toHaveValue('20', { timeout: 45000 })
    await expect(editor.getByRole('switch', { name: '自动保存' })).not.toBeChecked()
    const beforeHistory = (await snapshot()).history.undoDepth
    facts.phase = 'fill-and-shared-history'
    await select('C2:C4'); await page.getByRole('button', { name: '向下填充', exact: true }).click(); await idle()
    await expect.poll(() => cellValue('Data', 'C4')).toMatchObject({ formula: 'B4*2', value: 60 })
    expect((await snapshot()).history.undoDepth).toBe(beforeHistory + 1); expect(readFileSync(file)).toEqual(Buffer.from(original))
    await select('C2:C4'); await page.getByRole('button', { name: '加粗', exact: true }).click(); await idle()
    await expect.poll(async () => (await cellValue('Data', 'C3'))?.style?.bold).toBe(true)
    expect((await snapshot()).history.undoDepth).toBe(beforeHistory + 2)
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await idle()
    await expect.poll(async () => (await cellValue('Data', 'C3'))?.style?.bold).toBeUndefined()
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await idle()
    await expect.poll(async () => (await cellValue('Data', 'C3'))?.style?.bold).toBe(true)
    facts.phase = 'font-and-border-controls'
    await select('C2:C4'); await editor.getByRole('combobox', { name: '字体', exact: true }).selectOption('微软雅黑'); await idle()
    await editor.getByRole('spinbutton', { name: '字号', exact: true }).fill('14')
    await editor.getByRole('button', { name: '设置字号', exact: true }).click(); await idle()
    await editor.getByRole('button', { name: '下划线', exact: true }).click(); await idle()
    await editor.getByLabel('边框颜色', { exact: true }).fill('#147d91')
    await editor.getByRole('combobox', { name: '单元格边框', exact: true }).selectOption('all'); await idle()
    await expect.poll(async () => (await cellValue('Data', 'C3'))?.style).toMatchObject({ fontFamily: '微软雅黑', fontSize: 14, underline: true,
      border: { left: { style: 'thin', color: '#147D91' }, bottom: { style: 'thin', color: '#147D91' } } })
    await expect(page.getByRole('textbox', { name: 'Data!C3', exact: true })).toHaveCSS('text-decoration-line', 'underline')
    facts.phase = 'merge-layout-and-structure'
    await select('D6:E6'); await page.getByRole('button', { name: '合并', exact: true }).click(); await idle()
    await expect.poll(async () => (await view()).sheets[0].mergedRanges).toEqual(['D6:E6'])
    await select('D6:E6'); await page.getByRole('button', { name: '取消合并', exact: true }).click(); await idle()
    await expect.poll(async () => (await view()).sheets[0].mergedRanges).toEqual([])
    await editor.getByRole('tab', { name: '工作表', exact: true }).click()
    const beforeNavigation = (await snapshot()).history.undoDepth
    await editor.getByRole('button', { name: '显示所有行列', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(editor.getByRole('button', { name: '隐藏所选行', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(editor.getByRole('button', { name: '隐藏所选列', exact: true })).toBeFocused()
    expect((await snapshot()).history.undoDepth).toBe(beforeNavigation)
    await select('A2'); await page.getByRole('spinbutton', { name: '行高', exact: true }).fill('42')
    await page.getByRole('button', { name: '设置行高', exact: true }).click(); await idle()
    await expect.poll(async () => (await view()).sheets[0].rowHeights).toContainEqual({ row: 2, height: 42 })
    await select('A3'); await page.getByRole('combobox', { name: '插入或删除行列', exact: true }).selectOption('insertRows'); await idle()
    await expect.poll(() => cellValue('Data', 'C5')).toMatchObject({ formula: 'B5*2', value: 60 })
    facts.phase = 'sorting-filtering'
    await editor.getByRole('tab', { name: '数据', exact: true }).click()
    await editor.getByRole('button', { name: 'Sort', exact: true }).click(); await idle()
    await select('A1:B4'); await page.getByRole('button', { name: '按当前列升序', exact: true }).click(); await idle()
    await expect.poll(async () => (await cellValue('Sort', 'A2'))?.value).toBe('a')
    await select('A1:B4'); await page.getByRole('textbox', { name: '筛选匹配值', exact: true }).fill('20')
    await page.getByRole('button', { name: '筛选当前列', exact: true }).click(); await idle()
    await expect.poll(async () => (await view()).sheets[1].hiddenRows).toEqual([2, 4])
    await expect(page.getByRole('textbox', { name: 'Sort!A2', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '清除筛选', exact: true }).click(); await idle()
    await expect.poll(async () => (await view()).sheets[1].hiddenRows).toEqual([])
    facts.phase = 'save-and-cold-open'
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedParts = unzipSync(readFileSync(file))
    expect(savedParts['customXml/opaque.bin']).toEqual(parts['customXml/opaque.bin'])
    expect(savedParts['xl/worksheets/sheet3.xml']).toEqual(parts['xl/worksheets/sheet3.xml'])
    if (process.env.GUOLING_OFFICE_CALC_TRACE === '1') facts.mainTrace = await app.evaluate(() => (globalThis as any).__officeCalcTrace)
    await page.screenshot({ path: join(directory, 'daily-grid.png'), fullPage: true })
    await closeM20(app); ({ app, page } = await launchM20(f, { visible: true }))
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    await expect(page.getByRole('textbox', { name: 'Data!C5', exact: true })).toHaveValue('60', { timeout: 45000 })
    expect(errors).toEqual([]); facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors
    await m20Evidence(info, f, page, facts)
  } catch (error) {
    if (process.env.GUOLING_OFFICE_CALC_TRACE === '1') facts.mainTrace = await app.evaluate(() => (globalThis as any).__officeCalcTrace)
    facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error
  }
  finally { await closeM20(app) }
})
