import { test, expect, type ElectronApplication, type Locator } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage, descendants, NS } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off' })
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
async function runtimeIdentity(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), load = createRequire(app.getAppPath() + '/package.json')
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), userData: app.getPath('userData'), buildInfo: BUILD_INFO,
      buildInfoSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), 'dist-electron', 'main', 'build-info.json'))).digest('hex') }
  })
}

test('real Ctrl multi-area selection formats one shared transaction, preserves gaps and supplies all AI reference regions', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const source = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.xlsx')
  const original = readFileSync(source); expect(hash(original)).toBe('e80419dfeea01a8a32879fc7f4c949b504931a26ab43831aa85279a25ecf6b52')
  const root = resolve('output/office-complete-20261104/excel-multi-selection-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '同表多区域格式.xlsx', filename = join(workspace, name)
  copyFileSync(source, filename)
  const originalParts = unzipSync(original), baseline = inspectOfficeContent(original, 'xlsx')
  if (baseline.format !== 'xlsx') throw new Error('Expected native XLSX')
  const sourceSheet = baseline.sheets.find(sheet => sheet.name === 'Data')!, selected = ['A1', 'B1', 'A3', 'B3'], areas = ['A1:B1', 'A3:B3']
  const sourcePart = sourceSheet.part
  if (!sourcePart) throw new Error('Expected native source worksheet part')
  const outsideCells = (bytes: Uint8Array) => {
    const pkg = new OfficePackage(bytes), serializer = new XMLSerializer()
    return Object.fromEntries(descendants(pkg.xml(sourcePart), NS.sheet, 'c').filter(cell => !selected.includes(cell.getAttribute('r') ?? '')).map(cell => [cell.getAttribute('r')!, serializer.serializeToString(cell)]))
  }
  const originalOutside = outsideCells(original)
  const facts: Record<string, unknown> = { directory, filename, source, sourceHash: hash(original), areas, phase: 'open', status: 'running', modelRequestSent: false }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const editor = () => page.locator('.office-sheet-editor').filter({ visible: true })
  const cell = (ref: string) => editor().getByRole('textbox', { name: 'Data!' + ref, exact: true })
  const status = () => editor().locator('.office-xlsx-selection-status'), idle = () => expect(editor()).toHaveAttribute('aria-busy', 'false')
  const snapshot = async () => {
    const result = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), filename)
    if (!result || result.inspection.format !== 'xlsx') throw new Error('Expected shared XLSX snapshot')
    return { ...result, inspection: result.inspection }
  }
  const center = async (locator: Locator) => { const bounds = await locator.boundingBox(); expect(bounds).not.toBeNull(); return { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 } }
  const start = async (ref: string) => { const point = await center(cell(ref)); await page.mouse.move(point.x, point.y); await page.mouse.down() }
  const move = async (ref: string) => { const point = await center(cell(ref)); await page.mouse.move(point.x, point.y, { steps: 5 }) }
  const rectangle = async (first: string, last: string, additive = false) => {
    if (additive) await page.keyboard.down('Control')
    try { await start(first); await move(last); await page.mouse.up() } finally { if (additive) await page.keyboard.up('Control') }
    await expect(status()).not.toContainText('预览')
  }
  try {
    const runtime = await runtimeIdentity(app); facts.runtime = runtime; expect(runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    await editor().getByRole('navigation', { name: '工作表' }).getByRole('button', { name: 'Data', exact: true }).click()
    await expect(cell('B2')).toHaveValue('10.00'); await expect(cell('B3')).toHaveValue('15'); await idle()
    const before = await snapshot(), depth = before.history.undoDepth, beforeData = before.inspection.sheets.find(sheet => sheet.name === 'Data')!
    const assistant = page.getByRole('region', { name: '创作助手', exact: true }), references = assistant.getByLabel('本条消息的文件引用', { exact: true })
    facts.phase = 'ctrl-preview-cancel-and-exact-regions'
    await rectangle('A1', 'B1'); await page.keyboard.down('Control'); await start('A3'); await move('B3')
    await expect(status()).toContainText('选择预览'); expect((await snapshot()).history.undoDepth).toBe(depth)
    await page.keyboard.press('Escape'); await page.mouse.up(); await page.keyboard.up('Control'); await expect(status()).toContainText('A1:B1'); await expect(status()).not.toContainText('2 个区域')
    await rectangle('A3', 'B3', true); await expect(status()).toContainText('2 个区域')
    for (const ref of selected) await expect(cell(ref).locator('..')).toHaveClass(/office-xlsx-cell--selected/)
    for (const ref of ['A2', 'B2']) await expect(cell(ref).locator('..')).not.toHaveClass(/office-xlsx-cell--selected/)
    await expect(references).toContainText('A1:B1、A3:B3'); expect((await snapshot()).history.undoDepth).toBe(depth)
    await page.screenshot({ path: join(directory, 'disjoint-selection.png'), fullPage: true })

    facts.phase = 'noncontiguous-operation-guards'
    await app.evaluate(({ clipboard }) => clipboard.writeText('multi-area-blocked-marker'))
    await page.keyboard.press('Control+c'); await expect(editor().getByText('多区域选择暂不支持复制或剪切，请先选择一个连续区域。', { exact: true })).toBeVisible()
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('multi-area-blocked-marker')
    await page.keyboard.press('Control+x'); expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('multi-area-blocked-marker')
    await page.keyboard.press('Control+v'); await expect(editor().getByText('多区域选择暂不支持粘贴，请先选择一个连续区域。', { exact: true })).toBeVisible()
    for (const label of ['向下填充', '向右填充', '清空内容', '合并', '取消合并']) await expect(editor().getByRole('button', { name: label, exact: true })).toBeDisabled()
    await expect(editor().getByRole('button', { name: '拖拽填充内容与公式', exact: true })).toHaveCount(0)
    await page.keyboard.press('Control+d'); await expect(editor().getByRole('alert')).toContainText('多区域选择暂不支持向下或向右填充')
    expect((await snapshot()).inspection).toEqual(before.inspection); expect((await snapshot()).history.undoDepth).toBe(depth); expect(readFileSync(filename)).toEqual(original)

    facts.phase = 'one-format-transaction-and-shared-history'
    await editor().getByRole('combobox', { name: '字体', exact: true }).selectOption('Arial'); await idle()
    await expect(cell('B3')).toHaveCSS('font-family', 'Arial')
    const formatted = await snapshot(), formattedData = formatted.inspection.sheets.find(sheet => sheet.name === 'Data')!
    expect(formatted.history.undoDepth).toBe(depth + 1)
    for (const ref of selected) expect(formattedData.cells.find(cell => cell.cell === ref)?.style?.fontFamily).toBe('Arial')
    for (const ref of ['A2', 'B2']) expect(formattedData.cells.find(cell => cell.cell === ref)).toEqual(beforeData.cells.find(cell => cell.cell === ref))
    await expect(status()).toContainText('2 个区域'); await expect(references).toContainText('A1:B1、A3:B3'); expect(readFileSync(filename)).toEqual(original)
    await editor().getByRole('button', { name: '撤销', exact: true }).click(); await expect(editor().getByRole('button', { name: '重做', exact: true })).toBeEnabled(); await idle()
    expect((await snapshot()).inspection).toEqual(before.inspection); await expect(status()).toContainText('2 个区域')
    await editor().getByRole('button', { name: '重做', exact: true }).click(); await expect(cell('B3')).toHaveCSS('font-family', 'Arial'); await idle()
    expect((await snapshot()).inspection).toEqual(formatted.inspection); facts.formattedBinding = (await snapshot()).binding

    facts.phase = 'all-regions-card-and-frozen-reference'
    const tools = page.getByRole('toolbar', { name: '选中内容快捷工具', exact: true })
    await tools.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: 'AI 修改：Data!A1:B1、A3:B3', exact: true }), restrict = card.getByRole('checkbox', { name: '仅修改此选区', exact: true })
    await expect(restrict).toBeEnabled(); await expect(restrict).not.toBeChecked(); facts.cardDefaultStrict = await restrict.isChecked()
    await restrict.check(); await expect(restrict).toBeChecked()
    await page.screenshot({ path: join(directory, 'multi-area-card.png'), fullPage: true })
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click(); await expect(card).toHaveCount(0)
    await assistant.getByRole('button', { name: '添加', exact: true }).click()
    await assistant.getByRole('menuitem', { name: '引用所选单元格', exact: true }).click()
    await expect(references.getByRole('button', { name: '取消固定 ' + name, exact: true })).toBeVisible()
    await cell('F4').click(); await expect(status()).toContainText('F4'); await expect(status()).not.toContainText('2 个区域')
    await expect(references).toContainText('A1:B1、A3:B3'); await expect(references).toContainText('F4')
    await references.getByRole('button', { name: '取消固定 ' + name, exact: true }).click()
    await expect(references).not.toContainText('A1:B1、A3:B3')
    expect((await snapshot()).inspection).toEqual(formatted.inspection); expect((await snapshot()).history.undoDepth).toBe(formatted.history.undoDepth)

    facts.phase = 'save-preservation-and-new-process-cold-open'
    await editor().getByRole('button', { name: '保存', exact: true }).click(); await expect(editor().locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(filename), saved = inspectOfficeContent(savedBytes, 'xlsx'), savedParts = unzipSync(savedBytes)
    expect(outsideCells(savedBytes)).toEqual(originalOutside)
    for (const [part, bytes] of Object.entries(originalParts)) if (part !== sourceSheet.part && part !== 'xl/styles.xml') expect(savedParts[part], part).toEqual(bytes)
    expect(Object.keys(savedParts).sort()).toEqual(Object.keys(originalParts).sort()); expect(readFileSync(source)).toEqual(original)
    facts.savedHash = hash(savedBytes); facts.savedInspection = saved; facts.outsideCellRefs = Object.keys(originalOutside)
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); page.on('pageerror', error => errors.push(error.message)); expect(app.process().pid).not.toBe(pid)
    const cold = await runtimeIdentity(app); facts.coldRuntime = cold; expect(cold.buildInfoSha256).toBe(runtime.buildInfoSha256)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    await editor().getByRole('navigation', { name: '工作表' }).getByRole('button', { name: 'Data', exact: true }).click()
    await expect(cell('B3')).toHaveCSS('font-family', 'Arial'); await expect(cell('B3')).toHaveValue('15'); await expect(cell('B2')).toHaveValue('10.00'); await idle()
    expect((await snapshot()).inspection).toEqual(saved); expect(hash(readFileSync(filename))).toBe(facts.savedHash); expect(errors).toEqual([])
    facts.phase = 'complete'; facts.status = 'passed'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await page.keyboard.up('Control').catch(() => undefined); await closeM20(app) }
})
