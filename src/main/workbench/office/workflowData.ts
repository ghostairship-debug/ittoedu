import { z } from 'zod'
import type { WorkflowFields } from '../../../shared/workbench/workflowDiscovery'

export const dataPageMethod = 'builtin.data-page@1'
export const dataRangeSchema = z.union([z.literal('all'), z.strictObject({
  where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  fields: z.array(z.string()).min(1).optional(),
}).refine(v => !!v.fields || !!v.where && Object.keys(v.where).length > 0)])
type Range = z.infer<typeof dataRangeSchema>
// Keep the original after validation. Rebuilding with z.record can drop
// a literal "__proto__" column and silently widen a filter.
export const dataRange = z.custom<Range>(v => dataRangeSchema.safeParse(v).success)

/** Resolve once against the source columns. A condition can refer to a field
 * that must not appear in the delivered table, page, or chart. */
export function selectData<Row, Column>(rows: Row[], range: Range | undefined,
  resolve: (name: string) => Column, value: (row: Row, column: Column) => unknown) {
  if (!range || range === 'all') return { rows, fields: undefined }
  const fields = range.fields?.map(resolve)
  const tests = Object.entries(range.where ?? {}).map(([name, expected]) => ({ column: resolve(name), expected }))
  const selected = tests.length ? rows.filter(row => tests.every(t => value(row, t.column) === t.expected)) : rows
  if (!selected.length) throw new Error('指定条件没有匹配的记录，请核对原表的字段值和类型。')
  return { rows: selected, fields }
}

export function selectRecords(records: WorkflowFields[], range?: Range) {
  const { rows, fields } = selectData(records, range, name => {
    if (!Object.hasOwn(records[0], name)) throw new Error('请按原表列名指定筛选条件和保留字段。')
    return name
  }, (row, name) => row[name])
  return fields ? rows.map(row => Object.fromEntries(fields.map(name => [name, row[name]]))) : rows
}
