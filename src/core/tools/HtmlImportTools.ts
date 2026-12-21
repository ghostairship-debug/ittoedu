import { z } from 'zod'

export const createCourseFromHtmlInputSchema = z.object({ sourcePath: z.string().min(1), name: z.string().min(1).optional(), path: z.string().min(1).describe('输出目录，不是 .glx 文件路径；文件名由 name 生成。省略时使用宿主默认目录。').optional() }).strict()
export const createCourseFromHtmlTool = {
  name: 'course.createFromHtml',
  description: '从已有 HTML 文件创建可编辑的果铃工程（.glx）并保存。只提供源文件路径和可选作品名、目标文件夹；软件负责新建、保真导入、保存及恢复，不需已有课件或内部句柄。',
  inputSchema: createCourseFromHtmlInputSchema,
  manual: { label: '从 HTML 创建作品', group: 'edit' as const, targetKinds: [] as const },
}
