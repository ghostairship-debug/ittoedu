import { parseExpressionAt, type AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'
import { LinkageConflictError } from '../office/linkage/model'
import { cellName, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { shiftEmbeddedWorkbookRef, type WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { directCell, type ProjectData } from './guolingProject'
import { textRecordDeclarations } from '../../shared/html/programDataRows'
import { scripts, syntax } from '../../shared/html/programRouteSyntax'

type From = ProjectData['bindings']['links'][number]['from']

/** Read direct OOXML names only. A formula, 3D reference or a multi-cell
 * area without an explicit zero-based offset cannot identify a scalar. */
function nameIndex(bytes: Uint8Array) {
  const part = 'xl/workbook.xml'
  const xml = unzipSync(bytes, { filter: entry => entry.name === part })[part]
  if (!xml) throw new Error('找不到 Excel 名称定义。')
  const root = new DOMParser().parseFromString(strFromU8(xml), 'application/xml').documentElement
  const sheets = Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'sheet'), node => node.getAttribute('name'))
  const names = Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'definedName'))
  return ({ field, sheet }: From) => {
    const candidates = names.filter(node => node.getAttribute('name')?.toUpperCase() === field.toUpperCase())
    const local = candidates.filter(node => node.hasAttribute('localSheetId') && sheet && sheets[Number(node.getAttribute('localSheetId'))] === sheet)
    const valid = local.length ? local : candidates.filter(node => !node.hasAttribute('localSheetId'))
    const formula = valid.length === 1 ? valid[0].textContent ?? '' : ''
    const match = /^\s*=?\s*(?:'((?:[^'\[\]:]|'')+)'|([\p{L}\p{N}_.]+))!\s*([\w$]+(?:\s*:\s*[\w$]+)?)\s*$/u.exec(formula)
    if (!match) throw new LinkageConflictError('无法定位 Excel 具名区域 ' + field)
    return { sheet: match[1]?.replaceAll("''", "'") ?? match[2], area: parseXlsxSelectionRange(match[3].replace(/\s/g, '')) }
  }
}

function move(sheet: string, cell: string, edits: WorkbookReferenceChange) {
  const next = shiftEmbeddedWorkbookRef({ sheet, range: cell.toUpperCase() }, edits)
  if (!next) throw new LinkageConflictError('操作会删除在用的 ' + sheet + '!' + cell)
  return next
}

/** On a private revision, capture the old point for the neutral planner,
 * and track the new editable addresses (including open data and trials). */
export function trackWorkbookReferences(bindings: ProjectData['bindings'], path: string,
  before: Uint8Array, after: Uint8Array, edits: WorkbookReferenceChange) {
  const references = new Map<string, { assetId: string; sheet: string; cell: string }>()
  let oldNames: ReturnType<typeof nameIndex> | undefined, newNames: typeof oldNames
  for (const { id, from } of bindings.links) {
    if (from.path !== path) continue
    const point = directCell(from.field)
    if (point) {
      if (!from.sheet || from.offset) throw new Error('单元格来源需要工作表名称，偏移只适用于具名区域。')
      const cell = cellName(point)
      references.set(id, { assetId: path, sheet: from.sheet, cell })
      const next = move(from.sheet, cell, edits)
      from.field = next.range
      from.sheet = next.sheet
      continue
    }
    const { area, sheet } = (oldNames ??= nameIndex(before))(from)
    const { first, last } = area
    if (!from.offset && (first.row !== last.row || first.column !== last.column))
      throw new Error('请指定具名区域 ' + from.field + ' 中的单元格偏移。')
    const at = { row: first.row + (from.offset?.row ?? 0), column: first.column + (from.offset?.column ?? 0) }
    if (!rangeContains(area, at)) throw new Error('单元格超出具名区域 ' + from.field)
    const cell = cellName(at)
    references.set(id, { assetId: path, sheet, cell })
    const next = move(sheet, cell, edits)
    if (from.sheet) from.sheet = move(from.sheet, '', edits).sheet
    const updated = (newNames ??= nameIndex(after))(from)
    const moved = position(next.range)!
    if (updated.sheet !== next.sheet || !rangeContains(updated.area, moved))
      throw new LinkageConflictError('单元格已脱离具名区域 ' + from.field)
    if (from.offset) from.offset = { row: moved.row - updated.area.first.row, column: moved.column - updated.area.first.column }
  }
  for (const item of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
    if (item.path !== path || 'frozen' in item && item.frozen) continue
    // Authored HTML keeps using the address it originally read. Track the
    // associated physical cell separately through each structural edit.
    const aliases: Record<string, string> = {}
    const shift = (cell: string) => {
      const current = move(item.sheet, cell, edits).range
      const original = item.aliases?.[cell] ?? cell
      if (current !== original) aliases[current] = original
      return current
    }
    if ('cells' in item) item.cells = item.cells.map(shift)
    else {
      item.input = shift(item.input)
      item.outputs = item.outputs.map(shift)
    }
    if (Object.keys(aliases).length) item.aliases = aliases
    else delete item.aliases
    const next = move(item.sheet, '', edits).sheet
    if (next !== item.sheet) item.sheetAlias ??= item.sheet
    item.sheet = next
  }
  return references
}

type TextSpan = { start: number; end: number; current: string | number; encode(value: string | number): string }
type ReadingSpan = TextSpan & { key: string }

export const programReadingKey = (record: string, field: string) => '记录 · ' + record + ' · ' + field

/** Address JSON rows by their own keys. Keep top-level field names readable
 * by existing projects. Reject collisions instead of falling back to order. */
export function recordReadings(path: string, source: string): ReadingSpan[] {
  const found = new Map<string, ReadingSpan | null>()
  function add(span: ReadingSpan) {
    found.set(span.key, found.has(span.key) ? null : span)
  }
  if (/\.json$/i.test(path)) {
    JSON.parse(source.replace(/^\uFEFF/, ''))
    const keyOf = (name: string) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) ? '.' + name : '[' + JSON.stringify(name) + ']'
    const entries = (node: AnyNode) => node.type === 'ObjectExpression' ? node.properties.flatMap(item =>
      item.type === 'Property' && item.key.type === 'Literal' ? [{ name: String(item.key.value), value: item.value }] : []) : []
    function visit(node: AnyNode, prefix: string, identity?: string) {
      if (node.type === 'ArrayExpression') {
        const rows = node.elements
        for (const name of ['id', 'key', 'slug', 'code']) {
          const ids = rows.map(row => {
            if (!row) return
            const hits = entries(row).filter(entry => entry.name === name)
            const key = hits.length === 1 && hits[0].value
            if (key && key.type === 'Literal' && (typeof key.value === 'number' || typeof key.value === 'string'))
              return JSON.stringify(key.value)
          })
          if (ids.includes(undefined) || new Set(ids).size !== rows.length) continue
          rows.forEach((row, i) => visit(row!, prefix + '[' + name + '=' + ids[i] + ']', name))
          break
        }
        return
      }
      const pairs = entries(node)
      const names = new Set<string>(), duplicates = new Set<string>()
      for (const { name } of pairs) names.has(name) ? duplicates.add(name) : names.add(name)
      for (const { name, value } of pairs) {
        if (identity === name || duplicates.has(name)) continue
        const nested = prefix + keyOf(name)
        if (value.type === 'ObjectExpression' || value.type === 'ArrayExpression') visit(value, nested)
        else {
          const { start, end } = value
          const current = JSON.parse(source.slice(start, end))
          if (typeof current === 'string' || typeof current === 'number')
            add({ key: prefix === '$' ? name : nested, current, start, end, encode: value => JSON.stringify(value) })
        }
      }
    }
    visit(parseExpressionAt(source, 0, { ecmaVersion: 'latest' }), '$')
  } else if (/\.(?:html?|[cm]?js)$/i.test(path)) {
    const kind = /\.html?$/i.test(path) ? 'html' : 'module'
    const ast = syntax(scripts(source, kind).inputs)
    for (const record of textRecordDeclarations(ast)) {
      for (const [name, { span, value }] of record.fields) {
        if (span.subtract || span.term) continue
        add({ key: programReadingKey(record.id, name), ...span, current: value,
          encode: next => JSON.stringify(next).replace(/</g, '\\u003c') })
      }
    }
  }
  return [...found.values()].filter((span): span is ReadingSpan => !!span)
}

/** Locate only a unique direct text node or JSON primitive. Do not
 * serialize a whole DOM or rewrite unrelated numbers in the JSON. */
export function textTarget(path: string, field: string, source: string): TextSpan {
  const conflict = () => new LinkageConflictError('无法唯一定位数据字段 ' + path + ' · ' + field)
  if (/\.(?:json|[cm]?js)$/i.test(path) || /\.html?$/i.test(path) && field.startsWith('记录 · ')) {
    const hit = recordReadings(path, source).find(entry => entry.key === field)
    if (!hit) throw conflict()
    return hit
  }
  const svg = /\.svg$/i.test(path)
  if (!svg && !/\.html?$/i.test(path)) throw new Error('不支持的联动目标 ' + path)
  const hits: DefaultTreeAdapterMap['element'][] = []
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('attrs' in node && node.attrs.some(a => a.name === 'id' && a.value === field)) hits.push(node)
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(source, { sourceCodeLocationInfo: true }))
  const element = hits[0]
  const child = element?.childNodes[0], location = child?.sourceCodeLocation
  if (hits.length !== 1 || element.childNodes.length !== 1 || !location || !('value' in child) ||
      svg && (element.namespaceURI !== 'http://www.w3.org/2000/svg' || !/^(text|tspan)$/.test(element.tagName)) ||
      /^(?:script|style|iframe|noscript|noembed|xmp|plaintext)$/i.test(element.tagName)) throw conflict()
  return { start: location.startOffset, end: location.endOffset, current: child.value,
    encode: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }
}
