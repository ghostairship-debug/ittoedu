import path from 'node:path'
import type { NativeChartContent, NativeChartSeries } from '../../../shared/contracts/native-v1/types'
import type { XlsxChartDataSource, XlsxChartInspection } from '../../../shared/workbench/xlsxCharts'
import { xlsxChartNumberFormat, xlsxNumberDisplay } from '../../../shared/workbench/xlsxNumberDisplay'
import { children, descendants, NS, type OfficePackage } from './officePackage'

const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const palette = ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47']
type Sheet = { name: string; part: string; xml: Document }
type Scalar = string | number | boolean | null
type NumberSource = { format?: string; formula?: boolean }
const child = (node: Element | undefined, name: string) => node ? children(node, CHART, name)[0] : undefined
const value = (node: Element | undefined) => node?.getAttribute('val') ?? undefined
const enabled = (node: Element | undefined, fallback = false) => node ? !['0', 'false', 'off'].includes(value(node) ?? '1') : fallback
function reject(message: string): never { throw new Error(message) }
function text(value: string, max = 500) { if (value.length > max) return reject('图表文字过长，暂不能完整显示。'); return value }
function columnName(value: number) { let name = ''; for (; value; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name; return name }
function coordinate(column: string, row: string) {
  const x = [...column.toUpperCase()].reduce((sum, character) => sum * 26 + character.charCodeAt(0) - 64, 0), y = Number(row)
  if (x < 1 || x > 16384 || !Number.isInteger(y) || y < 1 || y > 1048576) return reject('图表引用超出工作表范围。')
  return { column: x, row: y }
}
function relationship(pkg: OfficePackage, owner: string, id: string, kind: 'drawing' | 'chart') {
  const part = path.posix.join(path.posix.dirname(owner), '_rels', path.posix.basename(owner) + '.rels')
  const links = pkg.parts[part] ? children(pkg.xml(part).documentElement, NS.relationship, 'Relationship').filter(link => link.getAttribute('Id') === id) : []
  if (!id || links.length !== 1 || links[0].getAttribute('Type') !== `${NS.officeRelationship}/${kind}`) return reject('图表关系缺失或类型不受支持。')
  if (links[0].getAttribute('TargetMode') && links[0].getAttribute('TargetMode') !== 'Internal') return reject('外部图表关系不在本地预览中加载。')
  const target = pkg.relationships(owner).get(id)
  if (!target || target.startsWith('../') || !pkg.parts[target]) return reject('图表引用的原件部件不存在。')
  return target
}
function anchorOf(frame: Element): XlsxChartInspection['anchor'] {
  const anchor = frame.parentNode?.nodeType === 1 ? frame.parentNode as Element : undefined
  const read = (name: string) => {
    const marker = anchor && children(anchor, DRAWING, name)[0]
    const row = marker && Number(children(marker, DRAWING, 'row')[0]?.textContent), column = marker && Number(children(marker, DRAWING, 'col')[0]?.textContent)
    return typeof row === 'number' && typeof column === 'number' && Number.isInteger(row) && Number.isInteger(column) && row >= 0 && row < 1048576 && column >= 0 && column < 16384 ? columnName(column + 1) + (row + 1) : undefined
  }
  const fromCell = read('from'), toCell = read('to')
  return fromCell ? { fromCell, ...(toCell ? { toCell } : {}) } : undefined
}
function cache(node: Element | undefined): string[] | undefined {
  if (!node) return undefined
  const count = Number(value(child(node, 'ptCount')))
  if (!Number.isInteger(count) || count < 1 || count > 200) return undefined
  const points = children(node, CHART, 'pt'), result: string[] = []
  if (points.length !== count) return undefined
  for (const point of points) {
    const index = point.hasAttribute('idx') ? Number(point.getAttribute('idx')) : NaN, content = child(point, 'v')?.textContent
    if (!Number.isInteger(index) || index < 0 || index >= count || result[index] !== undefined || content == null) return undefined
    result[index] = content
  }
  return result.length === count && Array.from({ length: count }, (_, index) => result[index]).every(entry => entry !== undefined) ? result : undefined
}

function numberFormat(node: Element | undefined, source?: string, fallback?: string) {
  const explicit = xlsxChartNumberFormat(node?.getAttribute('formatCode'))
  const linked = !node || ['1', 'true', 'on'].includes(node.getAttribute('sourceLinked') ?? '')
  return linked ? source ?? explicit ?? fallback : explicit
}

/** Read-only projection: formulas are resolved against this exact package's current cells.
 * A reference that cannot be resolved never falls back to its potentially stale chart cache. */
export function inspectXlsxCharts(pkg: OfficePackage, sheet: Sheet, workbookSheets: Sheet[], readScalar: (cell: Element) => Scalar,
  readNumberFormat?: (cell: Element) => string | null | undefined): XlsxChartInspection[] {
  const drawings = children(sheet.xml.documentElement, NS.sheet, 'drawing')
  if (!drawings.length) return []
  const sheetData = new Map<string, { cells: Map<string, Element | null>; hiddenRows: Set<number>; hiddenColumns: Element[] }>()
  function sourceData(source: Sheet) {
    let data = sheetData.get(source.part)
    if (!data) {
      const cells = new Map<string, Element | null>()
      for (const cell of descendants(source.xml, NS.sheet, 'c')) { const ref = cell.getAttribute('r')?.toUpperCase() ?? ''; cells.set(ref, cells.has(ref) ? null : cell) }
      const hiddenRows = new Set(descendants(source.xml, NS.sheet, 'row').filter(row => ['1', 'true', 'on'].includes(row.getAttribute('hidden') ?? '')).map(row => Number(row.getAttribute('r'))))
      const hiddenColumns = descendants(source.xml, NS.sheet, 'col').filter(column => ['1', 'true', 'on'].includes(column.getAttribute('hidden') ?? ''))
      data = { cells, hiddenRows, hiddenColumns }
      sheetData.set(source.part, data)
    }
    return data
  }
  function readRange(formula: string, visibleOnly: boolean, formats?: NumberSource[]): { values: Scalar[]; sheet: string; range: string } {
    const match = /^=?\s*(?:'((?:[^']|'')+)'|([^'!\[\]:]+))!\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?\s*$/i.exec(formula)
    if (!match) return reject('图表引用不是可可靠读取的本工作簿连续 A1 范围；未使用旧图表缓存。')
    const name = (match[1]?.replace(/''/g, "'") ?? match[2]).toLocaleLowerCase()
    if (/[\[\]:]/.test(name)) return reject('外部或三维图表引用暂不支持；未使用旧图表缓存。')
    const matching = workbookSheets.filter(entry => entry.name.toLocaleLowerCase() === name)
    if (matching.length !== 1) return reject('图表引用的工作表无法唯一定位；未使用旧图表缓存。')
    const source = matching[0], first = coordinate(match[3], match[4]), last = coordinate(match[5] ?? match[3], match[6] ?? match[4])
    if (first.row > last.row || first.column > last.column || first.row !== last.row && first.column !== last.column || Math.max(last.row - first.row, last.column - first.column) >= 200) return reject('图表仅显示不超过 200 点的连续单行或单列数据。')
    const { cells, hiddenRows, hiddenColumns } = sourceData(source), values: Scalar[] = []
    for (let row = first.row; row <= last.row; row++) for (let column = first.column; column <= last.column; column++) {
      const ref = columnName(column) + row, cell = cells.get(ref)
      if (visibleOnly && (hiddenRows.has(row) || hiddenColumns.some(node => column >= Number(node.getAttribute('min')) && column <= Number(node.getAttribute('max'))))) return reject(`图表引用 ${source.name}!${ref} 的隐藏行列；此图表要求仅绘制可见数据，暂不猜测筛选后的图形。`)
      if (cell === null) return reject(`图表引用 ${source.name}!${ref} 存在重复单元格记录。`)
      if (cell?.getAttribute('t') === 'e') return reject(`图表引用 ${source.name}!${ref} 含公式错误；未使用旧图表缓存。`)
      if (cell && children(cell, NS.sheet, 'f').length && !children(cell, NS.sheet, 'v').length) return reject(`图表引用 ${source.name}!${ref} 的公式结果尚不可用；未使用旧图表缓存。`)
      const scalar = cell ? readScalar(cell) : null
      if (typeof scalar === 'number' && !Number.isFinite(scalar)) return reject(`图表引用 ${source.name}!${ref} 的数值无效。`)
      values.push(scalar)
      formats?.push(cell ? { format: xlsxChartNumberFormat(readNumberFormat?.(cell)), formula: !!children(cell, NS.sheet, 'f').length } : {})
    }
    const start = columnName(first.column) + first.row, end = columnName(last.column) + last.row
    return { values, sheet: source.name, range: start === end ? start : `${start}:${end}` }
  }
  const theme = new Map<string, string>()
  try {
    const main = pkg.main(), relations = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
    const themeId = pkg.parts[relations] && children(pkg.xml(relations).documentElement, NS.relationship, 'Relationship').find(node => node.getAttribute('Type') === `${NS.officeRelationship}/theme` && node.getAttribute('TargetMode') !== 'External')?.getAttribute('Id')
    const part = themeId && pkg.relationships(main).get(themeId)
    const colors = part && pkg.parts[part] && descendants(pkg.xml(part), NS.drawing, 'clrScheme')[0]
    if (colors) for (const node of children(colors, NS.drawing, '*')) {
      const color = children(node, NS.drawing, 'srgbClr')[0]?.getAttribute('val') ?? children(node, NS.drawing, 'sysClr')[0]?.getAttribute('lastClr')
      if (color && /^[0-9a-f]{6}$/i.test(color)) theme.set(node.localName, '#' + color)
    }
  } catch { /* Missing theme is a presentation fallback, not a data fallback. */ }
  function parse(part: string, item: XlsxChartInspection): NativeChartContent {
    const { sources, warnings } = item
    const root = pkg.xml(part).documentElement
    if (root.namespaceURI !== CHART || root.localName !== 'chartSpace') return reject('此图表格式暂不支持显示。')
    const chart = child(root, 'chart'), plot = child(chart, 'plotArea')
    if (!chart || !plot || child(root, 'externalData') || descendants(root, CHART, 'pivotSource').length || descendants(root, CHART, 'pivotFmts').length) return reject('外部数据或数据透视图表暂不支持显示。')
    const kinds = children(plot, CHART, '*').filter(node => /Chart$/.test(node.localName))
    if (kinds.length !== 1 || !['barChart', 'lineChart', 'pieChart', 'doughnutChart'].includes(kinds[0].localName)) return reject('暂不显示组合图、三维图或此特殊图表；原件图表保持不变。')
    const kind = kinds[0], chartType = kind.localName === 'barChart' ? 'bar' : kind.localName === 'lineChart' ? 'line' : kind.localName === 'pieChart' ? 'pie' : 'donut'
    const grouping = value(child(kind, 'grouping'))
    if (grouping && !['standard', 'clustered'].includes(grouping)) return reject('堆叠和百分比堆积图表暂不支持显示。')
    if (['logBase', 'trendline', 'errBars', 'upDownBars', 'hiLowLines', 'view3D'].some(name => descendants(root, CHART, name).length) || descendants(kind, CHART, 'smooth').some(node => enabled(node)) || descendants(kind, CHART, 'explosion').some(node => Number(value(node)) !== 0)) return reject('此图表包含尚未支持的轴、趋势线、平滑或数据效果。')
    const axes = children(plot, CHART, '*').filter(node => /^(cat|val|date|ser)Ax$/.test(node.localName))
    const categoryAxis = axes.find(node => node.localName === 'catAx'), valueAxis = axes.find(node => node.localName === 'valAx')
    if (child(valueAxis, 'dispUnits')) return reject('图表数值轴使用千、万等显示单位，当前图表面板尚不能准确呈现该单位；原件图表保持不变。')
    const horizontal = chartType === 'bar' && value(child(kind, 'barDir')) === 'bar'
    if (axes.length > 2 || axes.filter(node => node.localName === 'valAx').length > 1 || axes.some(node => ['dateAx', 'serAx'].includes(node.localName)) || axes.some(node => value(child(child(node, 'scaling'), 'orientation')) === 'maxMin' && !(horizontal && node === categoryAxis))) return reject('日期轴、次轴或逆序数值轴暂不支持显示。')
    if (chartType === 'bar' || chartType === 'line') {
      const ids = children(kind, CHART, 'axId').map(value)
      if (!categoryAxis || !valueAxis || ids.length !== 2 || ids.some(id => !id) || new Set(ids).size !== 2 || !axes.every(axis => ids.includes(value(child(axis, 'axId'))))) return reject('图表轴关系不完整，暂不猜测其坐标含义。')
    }
    const visibleOnly = enabled(child(chart, 'plotVisOnly'), true), blanks = value(child(chart, 'dispBlanksAs')) ?? 'gap'
    function values(node: Element | undefined, numeric: boolean, role: XlsxChartDataSource['role'], seriesIndex?: number, formats?: NumberSource[]): Array<string | number> {
      if (!node || child(node, 'multiLvlStrRef')) return reject('多层分类或缺失的图表数据暂不支持显示。')
      const references = children(node, CHART, '*').filter(entry => ['strRef', 'numRef'].includes(entry.localName)), literals = children(node, CHART, '*').filter(entry => ['strLit', 'numLit'].includes(entry.localName))
      let raw: Scalar[], cached: string[] | undefined, fromWorksheet = false
      if (references.length === 1 && literals.length === 0) {
        const reference = references[0], formula = child(reference, 'f')?.textContent?.trim()
        if (!formula) return reject('图表引用缺少公式；未使用旧图表缓存。')
        const current = readRange(formula, visibleOnly, formats)
        sources.push({ role, ...(seriesIndex === undefined ? {} : { seriesIndex }), origin: 'worksheet', formula, sheet: current.sheet, range: current.range })
        raw = current.values; fromWorksheet = true
        cached = cache(child(reference, numeric ? 'numCache' : 'strCache') ?? child(reference, 'numCache'))
      } else if (literals.length === 1 && references.length === 0) {
        const fixed = cache(literals[0])
        if (!fixed) return reject('图表内固定数据不完整。')
        const format = xlsxChartNumberFormat(child(literals[0], 'formatCode')?.textContent)
        formats?.push(...fixed.map(() => ({ format })))
        raw = fixed; sources.push({ role, ...(seriesIndex === undefined ? {} : { seriesIndex }), origin: 'literal' })
      } else return reject('图表数据包含无法唯一解释的引用；未使用旧图表缓存。')
      const normalized = raw.map(item => {
        if (!numeric) return text(item === null ? '' : typeof item === 'boolean' ? item ? 'TRUE' : 'FALSE' : String(item))
        if (item === null || item === '') { if (blanks === 'zero') return 0; return reject('数值系列含空白点，当前图表无法可靠显示其间断；未使用旧缓存补点。') }
        if (fromWorksheet && typeof item !== 'number' || !Number.isFinite(Number(item))) return reject('数值系列含文本、日期或非数值结果，暂不猜测其绘图值。')
        return Number(item)
      })
      if (!normalized.length || normalized.length > 200) return reject('图表数据点数量超出显示范围。')
      if (cached && JSON.stringify(cached.map(item => numeric ? Number(item) : item)) !== JSON.stringify(normalized)) warnings.push('原件图表缓存与当前工作表不同，已使用当前工作表值。')
      return normalized
    }
    function label(node: Element | undefined, role: 'title' | 'seriesName', seriesIndex?: number) {
      if (!node) return ''
      const direct = child(node, 'v'), rich = child(node, 'rich')
      if (direct) { sources.push({ role, ...(seriesIndex === undefined ? {} : { seriesIndex }), origin: 'literal' }); return text(direct.textContent ?? '') }
      if (rich) {
        sources.push({ role, origin: 'literal' })
        const paragraphs = children(rich, NS.drawing, 'p')
        const content = (paragraphs.length ? paragraphs : [rich]).map(paragraph => descendants(paragraph, NS.drawing, '*')
          .map(entry => entry.localName === 'br' ? '\n' : entry.localName === 't' ? entry.textContent ?? '' : '').join('')).join('\n')
        return text(content, role === 'title' ? 1000 : 500)
      }
      const content = values(node, false, role, seriesIndex)
      if (content.length !== 1) return reject('图表标题或系列名称没有唯一文本。')
      return String(content[0])
    }
    function color(source: Element, index: number) {
      const shape = child(source, 'spPr'), solid = shape && children(shape, NS.drawing, 'solidFill')[0], rgb = solid && children(solid, NS.drawing, 'srgbClr')[0], scheme = solid && children(solid, NS.drawing, 'schemeClr')[0]
      if (solid && descendants(solid, NS.drawing, '*').length > 1 || shape && !solid) warnings.push('图表的渐变、线型与颜色效果按统一基础样式显示。')
      const hex = rgb?.getAttribute('val')
      return hex && /^[0-9a-f]{6}$/i.test(hex) ? '#' + hex : theme.get(scheme?.getAttribute('val') ?? `accent${index % 6 + 1}`) ?? palette[index % palette.length]
    }
    const sourceSeries = children(kind, CHART, 'ser')
    if (!sourceSeries.length || sourceSeries.length > 20 || (chartType === 'pie' || chartType === 'donut') && sourceSeries.length !== 1) return reject('图表系列数量不受支持。')
    const order = (source: Element) => Number(value(child(source, 'order')))
    if (sourceSeries.every(source => Number.isFinite(order(source)))) sourceSeries.sort((a, b) => order(a) - order(b))
    let labels: string[] | undefined
    const formats: NumberSource[][] = sourceSeries.map(() => [])
    const series = sourceSeries.map((source, index) => {
      const points = values(child(source, 'val'), true, 'values', index, formats[index]) as number[]
      const categorySource = child(source, 'cat')
      if (categorySource) {
        const categories = values(categorySource, false, 'categories', index).map(String)
        if (labels && JSON.stringify(labels) !== JSON.stringify(categories)) return reject('图表系列之间的分类或数据点数量不一致。')
        labels ??= categories
      }
      const name = label(child(source, 'tx'), 'seriesName', index) || `系列 ${index + 1}`
      return { id: `series-${index}`, name, color: color(source, index), points: points.map((point, category) => ({ id: `point-${index}-${category}`, categoryId: `category-${category}`, value: point })) }
    }) satisfies NativeChartSeries[]
    // The category axis is shared. Number it only when no series supplies labels.
    const categories = (labels ?? series[0].points.map((_, point) => String(point + 1))).map((label, index) => ({ id: `category-${index}`, label }))
    if (series.some(entry => entry.points.length !== categories.length)) return reject('图表系列之间的分类或数据点数量不一致。')
    if (valueAxis) {
      const codes = formats.flat().map(source => source.format)
      const common = codes.every(code => code === codes[0]) ? codes[0] : undefined
      const axisFormat = numberFormat(child(valueAxis, 'numFmt'), common)
      if (axisFormat) item.valueAxisFormat = axisFormat
      const chartLabels = child(child(kind, 'dLbls'), 'numFmt')
      series.forEach((entry, index) => {
        const labels = child(child(sourceSeries[index], 'dLbls'), 'numFmt') ?? chartLabels
        entry.points.forEach((point, pointIndex) => {
          const source = formats[index][pointIndex]
          const code = numberFormat(labels, source.format, axisFormat)
          const display = code && xlsxNumberDisplay(point.value, code, source.formula)
          if (display !== undefined) (item.pointLabels ??= {})[point.id] = display
        })
      })
    }
    if (horizontal && value(child(child(categoryAxis, 'scaling'), 'orientation')) !== 'maxMin') { categories.reverse(); series.forEach(entry => entry.points.reverse()) }
    const title = label(child(child(chart, 'title'), 'tx'), 'title'), legend = child(chart, 'legend'), legendPosition = value(child(legend, 'legendPos')) ?? 'r'
    const style = { backgroundColor: '#ffffff', backgroundOpacity: 1, fontFamily: 'Microsoft YaHei, Noto Sans SC, sans-serif', fontSize: 20, textColor: '#1f2937', showLegend: !!legend,
      legendPosition: legendPosition === 'l' ? 'left' as const : legendPosition === 'b' ? 'bottom' as const : legendPosition === 't' ? 'top' as const : 'right' as const,
      showDataLabels: descendants(kind, CHART, 'showVal').some(node => enabled(node)) || (chartType === 'pie' || chartType === 'donut') && descendants(kind, CHART, 'showPercent').some(node => enabled(node)) }
    if (descendants(kind, CHART, 'dPt').length || descendants(root, CHART, 'manualLayout').length || enabled(child(kind, 'varyColors')) && chartType === 'bar') warnings.push('独立数据点样式与手动布局按统一图表样式显示。')
    if (chartType === 'pie' || chartType === 'donut') {
      if (series[0].points.some(point => point.value < 0) || !series[0].points.some(point => point.value > 0)) return reject('饼图需包含至少一个正值，且不能有负值。')
      if (chartType === 'pie') return { chartType, title, categories, series: [series[0]], style }
      const holeSize = Number(value(child(kind, 'holeSize')) ?? 50)
      if (!Number.isFinite(holeSize) || holeSize < 10 || holeSize > 90) return reject('圆环图的内径超出可显示范围。')
      return { chartType, title, categories, series: [series[0]], style: { ...style, holeSize } }
    }
    const minimum = value(child(child(valueAxis, 'scaling'), 'min')), maximum = value(child(child(valueAxis, 'scaling'), 'max'))
    if (minimum !== undefined && !Number.isFinite(Number(minimum)) || maximum !== undefined && !Number.isFinite(Number(maximum)) || minimum !== undefined && maximum !== undefined && Number(minimum) >= Number(maximum)) return reject('图表数值轴边界无效。')
    return { chartType, title, categories, series, style: { ...style, showCategoryAxis: !enabled(child(categoryAxis, 'delete')), showValueAxis: !enabled(child(valueAxis, 'delete')), showGridLines: !!child(valueAxis, 'majorGridlines'),
      ...(horizontal ? { barDirection: 'horizontal' as const } : {}), ...(minimum === undefined ? {} : { valueMin: Number(minimum) }), ...(maximum === undefined ? {} : { valueMax: Number(maximum) }) } }
  }
  const result: XlsxChartInspection[] = []
  for (const [drawingIndex, drawing] of drawings.entries()) {
    const drawingId = drawing.getAttributeNS(NS.officeRelationship, 'id') ?? ''
    let drawingPart: string | undefined
    try {
      drawingPart = relationship(pkg, sheet.part, drawingId, 'drawing')
      const root = pkg.xml(drawingPart).documentElement
      if (root.namespaceURI !== DRAWING || root.localName !== 'wsDr') reject('工作表绘图格式暂不支持显示。')
      for (const [index, frame] of descendants(root, DRAWING, 'graphicFrame').entries()) {
        const references = descendants(frame, CHART, 'chart'), graphic = descendants(frame, NS.drawing, 'graphicData')[0]
        if (!references.length && !/chart/i.test(graphic?.getAttribute('uri') ?? '')) continue
        const reference = references[0], id = reference?.getAttributeNS(NS.officeRelationship, 'id') ?? '', properties = descendants(frame, DRAWING, 'cNvPr')[0]
        const item: XlsxChartInspection = { id: `${sheet.part}:${drawingId}:${properties?.getAttribute('id') ?? index}:${id}`, name: properties?.getAttribute('name') || `图表 ${result.length + 1}`, sheet: sheet.name, sheetPart: sheet.part, drawingPart, relationshipId: id, anchor: anchorOf(frame), status: 'unsupported', warnings: [], sources: [] }
        try {
          if (references.length !== 1) reject('此图表使用尚未支持的扩展或复合图表格式。')
          item.chartPart = relationship(pkg, drawingPart, id, 'chart')
          item.content = parse(item.chartPart, item); item.status = 'ready'
          item.warnings = [...new Set(item.warnings)]
        } catch (error) { item.message = error instanceof Error ? error.message : '图表无法可靠显示。'; item.content = undefined }
        result.push(item)
      }
    } catch (error) {
      result.push({ id: `${sheet.part}:${drawingId || drawingIndex}`, name: '工作表图表', sheet: sheet.name, sheetPart: sheet.part, drawingPart, relationshipId: drawingId, status: 'unsupported', message: error instanceof Error ? error.message : '工作表图表关系无法读取。', warnings: [], sources: [] })
    }
  }
  return result
}
