import { test, expect, type Locator } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('real Excel mouse drag previews and commits bounded fill once, cancels safely and keeps input validation and history', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const root = resolve('output/office-complete-20261104/excel-gestures-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '鼠标选择与填充.xlsx', filename = join(workspace, name)
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [
    ['Item', 'Value', 'Twice', null, null, 'preserved'], ['one', 5, { formula: 'B2*2' }], ['two', 7, { formula: 'B3*2' }], ['destination', 11],
  ] }] })
  const styled = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeStyle', sheet: 'Data', range: 'B4', style: { numberFormat: '0.000', fillColor: 'FFF2CC', fontColor: '9C0006' } },
    { type: 'dataValidation', sheet: 'Data', range: 'B2', rule: { kind: 'number', minimum: 0, maximum: 10, allowBlank: true } },
  ] })
  writeFileSync(filename, styled.bytes); const original = readFileSync(filename), originalParts = unzipSync(original)
  const facts: Record<string, unknown> = { directory, filename, phase: 'open', status: 'running' }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const editor = () => page.locator('.office-sheet-editor').filter({ visible: true })
  const cell = (ref: string) => editor().getByRole('textbox', { name: `Data!${ref}`, exact: true })
  const status = () => editor().locator('.office-xlsx-selection-status')
  const idle = () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), filename)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected XLSX owner snapshot')
    return { ...result, inspection: result.inspection }
  }
  const center = async (locator: Locator) => { const bounds = await locator.boundingBox(); expect(bounds).not.toBeNull(); return { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 } }
  const start = async (locator: Locator) => { const point = await center(locator); await page.mouse.move(point.x, point.y); await page.mouse.down() }
  const move = async (locator: Locator) => { const point = await center(locator); await page.mouse.move(point.x, point.y, { steps: 5 }) }
  const fillHandle = () => editor().getByRole('button', { name: '拖拽填充内容与公式', exact: true })
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    await expect(cell('C2')).toHaveValue('10', { timeout: 45000 }); await expect(cell('B4')).toHaveValue('11.000')
    const before = await snapshot(), beforeDepth = before.history.undoDepth, beforeDestination = before.inspection.sheets[0].cells.find(value => value.cell === 'B4')!
    facts.phase = 'mouse-rectangle-preview'
    await start(cell('B2')); await move(cell('C3')); await expect(status()).toContainText('B2:C3 · 选择预览')
    expect((await snapshot()).history.undoDepth).toBe(beforeDepth); await page.mouse.up(); await expect(status()).toContainText('B2:C3'); await expect(status()).not.toContainText('预览')
    facts.phase = 'fill-preview-cancel'
    await start(fillHandle()); await move(cell('C5')); await expect(status()).toContainText('B2:C5 · 填充预览')
    expect((await snapshot()).history.undoDepth).toBe(beforeDepth); await expect(cell('B4')).toHaveValue('11.000')
    await page.screenshot({ path: join(directory, 'fill-preview.png'), fullPage: true })
    await page.keyboard.press('Escape'); await page.mouse.up(); await expect(status()).toContainText('B2:C3'); await expect(status()).not.toContainText('预览')
    expect((await snapshot()).history.undoDepth).toBe(beforeDepth)
    facts.phase = 'fill-release-one-owner-transaction'
    await start(fillHandle()); await move(cell('C5')); await page.mouse.up()
    await expect(cell('C5')).toHaveValue('14', { timeout: 10000 }); await idle(); await expect(cell('B4')).toHaveValue('5.000')
    const filled = await snapshot(), filledCells = filled.inspection.sheets[0].cells
    expect(filled.history.undoDepth).toBe(beforeDepth + 1)
    expect(filledCells.find(value => value.cell === 'B4')).toMatchObject({ value: 5, numberFormat: beforeDestination.numberFormat, style: beforeDestination.style })
    expect(filledCells.find(value => value.cell === 'C4')).toMatchObject({ formula: 'B4*2', value: 10 })
    expect(filledCells.find(value => value.cell === 'B5')).toMatchObject({ value: 7 }); expect(filledCells.find(value => value.cell === 'C5')).toMatchObject({ formula: 'B5*2', value: 14 })
    expect(filledCells.find(value => value.cell === 'B2')).toMatchObject({ value: 5 }); expect(filledCells.find(value => value.cell === 'C3')).toMatchObject({ formula: 'B3*2', value: 14 })
    await expect(editor().getByText(/已填充.*保留目标格式/)).toBeVisible()
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(cell('B4')).toHaveValue('11.000'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    expect((await snapshot()).inspection).toEqual(before.inspection)
    await editor().getByRole('button', { name: '重做', exact: true }).click(); await expect(cell('C5')).toHaveValue('14'); await idle(); expect((await snapshot()).inspection).toEqual(filled.inspection)

    facts.phase = 'ctrl-multiple-and-outside-cancel'
    await cell('F1').click({ modifiers: ['Control'] }); await expect(status()).toContainText('2 个区域'); await expect(status()).toContainText('B2:C5'); await expect(status()).toContainText('F1')
    await expect(fillHandle()).toHaveCount(0); expect((await snapshot()).history.undoDepth).toBe(beforeDepth + 1)
    await cell('F1').click({ modifiers: ['Control'] }); await expect(status()).toContainText('B2:C5'); await expect(status()).not.toContainText('2 个区域')
    await start(fillHandle()); await move(cell('C6')); await expect(status()).toContainText('填充预览')
    const outsideFrom = await center(cell('C6')), outsideTo = await center(editor().locator('.office-sheet-formula'))
    const gridBounds = await editor().getByRole('grid', { name: 'Data', exact: true }).boundingBox(); expect(gridBounds).not.toBeNull()
    expect(outsideTo.y).toBeLessThan(gridBounds!.y)
    facts.outsideTrajectory = { from: outsideFrom, to: outsideTo, steps: 1 }
    // Interpolating through cells above the source cancels the unsupported
    // upward fill first. Send one real pointer event to the outside hit target.
    await page.mouse.move(outsideTo.x, outsideTo.y); await page.mouse.up(); await expect(editor().getByText(/超出当前可见网格/)).toBeVisible()
    await expect(status()).toContainText('B2:C5'); expect((await snapshot()).inspection).toEqual(filled.inspection); expect((await snapshot()).history.undoDepth).toBe(beforeDepth + 1)

    facts.phase = 'editing-boundary-rejection'
    await cell('B2').dblclick(); await cell('B2').fill('150'); await cell('B3').click()
    await expect(editor().getByRole('alert')).toContainText('0 至 10'); await expect(cell('B2')).toHaveValue('150'); await expect(cell('B2')).toBeFocused(); await idle()
    expect((await snapshot()).inspection).toEqual(filled.inspection); expect((await snapshot()).history.undoDepth).toBe(beforeDepth + 1)
    await cell('B2').fill('5'); await cell('B2').press('Enter'); await expect(editor().getByRole('alert')).toHaveCount(0); await expect(status()).toContainText('B3'); await idle()
    expect((await snapshot()).history.undoDepth).toBe(beforeDepth + 1); expect(readFileSync(filename)).toEqual(original)
    facts.phase = 'save-and-cold-open'
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存')
    const saved = inspectOfficeContent(readFileSync(filename), 'xlsx'), savedParts = unzipSync(readFileSync(filename))
    expect(originalParts['xl/styles.xml']).toBeDefined(); expect(savedParts['xl/styles.xml']).toEqual(originalParts['xl/styles.xml'])
    if (saved.format !== 'xlsx') throw new Error('Expected saved XLSX')
    expect(saved.sheets[0].dataValidations).toEqual(before.inspection.sheets[0].dataValidations); expect(saved.sheets[0].cells.find(value => value.cell === 'F1')?.value).toBe('preserved')
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(cell('C5')).toHaveValue('14', { timeout: 45000 }); await expect(cell('B4')).toHaveValue('5.000')
    expect((await snapshot()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.phase = 'complete'; facts.status = 'passed'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
