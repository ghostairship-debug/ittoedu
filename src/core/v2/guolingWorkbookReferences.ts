import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'
import { readerOrigins, retainFrozenReports, trialPlacements, trialReaderName } from '../delivery/workbook'
import { LinkageConflictError } from '../office/linkage/model'
import { cellName, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { shiftEmbeddedWorkbookRef, type WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { directCell, type ProjectData } from './guolingProject'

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
    // Excel accepts different casing in a formula. Structural moves and
    // inspection both use the sheet label as stored by this workbook.
    const label = match[1]?.replaceAll("''", "'") ?? match[2]
    const matches = sheets.includes(label) ? [label] : sheets.filter(name => name?.toUpperCase() === label.toUpperCase())
    if (matches.length !== 1 || !matches[0]) throw new LinkageConflictError('无法定位 Excel 具名区域的工作表 ' + label)
    return { sheet: matches[0], area: parseXlsxSelectionRange(match[3].replace(/\s/g, '')) }
  }
}

function move(sheet: string, cell: string, edits: WorkbookReferenceChange, kind?: 'field') {
  const next = shiftEmbeddedWorkbookRef({ sheet, range: cell.toUpperCase() }, edits, kind)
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
      const next = move(from.sheet, cell, edits, 'field')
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
  if (edits.format !== 'xlsx' || !edits.edits.length) return references
  type Reading = NonNullable<typeof bindings.publicCells>[number] | NonNullable<typeof bindings.trials>[number]
  const origin = readerOrigins(bindings)
  function trackOrigin(item: Reading, next: Reading, group = item.readingOrigin?.group) {
    // The owning sheet follows a rename, but a cut only moves its cells.
    // Resolve older publications against the history before this edit.
    const name = 'cells' in item ? item.sheetAlias ?? item.sheet : trialReaderName(bindings, item)
    const before = item.readingOrigin?.sheet ?? origin.resolve(path, name, item.sheet)
    const sheet = shiftEmbeddedWorkbookRef({ sheet: before, range: '' }, edits)?.sheet ?? before
    if (item.frozen && sheet === before) return
    if (sheet !== next.sheet || group) next.readingOrigin = { sheet, ...(group && { group }) }
    else delete next.readingOrigin
  }
  function relocate<T extends Reading>(item: T): T[] {
    if (item.path !== path) return [item]
    if (item.frozen) {
      // A frozen range or trial still belongs to its reader after a rename.
      // Keep the recorded addresses and values exactly as detached.
      const next = { ...item }
      trackOrigin(item, next)
      if ('cells' in next && !next.pages) {
        // Only whole-project grants can supply a placed table. Apply its
        // coordinate changes without rewriting a frozen script or trial.
        const sheet = next.frozenView?.sheet ?? next.sheet
        const name = shiftEmbeddedWorkbookRef({ sheet, range: '' }, edits)?.sheet ?? sheet
        const cells = { ...next.frozenView?.cells }
        for (const cell of next.cells) {
          const at = cells[cell]
          if (at === null) continue
          const moved = shiftEmbeddedWorkbookRef({ sheet, range: at ?? cell }, edits)
          if (moved?.range === cell) delete cells[cell]
          else cells[cell] = moved?.range ?? null
        }
        if (name !== next.sheet || Object.keys(cells).length) next.frozenView = { sheet: name, cells }
        else delete next.frozenView
      }
      return [next]
    }
    // A reader can keep its original sheet name across several physical
    // worksheets. A generated chart or trial still has one editable source.
    const groups = new Map<string, { cells: string[]; origins: Map<string, string>; aliases: Record<string, string> }>()
    const cells = 'cells' in item ? item.cells : [item.input, ...item.outputs]
    const conflict = (first: string, cell: string, reason: string): never => {
      const label = 'cells' in item ? item.figureId ? '图表' : '公开读数' : '试算 ' + item.id
      const page = item.pages?.[0] ?? path
      throw new LinkageConflictError(`${label}（${page}）的 ${item.sheet}!${first} 和 ${cell} ${reason}，请将这组数据一起剪切到空白区域。`)
    }
    for (const cell of cells) {
      const { sheet, range: current } = move(item.sheet, cell, edits, 'field')
      if (groups.size && !groups.has(sheet) && (!('cells' in item) || item.figureId))
        conflict(cells[0], cell, '剪切后将跨越两个工作表')
      if (!groups.has(sheet)) groups.set(sheet, { cells: [], aliases: {}, origins: new Map() })
      const { cells: moved, origins, aliases } = groups.get(sheet)!
      const previous = origins.get(current)
      if (previous && previous !== cell) conflict(previous, cell, '剪切后将指向同一单元格')
      origins.set(current, cell)
      const original = item.aliases?.[cell] ?? cell
      if (current !== original) aliases[current] = original
      moved.push(current)
    }
    // Keep all fragments in one reader even when only one of their keys
    // distinguishes this range from an earlier publication of the same name.
    const group = item.readingOrigin?.group ?? (groups.size > 1 ? crypto.randomUUID() : undefined)
    return [...groups].map(([sheet, { cells, aliases }]) => {
      const next = { ...item, sheet }
      if ('cells' in next) next.cells = cells
      else [next.input, ...next.outputs] = cells
      trackOrigin(item, next, group)
      if (Object.keys(aliases).length) next.aliases = aliases
      else delete next.aliases
      if (sheet !== item.sheet) next.sheetAlias ??= item.sheet
      return groups.size > 1 ? structuredClone(next) : next
    })
  }
  retainFrozenReports(bindings, path)
  const publicCells = bindings.publicCells?.flatMap(item => relocate(item))
  const updated = { ...bindings, publicCells }
  if (bindings.trials) bindings.trials = bindings.trials.map(item => {
    const [next] = relocate(item)
    if (item.path === path && item.frozen) {
      // For an old trial use its physical grants before this edit. A new
      // worksheet can immediately reuse the old name and addresses.
      const points = item.frozen.placements ?? trialPlacements(item, item.frozen.cells)
      if (!points) return next
      // Fixed publications carry their own relationship. Always move the
      // live address, even if the last live grant was just withdrawn.
      const placements = { ...points }
      for (const [key, point] of Object.entries(placements)) {
        if (!point) continue
        const moved = shiftEmbeddedWorkbookRef({ sheet: point.sheet, range: point.cell }, edits, 'field')
        placements[key] = moved ? { sheet: moved.sheet, cell: moved.range } : null
      }
      return { ...next, frozen: { ...item.frozen, placements } }
    }
    // A cut into an existing trial's output can bring another sheet's
    // publication with it. Only a newly added trial inherits that name.
    if (next !== item && !item.frozen && !item.sheetAlias) {
      const name = trialReaderName(bindings, item)
      if (trialReaderName(updated, next) !== name) next.sheetAlias = name
    }
    return next
  })
  if (publicCells) bindings.publicCells = publicCells
  return references
}
