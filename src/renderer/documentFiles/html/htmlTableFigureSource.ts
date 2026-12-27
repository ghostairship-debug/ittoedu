import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { matchXlsxCoordinates, matchXlsxTableLabels, xlsxComparableCellText, xlsxDataStart, type XlsxTableCoordinates } from '../../../shared/workbench/xlsxTableMatch'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import drawTable from './tableFigure.js?raw'
import tableTrial from './tableTrial.js?raw'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import type { XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'

export interface DataTable {
  label: string
  rows: string[][]
  headers: number
  coordinates?: XlsxTableCoordinates
  node?: HtmlSourceNode
  cells?: HtmlSourceNode[][]
  issue?: string
}

function plain(node: HtmlSourceNode): string {
  return node.value ?? node.children.map(plain).join('')
}

export function sourceTables(analysis: HtmlSourceAnalysis): DataTable[] {
  // Parse source, never execute a page or read arbitrary frame contents in the editor.
  const tables: HtmlSourceNode[] = []
  function walk(nodes: HtmlSourceNode[]) {
    for (const node of nodes) {
      if (node.name === 'table' && node.address) tables.push(node)
      else if (node.name !== 'template' && node.name !== 'noscript') walk(node.children)
    }
  }
  walk(analysis.structure.roots)
  return tables.map((node, index) => {
    const sections = (name: string) => node.children.filter(n => n.name === name).flatMap(section => section.children.filter(n => n.name === 'tr'))
    const head = sections('thead')
    const cells = [...head, ...sections('tbody')].map(row => row.children.filter(c => c.name === 'td' || c.name === 'th'))
    const rows = cells.map(row => row.map(c => plain(c).trim()))
    const caption = node.children.find(n => n.name === 'caption')
    const name = (caption && plain(caption).trim()) || rows[0]?.slice(0, 3).filter(Boolean).join(' · ') || node.attributes['aria-label']
    const headers = head.length || (cells.length > 1 && cells[0].every(c => c.name === 'th') ? 1 : 0)
    const issue = cells.some(row => row.some(c => Number(c.attributes.colspan ?? 1) !== 1 || Number(c.attributes.rowspan ?? 1) !== 1))
      ? '请选取没有合并单元格的表格，或粘贴要比较的区域。' : undefined
    return { label: `网页表格 ${index + 1}${name ? ' · ' + name : ''}`, rows, headers, node, cells, issue }
  })
}

export interface FigureOptions { category: number; value: number; reading: number; headers: number; takeaway?: boolean; readerInputLabel?: string }

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function valueUnit(raw: string) {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([%％]?)$/i.exec(raw.trim())
  return match && Number.isFinite(Number(match[1])) ? !!match[2] : undefined
}

/** A normal HTML table is the only data source. The small script follows the selected cell
 * through DOM changes, and runs unchanged in standalone files without a workbench runtime. */
export function insertTableFigure(...args: Parameters<typeof prepareTableFigure>) {
  return prepareTableFigure(...args).source
}

export function prepareTableFigure(analysis: HtmlSourceAnalysis, table: DataTable, options: FigureOptions, importedId?: string,
  series?: XlsxTrialSeries, existingReadingId?: string) {
  const { source } = analysis
  const { node, cells, coordinates } = table
  const { category, value, reading, headers } = options
  if (table.issue) throw new Error(table.issue)
  const points = new Map(series?.cells.map(item => [item.cell, item.values]))
  const trials: Array<{ id: string; values: string[]; header: boolean }> = []
  const ids = new Map<string, string>()
  const rows = series && coordinates ? table.rows.map((row, r) => row.map((text, c) => {
    const ref = cellName({ row: coordinates.rows[r], column: coordinates.columns[c] })
    const values = points.get(ref)
    if (!values) return text
    const id = r === reading && c === value && existingReadingId ? existingReadingId : importedId + '-' + ref
    ids.set(`${r}:${c}`, id)
    trials.push({ id, values, header: r === headers - 1 && c === value })
    return values[series.original - series.minimum]
  })) : table.rows
  if (!rows.length || reading < headers || rows[reading]?.[value] === undefined || category === value)
    throw new Error('请分别选取分类、数值和读数。')
  let percent: boolean | undefined
  for (const [index, row] of rows.entries()) {
    if (index < headers) continue
    const unit = valueUnit(row[value] ?? '')
    if (unit === undefined || row[category] === undefined || (percent !== undefined && percent !== unit))
      throw new Error(`第 ${index + 1} 行第 ${value + 1} 列需要数字或同单位的百分数。`)
    percent = unit
  }
  const changes: { at: number; insert: string }[] = []
  function identify(element: HtmlSourceNode | undefined, tag: string) {
    const current = element?.attributes.id
    if (current) {
      if (analysis.nodes.filter(n => n.attributes.id === current).length !== 1) throw new Error('表格或读数的 id 重复，请选取唯一的目标。')
      return current
    }
    const id = tag + '-' + crypto.randomUUID()
    if (element?.address) {
      const at = element.address.from + 1 + element.name.length
      if (element.attributes.id === '') throw new Error('请先移除空白的 id 属性，或为它指定名称。')
      changes.push({ at, insert: ` id="${id}"` })
    }
    return id
  }
  const tableId = importedId && !node ? importedId : identify(node, 'table')
  const readingId = existingReadingId ?? ids.get(`${reading}:${value}`) ?? identify(cells?.[reading][value], 'value')
  // Each plotted value can be picked independently, including after a row
  // moves. Retain author ids and give unnamed cells a regular HTML id.
  for (let row = headers; row < rows.length; row++) {
    const key = `${row}:${value}`
    if (row === reading || ids.has(key)) continue
    const cell = cells?.[row][value]
    if (cell?.attributes.id === undefined) ids.set(key, identify(cell, 'value'))
  }
  const readerLabel = options.readerInputLabel?.trim()
  const address = (index: number) => cellName({ row: coordinates!.rows.at(index)!, column: coordinates!.columns.at(index)! })
  const trialOrigin = readerLabel && series && coordinates
    ? ` data-trial-table="${escape(tableId)}" data-trial-input="${escape(series.input)}" data-trial-range="${address(0)}:${address(-1)}"` : ''
  // A changing worksheet header is a live result. The figure already displays it.
  // Keep its source cell for recalculation, and give the reader a stable column label.
  const liveHeader = readerLabel && trials.find(item => item.header && item.values.some(v => v !== item.values[0]))
  let markup = ''
  if (!node) {
    const group = (tag: string, row: string[], index: number) => '<tr>' + row.map((v, i) => {
      const id = index === reading && i === value ? readingId : ids.get(`${index}:${i}`)
      if (liveHeader && id === liveHeader.id) {
        return `<th style="padding:.35em .8em;text-align:start;border-bottom:1px solid rgba(128,128,128,.25)"><span hidden id="${escape(id)}">${escape(v)}</span>${percent ? '百分比' : '数值'}</th>`
      }
      return `<${tag}${id ? ' id="' + escape(id) + '"' : ''} style="padding:.35em .8em;text-align:start;border-bottom:1px solid rgba(128,128,128,.25)">${escape(v)}</${tag}>`
    }).join('') + '</tr>'
    markup = `\n<table id="${escape(tableId)}" style="border-collapse:collapse;font-variant-numeric:tabular-nums">`
      + (headers ? '<thead>' + rows.slice(0, headers).map((row, i) => group('th', row, i)).join('') + '</thead>' : '')
      + '<tbody>' + rows.slice(headers).map((row, i) => group('td', row, i + headers)).join('\n') + '</tbody></table>'
  }
  const title = (headers && rows[headers - 1]?.[value]) || `第 ${value + 1} 列`
  const args = JSON.stringify([tableId, readingId, category, value, headers]).slice(1, -1).replaceAll('<', '\\u003c')
  const controls = series ? `
<div style="display:flex;align-items:center;gap:.8em;flex-wrap:wrap;margin-top:1.2em;font-variant-numeric:tabular-nums">
<label>${escape(readerLabel || '试算 ' + series.input)} <input type="number" min="${series.minimum}" max="${series.maximum}" step="1" value="${series.original}" style="width:5em;font:inherit;padding:.25em .4em"></label>
<span>原值 ${series.original}</span><button type="button" style="font:inherit;padding:.25em .65em;cursor:pointer">恢复原值</button>${options.takeaway ? '<a download="试算结果.txt" href="#">带走试算结果</a>' : ''}
<span role="status"></span>
${readerLabel ? `<input type="range" aria-label="调整${escape(readerLabel)}" min="${series.minimum}" max="${series.maximum}" step="1" value="${series.original}" style="width:100%;height:32px;margin:0;accent-color:var(--trial-accent,#07856e)">` : ''}
<script>${tableTrial.trim()}(${series.minimum},${series.maximum},${series.original},${JSON.stringify(trials).replaceAll('<', '\\u003c')});</script>
</div>` : ''
  const figure = `
<figure${trialOrigin} style="margin:1em 0;max-width:42em;padding:1em;border:1px solid rgba(128,128,128,.28);border-radius:.75em${trialOrigin ? ';--trial-color:#5383cc;--trial-accent:#07856e' : ''}">
<figcaption style="display:flex;gap:.6em;justify-content:space-between;align-items:baseline;flex-wrap:wrap;margin-bottom:1em"><strong>${escape(title)}</strong><output for="${escape(readingId)}" style="font-weight:650;font-variant-numeric:tabular-nums"></output></figcaption>
<div style="display:grid;grid-template-columns:minmax(3em,auto) minmax(3em,1fr) auto;align-items:center;gap:.65em 1em"></div>
<script>${drawTable.trim()}(${args});</script>${controls}
</figure>\n`
  const body = node ? undefined : analysis.nodes.find(n => n.name === 'body')
  const at = node?.address?.to ?? body?.contentSpan?.to ?? body?.address?.to ?? source.length
  changes.push({ at, insert: markup + figure })
  const next = changes.sort((a, b) => b.at - a.at).reduce((s, { at, insert }) => s.slice(0, at) + insert + s.slice(at), source)
  // Cell ids may have been inserted before the figure. The suffix after it is unchanged.
  return { source: next, figureStart: next.length - (source.length - at) - figure.length + figure.indexOf('<figure') }
}

export interface ExcelTableSource {
  id: string
  label: string
  /** Last values written by the workbench, in the original row and column order. */
  rows: string[][]
  coordinates?: XlsxTableCoordinates
  options: FigureOptions
  trial?: XlsxTrialSeries
}

/** Explicit text overrides own their source spans, unlike style or position edits. */
export function tableTextOverrides(analysis: HtmlSourceAnalysis) {
  const locator = createHtmlSourceLocator(analysis.source)
  const overridden = new Map<number, number>()
  for (const [authorKey, record] of Object.entries(analysis.authoring.authoringRecords)) {
    if (record.overrides.text === undefined) continue
    const span = locator.locateAuthorRecord(record, authorKey)?.valueSpan
    if (span) overridden.set(span.start, span.end)
  }
  return overridden
}

/** Only changed Excel values have write intent. Never replace a table, its caption, or its sibling figure. */
export function refreshTableCells(analysis: HtmlSourceAnalysis, table: DataTable, base: ExcelTableSource, next: string[][],
  coordinates?: XlsxTableCoordinates) {
  const cells = table.cells
  const { category, value, headers } = base.options
  if (!cells || table.issue || table.headers !== headers || !next.length)
    throw new Error('原选区或网页表格结构已变化，已保留当前稿。请重新选择数据。')
  const id = table.node?.attributes.id
  if (id && analysis.nodes.filter(node => node.attributes.id === id).length !== 1)
    throw new Error('网页中有多个相同标识的表格或元素，无法确定刷新目标。')
  const conflicts = new Set<string>()
  const start = xlsxDataStart(headers, base.coordinates, coordinates)
  const columns = headers
    ? matchXlsxTableLabels('表头', base.rows[headers - 1], table.rows[headers - 1], next[start - 1], conflicts)
    : matchXlsxCoordinates('列', base.coordinates?.columns, coordinates?.columns, conflicts)
  const key = columns[category]
  if (key && (key.target !== category || columns.some((column, i) => column && (i === value) !== (column.target === value))))
    throw new Error('网页中作图使用的列已移动，请核对分类列和数值列后重新作图。')
  const labels = (rows: string[][], column: number, offset = headers) => rows.slice(offset).map(row => row[column] ?? '')
  const records = key ? matchXlsxTableLabels('分类', labels(base.rows, category), labels(table.rows, key.target), labels(next, key.source, start), conflicts) : []
  const overridden = tableTextOverrides(analysis)
  const rows = base.rows.map(row => [...row])
  const changes: { from: number; to: number; text: string }[] = []
  for (const [i, record] of records.entries()) {
    if (!record) continue
    const r = record.target + headers, incoming = next[record.source + start]
    const before = rows[i + headers]
    // A missing cell in the middle shifts every later column in this row.
    if (cells[r].length !== (headers ? table.rows[headers - 1] : before).length ||
        incoming.length !== next[0].length) {
      conflicts.add(`第 ${r + 1} 行列数已变化`)
      continue
    }
    for (const [j, column] of columns.entries()) {
      if (!column || j === category) continue
      const c = column.target, cell = cells[r][c], raw = incoming[column.source]
      const location = `第 ${r + 1} 行第 ${c + 1} 列`
      const original = xlsxComparableCellText(before[j]), current = table.rows[r][c], updated = xlsxComparableCellText(raw)
      if (updated === original || current === updated) continue
      const text = cell.children.length === 1 && cell.children[0].kind === 'text' ? cell.children[0].address : null
      const span = text ?? (cell.contentSpan && !analysis.source.slice(cell.contentSpan.from, cell.contentSpan.to).trim() ? cell.contentSpan : null)
      if (!span || current !== original || overridden.get(span.from) === span.to) {
        conflicts.add(location)
        continue
      }
      if (j === value && (valueUnit(updated) === undefined || valueUnit(updated) !== valueUnit(current))) {
        conflicts.add(location + '数值或单位不一致')
        continue
      }
      changes.push({ from: span.from, to: span.to, text: escape(raw) })
      before[j] = raw
    }
  }
  let source = analysis.source
  for (const edit of changes.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.text + source.slice(edit.to)
  return { source, changes: changes.length, conflicts: [...conflicts], rows }
}
