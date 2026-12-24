import { z } from 'zod'

const text = z.string().trim().min(1)
// Admission computes this from the frozen bytes or public fields. Rechecks never trust a submitted digest.
const source = { source: text, sourceVersion: text, digest: z.string().regex(/^[a-f0-9]{64}$/).optional() }
const role = z.enum(['background', 'character'])
export const publicFieldsSchema = z.strictObject({
  date: z.iso.date(), capacity: z.int().nonnegative(), registered: z.int().nonnegative(), remaining: z.int(),
})
export const materialBindingSchema = z.strictObject({
  images: z.array(z.strictObject({
    ...source, id: role, role, ref: text, selector: z.string().regex(/^#[\w-]+$/),
  })).length(2),
  projection: z.strictObject({ ...source, kind: z.literal('workbook'), sheet: text, keyColumn: z.literal('场次'),
    keyValue: text, fields: publicFieldsSchema }),
})
export type MaterialBinding = z.infer<typeof materialBindingSchema>

const consumedMaterialSchema = z.strictObject({
  slotId: text, role: z.enum(['background', 'character', 'projection']), ref: text, sourceVersion: text,
  digest: text, purpose: text, selector: text, consumed: z.literal(true),
})
export type ConsumedMaterialRecord = z.infer<typeof consumedMaterialSchema>

// Run metadata only. A submitted binding cannot grant access to the referenced bytes.
export const materialHandoffSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true), binding: materialBindingSchema,
    consumedMaterials: z.array(consumedMaterialSchema).length(3), reasons: z.array(text).max(0) }),
  z.strictObject({ allowed: z.literal(false), sources: z.array(text),
    consumedMaterials: z.array(consumedMaterialSchema).max(0), reasons: z.array(text).min(1) }),
])
export type MaterialHandoff = z.infer<typeof materialHandoffSchema>
export function materialSources(handoff: MaterialHandoff) {
  return handoff.allowed ? [...handoff.binding.images, handoff.binding.projection].map(item => item.source) : handoff.sources
}
