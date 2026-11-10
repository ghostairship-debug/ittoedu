import { z } from 'zod'
import type { CreationWorkflowIntent } from '../../shared/workbench/creationWorkflow'

const nonempty = z.string().trim().min(1)
/** Only the explicit intent is parsed here. The ordinary graph and document
 * owners still validate dependency edges, handles, page scope and writes. */
export const creationWorkflowSchema = z.object({
  project: nonempty.describe('已观察的整工程句柄；先建立各独立页面，软件不会另造作品。'),
  design: z.object({
    mode: z.enum(['designed', 'existing', 'open']),
    summary: nonempty.max(600).describe('已经作出的整体使用/推进决定；开放使用无需导航。决定不作为实现或验用证明。'),
    shared: nonempty.optional().describe('独立页面真正需要的共同设计、数据或衔接约定，不复制全部父任务。'),
  }).strict(),
  pages: z.array(z.object({
    name: nonempty.describe('本独立页面工作的名称；软件生成内部节点身份。'),
    path: nonempty.describe('project.list/read 已返回的独立整页路径；不要先替子任务完成页面。'),
    task: nonempty.describe('本页实际制作目标、内容和必要验用；与共同设计一起形成子任务的完整局部目标。'),
    materials: z.array(nonempty).optional().describe('本页需要的已授权文件材料；软件冻结来源，不把路径字符串当已复制文件。'),
  }).strict()).min(1).superRefine((pages, context) => {
    const names = new Set<string>(), paths = new Set<string>()
    pages.forEach((page, index) => {
      const path = page.path.replace(/\\/g, '/').replace(/^\.\//, '')
      if (names.has(page.name)) context.addIssue({ code: 'custom', path: [index, 'name'], message: '独立页面工作名称不可重复' })
      if (paths.has(path)) context.addIssue({ code: 'custom', path: [index, 'path'], message: '同一页面只能由一个工作分支制作' })
      names.add(page.name); paths.add(path)
    })
  }),
  depth: z.enum(['draft', 'final']).optional().describe('draft 交可接手首版；final 按用户当前要求完成正式交付与必要验用。均不追加未要求的导出或检查。'),
}).strict() satisfies z.ZodType<CreationWorkflowIntent>
