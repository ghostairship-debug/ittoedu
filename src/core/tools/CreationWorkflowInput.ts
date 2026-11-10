import { z } from 'zod'
import type { CreationWorkflowIntent } from '../../shared/workbench/creationWorkflow'

const nonempty = z.string().trim().min(1)
const review = z.object({
  criteria: nonempty.describe('本候选确实需要独立判断的验收条件；仅阻断缺陷触发返修。'),
  checks: z.array(z.enum(['content', 'visual', 'interaction'])).min(1).optional(),
  maxRepairs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
    .describe('本项明确有限的局部返修轮数，默认1；0只判断。没有进展或证据不足就停，不继续递归检查。'),
}).strict()
const work = { name: nonempty, task: nonempty, materials: z.array(nonempty).optional(), review: review.optional() }
const normalized = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '')

/** Intent only. Existing owners still check handles, permissions, bytes and author transactions. */
export const creationWorkflowSchema = z.object({
  project: nonempty.describe('已观察的整工程句柄；先建立需要的正式目标页。'),
  design: z.object({
    mode: z.enum(['designed', 'existing', 'open']),
    summary: nonempty.max(600).describe('已作出的整体使用或推进决定；开放使用无需导航。决定不作为实现或验用证明。'),
    shared: nonempty.optional().describe('各工作单元真正需要的共同设计、数据和衔接约定，不复制完整父任务。'),
  }).strict(),
  units: z.array(z.object({ ...work,
    paths: z.array(nonempty).min(1).describe('本工作单元的精确正式页面范围；按耦合与工作量分组，可一页或多页，无固定工作者数。'),
    after: z.array(nonempty).optional().describe('真实依赖的工作单元名称；没有依赖的立即进入现有容量队列。'),
  }).strict()).min(1).optional(),
  pages: z.array(z.object({ ...work, path: nonempty }).strict()).min(1).optional()
    .describe('兼容按独立页分工；与units二选一，不要求一页一worker。'),
  depth: z.enum(['draft', 'final']).optional().describe('draft普通首版只做必要机械检验并正式保存；final仅按用户要求声明必要review。'),
  destination: nonempty.optional().describe('正式保存目的地；省略沿当前文件绑定保存，不追加导出。'),
}).strict().superRefine((input, context) => {
  if (!!input.units === !!input.pages) context.addIssue({ code: 'custom', path: ['units'], message: '指定units或兼容pages之一' })
  const units = input.units ?? input.pages?.map(page => ({ ...page, paths: [page.path] })) ?? []
  const names = new Set<string>(), paths = new Set<string>()
  units.forEach((unit, index) => {
    if (names.has(unit.name)) context.addIssue({ code: 'custom', path: [input.units ? 'units' : 'pages', index, 'name'], message: '工作单元名称不可重复' })
    names.add(unit.name)
    for (const path of unit.paths) {
      const key = normalized(path)
      if (paths.has(key)) context.addIssue({ code: 'custom', path: [input.units ? 'units' : 'pages', index, 'paths'], message: '同一页面只能由一个生产分支负责' })
      paths.add(key)
    }
  })
  for (const [index, unit] of (input.units ?? []).entries()) for (const dependency of unit.after ?? []) {
    if (!names.has(dependency) || dependency === unit.name)
      context.addIssue({ code: 'custom', path: ['units', index, 'after'], message: '依赖须指向另一真实工作单元' })
  }
}) satisfies z.ZodType<CreationWorkflowIntent>
