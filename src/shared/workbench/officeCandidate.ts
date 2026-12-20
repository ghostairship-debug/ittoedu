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
      .describe('允许改变的现有 XML 子树，路径相对于部件根元素：第一步是根的直接子级，不包含根本身。例如 word/comments.xml 的首条批注为 [[{"name":"w:comment","index":0}]]，不要先写 w:comments。整部件修改省略 paths 或写 paths:[[]]；paths:[] 无效。范围外内容必须保全。'),
  })).min(1),
})
export type OfficeCandidateContent = z.infer<typeof officeCandidateContentSchema>

/** With no explicit declaration, derive the changed parts from the observed file. */
export type OfficeCandidatePlan = { format: OfficeCandidateContent['format']; changes?: OfficeCandidateContent['changes'] }
