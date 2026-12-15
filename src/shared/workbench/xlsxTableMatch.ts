import { columnName } from './xlsxCoordinates'

/** One-based worksheet coordinates, kept alongside the visible values only
 * while the source is connected. Hidden rows and columns leave gaps. */
export interface XlsxTableCoordinates {
  rows: number[]
  columns: number[]
}

export function matchXlsxCoordinates(axis: '行' | '列', original: readonly number[] | undefined,
  current: readonly number[] | undefined, conflicts: Set<string>) {
  if (!original || !current) throw new Error(`无法确定原 Excel ${axis}的位置，请重新选择数据。`)
  const visible = new Map(current.map((coordinate, i) => [coordinate, i]))
  return original.map((coordinate, target) => {
    const source = visible.get(coordinate)
    if (source !== undefined) return { target, source }
    const name = axis === '列' ? columnName(coordinate) : coordinate
    conflicts.add(`Excel 原第 ${name} ${axis}已隐藏或不在选区中`)
  })
}

/** A change in visibility must not promote a data row to the header. */
export function xlsxDataStart(headers: number, original?: XlsxTableCoordinates, current?: XlsxTableCoordinates) {
  if (!headers || !original) return headers
  const row = original.rows[headers - 1]
  const index = current?.rows.indexOf(row) ?? -1
  if (index < 0) throw new Error(`Excel 原表头第 ${row} 行已隐藏或不在选区中，未刷新表格。`)
  return index + 1
}

/** Compare visible text after the same newline and whitespace normalization
 * used when a spreadsheet value becomes a text cell in the destination. */
export const xlsxComparableCellText = (s: string | undefined) => (s ?? '').replace(/\r\n?/g, '\n').trim()

/** Resolve each original label independently. Row numbers cannot disambiguate
 * repeated labels or prove that a new name denotes the old record. */
export function matchXlsxTableLabels(kind: '分类' | '表头', original: readonly string[], page: readonly string[],
  excel: readonly string[], conflicts: Set<string>) {
  function index(labels: readonly string[]) {
    const positions = new Map<string, number>()
    labels.forEach((label, i) => {
      const key = xlsxComparableCellText(label)
      positions.set(key, positions.has(key) ? -1 : i)
    })
    return positions
  }
  const before = index(original), current = index(page), incoming = index(excel)
  return original.map(label => {
    const key = xlsxComparableCellText(label)
    const target = current.get(key), source = incoming.get(key)
    if (!key) conflicts.add(`${kind}为空`)
    else if (before.get(key) === -1 || target === -1 || source === -1) conflicts.add(`${kind}“${key}”重复`)
    else if (target === undefined || source === undefined) conflicts.add(`${target === undefined ? '当前表格' : 'Excel'}中找不到${kind}“${key}”`)
    else return { target, source }
  })
}
