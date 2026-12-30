import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import type { XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { insertTableFigure, sourceTables, tableTextOverrides, type DataTable, type ExcelTableSource } from './htmlTableFigureSource'
import tableTrial from './tableTrial.js?raw'

function controls(analysis: HtmlSourceAnalysis, readingId: string) {
  const matches = analysis.nodes.flatMap(figure => {
    if (figure.name !== 'figure') return []
    const caption = figure.children.find(child => child.name === 'figcaption')
    if (!caption?.children.some(child => child.name === 'output' && child.attributes.for === readingId)) return []
    const title = caption.children.find(child => child.name === 'strong')
    const group = figure.children.find(child => child.name === 'div' && child.children.some(n => n.name === 'script'))
    const input = group?.children.find(child => child.name === 'label')?.children.find(child => child.name === 'input')
    const slider = group?.children.find(child => child.name === 'input' && child.attributes.type === 'range')
    const original = group?.children.find(child => child.name === 'span' && !child.attributes.role)
    const script = group?.children.find(child => child.name === 'script')?.contentSpan
    return title && input?.address && original && script
      ? [{ title, input, slider, original, script, code: analysis.source.slice(script.from, script.to).trimEnd() }] : []
  })
  return matches.length === 1 ? matches[0] : undefined
}

function inside(analysis: HtmlSourceAnalysis, node: HtmlSourceNode) {
  return node.contentSpan ? analysis.source.slice(node.contentSpan.from, node.contentSpan.to) : undefined
}

/** Compare two ordinary generated figures, then patch the author's source spans.
 * The trial script checks every target before each input, so a conflicting
 * trial value must leave the old cells, controls and lookup series together. */
export function refreshTrialFigure(analysis: HtmlSourceAnalysis, table: DataTable, base: ExcelTableSource,
  next: DataTable, series: XlsxTrialSeries) {
  const { options, trial, coordinates } = base
  if (!trial) throw new Error('当前表格没有关联的试算输入。')
  const keep = (where: string) => ({
    source: analysis.source, changes: 0, rows: base.rows, trial,
    conflicts: [where + '已变化，已保留整组试算'],
  })
  const tableId = table.node?.attributes.id
  const readingId = table.cells?.[options.reading]?.[options.value]?.attributes.id
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i])
  if (!coordinates || !next.coordinates || !same(coordinates.rows, next.coordinates.rows)
      || !same(coordinates.columns, next.coordinates.columns) || series.input !== trial.input)
    return keep('原选区的可见行列或试算输入')
  if (!tableId || !readingId || table.issue || !table.cells || table.headers !== options.headers
      || table.cells.length !== base.rows.length || table.cells.some((row, r) => row.length !== base.rows[r].length))
    return keep('网页表格结构或读数')
  const ids = new Map<string, number>()
  for (const { attributes: { id } } of analysis.nodes) if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  const current = controls(analysis, readingId)
  if (!current || ids.get(tableId) !== 1 || ids.get(readingId) !== 1) return keep('网页表格或试算控件')

  function generated(data: DataTable, points: XlsxTrialSeries) {
    const page = new HtmlSourceAnalysis(insertTableFigure(new HtmlSourceAnalysis(''), data, options, tableId, points, readingId))
    const result = controls(page, readingId!)!
    return { page, ...sourceTables(page)[0], ...result, call: result.code.slice(tableTrial.trim().length) }
  }
  const before = generated({ ...base, headers: options.headers }, trial)
  const after = generated(next, series)
  const overrides = tableTextOverrides(analysis)
  const edits: { from: number; to: number; text: string }[] = []
  function update(node: HtmlSourceNode, old: HtmlSourceNode, fresh: HtmlSourceNode) {
    const span = node.contentSpan
    if (!span || overrides.get(span.from) === span.to) return false
    const previous = inside(before.page, old), replacement = inside(after.page, fresh)!
    const actual = inside(analysis, node)
    if (actual === replacement) return true
    if (actual !== previous) return false
    edits.push({ ...span, text: replacement })
    return true
  }
  const conflicts: string[] = []
  const rows = after.rows
  const previousLinks = new Set(trial.cells.map(item => item.cell))
  const nextLinks = new Set(series.cells.map(item => item.cell))
  const autoValueId = /^value-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
  // Labelled trial attachments put a changing header's value in a hidden
  // span, alongside the independent, reader-facing column name.
  const linkedSlot = (cell: HtmlSourceNode) => cell.name === 'th'
    ? cell.children.find(n => n.name === 'span' && n.attributes.id && Object.hasOwn(n.attributes, 'hidden')) ?? cell
    : cell
  for (const [r, row] of table.cells.entries()) {
    for (const [c, cell] of row.entries()) {
      const node = linkedSlot(cell), old = linkedSlot(before.cells![r][c]), fresh = linkedSlot(after.cells![r][c])
      const location = `第 ${r + 1} 行第 ${c + 1} 列`
      const ref = cellName({ row: coordinates.rows[r], column: coordinates.columns[c] })
      const wasLinked = previousLinks.has(ref)
      const target = wasLinked || nextLinks.has(ref)
      if (!target && before.rows[r][c] === rows[r][c]) continue
      // A regenerated constant has a random id. When a formula returns,
      // the cell can already carry the exact id required by its new script.
      const id = wasLinked ? old.attributes.id : fresh.attributes.id
      if (target && (!id || node.name !== old.name || old.name !== fresh.name)) return keep(location + '的关联')
      if (target && !old.attributes.id && node.attributes.id === undefined && !ids.has(id) && node.address) {
        // A former constant has become a formula. Use the same ordinary id
        // the generator assigned to the new script's target.
        const attr = parseHtmlStartTag(after.page.source, fresh.address!.from)!.attributes.find(a => a.name === 'id')!.valueSpan!
        const at = node.address.from + 1 + node.name.length
        edits.push({ from: at, to: at, text: ` id="${after.page.source.slice(attr.start, attr.end)}"` })
      } else if (target && !wasLinked && node.address && node.attributes.id && node.attributes.id !== readingId
          && autoValueId.test(node.attributes.id) && old.attributes.id && autoValueId.test(old.attributes.id)
          && ids.get(node.attributes.id) === 1 && fresh.attributes.id && !ids.has(fresh.attributes.id)
          && analysis.source.indexOf(node.attributes.id) === analysis.source.lastIndexOf(node.attributes.id)) {
        // Constants receive a random value-<uuid> id during insertion. Replace it
        // only when unreferenced elsewhere and upgrading to a live formula target.
        const currentAttr = parseHtmlStartTag(analysis.source, node.address.from)!.attributes.find(a => a.name === 'id')?.valueSpan
        const freshAttr = parseHtmlStartTag(after.page.source, fresh.address!.from)!.attributes.find(a => a.name === 'id')?.valueSpan
        if (!currentAttr || !freshAttr) return keep(location + '的关联')
        edits.push({ from: currentAttr.start, to: currentAttr.end, text: after.page.source.slice(freshAttr.start, freshAttr.end) })
      } else if (target && (node.attributes.id !== id || ids.get(id) !== 1)) return keep(location + '的关联')
      if (!update(node, old, fresh)) {
        if (target) return keep(location)
        conflicts.push(location)
        rows[r][c] = before.rows[r][c]
      }
    }
  }
  // A custom caption is independent. The offline handler likewise changes
  // the caption only while it follows the original header.
  if (inside(before.page, before.title) !== inside(after.page, after.title))
    update(current.title, before.title, after.title)
  if (!update(current.original, before.original, after.original)) return keep('试算原值说明')
  for (const field of ['input', 'slider'] as const) {
    const control = current[field]
    if (!control?.address) continue
    const input = parseHtmlStartTag(analysis.source, control.address.from)
    for (const name of ['min', 'max', 'value']) {
      const attr = input?.attributes.find(a => a.name === name)
      const value = after.input.attributes[name]
      if (attr?.decodedValue === value) continue
      if (field === 'input' && name === 'value' && current.slider && attr?.decodedValue !== before.input.attributes.value) {
        const start = Number(attr?.decodedValue)
        if (Number.isSafeInteger(start) && start >= series.minimum && start <= series.maximum) continue
      }
      if (!attr?.valueSpan || attr.decodedValue !== before.input.attributes[name]) return keep('试算输入或范围')
      edits.push({ from: attr.valueSpan.start, to: attr.valueSpan.end, text: value })
    }
  }
  // Only the invocation carries workbook data. Keep the surrounding script
  // and all unrelated markup, including authored styles and layout.
  if (!current.code.endsWith(after.call)) {
    if (!current.code.endsWith(before.call)) return keep('试算数据')
    const to = current.script.from + current.code.length
    edits.push({ from: to - before.call.length, to, text: after.call })
  }
  let source = analysis.source
  for (const edit of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.text + source.slice(edit.to)
  return { source, changes: edits.length, conflicts, rows, trial: series }
}
