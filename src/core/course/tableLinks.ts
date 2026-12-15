import { chartDataSchema } from '../../components/chart/data'
import { parseTableData, tableCellContent, type TableCell, type TableData } from '../../components/table/data'
import { editTableCellText } from '../../components/table/edit'
import { textComponentDataSchema } from '../../components/text/data'
import type { ComponentInstance, JsonValue } from '../../shared/contracts/component-platform/project'
import { plainDocumentText } from '../../shared/document/content'

/** Resolve identities, never a remembered row offset or the previous display text. */
export function tableLinkCells(table: TableData) {
  const byId = new Map<string, { cell: TableCell; row: number }>()
  const covered = new Set<string>()
  for (const merge of table.merges ?? []) {
    for (const row of table.rows) if (merge.rowIds.includes(row.id)) {
      for (const cell of row.cells) if (merge.columnIds.includes(cell.columnId)
        && (row.id !== merge.rowIds[0] || cell.columnId !== merge.columnIds[0])) covered.add(cell.id)
    }
  }
  table.rows.forEach((row, index) => {
    for (const cell of row.cells) byId.set(cell.id, { cell, row: index })
  })
  return (id: string) => {
    const found = byId.get(id)
    if (!found) throw new Error('关联的原单元格已不存在，请先解除关联再删除该行或列。')
    const { cell, row } = found
    const where = `第 ${row + 1} 行第 ${table.columns.findIndex(column => column.id === cell.columnId) + 1} 列`
    if (covered.has(id)) throw new Error(`${where}已合并到其他单元格，请选取合并区域左上角。`)
    return { text: plainDocumentText(tableCellContent(cell)).trim(), where }
  }
}

export function tablePoint({ text, where }: { text: string; where: string }, percent: boolean) {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([%％]?)$/i.exec(text)
  const number = Number(match?.[1])
  if (!match || !Number.isFinite(number) || Boolean(match[2]) !== percent)
    throw new Error(`原表${where}需要${percent ? '带 % 的百分数' : '有效数字'}，请检查内容和单位或先解除图表关联。`)
  return number
}

/** Keep the target's authored layout, styles and independent labels. Only linked values are derived. */
export function resolveTableLinkData(target: ComponentInstance, table: ComponentInstance): JsonValue {
  const link = target.tableLink
  if (!link) return target.data
  if (link.tableId !== table.id) throw new Error('关联的原表已变化，请重新选择。')
  const read = tableLinkCells(parseTableData(table.data))
  if (link.kind === 'readout') {
    const data = textComponentDataSchema.parse(target.data)
    const { text } = read(link.cellId)
    if (plainDocumentText(data.content) === text) return target.data
    // A readout formatted as one run keeps that formatting when all digits change.
    const [run] = data.content.inlines
    const content = run?.type === 'text' && data.content.inlines.length === 1
      ? { ...data.content, inlines: [{ ...run, text }] }
      : editTableCellText(data.content, text)
    return { ...data, content } as unknown as JsonValue
  }
  const chart = chartDataSchema.parse(target.data)
  const remaining = new Set(Object.keys(link.points))
  for (const series of chart.series) for (const point of series.points) {
    if (remaining.delete(point.id)) point.value = tablePoint(read(link.points[point.id]), link.unit === '%')
  }
  if (remaining.size) throw new Error('图表仍关联原表数据，请先解除关联再移除数据点。')
  const result = chartDataSchema.safeParse(chart)
  if (!result.success) throw new Error(`关联图表“${chart.title}”无法更新。${result.error.issues[0].message}`)
  return result.data
}
