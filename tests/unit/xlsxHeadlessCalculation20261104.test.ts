import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { recalculateXlsx } from '../../src/main/workbench/office/xlsxContent'

function values(bytes: Uint8Array, name = 'Data') {
  const view = inspectOfficeContent(bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  return Object.fromEntries(view.sheets.find(sheet => sheet.name === name)!.cells.map(cell => [cell.cell, cell.value]))
}

describe('formal Node-only Excel calculation', () => {
  it('calculates cross-sheet criteria, lookup and dependency chains and preserves original formula spelling', async () => {
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: '源 数据', rows: [[1, 10], [2, 20], [2, 30]] },
      { name: 'Data', rows: [[{ formula: "COUNTIF('源 数据'!A1:A3,2)" }, { formula: "SUMIF('源 数据'!A1:A3,2,'源 数据'!B1:B3)" },
        { formula: "_xlfn.XLOOKUP(2,'源 数据'!A1:A3,'源 数据'!B1:B3)" }, { formula: 'A1+B1+C1' }]] },
    ] })
    expect(result.calculation?.engine).toBe('univer')
    expect(result.diagnostics).toEqual([])
    expect(result.calculation?.status).toBe('complete')
    expect(values(result.bytes)).toMatchObject({ A1: 2, B1: 50, C1: 20, D1: 72 })
    expect(new TextDecoder().decode(new OfficePackage(result.bytes).parts['xl/worksheets/sheet2.xml'])).toContain('_xlfn.XLOOKUP')
  })

  it('registers global and worksheet-scoped names before calculation', async () => {
    const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
      { name: 'Data', rows: [[3, { formula: 'Rate*A1' }, { formula: 'LocalAmount+Rate' }]] },
      { name: 'Other', rows: [[8, { formula: 'Rate*A1' }]] },
    ] })
    const pkg = new OfficePackage(created.bytes), xml = pkg.xml(pkg.main())
    const names = children(xml.documentElement, NS.sheet, 'definedNames')[0] ?? xml.createElementNS(NS.sheet, 'definedNames')
    xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null)
    for (const item of [{ name: 'Rate', value: '2' }, { name: 'LocalAmount', value: 'Data!$A$1', local: '0' }]) {
      const node = xml.createElementNS(NS.sheet, 'definedName'); node.setAttribute('name', item.name); node.textContent = item.value
      if ('local' in item) node.setAttribute('localSheetId', item.local!)
      names.appendChild(node)
    }
    pkg.write(pkg.main())
    const result = await recalculateXlsx(pkg)
    expect(result.diagnostics).toEqual([])
    expect(result.calculation.status).toBe('complete')
    expect(result.calculation.values).toEqual(expect.arrayContaining([
      { sheet: 'Data', cell: 'B1', value: 6 }, { sheet: 'Data', cell: 'C1', value: 5 }, { sheet: 'Other', cell: 'B1', value: 16 },
    ]))
  })

  it.each([{ date1904: false, expected: 1462 }, { date1904: true, expected: 0 }])('honors date system $date1904 for DATE and numeric serials', async ({ date1904, expected }) => {
    const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[{ formula: 'DATE(1904,1,1)' }, { formula: 'YEAR(A1)' }]] }] })
    const pkg = new OfficePackage(created.bytes), xml = pkg.xml(pkg.main())
    let properties = children(xml.documentElement, NS.sheet, 'workbookPr')[0]
    if (!properties) { properties = xml.createElementNS(NS.sheet, 'workbookPr'); xml.documentElement.insertBefore(properties, xml.documentElement.firstChild) }
    properties.setAttribute('date1904', date1904 ? '1' : '0'); pkg.write(pkg.main())
    const result = await recalculateXlsx(pkg)
    expect(result.diagnostics).toEqual([])
    expect(result.calculation.values).toEqual([{ sheet: 'Data', cell: 'A1', value: expected }, { sheet: 'Data', cell: 'B1', value: 1904 }])
  })

  it('saves normal Excel errors and permits IFERROR handling', async () => {
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[
      { formula: '1/0' }, { formula: 'IFERROR(A1,42)' }, { formula: 'MissingName' }, { formula: 'NA()' },
    ]] }] })
    expect(result.calculation?.status).toBe('complete')
    expect(values(result.bytes)).toMatchObject({ A1: '#DIV/0!', B1: 42, C1: '#NAME?', D1: '#N/A' })
    expect(result.calculation?.values.filter(cell => cell.error).map(cell => cell.cell)).toEqual(['A1', 'C1', 'D1'])
  })

  it('isolates an unknown function and its dependents without certifying IFERROR or discarding independent sums', async () => {
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[
      { formula: 'IFERROR(UNKNOWN_FN(1),42)' }, { formula: 'A1+1' }, { formula: 'SUM(1,2)' },
      { formula: 'IFERROR(B1,7)' }, { formula: 'COUNT(A1:B1)' }, { formula: 'INDIRECT("B1")' },
      { formula: 'C1*10' }, { formula: 'IFERROR(F1,9)' },
    ]] }] })
    expect(result.calculation).toMatchObject({ engine: 'univer', status: 'partial',
      values: [{ cell: 'C1', value: 3 }, { cell: 'G1', value: 30 }] })
    expect(result.diagnostics.some(issue => issue.code === 'formula-function-not-supported' && issue.message.includes('UNKNOWN_FN'))).toBe(true)
    expect(values(result.bytes)).toEqual({ A1: null, B1: null, C1: 3, D1: null, E1: null, F1: null, G1: 30, H1: null })
  })

  it('preserves boolean types and distinguishes literal error-looking strings from real errors', async () => {
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[
      true, false, '#N/A', { formula: 'A1=B1' }, { formula: 'IF(A1,"#N/A","x")' }, { formula: 'ISERROR(C1)' }, { formula: 'ISERROR(E1)' }, { formula: 'NA()' }, { formula: 'IFERROR(H1,"#N/A")' },
    ]] }] })
    expect(result.calculation?.status).toBe('complete')
    expect(values(result.bytes)).toMatchObject({ A1: true, B1: false, C1: '#N/A', D1: false, E1: '#N/A', F1: false, G1: false, H1: '#N/A', I1: '#N/A' })
    expect(result.calculation?.values.filter(cell => cell.error).map(cell => cell.cell)).toEqual(['H1'])
    const pkg = new OfficePackage(result.bytes), row = children(children(pkg.xml('xl/worksheets/sheet1.xml').documentElement, NS.sheet, 'sheetData')[0], NS.sheet, 'row')[0]
    const types = new Map(children(row, NS.sheet, 'c').map(cell => [cell.getAttribute('r'), cell.getAttribute('t')]))
    expect(types.get('D1')).toBe('b'); expect(types.get('E1')).toBe('str'); expect(types.get('H1')).toBe('e')
  })

  it.each(['A1+1', 'SEQUENCE(2,1)'])('does not certify circular or multi-cell spill formula %s as an ordinary scalar cache', async formula => {
      const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[{ formula }]] }] })
      expect(result.calculation?.status).toBe('partial')
      expect(values(result.bytes).A1).toBeNull()
      expect(result.diagnostics.some(issue => /circular|spill/.test(issue.code))).toBe(true)
  })

  it('does not certify metadata-dependent functions when their original context is absent', async () => {
    const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[1, { formula: 'IFERROR(CELL("width",A1),0)' }]] }] })
    expect(result.calculation?.status).toBe('partial')
    expect(result.diagnostics.some(issue => issue.code === 'formula-context-not-supported')).toBe(true)
    expect(values(result.bytes).B1).toBeNull()
  })
})
