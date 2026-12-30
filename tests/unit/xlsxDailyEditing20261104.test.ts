// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage, children, NS } from '../../src/main/workbench/office/officePackage'
import { fillRange, rangeBetween, translateFormula } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { OfficeCellValue, OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import { shiftFormulaReferences } from '../../src/main/workbench/office/xlsxFormulaReferences'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { shiftEmbeddedWorkbookRef } from '../../src/shared/workbench/embeddedWorkbook'
import { rowPermutationSchema } from '../../src/shared/workbench/workbookStructureSchema'

const inspect = (bytes: Uint8Array) => { const view = inspectOfficeContent(bytes, 'xlsx'); if (view.format !== 'xlsx') throw new Error('Expected XLSX'); return view.sheets[0] }
const edits = (bytes: Uint8Array, edits: Extract<OfficeEditContent, { format: 'xlsx' }>['edits']) => applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits })
async function fixture(rows: OfficeCellValue[][]) {
  const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows }, { name: 'Keep', rows: [['untouched']] }] })
  const parts = unzipSync(result.bytes); parts['customXml/opaque.bin'] = Uint8Array.of(0, 255, 41, 7)
  return zipSync(parts)
}

describe('Excel daily range operations preserve package semantics', () => {
  it('patches styles, dimensions and hidden flags while preserving unrelated parts', async () => {
    const original = await fixture([[1.25, 2], [3, 4]])
    // Repacking with zipSync writes the current DOS timestamp into every header.
    // Compare the exact input bytes and all unpacked parts from before the edit.
    const originalBytes = Uint8Array.from(original), before = unzipSync(originalBytes)
    const result = await edits(original, [
      { type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { bold: true, italic: true, fillColor: 'FFF2CC', fontColor: 'C00000', horizontal: 'center', numberFormat: '0.00%' } },
      { type: 'rowHeight', sheet: 'Data', row: 2, height: 42 }, { type: 'columnWidth', sheet: 'Data', column: 2, width: 25 },
      { type: 'rowHidden', sheet: 'Data', row: 3, hidden: true }, { type: 'columnHidden', sheet: 'Data', column: 3, hidden: true },
    ])
    const sheet = inspect(result.bytes)
    expect(sheet.cells.find(cell => cell.cell === 'A1')).toMatchObject({ value: 1.25, display: '125.00%', numberFormat: '0.00%', style: { bold: true, italic: true, color: '#C00000', background: '#FFF2CC', horizontal: 'center' } })
    expect(sheet.rowHeights).toContainEqual({ row: 2, height: 42 })
    expect(sheet.hiddenRows).toEqual([3]); expect(sheet.hiddenColumns).toEqual([{ min: 3, max: 3 }])
    expect(sheet.columnWidths).toContainEqual({ min: 2, max: 2, width: 25 })
    const pkg = new OfficePackage(result.bytes), xfs = children(pkg.xml('xl/styles.xml').documentElement, NS.sheet, 'cellXfs')[0]
    expect(children(xfs, NS.sheet, 'xf').length).toBeLessThan(4)
    const after = unzipSync(result.bytes)
    expect(after['customXml/opaque.bin']).toEqual(before['customXml/opaque.bin'])
    expect(after['xl/worksheets/sheet2.xml']).toEqual(before['xl/worksheets/sheet2.xml'])
    expect(original).toEqual(originalBytes)
    expect(unzipSync(original)).toEqual(before)
  }, 20_000)

  it('merges only without content loss and refuses partial unmerge outside the requested range', async () => {
    const source = await fixture([['title', null, null], [null, null, null]])
    const merged = await edits(source, [{ type: 'mergeCells', sheet: 'Data', range: 'A1:C2' }])
    expect(inspect(merged.bytes).mergedRanges).toEqual(['A1:C2'])
    await expect(edits(merged.bytes, [{ type: 'unmergeCells', sheet: 'Data', range: 'B1:C2' }])).rejects.toThrow('完整')
    const unmerged = await edits(merged.bytes, [{ type: 'unmergeCells', sheet: 'Data', range: 'A1:C2' }])
    expect(inspect(unmerged.bytes).mergedRanges).toEqual([])
    expect(inspect(unmerged.bytes).cells.find(cell => cell.cell === 'A1')?.value).toBe('title')
    await expect(edits(await fixture([[1, 2]]), [{ type: 'mergeCells', sheet: 'Data', range: 'A1:B1' }])).rejects.toThrow('覆盖')
  })

  it('reports the actual row permutation for a whole block, excluding another block and partial-column edits', async () => {
    const bytes = await fixture([['门', '票', null, '旁表'], ['甲', 3, null, 1], ['乙', 2, null, 2], ['丙', 2, null, 3]])
    const sort = (range: string) => projectEmbeddedWorkbook({ id: 'book', bytes, content: { format: 'xlsx', edits: [
      { type: 'sortRange', sheet: 'Data', range, column: 2, direction: 'asc', header: true },
    ] } })
    const { workbookMoves, snapshot } = await sort('A1:B4')
    expect(workbookMoves).toHaveLength(1)
    expect(rowPermutationSchema.parse(workbookMoves?.[0])).toEqual({
      type: 'rowPermutation', sheet: 'Data', rows: [[3, 2], [4, 3], [2, 4]], columns: [1, 2],
    })
    expect(snapshot.inspection.sheets[0].cells.filter(c => /^[AD][234]$/.test(c.cell)).map(c => c.value)).toEqual(['乙', 1, '丙', 2, '甲', 3])
    expect((await sort('B1:B4')).workbookMoves).toBeUndefined()
  })

  it('keeps reading earlier sort histories that identify stationary columns', () => {
    const move = rowPermutationSchema.parse({ type: 'rowPermutation', sheet: 'Data', rows: [[2, 3], [3, 2]], fixed: ['D'] })
    const shifted = (range: string) => shiftEmbeddedWorkbookRef({ sheet: 'Data', range }, { format: 'xlsx', edits: [move] })
    expect(shifted('B2')?.range).toBe('B3')
    expect(shifted('D2')?.range).toBe('D2')
  })

  it('sorts values and their cell styles together inside the selected rectangle, retaining the header and outside data', async () => {
    const source = await fixture([['name', 'amount', 'outside'], ['large', 20, 101], ['small', 3, 102], ['same', 3, 103]])
    const styled = await edits(source, [{ type: 'rangeStyle', sheet: 'Data', range: 'A3:B3', style: { bold: true } }])
    const result = await edits(styled.bytes, [{ type: 'sortRange', sheet: 'Data', range: 'A1:B4', column: 2, direction: 'asc', header: true }])
    const cells = new Map(inspect(result.bytes).cells.map(cell => [cell.cell, cell]))
    expect(['A1', 'A2', 'A3', 'A4'].map(cell => cells.get(cell)?.value)).toEqual(['name', 'small', 'same', 'large'])
    expect(cells.get('A2')?.style?.bold).toBe(true)
    expect(['C2', 'C3', 'C4'].map(cell => cells.get(cell)?.value)).toEqual([101, 102, 103])
    await expect(edits(await fixture([[1, { formula: 'A1+1' }], [3, 4]]), [{ type: 'sortRange', sheet: 'Data', range: 'A1:B2', column: 1, direction: 'asc', header: false }])).rejects.toThrow('公式')
  })

  it('persists value filters and restores manual row visibility on clear, including after reopening', async () => {
    const source = await fixture([['group', 'value'], ['x', 1], ['y', 2], ['x', 3]])
    const hidden = await edits(source, [{ type: 'rowHidden', sheet: 'Data', row: 4, hidden: true }])
    const filtered = await edits(hidden.bytes, [{ type: 'autoFilter', sheet: 'Data', range: 'A1:B4', column: 1, values: ['x'] }])
    expect(inspect(filtered.bytes).hiddenRows).toEqual([3, 4])
    expect(inspect(filtered.bytes).autoFilter).toEqual({ range: 'A1:B4', columns: [{ column: 1, values: ['x'] }] })
    const reopened = Uint8Array.from(filtered.bytes), cleared = await edits(reopened, [{ type: 'autoFilter', sheet: 'Data', range: null }])
    expect(inspect(cleared.bytes).hiddenRows).toEqual([4])
    expect(inspect(cleared.bytes).autoFilter).toBeUndefined()
  })

  it('keeps the applied rows and subtotal until reapplying or clearing a filter after a cell edit', async () => {
    const source = await fixture([['group', 'amount', { formula: 'SUBTOTAL(9,B2:B4)' }], ['x', 1], ['y', 2], ['x', 4]])
    const filter = { type: 'autoFilter' as const, sheet: 'Data', range: 'A1:B4', column: 1, values: ['x'] }
    const filtered = await edits(source, [{ type: 'rowHidden', sheet: 'Data', row: 4, hidden: true }, filter])
    const changed = await edits(filtered.bytes, [{ sheet: 'Data', cell: 'A2', value: 'y' }])
    const reopened = inspect(changed.bytes)
    expect(reopened.hiddenRows).toEqual([3, 4])
    expect(reopened.cells.find(cell => cell.cell === 'C1')?.value).toBe(5)
    const reapplied = await edits(changed.bytes, [filter])
    expect(inspect(reapplied.bytes).hiddenRows).toEqual([2, 3, 4])
    expect(inspect(reapplied.bytes).cells.find(cell => cell.cell === 'C1')?.value).toBe(4)
    const cleared = await edits(changed.bytes, [{ type: 'autoFilter', sheet: 'Data', range: null }])
    expect(inspect(cleared.bytes).hiddenRows).toEqual([4])
    expect(inspect(cleared.bytes).cells.find(cell => cell.cell === 'C1')?.value).toBe(7)
    // The manual row stays hidden, but now the filter excludes it as well.
    const manual = await edits(filtered.bytes, [{ sheet: 'Data', cell: 'A4', value: 'y' }])
    const again = inspect((await edits(manual.bytes, [filter])).bytes)
    expect(again.hiddenRows).toEqual([3, 4])
    expect(again.cells.find(cell => cell.cell === 'C1')?.value).toBe(1)
  }, 20_000)

  it('distinguishes filtered rows from manually hidden rows in SUBTOTAL', async () => {
    const source = await fixture([[1, { formula: 'SUBTOTAL(9,A1:A3)' }, { formula: 'SUBTOTAL(109,A1:A3)' }], [2], [3]])
    const manual = await edits(source, [{ type: 'rowHidden', sheet: 'Data', row: 2, hidden: true }])
    expect(manual.calculation?.status).toBe('complete')
    expect(inspect(manual.bytes).cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([6, 4])
    const filtered = await edits(manual.bytes, [{ type: 'autoFilter', sheet: 'Data', range: 'A1:A3', column: 1, values: ['2'] }])
    expect(filtered.calculation?.status).toBe('complete')
    expect(inspect(filtered.bytes).cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([3, 1])
  })

  it('does not rewrite unknown native filter visibility or claim its SUBTOTAL complete', async () => {
    const source = await fixture([['header', { formula: 'SUBTOTAL(9,A2:A3)' }], [1], [2]])
    const pkg = new OfficePackage(source), xml = pkg.xml('xl/worksheets/sheet1.xml')
    const filter = xml.createElementNS(NS.sheet, 'autoFilter'); filter.setAttribute('ref', 'A1:A3')
    const column = xml.createElementNS(NS.sheet, 'filterColumn'); column.setAttribute('colId', '0')
    const custom = xml.createElementNS(NS.sheet, 'customFilters'); column.appendChild(custom); filter.appendChild(column); xml.documentElement.appendChild(filter); pkg.write('xl/worksheets/sheet1.xml')
    const result = await edits(pkg.save(), [{ sheet: 'Data', cell: 'A3', value: 4 }])
    expect(result.calculation?.status).toBe('partial')
    expect(result.diagnostics.some(value => value.code === 'formula-filter-not-supported')).toBe(true)
    await expect(edits(result.bytes, [{ type: 'autoFilter', sheet: 'Data', range: null }])).rejects.toThrow('筛选')
  })

  it('inserts and deletes rows with ordinary formulas, cross-sheet references and named ranges', async () => {
    const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: 'Data', rows: [[1, { formula: 'SUM(A1:A3)' }], [2], [3]] },
      { name: 'Other', rows: [[{ formula: 'Data!$A$2*2' }, { formula: 'SUM(Amounts)' }]] },
    ] })
    const pkg = new OfficePackage(initial.bytes), xml = pkg.xml(pkg.main())
    let names = children(xml.documentElement, NS.sheet, 'definedNames')[0]
    if (!names) { names = xml.createElementNS(NS.sheet, 'definedNames'); xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null) }
    const name = xml.createElementNS(NS.sheet, 'definedName'); name.setAttribute('name', 'Amounts'); name.textContent = 'Data!$A$1:$A$3'; names.appendChild(name); pkg.write(pkg.main())
    const source = pkg.save(), inserted = await edits(source, [{ type: 'insertRows', sheet: 'Data', index: 2, count: 1 }])
    expect(inserted.calculation?.status).toBe('complete')
    expect(inspect(inserted.bytes).cells).toEqual(expect.arrayContaining([{ numberFormatId: 0, cell: 'A3', value: 2 }, { numberFormatId: 0, cell: 'A4', value: 3 }, { numberFormatId: 0, cell: 'B1', value: 6, formula: 'SUM(A1:A4)' }]))
    const insertedView = inspectOfficeContent(inserted.bytes, 'xlsx'); if (insertedView.format !== 'xlsx') throw new Error('Expected XLSX')
    expect(insertedView.sheets[1].cells).toEqual(expect.arrayContaining([{ numberFormatId: 0, cell: 'A1', value: 4, formula: 'Data!$A$3*2' }, { numberFormatId: 0, cell: 'B1', value: 6, formula: 'SUM(Amounts)' }]))
    const removed = await edits(inserted.bytes, [{ type: 'deleteRows', sheet: 'Data', index: 3, count: 1 }])
    expect(removed.calculation?.status).toBe('complete')
    expect(inspect(removed.bytes).cells).toEqual(expect.arrayContaining([{ numberFormatId: 0, cell: 'A3', value: 3 }, { numberFormatId: 0, cell: 'B1', value: 4, formula: 'SUM(A1:A3)' }]))
    const removedView = inspectOfficeContent(removed.bytes, 'xlsx'); if (removedView.format !== 'xlsx') throw new Error('Expected XLSX')
    expect(removedView.sheets[1].cells.find(cell => cell.cell === 'A1')?.value).toBe('#REF!')
    expect(removedView.sheets[1].cells.find(cell => cell.cell === 'B1')?.value).toBe(4)
  })

  it('inserts columns with formulas and rejects complex dependencies before publishing bytes', async () => {
    const source = await fixture([[2, { formula: '$A1*2' }], [5, { formula: 'A2*2' }]])
    const inserted = await edits(source, [{ type: 'insertColumns', sheet: 'Data', index: 1, count: 1 }])
    expect(inserted.calculation?.status).toBe('complete')
    expect(inspect(inserted.bytes).cells).toEqual(expect.arrayContaining([{ numberFormatId: 0, cell: 'B1', value: 2 }, { numberFormatId: 0, cell: 'C1', formula: '$B1*2', value: 4 }, { numberFormatId: 0, cell: 'C2', formula: 'B2*2', value: 10 }]))
    const dynamic = await fixture([[1, { formula: 'INDIRECT("A1")' }]]), before = Uint8Array.from(dynamic)
    await expect(edits(dynamic, [{ type: 'insertRows', sheet: 'Data', index: 1, count: 1 }])).rejects.toThrow('动态')
    expect(dynamic).toEqual(before)
  })
})

describe('relative formula fill', () => {
  it('moves each relative axis without rewriting strings, names, sheet labels or absolute references', () => {
    expect(translateFormula('SUM(A1,$B1,C$2,$D$3,\'A1 数据\'!E4,"A1",LOG10(100),商品A1,Sheet1!F5,A:A,$B:$C,1:2,$3:$4)', 2, 1))
      .toBe('SUM(B3,$B3,D$2,$D$3,\'A1 数据\'!F6,"A1",LOG10(100),商品A1,Sheet1!G7,B:B,$B:$C,3:4,$3:$4)')
  })
  it('returns reference errors on the edge and rejects unsupported reference forms', () => {
    expect(translateFormula('A1+XFD1048576', -1, 1)).toBe('#REF!+#REF!')
    expect(() => translateFormula('SUM(Table1[Amount])', 1, 0)).toThrow('结构化')
  })
  it('fills a range with relative formulas and preserves literal string types', () => {
    const map = new Map<string, OfficeCellValue>([['A1', { formula: '$C1+1' }], ['B1', '00123']])
    expect(fillRange(rangeBetween('A1', 'B3'), 'down', cell => map.get(cell) ?? null)).toEqual([
      { cell: 'A2', value: { formula: '$C2+1' } }, { cell: 'B2', value: '00123' },
      { cell: 'A3', value: { formula: '$C3+1' } }, { cell: 'B3', value: '00123' },
    ])
  })

  it('rebases structural absolute/range references but keeps strings and other sheet references intact', () => {
    const change = { sheet: 'Data', axis: 'row', index: 2, count: 2, deleting: false } as const
    expect(shiftFormulaReferences('SUM($A$1:$B$3,2:4,A:A,Other!A2,\'Data\'!$C2,"A2",LOG10(100))', 'Data', change))
      .toBe('SUM($A$1:$B$5,4:6,A:A,Other!A2,\'Data\'!$C4,"A2",LOG10(100))')
    expect(shiftFormulaReferences('SUM(A1:A5,A2:A3,A4,A1)', 'Data', { ...change, deleting: true }))
      .toBe('SUM(A1:A3,#REF!,A2,A1)')
    expect(() => shiftFormulaReferences('SUM(Jan:Mar!A1)', 'Data', change)).toThrow('三维')
    expect(shiftFormulaReferences('SUM(A1 : A5)', 'Data', { ...change, index: 1, count: 1, deleting: true })).toBe('SUM(A1:A4)')
    expect(() => shiftFormulaReferences('SUM(Data!A1:Data!A5)', 'Data', { ...change, index: 1, count: 1, deleting: true })).toThrow('双端点')
    expect(() => shiftFormulaReferences("SUM('Data A'!A1:'Data A'!A5)", 'Data A', { ...change, sheet: 'Data A', index: 1, count: 1, deleting: true })).toThrow('双端点')
  })
})
