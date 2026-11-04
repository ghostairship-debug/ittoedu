import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { sheets, xlsxStylePart } from '../../src/main/workbench/office/xlsxContent'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('real Excel clipboard keeps native formulas and complete styles, refuses unsafe cut and commits safe cut atomically', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const root = resolve('output/office-complete-20261104/excel-clipboard-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, complexName = '复杂格式复制.xlsx', plainName = '普通剪切.xlsx', complexFile = join(workspace, complexName), plainFile = join(workspace, plainName)
  const nativeSource = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.xlsx')
  const styled = await applyOfficeContent(readFileSync(nativeSource), { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeStyle', sheet: 'Data', range: 'B2', style: { bold: true, italic: true, underline: true, fontFamily: 'Arial', fontSize: 15, fontColor: '9C0006', fillColor: 'FFF2CC', numberFormat: '0.000', border: { preset: 'all', color: '123456', line: 'medium' } } },
  ] })
  const fixture = new OfficePackage(styled.bytes), dataSheet = sheets(fixture).find(sheet => sheet.name === 'Data'), stylePart = xlsxStylePart(fixture)
  expect(dataSheet, 'native fixture Data relationship').toBeDefined(); expect(stylePart, 'native fixture style relationship').toBeDefined()
  const styles = fixture.xml(stylePart!), sourceCell = descendants(dataSheet!.xml, NS.sheet, 'c').find(cell => cell.getAttribute('r') === 'B2')!
  expect(sourceCell, 'native fixture Data!B2').toBeDefined()
  const xf = children(children(styles.documentElement, NS.sheet, 'cellXfs')[0], NS.sheet, 'xf')[Number(sourceCell.getAttribute('s'))]
  const border = children(children(styles.documentElement, NS.sheet, 'borders')[0], NS.sheet, 'border')[Number(xf.getAttribute('borderId'))]
  children(border, NS.sheet, 'left')[0].setAttribute('style', 'dotted'); children(border, NS.sheet, 'bottom')[0].setAttribute('style', 'double'); fixture.write(stylePart!)
  writeFileSync(complexFile, fixture.save())
  const plain = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [['source-a', 7, null, null, null, 'preserved'], ['source-b', 9]] }] })
  const plainStyled = await applyOfficeContent(plain.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { bold: true, fillColor: 'DDEBF7', border: { preset: 'all', color: '24578D' } } }] })
  writeFileSync(plainFile, plainStyled.bytes)
  const complexBefore = join(directory, 'complex-before.xlsx'), plainBefore = join(directory, 'plain-before.xlsx'); copyFileSync(complexFile, complexBefore); copyFileSync(plainFile, plainBefore)
  const original = readFileSync(complexFile), originalParts = unzipSync(original), plainOriginal = readFileSync(plainFile)
  const facts: Record<string, unknown> = { directory, complexFile, plainFile, status: 'running', phase: 'open', nativePairs: [] }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const snapshot = async (path: string) => {
    const current = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), path)
    if (!current || current.inspection.format !== 'xlsx') throw new Error('Expected XLSX snapshot')
    return { ...current, inspection: current.inspection }
  }
  const cells = async (path: string) => (await snapshot(path)).inspection.sheets.find(sheet => sheet.name === 'Data')!.cells
  const value = async (path: string, ref: string) => (await cells(path)).find(cell => cell.cell === ref)?.value ?? null
  const editor = () => page.locator('.office-sheet-editor').filter({ visible: true })
  const openFile = async (name: string) => { await m20Row(page, name).dblclick(); await expect(editor().locator('.office-leaf-toolbar > strong').first()).toHaveText(name, { timeout: 45000 }) }
  const idle = async () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const select = async (range: string) => { const input = editor().getByRole('textbox', { name: '转到单元格', exact: true }); await input.fill(range); await input.press('Enter'); await expect(editor().locator('.office-xlsx-selection-status')).toContainText(range) }
  const keys = async (action: 'c' | 'x' | 'v') => page.keyboard.press(`Control+${action}`)
  const save = async () => { await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存') }
  try {
    await chooseM20Workspace(app, page, workspace); await openFile(complexName); await editor().getByRole('button', { name: 'Data', exact: true }).click()
    await expect(editor().getByRole('textbox', { name: 'Data!B2', exact: true })).toHaveValue('10.000', { timeout: 45000 })
    expect(await value(complexFile, 'H2')).toBeNull(); expect(await value(complexFile, 'H3')).toBeNull()
    const sourceView = (await cells(complexFile)).find(cell => cell.cell === 'B2')!, beforeCopy = (await snapshot(complexFile)).history.undoDepth
    facts.phase = 'real-copy-and-native-formats'
    await select('B2:B3'); await keys('c'); await expect(editor().getByText(/已复制 Data!B2:B3/)).toBeVisible()
    await expect(editor().getByText(/批注与对象保持原位置/)).toBeVisible()
    expect((await snapshot(complexFile)).history.undoDepth).toBe(beforeCopy)
    await select('H2'); await keys('v'); await expect(editor().getByRole('textbox', { name: 'Data!H3', exact: true })).toHaveValue('15', { timeout: 10000 }); await idle()
    await expect.poll(() => value(complexFile, 'H3'), { timeout: 10000 }).toBe(15)
    const copied = await cells(complexFile)
    expect(copied.find(cell => cell.cell === 'H3')).toMatchObject({ formula: 'SUM(H2,5)', value: 15 })
    expect(copied.find(cell => cell.cell === 'H2')).toMatchObject({ value: 10, numberFormat: sourceView.numberFormat, style: sourceView.style })
    expect((await snapshot(complexFile)).history.undoDepth).toBe(beforeCopy + 1)
    await expect(editor().getByRole('textbox', { name: 'Data!H2', exact: true })).toHaveValue('10.000')
    await expect(editor().getByRole('textbox', { name: 'Data!H2', exact: true })).toHaveCSS('border-left-style', 'dotted')
    await expect(editor().getByRole('textbox', { name: 'Data!H2', exact: true })).toHaveCSS('border-bottom-style', 'double')
    // Observe the owner acknowledgement in the UI before opening another snapshot:
    // an open request spanning an Undo/Redo version change correctly fails its CAS read.
    await editor().getByRole('button', { name: '撤销', exact: true }).click()
    await expect(editor().getByRole('textbox', { name: 'Data!H2', exact: true })).toHaveValue(''); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    await expect.poll(() => value(complexFile, 'H2')).toBeNull()
    await editor().getByRole('button', { name: '重做', exact: true }).click()
    await expect(editor().getByRole('textbox', { name: 'Data!H3', exact: true })).toHaveValue('15'); await idle(); await expect.poll(() => value(complexFile, 'H3')).toBe(15)
    facts.phase = 'unsafe-cut-retains-source'
    const beforeCut = (await snapshot(complexFile)).history.undoDepth
    await select('B2'); await keys('x'); await expect(editor().getByText(/已标记剪切 Data!B2/)).toBeVisible()
    expect(await value(complexFile, 'B2')).toBe(10)
    await select('J2'); await keys('v'); await expect(editor().getByRole('alert')).toContainText('来源内容未清空'); await idle()
    expect(await value(complexFile, 'B2')).toBe(10); expect(await value(complexFile, 'J2')).toBeNull(); expect((await snapshot(complexFile)).history.undoDepth).toBe(beforeCut)
    expect(readFileSync(complexFile)).toEqual(original); await page.keyboard.press('Escape'); await save()
    const savedComplex = inspectOfficeContent(readFileSync(complexFile), 'xlsx'), savedParts = unzipSync(readFileSync(complexFile))
    expect(savedParts[stylePart!]).toEqual(originalParts[stylePart!])
    for (const part of Object.keys(originalParts).filter(part => /(?:^|\/)(?:charts|drawings|media|threadedComments|customXml|embeddings)\//i.test(part) || /\/comments\d*\.xml$/i.test(part))) expect(savedParts[part], part).toEqual(originalParts[part])
    const savedPackage = new OfficePackage(readFileSync(complexFile)), savedData = sheets(savedPackage).find(sheet => sheet.name === 'Data')!
    expect(savedData, 'saved Data relationship').toBeDefined()
    const savedCells = descendants(savedData.xml, NS.sheet, 'c'), savedSource = savedCells.find(cell => cell.getAttribute('r') === 'B2'), savedTarget = savedCells.find(cell => cell.getAttribute('r') === 'H2')
    expect(savedSource, 'saved Data!B2').toBeDefined(); expect(savedTarget, 'saved Data!H2').toBeDefined()
    expect(savedTarget!.getAttribute('s')).toBe(savedSource!.getAttribute('s'))
    await page.screenshot({ path: join(directory, 'complex-copy-saved.png'), fullPage: true })

    facts.phase = 'safe-cut-one-history-entry'
    await openFile(plainName); await expect(editor().getByRole('textbox', { name: 'Data!A1', exact: true })).toHaveValue('source-a', { timeout: 45000 })
    const plainDepth = (await snapshot(plainFile)).history.undoDepth
    await select('A1:B2'); await keys('x'); await expect(editor().getByText(/已标记剪切 Data!A1:B2/)).toBeVisible()
    expect(await value(plainFile, 'A1')).toBe('source-a'); expect((await snapshot(plainFile)).history.undoDepth).toBe(plainDepth)
    await select('D4'); await keys('v'); await expect(editor().getByRole('textbox', { name: 'Data!D4', exact: true })).toHaveValue('source-a', { timeout: 10000 }); await idle()
    await expect.poll(() => value(plainFile, 'D4'), { timeout: 10000 }).toBe('source-a')
    expect(await Promise.all(['A1', 'B1', 'A2', 'B2'].map(ref => value(plainFile, ref)))).toEqual([null, null, null, null])
    expect(await Promise.all(['D4', 'E4', 'D5', 'E5'].map(ref => value(plainFile, ref)))).toEqual(['source-a', 7, 'source-b', 9]); expect(await value(plainFile, 'F1')).toBe('preserved')
    expect((await snapshot(plainFile)).history.undoDepth).toBe(plainDepth + 1); await expect(editor().locator('.office-xlsx-cell--cut')).toHaveCount(0)
    await editor().getByRole('button', { name: '撤销', exact: true }).click()
    await expect(editor().getByRole('textbox', { name: 'Data!A1', exact: true })).toHaveValue('source-a'); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    await expect.poll(() => value(plainFile, 'A1')).toBe('source-a'); expect(await value(plainFile, 'D4')).toBeNull()
    await editor().getByRole('button', { name: '重做', exact: true }).click()
    await expect(editor().getByRole('textbox', { name: 'Data!E5', exact: true })).toHaveValue('9'); await idle(); await expect.poll(() => value(plainFile, 'E5')).toBe(9); expect(await value(plainFile, 'A1')).toBeNull()
    expect(readFileSync(plainFile)).toEqual(plainOriginal); await save(); const savedPlain = inspectOfficeContent(readFileSync(plainFile), 'xlsx')
    await page.screenshot({ path: join(directory, 'safe-cut-saved.png'), fullPage: true })

    facts.nativePairs = [
      { beforePath: complexBefore, afterPath: complexFile, plan: { version: 1, transfers: [
        { mode: 'copy', from: { sheet: 'Data', cell: 'B2' }, to: { sheet: 'Data', cell: 'H2' }, expected: { formula: null, value: 10 } },
        { mode: 'copy', from: { sheet: 'Data', cell: 'B3' }, to: { sheet: 'Data', cell: 'H3' }, expected: { formula: '=SUM(H2,5)', value: 15 } },
      ], preserve: [{ sheet: 'Data', cell: 'B2' }, { sheet: 'Data', cell: 'B3' }, { sheet: 'Unchanged', cell: 'B1' }] } },
      { beforePath: plainBefore, afterPath: plainFile, plan: { version: 1, transfers: [
        { mode: 'cut', from: { sheet: 'Data', cell: 'A1' }, to: { sheet: 'Data', cell: 'D4' }, expected: { formula: null, value: 'source-a' } },
        { mode: 'cut', from: { sheet: 'Data', cell: 'B1' }, to: { sheet: 'Data', cell: 'E4' }, expected: { formula: null, value: 7 } },
        { mode: 'cut', from: { sheet: 'Data', cell: 'A2' }, to: { sheet: 'Data', cell: 'D5' }, expected: { formula: null, value: 'source-b' } },
        { mode: 'cut', from: { sheet: 'Data', cell: 'B2' }, to: { sheet: 'Data', cell: 'E5' }, expected: { formula: null, value: 9 } },
      ], preserve: [{ sheet: 'Data', cell: 'F1' }] } },
    ]
    writeFileSync(join(directory, 'clipboard-native-pairs.json'), JSON.stringify(facts.nativePairs, null, 2) + '\n')
    facts.phase = 'new-process-cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await openFile(complexName); await editor().getByRole('button', { name: 'Data', exact: true }).click(); await select('H2:H3')
    await expect(editor().getByRole('textbox', { name: 'Data!H2', exact: true })).toHaveValue('10.000', { timeout: 45000 }); expect((await snapshot(complexFile)).inspection).toEqual(savedComplex)
    await openFile(plainName); await select('D4:E5'); await expect(editor().getByRole('textbox', { name: 'Data!D4', exact: true })).toHaveValue('source-a', { timeout: 45000 }); expect((await snapshot(plainFile)).inspection).toEqual(savedPlain)
    expect(errors).toEqual([]); facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
