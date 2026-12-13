import path from 'node:path'
import type { OfficeRequest } from '../../../shared/workbench/officeFiles'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { attachNativeDependencies, inspectPartRelationships } from './officeNativeDependencies'
import { parseOfficeObjectXml } from './officeObjectXml'
import { children, descendants, NS, type OfficePackage } from './officePackage'
import { inspectXlsxCharts } from './xlsxChartInspection'

type ChartEdit = Extract<OfficeRequest<'xlsx', 'edit'>['edits'][number], { type: 'chartAdd' }>
type Sheet = { name: string; part: string; xml: Document }

const chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const drawingNS = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const drawingType = 'application/vnd.openxmlformats-officedocument.drawing+xml'
const chartType = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'

function xmlText(text: string) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(text)) throw new Error('图表文字含无效字符。')
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function columnName(value: number) {
  let name = ''
  for (; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name
  return name
}

function chartXml(edit: ChartEdit, { first, last }: ReturnType<typeof parseXlsxSelectionRange>) {
  const count = last.column - first.column, round = edit.kind === 'pie' || edit.kind === 'donut'
  if (count < 1 || count > 20 || last.row <= first.row || last.row - first.row > 200)
    throw new Error('选区需包含一行标题、一列分类和 1–20 列数值，数据行数为 1–200。')
  if (round && count !== 1) throw new Error('饼图和圆环图只能选择一列分类和一列数值。')
  const title = edit.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlText(edit.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : '<c:autoTitleDeleted val="1"/>'
  // Deliberately use live references, without an independent chart value cache.
  const ref = (column: number, header = false) => {
    const prefix = "'" + xmlText(edit.sheet.replaceAll("'", "''")) + "'!"
    const col = '$' + columnName(column) + '$'
    return prefix + (header ? col + first.row : col + (first.row + 1) + ':' + col + last.row)
  }
  const series = Array.from({ length: count }, (_, i) => {
    const col = first.column + i + 1
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>
      <c:tx><c:strRef><c:f>${ref(col, true)}</c:f></c:strRef></c:tx>
      <c:cat><c:strRef><c:f>${ref(first.column)}</c:f></c:strRef></c:cat>
      <c:val><c:numRef><c:f>${ref(col)}</c:f></c:numRef></c:val></c:ser>`
  }).join('')
  const horizontal = edit.kind === 'bar'
  const tag = round ? edit.kind === 'pie' ? 'pieChart' : 'doughnutChart' : edit.kind === 'line' ? 'lineChart' : 'barChart'
  const options = round ? '<c:varyColors val="1"/>' : edit.kind === 'line' ? '<c:grouping val="standard"/>'
    : `<c:barDir val="${horizontal ? 'bar' : 'col'}"/><c:grouping val="clustered"/>`
  // Calc also prints the series, category and legend key when these flags are omitted.
  const labels = edit.dataLabels ? `<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/>
    <c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>` : ''
  const tail = round ? edit.kind === 'donut' ? '<c:holeSize val="55"/>' : '' : '<c:axId val="1"/><c:axId val="2"/>'
  // Excel can hide the axes and draw a bottom legend over the bars if these defaults are implicit.
  const axes = round ? '' : `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling>
    <c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/><c:crossAx val="2"/><c:crosses val="autoZero"/></c:catAx>
    <c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling>
    <c:delete val="0"/><c:axPos val="${horizontal ? 'b' : 'l'}"/><c:majorGridlines/><c:crossAx val="1"/><c:crosses val="${horizontal ? 'max' : 'autoZero'}"/></c:valAx>`
  return `<c:chartSpace xmlns:c="${chartNS}" xmlns:a="${NS.drawing}"><c:chart>${title}
    <c:plotArea><c:${tag}>${options}${series}${labels}${tail}</c:${tag}>${axes}</c:plotArea>
    <c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>
    </c:chart></c:chartSpace>`
}

function relationship(pkg: OfficePackage, owner: string, target: string, kind: 'chart' | 'drawing') {
  const used = new Set(inspectPartRelationships(pkg, owner).map(item => item.id))
  let n = 1
  while (used.has('rId' + n)) n++
  return { id: 'rId' + n, type: NS.officeRelationship + '/' + kind, target: path.posix.relative(path.posix.dirname(owner), target) }
}
function newPart(pkg: OfficePackage, kind: 'drawing' | 'chart') {
  const base = path.posix.join(path.posix.dirname(pkg.main()), kind + 's')
  let n = 1
  while (pkg.parts[`${base}/${kind}${n}.xml`] || pkg.parts[`${base}/_rels/${kind}${n}.xml.rels`]) n++
  return `${base}/${kind}${n}.xml`
}
function worksheetDrawing(pkg: OfficePackage, sheet: Sheet, all: Sheet[]): string {
  const root = sheet.xml.documentElement, drawings = children(root, NS.sheet, 'drawing')
  if (root.localName !== 'worksheet' || drawings.length > 1 || descendants(root, NS.sheet, 'drawing').length !== drawings.length)
    throw new Error('无法唯一定位工作表绘图层，原图表已保留。')
  if (drawings.length) {
    const id = drawings[0].getAttributeNS(NS.officeRelationship, 'id')
    const links = inspectPartRelationships(pkg, sheet.part).filter(r => r.id === id), part = links[0]?.part
    if (links.length !== 1 || !part || links[0].type !== NS.officeRelationship + '/drawing' || !pkg.parts[part]
        || all.some(other => other !== sheet && [...pkg.relationships(other.part).values()].includes(part)))
      throw new Error('绘图层存在共享、外部或缺失引用，当前不能安全追加图表。')
    return part
  }
  const part = newPart(pkg, 'drawing'), link = relationship(pkg, sheet.part, part, 'drawing')
  const drawing = sheet.xml.createElementNS(NS.sheet, 'drawing')
  drawing.setAttributeNS(NS.officeRelationship, 'r:id', link.id)
  const following = ['legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst']
  root.insertBefore(drawing, children(root, NS.sheet, '*').find(node => following.includes(node.localName)) ?? null)
  attachNativeDependencies(pkg, sheet.part, drawing, drawing, {
    relationships: [link], parts: [{ path: part, contentType: drawingType, xml: `<xdr:wsDr xmlns:xdr="${drawingNS}"/>` }],
  })
  pkg.write(sheet.part)
  return part
}

/** Attach a native two-cell chart. Existing drawing objects, including images and
 * unsupported charts, retain their own relationships and original chart parts. */
export function addXlsxChart(pkg: OfficePackage, sheet: Sheet, all: Sheet[], edit: ChartEdit, read: (node: Element) => string | number | boolean | null) {
  const area = parseXlsxSelectionRange(edit.range), xml = chartXml(edit, area)
  const owner = worksheetDrawing(pkg, sheet, all), document = pkg.xml(owner), root = document.documentElement
  if (root.namespaceURI !== drawingNS || root.localName !== 'wsDr') throw new Error('原件工作表绘图层格式不受支持。')
  const part = newPart(pkg, 'chart'), link = relationship(pkg, owner, part, 'chart')
  const ids = new Set(descendants(root, drawingNS, 'cNvPr').map(n => Number(n.getAttribute('id'))))
  let id = 1
  while (ids.has(id)) id++
  let column = area.last.column + 1, row = area.first.row - 1
  if (column + 8 >= 16384) { column = Math.min(area.first.column - 1, 16375); row = area.last.row + 1 }
  for (const anchor of children(root, drawingNS, '*')) {
    const start = children(anchor, drawingNS, 'from')[0], end = children(anchor, drawingNS, 'to')[0]
    if (!start) continue
    const x = Number(children(start, drawingNS, 'col')[0]?.textContent), y = Number(children(start, drawingNS, 'row')[0]?.textContent)
    const right = end ? Number(children(end, drawingNS, 'col')[0]?.textContent) : x + 8
    const bottom = end ? Number(children(end, drawingNS, 'row')[0]?.textContent) : y + 16
    if (column < right && column + 8 > x && row < bottom && row + 16 > y) row = bottom + 1
  }
  if (row + 16 >= 1048576) throw new Error('选区靠近工作表边界，没有足够的图表空间。')
  const marker = (x: number, y: number) => `<xdr:col>${x}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${y}</xdr:row><xdr:rowOff>0</xdr:rowOff>`
  const anchor = document.importNode(parseOfficeObjectXml(`<xdr:twoCellAnchor editAs="oneCell">
    <xdr:from>${marker(column, row)}</xdr:from><xdr:to>${marker(column + 8, row + 16)}</xdr:to>
    <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="图表 ${id}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
    <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
    <a:graphic><a:graphicData uri="${chartNS}"><c:chart r:id="${link.id}"/></a:graphicData></a:graphic>
    </xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
  { xdr: drawingNS, a: NS.drawing, c: chartNS, r: NS.officeRelationship }), true) as Element
  root.appendChild(anchor)
  attachNativeDependencies(pkg, owner, anchor, anchor, {
    relationships: [link], parts: [{ path: part, contentType: chartType, xml }],
  })
  pkg.write(owner)
  // Read through the normal projection before the transaction can be published.
  const chart = inspectXlsxCharts(pkg, sheet, all, read).find(item => item.chartPart === part)
  if (chart?.status !== 'ready') throw new Error(chart?.message || '新增图表无法从当前工作表读取。')
}
