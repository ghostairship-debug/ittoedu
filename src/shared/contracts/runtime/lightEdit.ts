import { z } from 'zod'
import { lightEditOverrideKey, normalizeLightEditText, type LightEditTextOverride } from './lightEditText'

export { lightEditOverrideKey, normalizeLightEditText, type LightEditTextOverride }

/**
 * M15 light editing of text and images that a Runtime or Component renders on its own.
 * The host recognises visible text at run time and stores edits as rules; Runtime and
 * Component source code is never rewritten and never has to register anything.
 */
export const lightEditTextOverrideSchema = z.object({
  original: z.string().min(1)
    .refine((value) => normalizeLightEditText(value) === value, '原文必须是去除多余空白后的可见文字'),
  region: z.string().min(1).optional(),
  text: z.string(),
}).strict() satisfies z.ZodType<LightEditTextOverride>

export const lightEditTextOverridesSchema = z.array(lightEditTextOverrideSchema)
  .superRefine((overrides, context) => {
    const seen = new Set<string>()
    overrides.forEach((override, index) => {
      const key = lightEditOverrideKey(override)
      if (seen.has(key)) {
        context.addIssue({ code: 'custom', path: [index], message: '同一原文与区域只能有一条文字修改' })
      }
      seen.add(key)
    })
  })

/** Component images are replaced per manifest asset key with a managed project asset. */
export const lightEditAssetOverridesSchema = z.record(
  z.string().min(1).max(200),
  z.object({ assetId: z.string().trim().min(1).max(240) }).strict(),
)
