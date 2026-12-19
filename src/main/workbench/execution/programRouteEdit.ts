import { z } from 'zod'
import { componentProjectFiles } from '../../../core/projectFiles/componentPlatform'
import { applyProgramRouteEdits, inspectProgramRoutes, type ProgramRoutes } from '../../../shared/html/programRoutes'
import type { DocumentModel } from '../../../shared/workbench/document'
import { uniqueEdit } from './programSelectionEdit'

export interface ProgramRouteBase { path: string; source: string; routes: ProgramRoutes }

export const routeApply = z.strictObject({
  routes: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('order'), ids: z.array(z.string()) }),
    z.strictObject({ kind: z.literal('duplicate'), id: z.string(), title: z.string().optional() })
      .describe('仅限有 copyId 的页面。单独提交一次复制，副本在原页后面。'),
    z.strictObject({ kind: z.literal('delete'), id: z.string(), redirect: z.string().optional() })
      .describe('仅限有 copyId 且无 deleteIssue 的页面。单独提交一次删除，已有固定跳转时 redirect 必须指定保留页。'),
    z.strictObject({ kind: z.literal('fixed'), key: z.string(), target: z.string() }),
    z.strictObject({ kind: z.literal('field'), id: z.string(), key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }),
    z.strictObject({ kind: z.literal('condition'), key: z.string(), value: z.number() }),
  ])).min(1),
  finish: z.boolean().optional(),
})

/** Keys describe the exact script the assistant saw. Never apply an offset
 * from the previous response directly to a newly edited function. */
export function compileProgramRouteEdit(base: ProgramRouteBase, input: unknown, model: DocumentModel) {
  const { routes, finish } = routeApply.parse(input)
  const { source, path } = base
  const next = applyProgramRouteEdits(source, routes)
  if (next === undefined) throw new Error('无法唯一确认这些页面或动作，请核对当前原稿。')
  const current = model.kind === 'course-v10'
    ? componentProjectFiles(model.project, model.resources, path).find(file => file.path === path)?.content : undefined
  // The ordinary project writer can rebase independent changes. A moved key
  // or a changed relation instead requires fresh author evidence.
  if (!current || current !== source && JSON.stringify(inspectProgramRoutes(current)) !== JSON.stringify(base.routes))
    throw Object.assign(new Error('页面、字段或跳转来源已变化。已保留当前稿，请读取最新源码后调整。'), { code: 'target-conflict' })
  let start = 0, end = source.length, tail = next.length
  while (start < end && source[start] === next[start]) start++
  while (end > start && tail > start && source[end - 1] === next[tail - 1]) { end--; tail-- }
  const patch = uniqueEdit(source, { start, end }, next.slice(start, tail))
  return { path, edits: [patch], ...(finish && { finish }) }
}
