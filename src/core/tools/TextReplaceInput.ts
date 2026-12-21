import { z } from 'zod'

export const contentDependenciesSchema = z.array(z.string().min(1)).optional()
  .describe('仅填写生成本次修改确实依赖的其他已读取对象句柄或工程路径。例如用表格值更新图表时填表格路径。')

/** The streamed edit and the document transaction use the same input contract. */
export const textReplaceInputSchema = z.object({
  target: z.string().min(1).max(100).optional().describe('省略时使用本次文字卡由宿主固定的默认目标；其它任务必须提供。'),
  content: z.string(),
  finish: z.boolean().optional(),
  dependsOn: contentDependenciesSchema,
  format: z.enum(['text', 'html']).optional().describe('原生富文本省略时，普通正文沿用选区文字格式，HTML 标记或实体按 HTML 替换；text 将内容视为纯文字并沿用选区格式，html 按内容所带格式替换。'),
}).strict()
