import { z } from 'zod'
import { componentBackgroundSchema } from '../../shared/contracts/component-platform/schema'
import { courseProjectDesignTokensSchema } from '../../shared/contracts/design-v1/schema'
import { projectHostNavigationSchema, projectPresenterSettingsSchema } from '../../shared/contracts/playback-v1/schema'

export const backgroundInputSchema = componentBackgroundSchema.extend({ source: z.string().min(1).optional()
  .describe('来源返回的 source 或已授权图片路径；软件登记资源，不需要拼接 assetId。') })
export const courseSettingsInputSchema = z.object({
  title: z.string().optional(), background: backgroundInputSchema.nullable().optional(),
  designTokens: courseProjectDesignTokensSchema.nullable().optional(),
  playback: z.object({ controls: z.enum(['canvas', 'none']).optional(), keyboardNavigation: z.boolean().optional(),
    hostNavigation: projectHostNavigationSchema.optional().describe('宿主补充导航策略：intentionally-hidden 明确关闭，auto 恢复自动补充；保留已有作者导航。'),
    presenter: projectPresenterSettingsSchema.optional() }).strict().nullable().optional(),
}).strict()
