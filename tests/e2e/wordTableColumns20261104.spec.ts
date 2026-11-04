import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('Word table columns explicitly fix a native grid and drag at 75% with Escape, shared History and cold preservation', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-table-columns-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '原生表格固定列宽与拖动.docx', file = join(workspace, name)
  const baseline = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), originalParts = unzipSync(original), errors: string[] = []
  const facts: Record<string, unknown> = { directory, file, baseline, status: 'running', phase: 'open' }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  const sizing = (state: Awaited<ReturnType<typeof current>>) => {
    const block = state.inspection.body!.find(block => block.type === 'table' && block.index === 0)
    if (!block || block.type !== 'table' || !block.columnSizing) throw new Error('Expected original table column inspection')
    return block.columnSizing
  }
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true }), table = editor.getByRole('table', { name: '表格 1', exact: true })
    await expect(table).toBeVisible({ timeout: 45000 }); await expect(table.locator('td').first()).toHaveText('A1')
    const before = await current(); expect(sizing(before)).toMatchObject({ editable: false, convertible: true })
    await expect(table).toHaveAttribute('data-word-table-resizable', 'false')
    await table.locator('td').first().getByRole('textbox').click()
    await editor.getByText('插入、表格与页面', { exact: true }).click()
    const controls = editor.getByRole('toolbar', { name: 'Word 表格操作', exact: true })
    await expect(controls.getByLabel('表格列宽状态', { exact: true })).toContainText('原件采用自动')

    facts.phase = 'explicit-fixed-width-conversion'
    await controls.getByRole('button', { name: '固定列宽以调整', exact: true }).click(); await idle()
    await expect(table).toHaveAttribute('data-word-table-resizable', 'true')
    const fixed = await current(); expect(sizing(fixed)).toMatchObject({ editable: true, convertible: false, widths: sizing(before).widths })
    expect(fixed.history.undoDepth).toBe(before.history.undoDepth + 1); expect(readFileSync(file)).toEqual(original)
    await editor.getByText('插入、表格与页面', { exact: true }).click()
    await editor.getByLabel('页面缩放', { exact: true }).selectOption('75')
    await table.scrollIntoViewIfNeeded()

    const startDrag = async () => {
      const box = await table.locator('td').first().boundingBox()
      if (!box) throw new Error('The original first table cell has no rendered bounds')
      const point = { x: box.x + box.width - 1, y: box.y + Math.min(12, box.height / 2) }
      await page.mouse.move(point.x, point.y)
      await expect(table.getByRole('separator', { name: '表格 1 第 1 列宽拖动柄', exact: true }).first()).toBeVisible()
      await page.mouse.down()
      await page.mouse.move(point.x + 12 * 96 / 25.4 * 0.75, point.y, { steps: 8 })
      return point
    }
    facts.phase = 'preview-and-escape-cancel'
    const fixedBounds = await table.boundingBox(); if (!fixedBounds) throw new Error('The original table has no bounds')
    const cancelledStart = await startDrag(), previewBounds = await table.boundingBox()
    expect(previewBounds!.width).toBeGreaterThan(fixedBounds.width + 20)
    const preview = await current(); expect(preview.bytes).toEqual(fixed.bytes); expect(preview.history).toEqual(fixed.history)
    await page.keyboard.press('Escape'); await page.mouse.up()
    expect((await current()).bytes).toEqual(fixed.bytes); expect((await current()).history).toEqual(fixed.history)
    await expect.poll(async () => Math.abs((await table.boundingBox())!.width - fixedBounds.width)).toBeLessThanOrEqual(1)

    facts.phase = 'drag-release-one-shared-commit'
    const committedStart = await startDrag(); await page.mouse.up()
    await expect.poll(() => table.locator('col').first().evaluate(column => Number.parseFloat((column as HTMLTableColElement).style.width) * 25.4 / 96)).toBeGreaterThan(sizing(fixed).widths[0] + 11)
    await idle(); const resized = await current(), widths = sizing(resized).widths
    expect(widths[0]).toBeGreaterThan(sizing(fixed).widths[0] + 11)
    expect(Math.abs(widths[0] - sizing(fixed).widths[0] - 12)).toBeLessThanOrEqual(0.4)
    expect(widths[1]).toBe(sizing(fixed).widths[1]); expect(resized.history.undoDepth).toBe(fixed.history.undoDepth + 1)
    facts.drag = { zoomPercent: 75, deltaMillimetersRequested: 12, fixedBounds, previewBounds, cancelledStart, committedStart, beforeWidths: sizing(fixed).widths, afterWidths: widths }

    facts.phase = 'shared-history-save'
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true })
    const displayedWidths = async (target: number[]) => expect.poll(() => table.locator('col').evaluateAll((columns, expectedWidths) => columns.length === expectedWidths.length
      ? Math.max(...columns.map((column, index) => Math.abs(Number.parseFloat((column as HTMLTableColElement).style.width) - expectedWidths[index] * 96 / 25.4)))
      : Number.POSITIVE_INFINITY, target)).toBeLessThanOrEqual(0.02)
    await undo.click(); await displayedWidths(sizing(fixed).widths); await expect(redo).toBeEnabled(); await expect(undo).toBeEnabled(); await idle()
    expect((await current()).bytes).toEqual(fixed.bytes)
    await redo.click(); await displayedWidths(widths); await expect(redo).toBeDisabled(); await expect(undo).toBeEnabled(); await idle()
    expect((await current()).bytes).toEqual(resized.bytes); expect(readFileSync(file)).toEqual(original)
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'), savedParts = unzipSync(savedBytes)
    for (const name of Object.keys(originalParts).filter(name => name !== 'word/document.xml')) expect(savedParts[name], name).toEqual(originalParts[name])
    expect(Object.keys(savedParts).sort()).toEqual(Object.keys(originalParts).sort())
    const oldPackage = new OfficePackage(original), newPackage = new OfficePackage(savedBytes), serializer = new XMLSerializer()
    const body = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
    const oldTable = descendants(body(oldPackage), NS.word, 'tbl')[0], newTable = descendants(body(newPackage), NS.word, 'tbl')[0]
    const withoutWidthValues = (value: Element) => {
      const copy = value.cloneNode(true) as Element
      for (const kind of ['tblW', 'tcW', 'gridCol', 'tblLayout']) for (const node of descendants(copy, NS.word, kind)) {
        node.removeAttributeNS(NS.word, 'w'); if (kind !== 'gridCol') node.removeAttributeNS(NS.word, 'type')
      }
      return serializer.serializeToString(copy)
    }
    expect(withoutWidthValues(newTable)).toBe(withoutWidthValues(oldTable))
    const elements = (parent: Element) => Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1)
    const oldChildren = elements(body(oldPackage)), newChildren = elements(body(newPackage)); expect(newChildren).toHaveLength(oldChildren.length)
    for (const [index, node] of oldChildren.entries()) if (node !== oldTable) expect(serializer.serializeToString(newChildren[index])).toBe(serializer.serializeToString(node))
    facts.expected = { nativeTableIndex: 1, fixed: true, columnWidthsMillimeters: widths, columnWidthsPoints: widths.map(width => width * 72 / 25.4), nativePointTolerance: 0.05,
      rows: 2, columns: 2, texts: [['A1', 'B1'], ['A2', 'B2']], originalRowOverridesPreserved: true, originalOtherPartsPreserved: Object.keys(originalParts).length - 1 }
    facts.savedHistory = resized.history
    await page.screenshot({ path: join(directory, 'native-table-column-widths.png'), fullPage: true })

    facts.phase = 'cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true }); table = editor.getByRole('table', { name: '表格 1', exact: true })
    await expect(table).toHaveAttribute('data-word-table-resizable', 'true', { timeout: 45000 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
