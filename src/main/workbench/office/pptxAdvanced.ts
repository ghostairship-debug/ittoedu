import { UserFacingError } from '../../../shared/errors'
import { columnName } from '../../../shared/workbench/xlsxCoordinates'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { address, editXlsx, inspectXlsx, recalculateXlsx, sheets } from './xlsxContent'
import type { OfficeRequest, PptxAdvancedEdit, PptxAnimationInspection, PptxChartInspection, PptxObjectEdit } from '../../../shared/workbench/officeFiles'

const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const behaviorKinds = new Set(['anim', 'animClr', 'animEffect', 'animMotion', 'animRot', 'animScale', 'set'])
const behaviorOf = (node: Element) => {
  const parent = node.parentNode as Element | null, owner = parent?.parentNode as Element | null
  return parent?.namespaceURI === NS.slide && parent.localName === 'cBhvr' && owner?.namespaceURI === NS.slide && behaviorKinds.has(owner.localName) ? owner : null
}
export function inspectAnimations(pkg: OfficePackage, part: string): PptxAnimationInspection[] {
  return descendants(pkg.xml(part), NS.slide, 'cTn').map(node => {
    const owner = behaviorOf(node)
    return { id: node.getAttribute('id') ?? '', duration: node.getAttribute('dur') ?? '', kind: owner?.localName ?? 'container',
      shapeIds: owner ? descendants(owner, NS.slide, 'spTgt').map(target => target.getAttribute('spid') ?? '') : [],
      editable: Boolean(owner && node.getAttribute('id')) }
  })
}
export function editAnimationTiming(pkg: OfficePackage, part: string, edit: Extract<PptxAdvancedEdit, { type: 'animationTiming' }>) {
  const nodes = descendants(pkg.xml(part), NS.slide, 'cTn').filter(node => node.getAttribute('id') === edit.timingId)
  if (nodes.length !== 1 || !behaviorOf(nodes[0])) throw new Error('动画目标不是唯一的可修改行为；请沿用 inspect 中 editable 的 timingId')
  if (nodes[0].getAttribute('dur') !== String(edit.durationMs)) {
    nodes[0].setAttribute('dur', String(edit.durationMs)); pkg.write(part)
  }
}
function chartPart(pkg: OfficePackage, slidePart: string, object: Element): string | undefined {
  const refs = descendants(object, CHART, 'chart')
  if (refs.length !== 1) return undefined
  return pkg.relationships(slidePart).get(refs[0].getAttributeNS(NS.officeRelationship, 'id') ?? '')
}
function workbookPart(pkg: OfficePackage, part: string): string | undefined {
  const data = descendants(pkg.xml(part), CHART, 'externalData')[0]
  return data ? pkg.relationships(part).get(data.getAttributeNS(NS.officeRelationship, 'id') ?? '') : undefined
}
function seriesPoints(source?: Element) {
  const cache = source && (children(source, CHART, 'numLit')[0] ?? descendants(source, CHART, 'numCache')[0])
  const points: Array<{ index: number; value: number }> = []
  if (!cache) return { points }
  const declared = Number(children(cache, CHART, 'ptCount')[0]?.getAttribute('val'))
  let count = Number.isSafeInteger(declared) ? declared : 0
  for (const point of children(cache, CHART, 'pt')) {
    const index = Number(point.getAttribute('idx')?.trim() || NaN)
    if (!Number.isSafeInteger(index) || index < 0) continue
    count = Math.max(count, index + 1)
    const text = children(point, CHART, 'v')[0]?.textContent?.trim()
    if (!text || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) continue
    const value = Number(text)
    if (Number.isFinite(value)) points.push({ index, value })
  }
  return { points, count: count > points.length ? count : undefined }
}

// Auto-scaled bars exaggerate small differences. Track ownership on the axis,
// so crossing zero later won't clip a bar or reset another author's scale.
const baselineUri = 'urn:guoling:pptx:zero-baseline'
function zeroBaseline(xml: Document, creating = false) {
  const bars = descendants(xml, CHART, 'barChart')
  const axes = descendants(xml, CHART, 'valAx')
  if (bars.length !== 1 || axes.length !== 1) return
  const scale = children(axes[0], CHART, 'scaling')[0]
  if (!scale) return
  const bounds = children(scale, CHART, '*').filter(node => node.localName === 'min' || node.localName === 'max')
  if (bounds.length > 1 || bounds.some(node => node.getAttribute('val') !== '0')) return
  let extensions = children(scale, CHART, 'extLst')[0]
  if (creating) {
    extensions ??= scale.appendChild(xml.createElementNS(CHART, 'c:extLst'))
    const marker = extensions.appendChild(xml.createElementNS(CHART, 'c:ext'))
    marker.setAttribute('uri', baselineUri)
    marker.appendChild(xml.createElementNS(baselineUri, 'gl:zeroBaseline'))
  } else if (!extensions || !children(extensions, CHART, 'ext').some(node => node.getAttribute('uri') === baselineUri)) return
  const points = children(bars[0], CHART, 'ser').flatMap(series => seriesPoints(children(series, CHART, 'val')[0]).points)
  const end = points.every(p => p.value >= 0) ? 'min' : points.every(p => p.value <= 0) ? 'max' : undefined
  if (end === bounds[0]?.localName) return
  if (bounds.length) scale.removeChild(bounds[0])
  if (end) {
    const bound = xml.createElementNS(CHART, 'c:' + end)
    bound.setAttribute('val', '0')
    scale.insertBefore(bound, extensions)
  }
}

export function setGeneratedBarBaselines(pkg: OfficePackage) {
  for (const part of Object.keys(pkg.parts).filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name))) {
    const chart = pkg.xml(part)
    if (!descendants(chart, CHART, 'barChart').length) continue
    zeroBaseline(chart, true)
    pkg.write(part)
  }
}
// PptxGenJS wraps even a flat list in multiLvlStrCache. Don't combine multiple levels by point index.
function flatCategories(series: Element) {
  const cat = children(series, CHART, 'cat')[0]
  return cat && descendants(cat, CHART, 'lvl').length <= 1 ? cat : undefined
}

export function inspectChart(pkg: OfficePackage, slidePart: string, object: Element): PptxChartInspection | undefined {
  const part = chartPart(pkg, slidePart, object)
  if (!part || !pkg.parts[part]) return undefined
  const xml = pkg.xml(part)
  return { part, partVersion: pkg.partVersion(part), embeddedWorkbook: workbookPart(pkg, part),
    series: descendants(xml, CHART, 'ser').map(series => {
      const index = Number(children(series, CHART, 'idx')[0]?.getAttribute('val')?.trim() || NaN)
      const tx = children(series, CHART, 'tx')[0]
      const name = tx ? descendants(tx, CHART, 'v')[0]?.textContent ?? '' : ''
      const data = seriesPoints(children(series, CHART, 'val')[0])
      const result: PptxChartInspection['series'][number] = { index, name, values: data.points }
      if (data.count) result.pointCount = data.count
      const cat = flatCategories(series)
      const labels = cat ? descendants(cat, CHART, 'pt') : []
      if (labels.length) {
        const categories = Array<string>(Math.max(labels.length, data.points.length)).fill('')
        for (const point of labels) {
          const slot = Number(point.getAttribute('idx')?.trim() || NaN)
          if (Number.isSafeInteger(slot) && slot >= 0 && slot < categories.length)
            categories[slot] = children(point, CHART, 'v')[0]?.textContent ?? ''
        }
        result.categories = categories
      }
      const x = children(series, CHART, 'xVal')[0], y = children(series, CHART, 'yVal')[0]
      if (x || y) {
        const horizontal = seriesPoints(x), vertical = seriesPoints(y)
        result.xValues = horizontal.points
        result.yValues = vertical.points
        if (horizontal.count) result.xPointCount = horizontal.count
        if (vertical.count) result.yPointCount = vertical.count
      }
      return result
    }).filter(series => Number.isSafeInteger(series.index) && series.index >= 0) }
}
function chartError(message: string) {
  return new UserFacingError('图表未更新', message, '请核对图表和内嵌表，当前输入已保留。')
}
function rangeCell(formula: string, index: number): { sheet: string; cell: string } {
  const match = /^(?:'((?:[^']|'')+)'|([^'!\[\]]+))!\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/i.exec(formula.trim())
  if (!match) throw chartError('图表数据引用不是本地连续单行或单列范围，原件未修改')
  const col = (text: string) => [...text.toUpperCase()].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0)
  const firstCol = col(match[3]), firstRow = Number(match[4]), lastCol = col(match[5] ?? match[3]), lastRow = Number(match[6] ?? match[4])
  if (lastCol < firstCol || lastRow < firstRow || firstCol !== lastCol && firstRow !== lastRow
    || lastCol > 16384 || lastRow > 1048576 || index > Math.max(lastCol - firstCol, lastRow - firstRow))
    throw chartError('图表数据点超出可安全定位的范围，原件未修改')
  let column = firstCol + (firstCol === lastCol ? 0 : index), name = ''
  for (; column > 0; column = Math.floor((column - 1) / 26)) name = String.fromCharCode(65 + (column - 1) % 26) + name
  return { sheet: (match[1] ?? match[2]).replace(/''/g, "'"), cell: name + (firstRow + (firstRow === lastRow ? 0 : index)) }
}
// One chart per generated slide. Resolve its own workbook, independent of ZIP order.
export function finishGeneratedChartWorkbook(pkg: OfficePackage, slidePart: string,
  source: NonNullable<OfficeRequest<'pptx', 'create'>['slides'][number]['chart']>) {
  const chart = chartPart(pkg, slidePart, pkg.xml(slidePart).documentElement)
  const path = chart && workbookPart(pkg, chart)
  if (!path) throw new Error('生成的图表缺少内嵌工作簿。')
  const book = new OfficePackage(pkg.parts[path])
  const [sheet] = sheets(book)
  // PptxGenJS leaves A1 blank and can rename series such as X-Axis in the sheet.
  const headers = source.categoryHeader === undefined ? [] : [source.categoryHeader, ...source.series.map(s => s.name)]
  const edits = headers.map((value, i) => ({ sheet: sheet.name, cell: columnName(i + 1) + '1', value }))
  // Empty labels are skipped by the shared string table but still counted in
  // worksheet indices. Restore the whole category column at its original rows.
  if (source.categories.includes('')) source.categories.forEach((value, i) =>
    edits.push({ sheet: sheet.name, cell: 'A' + (i + 2), value }))
  if (edits.length) editXlsx(book, { format: 'xlsx', operation: 'edit', edits })
  if (headers.length) {
    const table = [...book.relationships(sheet.part).values()].find(name => name.startsWith('xl/tables/'))
    if (table) {
      const xml = book.xml(table)
      descendants(xml, NS.sheet, 'tableColumn')[0].setAttribute('name', headers[0])
      xml.documentElement.setAttribute('ref', descendants(sheet.xml, NS.sheet, 'dimension')[0].getAttribute('ref')!)
      book.write(table)
    }
  }
  // PptxGenJS emits empty numeric cells for zero. Generated series are dense.
  for (const cell of descendants(sheet.xml, NS.sheet, 'c')) {
    if (cell.getAttribute('t') && cell.getAttribute('t') !== 'n') continue
    const value = children(cell, NS.sheet, 'v')[0]
    if (value?.textContent === '') { value.textContent = '0'; book.write(sheet.part) }
  }
  if (book.changed.size) pkg.setBinary(path, book.save())
}

// A different legend alone can be an author's own label. A permutation of
// named columns is observable even when the selected values are identical.
function reconcileLegend(xml: Document, book: ReturnType<typeof inspectXlsx>, selected?: Element) {
  const columns = descendants(xml, CHART, 'ser').flatMap(series => {
    const tx = children(series, CHART, 'tx')[0], val = children(series, CHART, 'val')[0]
    const ref = tx && children(tx, CHART, 'strRef')[0]
    const header = ref && children(ref, CHART, 'f')[0], name = ref && descendants(ref, CHART, 'v')[0]?.textContent
    const values = val && descendants(val, CHART, 'f')[0]
    if (!header || !name || !values) return []
    let cell: ReturnType<typeof rangeCell>
    try { cell = rangeCell(header.textContent ?? '', 0) } catch { return [] }
    const sheet = book.sheets.find(s => s.name.toLowerCase() === cell.sheet.toLowerCase())
    const actual = sheet?.cells.find(c => c.cell === cell.cell)?.value
    return [{ series, name, actual, cell, header, values }]
  })
  const changes = new Map<Element, string>()
  for (const column of columns) {
    if (column.name === column.actual || (selected && column.series !== selected)) continue
    const matches = columns.filter(c => c.actual === column.name)
    if (!matches.length && !columns.some(c => c.name === column.actual)) continue
    const conflict = () => chartError(`图例“${column.name}”对应的 ${column.cell.sheet}!${column.cell.cell} 已是“${column.actual}”，请核对内嵌表列顺序，原件未修改。`)
    if (selected || matches.length !== 1 || columns.filter(c => c.name === column.name).length !== 1) throw conflict()
    const next = matches[0]
    // Only move a complete column reference. Do not infer a data range
    // from a free-standing title, a header row alone or a different sheet.
    const range = (item: typeof column) => {
      const formula = item.values.textContent ?? ''
      const first = rangeCell(formula, 0)
      const col = item.cell.cell.replace(/\d+$/, '')
      if (first.sheet !== item.cell.sheet || first.cell.replace(/\d+$/, '') !== col) throw conflict()
      return formula.slice(formula.lastIndexOf('!') + 1).replace(/\$/g, '').replace(/[A-Z]+/gi, '#')
    }
    if (next.cell.sheet !== column.cell.sheet || range(next) !== range(column)
      || !columns.some(c => c.name === column.actual && c.name !== c.actual)) throw conflict()
    changes.set(column.header, next.header.textContent!)
    changes.set(column.values, next.values.textContent!)
  }
  for (const [field, formula] of changes) field.textContent = formula
}

// Read the workbook, never copy a stale chart back into it.
function refreshChartPoints(pkg: OfficePackage, part: string, xml: Document) {
  const embedded = workbookPart(pkg, part)
  if (!embedded || !pkg.parts[embedded] || !/\.xlsx$/i.test(embedded)) throw chartError('此图表没有可读取的内嵌工作簿。')
  const book = inspectXlsx(new OfficePackage(pkg.parts[embedded]))
  reconcileLegend(xml, book)
  const cells = new Map(book.sheets.map(sheet => [sheet.name.toLowerCase(), new Map(sheet.cells.map(cell => [cell.cell, cell.value]))]))
  const updates = new Map<Element, string>()
  for (const series of descendants(xml, CHART, 'ser')) {
    if (children(series, CHART, 'cat').length && !flatCategories(series))
      throw chartError('多级分类暂不能按单列刷新，已保留原图。')
    for (const field of children(series, CHART, '*')) {
      if (!['cat', 'val', 'xVal', 'yVal'].includes(field.localName)) continue
      const ref = children(field, CHART, '*').find(child => ['strRef', 'numRef', 'multiLvlStrRef'].includes(child.localName))
      if (!ref) continue
      const formula = children(ref, CHART, 'f')[0]?.textContent ?? ''
      for (const point of descendants(ref, CHART, 'pt')) {
        const { sheet, cell } = rangeCell(formula, Number(point.getAttribute('idx')))
        const value = cells.get(sheet.toLowerCase())?.get(cell)
        const slot = children(point, CHART, 'v')[0]
        if (!slot || value == null || (ref.localName === 'numRef' && (typeof value !== 'number' || !Number.isFinite(value))))
          throw chartError(`无法用内嵌表 ${sheet}!${cell} 刷新此图表，请先核对该格的值，已保留原图。`)
        updates.set(slot, String(value))
      }
    }
  }
  if (!updates.size) throw chartError('没有可从内嵌表刷新的图表数据点。')
  for (const [slot, value] of updates) slot.textContent = value
  zeroBaseline(xml)
  pkg.write(part)
}

export async function editChartValue(pkg: OfficePackage, slidePart: string, object: Element, edit: Extract<PptxObjectEdit, { type: 'chartValue' | 'chartRefresh' }>) {
  const part = chartPart(pkg, slidePart, object)
  if (!part || part !== edit.chartPart || pkg.partVersion(part) !== edit.chartVersion) throw chartError('图表身份或版本已改变，请重新读取原件')
  const xml = pkg.xml(part)
  if (edit.type === 'chartRefresh') return refreshChartPoints(pkg, part, xml)
  const matches = descendants(xml, CHART, 'ser').filter(series => Number(children(series, CHART, 'idx')[0]?.getAttribute('val')) === edit.series)
  const value = matches.length === 1 ? children(matches[0], CHART, edit.axis ? edit.axis + 'Val' : 'val')[0] : undefined
  if (!value) throw chartError('未定位到该数值系列。XY 散点图请按读取结果指定 axis 为 x 或 y，普通系列省略 axis。')
  const points = descendants(value, CHART, 'pt').filter(point => Number(point.getAttribute('idx')) === edit.point)
  const number = points.length === 1 ? children(points[0], CHART, 'v')[0] : undefined
  if (!number) throw chartError('图表数值点须已存在且唯一')
  const reference = children(value, CHART, 'numRef')[0]
  if (reference) {
    const formula = children(reference, CHART, 'f')[0]?.textContent ?? ''
    const target = rangeCell(formula, edit.point), embedded = workbookPart(pkg, part)
    if (!embedded || !pkg.parts[embedded] || !/\.xlsx$/i.test(embedded)) throw chartError('图表数据来自外链或不支持的工作簿，原件未修改')
    // Sharing a workbook or source cell needs a dependency-aware operation, not a partial cache update.
    for (const other of Object.keys(pkg.parts).filter(name => /\/charts\/[^/]+\.xml$/i.test(name) && name !== part)) {
      if (workbookPart(pkg, other) === embedded) throw chartError('多个图表共享该工作簿，当前单点操作不会只更新其中一个缓存')
    }
    const book = new OfficePackage(pkg.parts[embedded]), inspection = inspectXlsx(book)
    reconcileLegend(xml, inspection, matches[0])
    const key = ({ sheet, cell }: typeof target) => sheet.toLowerCase() + '!' + cell.toUpperCase()
    const formulas = new Map(inspection.sheets.flatMap(sheet => sheet.cells.filter(cell => cell.formula !== undefined)
      .map(cell => [key({ sheet: sheet.name, cell: cell.cell }), cell.value] as const)))
    if (Object.keys(book.parts).some(name => /\/externalLinks\//.test(name))) throw chartError('内嵌数据含外链依赖，当前操作保留原件并停止')
    if (formulas.has(key(target))) throw chartError(`图表数据点 ${target.sheet}!${target.cell} 是公式，请修改源输入，不能用常数覆盖公式`)
    // A replacement workbook can keep the chart XML unchanged, even after rows move.
    // Compare only this point's linked sources. A customised legend is independent.
    const checkSource = (source: typeof target, cached: string, numeric: boolean) => {
      const sheet = inspection.sheets.find(s => s.name.toLowerCase() === source.sheet.toLowerCase())
      const actual = sheet?.cells.find(c => c.cell === source.cell)?.value
      if (numeric ? actual !== Number(cached) : String(actual ?? '') !== cached)
        throw chartError(`图表${numeric ? '数值' : '分类'}“${cached}”与内嵌表 ${source.sheet}!${source.cell} 的“${actual ?? ''}”不一致，请先核对数据来源，原件未修改`)
    }
    const cat = !edit.axis && flatCategories(matches[0])
    if (cat) {
      const ref = children(cat, CHART, '*').find(node => ['strRef', 'numRef', 'multiLvlStrRef'].includes(node.localName))
      const label = ref && descendants(ref, CHART, 'pt').find(pt => Number(pt.getAttribute('idx')) === edit.point)
      if (ref && label) {
        const source = rangeCell(children(ref, CHART, 'f')[0]?.textContent ?? '', edit.point)
        checkSource(source, children(label, CHART, 'v')[0]?.textContent ?? '', ref.localName === 'numRef')
      }
    }
    checkSource(target, number.textContent ?? '', true)
    editXlsx(book, { format: 'xlsx', operation: 'edit', edits: [{ sheet: target.sheet, cell: target.cell, value: edit.value }] })
    // The embedded workbook is a private copy. Recalculate it first, then
    // update only the chart caches whose formula results actually changed.
    let changed: (typeof target & { value: number | string | boolean })[] = []
    if (formulas.size) {
      const { calculation } = await recalculateXlsx(book)
      if (calculation.status !== 'complete' || calculation.values.some(item => item.error))
        throw chartError('内嵌表的关联公式未能完整重算，当前操作保留原件并停止')
      changed = calculation.values.filter(item => item.value !== formulas.get(key(item)))
    }
    const updates = new Map<Element, string>()
    const refs = [...descendants(xml, CHART, 'numRef'), ...descendants(xml, CHART, 'strRef')]
    if (changed.length) refs.push(...descendants(xml, CHART, 'multiLvlStrRef'))
    for (const ref of refs) {
      const otherFormula = children(ref, CHART, 'f')[0]?.textContent ?? ''
      let first: ReturnType<typeof rangeCell>, last: ReturnType<typeof rangeCell>
      try {
        first = rangeCell(otherFormula, 0)
        const end = otherFormula.split('!').at(-1)!.split(':').at(-1)!.replaceAll('$', '')
        last = { sheet: first.sheet, cell: address(end).name }
      } catch { throw chartError('图表含无法核对的其他数据引用，原件未修改') }
      const from = address(first.cell), to = address(last.cell)
      const contains = (point: typeof target) => {
        if (point.sheet.toLowerCase() !== first.sheet.toLowerCase()) return false
        const { row, column } = address(point.cell)
        return row >= from.row && row <= to.row && column >= from.column && column <= to.column
      }
      if (ref !== reference && contains(target)) throw chartError('该数据单元格被多个图表区域引用，当前单点操作不会遗漏其他缓存')
      const affected = changed.filter(contains)
      if (!affected.length) continue
      const slots = new Map<number, Element | undefined>()
      for (const point of descendants(ref, CHART, 'pt')) {
        const index = Number(point.getAttribute('idx')?.trim() || NaN)
        slots.set(index, slots.has(index) ? undefined : children(point, CHART, 'v')[0])
      }
      for (const item of affected) {
        const { row, column } = address(item.cell)
        const slot = slots.get(row - from.row + column - from.column)
        const numeric = ref.localName === 'numRef'
        if (!slot || (numeric ? typeof item.value !== 'number' : typeof item.value !== 'string'))
          throw chartError(`内嵌表 ${item.sheet}!${item.cell} 的结果无法对应唯一的同类型图表缓存，原件未修改`)
        if (!numeric && slot.textContent !== formulas.get(key(item)) && slot.textContent !== item.value)
          throw chartError(`图表标签与 ${item.sheet}!${item.cell} 的原值不同，请先确认手工标签，原件未修改`)
        updates.set(slot, String(item.value))
      }
    }
    for (const [slot, text] of updates) slot.textContent = text
    pkg.setBinary(embedded, book.save())
  } else if (!children(value, CHART, 'numLit').length) throw chartError('图表数值存储形式暂不支持')
  number.textContent = String(edit.value)
  zeroBaseline(xml)
  pkg.write(part)
}
