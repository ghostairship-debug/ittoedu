import { z } from 'zod'
import { officeFormatSchema } from './officeFiles'
import { nativeObjectPathStepSchema } from './officeObjectEdit'

/** A declaration of the inspected package ranges, not a grant of file access. */
export const officeCandidateContentSchema = z.strictObject({
  format: officeFormatSchema,
  changes: z.array(z.strictObject({
    part: z.string().min(1),
    partVersion: z.string().regex(/^[a-f0-9]{64}$/).nullable()
      .describe('沿用 office.inspect 原生部件的版本；仅新增部件使用 null。'),
    paths: z.array(z.array(nativeObjectPathStepSchema)).min(1).optional()
      .describe('已有 XML 内允许改变的子树路径列表，路径从部件根开始。整部件修改请省略 paths，或写 paths:[[]]；paths:[] 无效。范围外内容必须保全。'),
  })).min(1),
})
export type OfficeCandidateContent = z.infer<typeof officeCandidateContentSchema>
