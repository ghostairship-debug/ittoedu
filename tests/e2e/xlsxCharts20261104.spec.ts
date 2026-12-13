import { test, expect, type ElectronApplication } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), load = createRequire(`${app.getAppPath()}/package.json`)
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    const buildInfoPath = path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json')
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'), buildInfo: BUILD_INFO,
      buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(buildInfoPath)).digest('hex') }
  })
}

test('native Excel column chart displays current source data across edits, shared History, save and a new-process cold open', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const source = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.xlsx')
  const original = readFileSync(source), sourceHash = sha256(original)
  expect(sourceHash).toBe('e80419dfeea01a8a32879fc7f4c949b504931a26ab43831aa85279a25ecf6b52')
  const root = resolve('output/office-complete-20261104/excel-charts-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '原生图表与数据.xlsx', filename = join(workspace, name)
  copyFileSync(source, filename)
  const originalParts = unzipSync(original), originalInspection = inspectOfficeContent(original, 'xlsx')
  if (originalInspection.format !== 'xlsx') throw new Error('Expected native XLSX fixture')
  const originalSheet = originalInspection.sheets.find(sheet => sheet.name === 'Data')!
  expect(originalSheet.part).toBe('xl/worksheets/sheet2.xml'); expect(originalSheet.charts).toHaveLength(1)
  const originalChart = originalSheet.charts![0]; expect(originalChart.status).toBe('ready'); expect(originalChart.content?.chartType).toBe('bar')
  const retained = Object.keys(originalParts).filter(part => part.startsWith('xl/charts/') || part.startsWith('xl/drawings/') || part.includes('/_rels/') && part !== 'xl/_rels/workbook.xml.rels' || part === 'xl/styles.xml' || part === 'xl/sharedStrings.xml' || part.startsWith('xl/theme/') || part.includes('comments'))
  const facts: Record<string, unknown> = { directory, filename, source, sourceHash, phase: 'open', status: 'running', chartIdentity: { id: originalChart.id, chartPart: originalChart.chartPart, drawingPart: originalChart.drawingPart, sheetPart: originalSheet.part }, retainedPartHashes: Object.fromEntries(retained.map(part => [part, sha256(originalParts[part])])) }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const editor = () => page.locator('.office-sheet-editor').filter({ visible: true })
  const cell = (ref: string) => editor().getByRole('textbox', { name: `Data!${ref}`, exact: true })
  const panel = () => editor().getByRole('complementary', { name: 'Data 工作表图表', exact: true })
  const data = (category: string) => panel().locator(`[data-chart-category="${category}"][data-chart-series="Value"]`)
  const idle = () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), filename)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected shared XLSX snapshot')
    return { ...result, inspection: result.inspection }
  }
  const showData = async () => { await editor().getByRole('navigation', { name: '工作表' }).getByRole('button', { name: 'Data', exact: true }).click(); await expect(cell('B2')).toBeVisible() }
  const showChart = async () => {
    await editor().getByRole('tab', { name: '插入', exact: true }).click()
    await editor().getByRole('button', { name: /^工作表图表/ }).click()
    await expect(panel()).toBeVisible()
  }
  try {
    const runtime = await runtimeIdentity(app); facts.runtime = runtime; expect(runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 }); await showData()
    await expect(cell('B2')).toHaveValue('10.00'); await expect(cell('B3')).toHaveValue('15'); await idle()
    const before = await snapshot(), beforeDepth = before.history.undoDepth
    const beforeData = before.inspection.sheets.find(sheet => sheet.name === 'Data')!
    expect(beforeData.mergedRanges).toContain('D1:E1'); expect(beforeData.cells.find(cell => cell.cell === 'B2')).toMatchObject({ value: 10, numberFormat: '0.00', style: { bold: true } })
    // This fixed-hash native workbook stores these exact OOXML col/@width
    // values. COM ColumnWidth=20/16 is a displayed character metric with
    // font/padding conversion; inspectXlsx exposes the serialized width.
    expect(beforeData.columnWidths?.find(width => width.min <= 1 && width.max >= 1)?.width).toBe(20.59765625)
    expect(beforeData.columnWidths?.find(width => width.min <= 2 && width.max >= 2)?.width).toBe(16.59765625)
    facts.columnWidthOracle = { part: originalSheet.part, serializedOOXML: { A: 20.59765625, B: 16.59765625 }, nativeCOMColumnWidth: { A: 20, B: 16 }, sourceHash }
    await page.screenshot({ path: join(directory, 'grid-formats-before.png'), fullPage: true })
    facts.phase = 'native-chart-visible'; await showChart()
    await expect(data('Base')).toHaveText('10'); await expect(data('Result')).toHaveText('15')
    await expect(panel().locator('[data-chart-legend="right"]')).toHaveText('Value')
    await expect(panel().locator('[data-chart-category-id="category-0"]')).toHaveText('Base')
    await expect(panel().locator('[data-chart-category-id="category-1"]')).toHaveText('Result')
    await expect(panel().locator('.office-xlsx-chart__picture > svg > svg > rect')).toHaveCount(2)
    for (const range of ['Data!B2:B3', 'Data!A2:A3', 'Data!B1']) await expect(panel().locator('.office-xlsx-chart__source')).toContainText(range)
    const bars = () => panel().locator('.office-xlsx-chart__picture > svg > svg > rect').evaluateAll(elements => elements.map(element => ({ x: element.getAttribute('x'), y: element.getAttribute('y'), width: element.getAttribute('width'), height: element.getAttribute('height') })))
    const beforeBars = await bars(); facts.initialChart = beforeData.charts; facts.beforeBars = beforeBars
    expect((await snapshot()).history.undoDepth).toBe(beforeDepth); expect(readFileSync(filename)).toEqual(original)
    await page.screenshot({ path: join(directory, 'native-chart-before.png'), fullPage: true })

    facts.phase = 'source-edit-and-recalculated-chart'
    await cell('B2').dblclick(); await cell('B2').fill('21')
    await expect(panel().getByText('有尚未确认的输入，图表仍显示已确认的数据。', { exact: true })).toBeVisible(); await expect(data('Base')).toHaveText('10')
    await cell('B2').press('Enter'); await expect(data('Result')).toHaveText('26', { timeout: 10000 }); await idle()
    await expect(data('Base')).toHaveText('21'); await expect(cell('B3')).toHaveValue('26')
    const edited = await snapshot(), editedSheet = edited.inspection.sheets.find(sheet => sheet.name === 'Data')!, editedChart = editedSheet.charts![0]
    expect(edited.history.undoDepth).toBe(beforeDepth + 1); expect(editedSheet.cells.find(cell => cell.cell === 'B3')).toMatchObject({ formula: 'SUM(B2,5)', value: 26 })
    expect(editedChart.id).toBe(originalChart.id); expect(editedChart.content!.series[0].points.map(point => point.value)).toEqual([21, 26])
    const editedBars = await bars(); expect(editedBars).not.toEqual(beforeBars); facts.editedChart = editedChart; facts.editedBars = editedBars
    expect(readFileSync(filename)).toEqual(original)
    await page.screenshot({ path: join(directory, 'native-chart-edited.png'), fullPage: true })

    facts.phase = 'shared-history'
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(data('Result')).toHaveText('15'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    await expect(data('Base')).toHaveText('10'); expect(await bars()).toEqual(beforeBars); expect((await snapshot()).inspection).toEqual(before.inspection)
    await editor().getByRole('button', { name: '重做', exact: true }).click(); await expect(data('Result')).toHaveText('26'); await idle()
    expect(await bars()).toEqual(editedBars); expect((await snapshot()).inspection).toEqual(edited.inspection)
    await panel().getByRole('button', { name: '关闭工作表图表', exact: true }).click(); await expect(panel()).toHaveCount(0); await expect(editor().getByRole('grid', { name: 'Data', exact: true })).toBeVisible()
    await showChart(); await expect(data('Base')).toHaveText('21'); expect((await snapshot()).history.undoDepth).toBe(beforeDepth + 1)

    facts.phase = 'save-preserves-chart-parts'
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存')
    const saved = readFileSync(filename), savedParts = unzipSync(saved), savedInspection = inspectOfficeContent(saved, 'xlsx')
    expect(sha256(saved)).not.toBe(sourceHash)
    for (const part of retained) expect(savedParts[part], `original native part remains unchanged: ${part}`).toEqual(originalParts[part])
    if (savedInspection.format !== 'xlsx') throw new Error('Expected saved XLSX')
    expect(savedInspection.sheets.find(sheet => sheet.name === 'Data')!.charts![0]).toEqual(editedChart)
    facts.savedHash = sha256(saved); facts.savedChartPartHash = sha256(savedParts[originalChart.chartPart!]); facts.unchangedSourceHash = sha256(readFileSync(source))
    expect(facts.unchangedSourceHash).toBe(sourceHash)

    facts.phase = 'new-pid-cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    const coldRuntime = await runtimeIdentity(app); facts.coldRuntime = coldRuntime
    for (const property of ['packaged', 'execPath', 'appPath', 'userData', 'buildInfo', 'buildInfoSha256'] as const) expect(coldRuntime[property]).toEqual(runtime[property])
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 }); await showData(); await expect(cell('B2')).toHaveValue('21.00'); await expect(cell('B3')).toHaveValue('26'); await showChart()
    await expect(data('Base')).toHaveText('21'); await expect(data('Result')).toHaveText('26'); expect(await bars()).toEqual(editedBars)
    expect((await snapshot()).inspection).toEqual(savedInspection); expect(readFileSync(source)).toEqual(original); expect(errors).toEqual([])
    await page.screenshot({ path: join(directory, 'native-chart-cold.png'), fullPage: true })
    facts.phase = 'complete'; facts.status = 'passed'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
