// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { buildNativeChartSvg } from '../../src/shared/nativeChartSvg'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

const chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const drawingNS = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const dataPart = 'xl/worksheets/data-sheet.xml', drawingPart = 'xl/drawings/drawing7.xml', chartPart = 'xl/charts/chart7.xml'
// The native clustered-column structure is reduced from Excel 16's independent
// complex-original.xlsx. The full original is exercised by the real Electron spec.
function fixture(kind: 'barChart' | 'lineChart' | 'pieChart' = 'barChart') {
  const circular = kind === 'pieChart'
  const chart = `<c:chartSpace xmlns:c="${chartNS}" xmlns:a="${NS.drawing}"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>预算对比</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:${kind}>${kind === 'barChart' ? '<c:barDir val="col"/><c:grouping val="clustered"/>' : kind === 'lineChart' ? '<c:grouping val="standard"/>' : ''}<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Value</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Base</c:v></c:pt><c:pt idx="1"><c:v>Result</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>15</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>${circular ? '' : '<c:axId val="100"/><c:axId val="200"/>'}</c:${kind}>${circular ? '' : '<c:catAx><c:axId val="100"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/></c:catAx><c:valAx><c:axId val="200"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:majorGridlines/></c:valAx>'}</c:plotArea><c:legend><c:legendPos val="r"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`
  const parts = {
    '_rels/.rels': `<Relationships xmlns="${NS.relationship}"><Relationship Id="rId1" Type="${NS.officeRelationship}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    'xl/workbook.xml': `<workbook xmlns="${NS.sheet}" xmlns:r="${NS.officeRelationship}"><sheets><sheet name="Unchanged" sheetId="2" r:id="rIdOther"/><sheet name="Data" sheetId="1" r:id="rIdData"/></sheets><calcPr calcId="191029"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${NS.relationship}"><Relationship Id="rIdOther" Type="${NS.officeRelationship}/worksheet" Target="worksheets/keep.xml"/><Relationship Id="rIdData" Type="${NS.officeRelationship}/worksheet" Target="worksheets/data-sheet.xml"/></Relationships>`,
    'xl/worksheets/keep.xml': `<worksheet xmlns="${NS.sheet}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>保留</t></is></c></row></sheetData></worksheet>`,
    [dataPart]: `<worksheet xmlns="${NS.sheet}" xmlns:r="${NS.officeRelationship}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Base</t></is></c><c r="B2"><v>10</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Result</t></is></c><c r="B3"><f>SUM(B2,5)</f><v>15</v></c></row></sheetData><drawing r:id="rIdDrawing"/></worksheet>`,
    'xl/worksheets/_rels/data-sheet.xml.rels': `<Relationships xmlns="${NS.relationship}"><Relationship Id="rIdDrawing" Type="${NS.officeRelationship}/drawing" Target="../drawings/drawing7.xml"/></Relationships>`,
    [drawingPart]: `<xdr:wsDr xmlns:xdr="${drawingNS}" xmlns:a="${NS.drawing}" xmlns:r="${NS.officeRelationship}"><xdr:twoCellAnchor><xdr:from><xdr:col>2</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:row>17</xdr:row></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="42" name="原生图表 1"/></xdr:nvGraphicFramePr><a:graphic><a:graphicData uri="${chartNS}"><c:chart xmlns:c="${chartNS}" r:id="rIdChart"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
    'xl/drawings/_rels/drawing7.xml.rels': `<Relationships xmlns="${NS.relationship}"><Relationship Id="rIdChart" Type="${NS.officeRelationship}/chart" Target="../charts/chart7.xml"/></Relationships>`,
    [chartPart]: chart,
    'customXml/untouched.xml': '<retained original="yes">non-target</retained>',
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, strToU8(value)])))
}
function chart(pkg: OfficePackage) { const sheet = inspectXlsx(pkg).sheets.find(sheet => sheet.name === 'Data')!; expect(sheet.charts).toHaveLength(1); return sheet.charts![0] }
function cell(pkg: OfficePackage, ref: string) { return descendants(pkg.xml(dataPart), NS.sheet, 'c').find(cell => cell.getAttribute('r') === ref)! }

describe('native XLSX charts read only the current package and preserve the original chart', () => {
  it('follows original relationship identity, categories, legend and title without assuming sheet1 or chart1', () => {
    const bytes = fixture(), pkg = new OfficePackage(bytes), result = chart(pkg)
    expect(result).toMatchObject({ status: 'ready', sheet: 'Data', sheetPart: dataPart, drawingPart, chartPart, relationshipId: 'rIdChart', name: '原生图表 1', anchor: { fromCell: 'C2', toCell: 'J18' } })
    expect(result.content).toMatchObject({ chartType: 'bar', title: '预算对比', categories: [{ label: 'Base' }, { label: 'Result' }], series: [{ name: 'Value', points: [{ value: 10 }, { value: 15 }] }], style: { showLegend: true, legendPosition: 'right' } })
    expect(result.sources.filter(source => source.role === 'values')).toEqual([{ role: 'values', seriesIndex: 0, origin: 'worksheet', formula: 'Data!$B$2:$B$3', sheet: 'Data', range: 'B2:B3' }])
    expect(pkg.changed.size).toBe(0); expect(pkg.save()).toEqual(bytes)
    expect(inspectXlsx(pkg).sheets.find(sheet => sheet.name === 'Unchanged')!.charts).toBeUndefined()
  })

  it('reads a real edit and dependent recalculation instead of the chart old cache, retaining identity and chart/drawing bytes', async () => {
    const bytes = fixture(), before = new OfficePackage(bytes), initial = chart(before)
    const edited = await applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits: [{ sheet: 'Data', cell: 'B2', value: 21 }] })
    const after = new OfficePackage(edited.bytes), result = chart(after)
    expect(result.id).toBe(initial.id); expect(result.status).toBe('ready')
    expect(result.content?.series[0].points.map(point => point.value)).toEqual([21, 26])
    expect(result.warnings).toContain('原件图表缓存与当前工作表不同，已使用当前工作表值。')
    for (const name of [chartPart, drawingPart, 'xl/drawings/_rels/drawing7.xml.rels', 'xl/worksheets/_rels/data-sheet.xml.rels', 'xl/worksheets/keep.xml', 'customXml/untouched.xml']) expect(after.parts[name], name).toEqual(before.parts[name])
    expect(chart(new OfficePackage(edited.bytes)).content).toEqual(result.content)
    expect(chart(new OfficePackage(bytes)).content).toEqual(initial.content)
  })

  it.each(['lineChart', 'pieChart'] as const)('projects %s through the existing native SVG painter with full source data', kind => {
    const result = chart(new OfficePackage(fixture(kind)))
    expect(result.status).toBe('ready'); expect(result.content!.chartType).toBe(kind === 'lineChart' ? 'line' : 'pie')
    expect(result.content!.categories.map(category => category.label)).toEqual(['Base', 'Result'])
    expect(result.content!.series[0].points.map(point => point.value)).toEqual([10, 15])
    const svg = buildNativeChartSvg(result.content!, 660, 410, result.id)
    expect(svg).toContain('预算对比'); expect(svg).toContain('data-chart-legend="right"'); expect(svg).toContain('<path ')
    expect(svg).toContain(kind === 'lineChart' ? '<circle ' : 'fill-rule="evenodd"')
  })

  it.each(['unavailable', 'error', 'text'] as const)('refuses %s current values rather than displaying retained chart caches', reason => {
    const pkg = new OfficePackage(fixture()), target = cell(pkg, 'B3')
    if (reason === 'unavailable') target.removeChild(children(target, NS.sheet, 'v')[0])
    else { target.setAttribute('t', reason === 'error' ? 'e' : 'str'); children(target, NS.sheet, 'v')[0].textContent = reason === 'error' ? '#DIV/0!' : '250' }
    const result = chart(pkg)
    expect(result.status).toBe('unsupported'); expect(result.content).toBeUndefined(); expect(result.message).toMatch(/结果尚不可用|公式错误|非数值结果/)
  })

  it.each(['[external.xlsx]Data!$B$2:$B$3', 'BudgetValues', 'Data!B2:Data!B3'])('does not turn an unresolved %s reference into claimed current data', formula => {
    const pkg = new OfficePackage(fixture()), reference = descendants(pkg.xml(chartPart), chartNS, 'numRef')[0]
    children(reference, chartNS, 'f')[0].textContent = formula
    const result = chart(pkg); expect(result.status).toBe('unsupported'); expect(result.content).toBeUndefined(); expect(result.message).toContain('未使用旧图表缓存')
  })

  it('shows supported literal chart data as fixed data, not as a live worksheet reference', () => {
    const pkg = new OfficePackage(fixture()), xml = pkg.xml(chartPart), reference = descendants(xml, chartNS, 'numRef')[0], literal = xml.createElementNS(chartNS, 'c:numLit')
    const cached = children(reference, chartNS, 'numCache')[0]
    for (const entry of Array.from(cached.childNodes)) literal.appendChild(entry.cloneNode(true))
    reference.parentNode!.replaceChild(literal, reference)
    children(cell(pkg, 'B2'), NS.sheet, 'v')[0].textContent = '99'
    const result = chart(pkg); expect(result.status).toBe('ready'); expect(result.content!.series[0].points.map(point => point.value)).toEqual([10, 15])
    expect(result.sources.filter(source => source.role === 'values')).toEqual([{ role: 'values', seriesIndex: 0, origin: 'literal' }])
  })

  it('detects hidden current source rows when the chart requires visible data only', () => {
    const pkg = new OfficePackage(fixture()); descendants(pkg.xml(dataPart), NS.sheet, 'row').find(row => row.getAttribute('r') === '3')!.setAttribute('hidden', 'true')
    expect(chart(pkg)).toMatchObject({ status: 'unsupported', message: expect.stringContaining('隐藏行列') })
    descendants(pkg.xml(chartPart), chartNS, 'plotVisOnly')[0].setAttribute('val', '0')
    expect(chart(pkg).content!.series[0].points.map(point => point.value)).toEqual([10, 15])
  })

  it('reports combinations and external relationships without breaking the rest of the worksheet inspection', () => {
    const pkg = new OfficePackage(fixture()), xml = pkg.xml(chartPart)
    descendants(xml, chartNS, 'plotArea')[0].appendChild(xml.createElementNS(chartNS, 'c:lineChart'))
    expect(chart(pkg)).toMatchObject({ status: 'unsupported', message: expect.stringContaining('组合图') })
    const links = pkg.xml('xl/drawings/_rels/drawing7.xml.rels'); descendants(links, NS.relationship, 'Relationship')[0].setAttribute('TargetMode', 'External')
    expect(chart(pkg)).toMatchObject({ status: 'unsupported', message: expect.stringContaining('外部图表关系') })
    expect(inspectXlsx(pkg).sheets.find(sheet => sheet.name === 'Data')!.cells.find(cell => cell.cell === 'B2')!.value).toBe(10)
    expect(pkg.changed.size).toBe(0)
  })

  it.each(['builtInUnit', 'custUnit'] as const)('refuses %s display-unit scaling rather than relabeling raw ticks as thousands or ten-thousands', kind => {
    const bytes = fixture(), pkg = new OfficePackage(bytes), xml = pkg.xml(chartPart), axis = descendants(xml, chartNS, 'valAx')[0]
    const units = xml.createElementNS(chartNS, 'c:dispUnits'), scale = xml.createElementNS(chartNS, `c:${kind}`)
    scale.setAttribute('val', kind === 'builtInUnit' ? 'thousands' : '10000'); units.appendChild(scale); axis.appendChild(units)
    const result = chart(pkg)
    expect(result).toMatchObject({ status: 'unsupported', message: expect.stringContaining('显示单位') }); expect(result.content).toBeUndefined()
    expect(pkg.changed.size).toBe(0); expect(pkg.save()).toEqual(bytes)
  })

  it('reads percentage ticks and point labels without rescaling live values or literal percent signs', () => {
    const pkg = new OfficePackage(fixture()), xml = pkg.xml(chartPart), axis = descendants(xml, chartNS, 'valAx')[0], format = xml.createElementNS(chartNS, 'c:numFmt')
    format.setAttribute('formatCode', '0.0%'); format.setAttribute('sourceLinked', '1'); axis.appendChild(format)
    children(cell(pkg, 'B2'), NS.sheet, 'v')[0].textContent = '0.2'
    children(cell(pkg, 'B3'), NS.sheet, 'v')[0].textContent = '-0.1234'
    const result = chart(pkg)
    expect(result).toMatchObject({ status: 'ready', valueAxisFormat: '0.0%', pointLabels: { 'point-0-0': '20.0%', 'point-0-1': '-12.3%' } })
    expect(result.content!.series[0].points.map(point => point.value)).toEqual([0.2, -0.1234])
    const dataLabels = xml.createElementNS(chartNS, 'c:dLbls'), override = xml.createElementNS(chartNS, 'c:numFmt')
    override.setAttribute('formatCode', '0.00%')
    dataLabels.appendChild(override); descendants(xml, chartNS, 'ser')[0].appendChild(dataLabels)
    expect(chart(pkg)).toMatchObject({ valueAxisFormat: '0.0%', pointLabels: { 'point-0-1': '-12.34%' } })
    dataLabels.removeChild(override)
    for (const code of ['0.00"%"', '0.00\\%']) {
      format.setAttribute('formatCode', code)
      expect(chart(pkg).pointLabels?.['point-0-0']).toBe('0.20%')
    }
    format.setAttribute('formatCode', '#,##0.00')
    expect(chart(pkg)).toMatchObject({ status: 'ready', pointLabels: { 'point-0-0': '0.20' } })
    expect(pkg.changed.size).toBe(0)
  })

  it('uses percentage source cells for a chart created from a range and refreshes the readout after an edit', async () => {
    const sheet = '比率'
    const created = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
      { name: sheet, rows: [['季度', '比率'], ['一', 0.213], ['二', 0.487]] },
    ] })
    const added = await applyOfficeContent(created.bytes, { operation: 'edit', format: 'xlsx', edits: [
      { type: 'rangeStyle', sheet, range: 'B2:B3', style: { numberFormat: '0.0%' } },
      { type: 'chartAdd', sheet, range: 'A1:B3', kind: 'bar', dataLabels: true },
    ] })
    const inspected = inspectXlsx(new OfficePackage(added.bytes)).sheets[0]
    const first = inspected.charts![0]
    expect(first.valueAxisFormat).toBe('0.0%')
    expect(first.content!.series[0].points.map(point => first.pointLabels![point.id])).toEqual(['21.3%', '48.7%'])
    const edited = await applyOfficeContent(added.bytes, { operation: 'edit', format: 'xlsx', edits: [{ sheet, cell: 'B2', value: 0.375 }] })
    const updated = inspectXlsx(new OfficePackage(edited.bytes)).sheets[0]
    expect(updated.charts![0].pointLabels?.['point-0-0']).toBe('37.5%')
    expect(updated.cells.find(cell => cell.cell === 'B2')).toMatchObject({ value: 0.375, display: '37.5%' })
  })
})
