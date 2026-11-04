import { test, expect, type ElectronApplication, type Locator } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), load = createRequire(app.getAppPath() + '/package.json')
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'), buildInfo: BUILD_INFO,
      buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json'))).digest('hex') }
  })
}

test('real numeric fill-handle series retain copy semantics, atomic validation, shared History and save/cold results', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const root = resolve('output/office-complete-20261104/excel-autofill-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '数字等差与复制填充.xlsx', filename = join(workspace, name)
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [['数字', '小数', '规则', '单值', '公式', '保留'], [1, 0.1, 1, 8, { formula: 'A2*2' }, 'outside'], [3, 0.2, 2], [99, 99, 0], [null, null, 0]] },
    { name: 'Right', rows: [['递减', '种子', '目标', '目标'], [10, 7], [0.1, 0.2]] },
    { name: 'Dates', rows: [['日期原样复制', '不规则数字'], [45000, 1], [45001, 3], [null, 8]] },
    { name: 'Keep', rows: [['untouched']] },
  ] })
  const styled = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeStyle', sheet: 'Data', range: 'A4:B5', style: { numberFormat: '0.000', fillColor: 'FFF2CC', fontColor: '9C0006' } },
    { type: 'rangeStyle', sheet: 'Right', range: 'C3:D3', style: { numberFormat: '0.000' } },
    { type: 'rangeStyle', sheet: 'Dates', range: 'A2:A5', style: { numberFormat: 'yyyy-mm-dd' } },
    { type: 'dataValidation', sheet: 'Data', range: 'C4:C5', rule: { kind: 'number', minimum: 0, maximum: 3, allowBlank: true } },
  ] })
  const fixture = new OfficePackage(styled.bytes); fixture.setBinary('customXml/autofill-opaque.bin', Uint8Array.of(0, 41, 255, 8))
  const contentTypes = fixture.xml('[Content_Types].xml'), opaqueType = contentTypes.createElementNS(contentTypes.documentElement.namespaceURI!, 'Override')
  opaqueType.setAttribute('PartName', '/customXml/autofill-opaque.bin'); opaqueType.setAttribute('ContentType', 'application/octet-stream')
  contentTypes.documentElement.appendChild(opaqueType); fixture.write('[Content_Types].xml')
  writeFileSync(filename, fixture.save()); const original = readFileSync(filename), originalParts = unzipSync(original)
  const baseline = join(directory, 'baseline.xlsx'); writeFileSync(baseline, original)
  const facts: Record<string, unknown> = { directory, filename, baseline, originalHash: sha256(original), phase: 'open', status: 'running' }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  let activeSheet = 'Data'
  const editor = () => page.locator('.office-sheet-editor').filter({ visible: true })
  const cell = (ref: string) => editor().getByRole('textbox', { name: activeSheet + '!' + ref, exact: true })
  const status = () => editor().locator('.office-xlsx-selection-status')
  const idle = () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), filename)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected XLSX shared owner snapshot')
    return { ...result, inspection: result.inspection }
  }
  const showSheet = async (name: string) => { await editor().getByRole('navigation', { name: '工作表' }).getByRole('button', { name, exact: true }).click(); activeSheet = name; await expect(cell('A2')).toBeVisible(); await idle() }
  const center = async (locator: Locator) => { const bounds = await locator.boundingBox(); expect(bounds).not.toBeNull(); return { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 } }
  const start = async (locator: Locator) => { const point = await center(locator); await page.mouse.move(point.x, point.y); await page.mouse.down() }
  const move = async (locator: Locator) => { const point = await center(locator); await page.mouse.move(point.x, point.y, { steps: 5 }) }
  const select = async (first: string, last = first) => { await start(cell(first)); if (first !== last) await move(cell(last)); await page.mouse.up(); await expect(status()).toHaveText(new RegExp('^' + first + (first === last ? '' : ':' + last))); await expect(status()).not.toContainText('预览') }
  const drag = async (target: string, release = true) => { await start(editor().getByRole('button', { name: '拖拽填充内容与公式', exact: true })); await move(cell(target)); await expect(status()).toContainText('填充预览'); if (release) await page.mouse.up() }
  const address = async (range: string) => { const field = editor().getByRole('textbox', { name: '转到单元格', exact: true }); await field.fill(range); await field.press('Enter'); await expect(status()).toContainText(range) }
  try {
    const runtime = await runtimeIdentity(app); facts.runtime = runtime; expect(runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(cell('E2')).toHaveValue('2', { timeout: 45000 }); await idle()
    const before = await snapshot(), initialDepth = before.history.undoDepth
    const originalData = before.inspection.sheets.find(sheet => sheet.name === 'Data')!, originalTarget = originalData.cells.find(cell => cell.cell === 'A4')!
    facts.phase = 'down-series-preview-and-release'
    await select('A2', 'A3'); await drag('A5', false)
    expect((await snapshot()).history.undoDepth).toBe(initialDepth); await expect(cell('A4')).toHaveValue('99.000')
    await page.screenshot({ path: join(directory, 'numeric-series-preview.png'), fullPage: true })
    await page.keyboard.press('Escape'); await page.mouse.up(); await expect(status()).toContainText('A2:A3'); expect((await snapshot()).inspection).toEqual(before.inspection)
    await drag('A5'); await expect(cell('A4')).toHaveValue('5.000', { timeout: 10000 }); await expect(cell('A5')).toHaveValue('7.000'); await idle()
    const down = await snapshot(); expect(down.history.undoDepth).toBe(initialDepth + 1)
    expect(down.inspection.sheets[0].cells.find(cell => cell.cell === 'A4')).toMatchObject({ value: 5, style: originalTarget.style, numberFormat: originalTarget.numberFormat })
    await expect(editor().getByText(/已按数值等差序列延伸/)).toBeVisible()
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(cell('A4')).toHaveValue('99.000'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle(); expect((await snapshot()).inspection).toEqual(before.inspection)
    await editor().getByRole('button', { name: '重做', exact: true }).click(); await expect(cell('A4')).toHaveValue('5.000'); await idle(); expect((await snapshot()).inspection).toEqual(down.inspection)

    facts.phase = 'toolbar-down-stays-copy'
    await address('A2:A5'); await editor().getByRole('button', { name: '向下填充', exact: true }).click(); await expect(cell('A3')).toHaveValue('1'); await expect(cell('A4')).toHaveValue('1.000'); await idle()
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(cell('A3')).toHaveValue('3'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle(); expect((await snapshot()).inspection).toEqual(down.inspection)

    facts.phase = 'decimal-series-and-atomic-validation'
    await select('B2', 'B3'); await drag('B5'); await expect(cell('B4')).toHaveValue('0.300'); await expect(cell('B5')).toHaveValue('0.400'); await idle()
    const valid = await snapshot(); expect(valid.inspection.sheets[0].cells.find(cell => cell.cell === 'B4')?.value).toBe(0.3)
    await select('C2', 'C3'); await drag('C5'); await expect(editor().getByRole('alert')).toContainText('0 至 3'); await idle()
    const rejected = await snapshot(); expect(rejected.inspection).toEqual(valid.inspection); expect(rejected.history.undoDepth).toBe(valid.history.undoDepth)
    await expect(cell('C4')).toHaveValue('0'); await expect(cell('C5')).toHaveValue('0'); await expect(status()).toContainText('C2:C3')
    expect(readFileSync(filename)).toEqual(original)

    facts.phase = 'single-seed-and-relative-formulas'
    await select('D2'); await drag('D4'); await expect(cell('D3')).toHaveValue('8'); await expect(cell('D4')).toHaveValue('8'); await idle()
    await expect(editor().getByText(/单个数值种子默认复制/)).toBeVisible()
    await select('E2'); await drag('E5'); await expect(cell('E5')).toHaveValue('14', { timeout: 10000 }); await idle()
    const formula = (await snapshot()).inspection.sheets[0].cells.find(cell => cell.cell === 'E5'); expect(formula).toMatchObject({ formula: 'A5*2', value: 14 })

    facts.phase = 'right-series-and-toolbar-copy'
    await showSheet('Right'); await select('A2', 'B3'); const rightBefore = await snapshot(); await drag('D3')
    await expect(cell('C2')).toHaveValue('4'); await expect(cell('D2')).toHaveValue('1'); await expect(cell('C3')).toHaveValue('0.300'); await expect(cell('D3')).toHaveValue('0.400'); await idle()
    const right = await snapshot(); expect(right.history.undoDepth).toBe(rightBefore.history.undoDepth + 1)
    await address('A2:D3'); await editor().getByRole('button', { name: '向右填充', exact: true }).click(); await expect(cell('D2')).toHaveValue('10'); await expect(cell('D3')).toHaveValue('0.100'); await idle()
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(cell('D2')).toHaveValue('1'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle(); expect((await snapshot()).inspection).toEqual(right.inspection)

    facts.phase = 'date-and-irregular-copy-feedback'
    await showSheet('Dates'); const dateFirst = await cell('A2').inputValue(), dateSecond = await cell('A3').inputValue()
    await select('A2', 'A3'); await drag('A5'); await expect(cell('A4')).toHaveValue(dateFirst); await expect(cell('A5')).toHaveValue(dateSecond); await idle()
    await expect(editor().getByText(/来源含日期.*按原区域复制/)).toBeVisible()
    await select('B2', 'B4'); await drag('B6'); await expect(cell('B5')).toHaveValue('1'); await expect(cell('B6')).toHaveValue('3'); await idle()
    await expect(editor().getByText(/来源数字未形成等差序列/)).toBeVisible()
    const current = await snapshot(); expect(current.inspection.sheets.find(sheet => sheet.name === 'Dates')!.cells.find(cell => cell.cell === 'A4')?.value).toBe(45000)
    expect(readFileSync(filename)).toEqual(original); facts.historyDepthBeforeSave = current.history.undoDepth

    facts.phase = 'save-and-new-process-cold-open'
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(filename), saved = inspectOfficeContent(savedBytes, 'xlsx'), savedParts = unzipSync(savedBytes)
    if (saved.format !== 'xlsx') throw new Error('Expected saved XLSX')
    const keepPart = before.inspection.sheets.find(sheet => sheet.name === 'Keep')!.part
    if (!keepPart) throw new Error('Expected unchanged native worksheet part')
    for (const part of ['xl/styles.xml', keepPart, 'customXml/autofill-opaque.bin']) expect(savedParts[part]).toEqual(originalParts[part])
    expect(saved.sheets.find(sheet => sheet.name === 'Data')!.dataValidations).toEqual(originalData.dataValidations)
    expect(saved.sheets.find(sheet => sheet.name === 'Data')!.cells.find(cell => cell.cell === 'F2')?.value).toBe('outside')
    facts.savedHash = sha256(savedBytes); facts.savedInspection = saved
    await page.screenshot({ path: join(directory, 'saved-numeric-series.png'), fullPage: true })
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    const cold = await runtimeIdentity(app); facts.coldRuntime = cold; expect(cold.buildInfoSha256).toBe(runtime.buildInfoSha256)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 }); await showSheet('Data')
    await expect(cell('A4')).toHaveValue('5.000'); await expect(cell('B4')).toHaveValue('0.300'); await expect(cell('E5')).toHaveValue('14'); await idle()
    expect((await snapshot()).inspection).toEqual(saved); expect(sha256(readFileSync(filename))).toBe(facts.savedHash); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
