import { z } from 'zod'
import { tableContentInputSchema } from '../../../components/table/data'
import { chartTableDataSchema } from '../../../components/chart/data'
import { textAppearanceSchema } from '../../../components/text/data'
import { initialProfessionalAppearance, type CourseElementKind, type ProfessionalElementOptions } from '../../course/professionalElementDefaults'
import type { JsonValue } from '../../../shared/contracts/component-platform'

const text = z.object({ text: z.string(), appearance: z.preprocess(value => value && typeof value === 'object' && !Array.isArray(value)
  ? initialProfessionalAppearance('text', value as Record<string, JsonValue>) : value, textAppearanceSchema.partial()).optional() }).strict()
const table = z.object({ table: tableContentInputSchema }).strict()
const chart = z.object({ chart: chartTableDataSchema, chartType: z.enum(['bar', 'line', 'area', 'pie', 'donut']).optional() }).strict()

/** Explicit business branches mirror the native insertion options, never the formal data slot. */
export const professionalContentInputsSchema = z.union([text, table, chart])
export type ProfessionalContentInputs = z.infer<typeof professionalContentInputsSchema>

export function parseProfessionalContentInputs(kind: CourseElementKind, value: unknown): ProfessionalElementOptions {
  if (kind === 'text' || kind === 'formula') {
    const { appearance, ...content } = text.parse(value)
    return { ...content, ...(appearance ? { textAppearance: appearance } : {}) }
  }
  if (kind === 'table') return table.parse(value)
  if (kind === 'chart') return chart.parse(value)
  throw new Error(`${kind} 没有短业务 inputs；请使用完整 data。`)
}
