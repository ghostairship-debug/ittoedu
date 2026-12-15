import { chartDataSchema } from '../../components/chart/data'
import { parseTableData, type TableRow } from '../../components/table/data'
import { componentDefinitionBuiltinKey, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { plainDocumentText } from '../../shared/document/content'
import { planCourseElementInsertion } from './courseElementInsertPlan'
import { tableLinkCells, tablePoint } from './tableLinks'

type TableLinkChoice = { kind: 'chart'; categoryColumnId: string; valueColumnId: string } | { kind: 'readout'; cellId: string }

/** Insert a sibling via the normal placement and definition owner. The original table stays editable. */
export function planTableLinkInsertion(project: CourseProjectV10, surfaceId: string | null, tableId: string, choice: TableLinkChoice) {
  const source = project.instances[tableId]
  if (!source || componentDefinitionBuiltinKey(project.definitions[source.definitionId]) !== 'guoling.table')
    throw new Error('请重新选取原表。')
  const table = parseTableData(source.data)
  const read = tableLinkCells(table)
  const base = { surfaceId, selectedInstanceId: tableId }
  if (choice.kind === 'readout') {
    const value = read(choice.cellId)
    const plan = planCourseElementInsertion(project, { ...base, kind: 'text', options: { text: value.text } })
    for (const edit of plan.edits) if (edit.type === 'instance.insert') {
      const target = edit.instances.find(item => item.id === plan.instanceIds[0])!
      target.name = `读数 · ${value.where}`
      target.tableLink = { kind: 'readout', tableId, cellId: choice.cellId }
    }
    return plan
  }
  const column = table.columns.findIndex(item => item.id === choice.valueColumnId)
  if (column < 0 || choice.categoryColumnId === choice.valueColumnId) throw new Error('请分别选择分类列和数值列。')
  const cellId = (row: TableRow, id: string) => {
    const cell = row.cells.find(item => item.columnId === id)
    if (!cell) throw new Error('选取的列已变化，请重新选择。')
    return cell.id
  }
  const rows = table.rows.slice(table.headerRowCount)
  if (!rows.length) throw new Error('请先在表头下方填写数据。')
  const ids = rows.map(row => cellId(row, choice.valueColumnId))
  const values = ids.map(read)
  const percent = /[%％]$/.test(values[0].text)
  const heading = table.columns[column].header
  const dynamic = new Set(table.trial?.cells.filter(cell => cell.values.some(value => value !== cell.values[0])).map(cell => cell.id))
  const title = (heading ? plainDocumentText(heading).trim()
    : table.rows.slice(0, table.headerRowCount).map(row => cellId(row, choice.valueColumnId))
      .filter(id => !dynamic.has(id)).map(id => read(id).text).filter(Boolean).join(' / '))
    || `第 ${column + 1} 列`
  const name = percent && !/[%％]/.test(title) ? title + '（%）' : title
  const plan = planCourseElementInsertion(project, { ...base, kind: 'chart', options: { chart: {
    categories: rows.map(row => ({ label: read(cellId(row, choice.categoryColumnId)).text })),
    series: [{ name, values: values.map(value => tablePoint(value, percent)) }],
  } } })
  for (const edit of plan.edits) if (edit.type === 'instance.insert') {
    const target = edit.instances.find(item => item.id === plan.instanceIds[0])!
    const data = chartDataSchema.parse(target.data)
    target.name = name
    target.data = { ...data, title: name }
    target.tableLink = { kind: 'chart', tableId, ...(percent && { unit: '%' as const }),
      points: Object.fromEntries(data.series[0].points.map((point, i) => [point.id, ids[i]])) }
  }
  return plan
}
