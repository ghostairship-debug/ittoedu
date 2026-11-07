import { z } from 'zod'
import { tableContentInputSchema } from '../../../components/table/data'
import { chartTableDataSchema } from '../../../components/chart/data'
import type { CourseElementKind, ProfessionalElementOptions } from '../../course/professionalElementDefaults'

const text = z.object({ text: z.string() }).strict()
const table = z.object({ table: tableContentInputSchema }).strict()
const chart = z.object({ chart: chartTableDataSchema, chartType: z.enum(['bar', 'line', 'area', 'pie', 'donut']).optional() }).strict()

/** Explicit business branches mirror the native insertion options, never the formal data slot. */
export const professionalContentInputsSchema = z.union([text, table, chart])
export type ProfessionalContentInputs = z.infer<typeof professionalContentInputsSchema>

export function parseProfessionalContentInputs(kind: CourseElementKind, value: unknown): ProfessionalElementOptions {
  if (kind === 'text' || kind === 'formula') return text.parse(value)
  if (kind === 'table') return table.parse(value)
  if (kind === 'chart') return chart.parse(value)
  throw new Error(`${kind} 没有短业务 inputs；请使用完整 data。`)
}
