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
const condition = { id: nonempty, description: nonempty, paths: z.array(nonempty).min(1).optional() }
export const creationRequirementsSchema = z.object({
  criteria: nonempty.describe('从本任务原目标明确必要内容、编辑方式、布局底线及已选择的作者功能；不是生产者自选能力声明。'),
  conditions: z.array(z.discriminatedUnion('kind', [
    z.object({ ...condition, kind: z.literal('native-text'), text: nonempty }).strict(),
    z.object({ ...condition, kind: z.literal('visible-text'), text: nonempty }).strict(),
    z.object({ ...condition, kind: z.literal('author-navigation'), actions: z.array(z.enum(['previous', 'next', 'directory'])).min(1) }).strict(),
  ])).optional(),
  checks: z.array(z.enum(['content', 'visual', 'interaction'])).optional()
    .describe('按真实要求、具体风险或明确审查指令选择仍需独立判断的维度。省略或空数组不创建额外模型检查；criteria仍保留目标，conditions仍由软件核对，未知不算通过。'),
  maxRepairs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict().superRefine((value, context) => {
  const ids = value.conditions?.map(condition => condition.id) ?? []
  if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['conditions'], message: '必要条件身份不可重复' })
})

/** Intent only. Existing owners still check handles, permissions, bytes and author transactions. */
export const creationWorkflowSchema = z.object({
  project: nonempty.describe('已观察的整工程句柄；先建立需要的正式目标页。'),
  requirements: creationRequirementsSchema.optional(),
  design: z.object({
    mode: z.enum(['designed', 'existing', 'open']),
    summary: nonempty.max(600).describe('承接已确认或已授权自动采用的人读策划的内联技术摘要；不替代策划MD或默认用户确认。开放使用无需导航，摘要不作为实现或验用证明。'),
    shared: nonempty.optional().describe('各工作单元真正需要的共同设计、数据和衔接约定，不复制完整父任务。'),
  }).strict(),
  units: z.array(z.object({ ...work,
    paths: z.array(nonempty).min(1).describe('本工作单元的精确正式页面范围；按耦合与工作量分组，可一页或多页，无固定工作者数。'),
    after: z.array(nonempty).optional().describe('真实依赖的工作单元名称；没有依赖的立即进入现有容量队列。'),
  }).strict()).min(1).optional(),
  pages: z.array(z.object({ ...work, path: nonempty }).strict()).min(1).optional()
    .describe('兼容按独立页分工；与units二选一，不要求一页一worker。'),
  depth: z.enum(['draft', 'final']).optional().describe('默认draft沿机械检查完成初稿；final按实际终稿要求声明checks或局部review，不自动展开全维度审查。两者均保留原要求和已知缺陷。'),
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
  for (const [index, condition] of (input.requirements?.conditions ?? []).entries()) for (const path of condition.paths ?? [])
    if (!paths.has(normalized(path))) context.addIssue({ code: 'custom', path: ['requirements', 'conditions', index, 'paths'], message: '必要条件须绑定本次实际生产范围' })
}) satisfies z.ZodType<CreationWorkflowIntent>
