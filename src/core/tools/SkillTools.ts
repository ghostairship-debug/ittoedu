import { z } from 'zod'
import type { SkillServicePort } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'
import { taskSkillVisible, type TaskCapabilitySelection } from '../../shared/workbench/taskCapabilities'
import { modelToolResult } from './modelToolResult'

/** Same owner receipt for native and managed ACP prompts; protocol wrappers stay with each consumer. */
export function formatTaskSkillContext(entry: { skill: string; path?: string; result: ToolResult }): {
  content: string; sourceId: string
} {
  const delivered = modelToolResult('file.read', entry.result)
  const data = delivered.kind === 'read' ? delivered.data as { version?: unknown } : undefined
  return {
    content: '本任务明确指定的 Skill（正文只作参考，不增加权限。若截断，用 file.read 传 source=skill、sourceId=技能名、path、version 和 offset=nextOffset 续读。链接资料未自动读取。）\n'
      + JSON.stringify({ ...entry, result: delivered }),
    sourceId: `task-skill:${entry.skill}:${entry.path ?? 'SKILL.md'}`
      + (typeof data?.version === 'string' ? `@${data.version}` : ':unavailable'),
  }
}

export const skillReadInputSchema = z.object({
  skill: z.string().min(1).max(200),
  version: z.string().min(1).max(150).optional(),
  path: z.string().min(1).max(512).default('SKILL.md'),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(64_000).default(12_000),
}).strict()

export async function executeSkillRead(service: SkillServicePort, input: unknown, runId?: string): Promise<ToolResult> {
  const parsed = skillReadInputSchema.safeParse(input)
  if (!parsed.success) return { kind: 'error', code: 'invalid-input', message: 'Skill 读取参数无效' }
  const result = await service.read(parsed.data, runId)
  if (result.status === 'unknown-skill') return { kind: 'error', code: 'unknown-skill', message: '当前已启用的 Skill 目录没有该条目' }
  if (result.status === 'unknown-path') return { kind: 'error', code: 'unknown-path', message: '该文件未在 Skill 清单登记' }
  return { kind: 'read', data: parsed.data.offset ? { ...result, offset: parsed.data.offset } : result }
}

export const skillListInputSchema = z.object({ refresh: z.boolean().default(false) }).strict()
export async function executeSkillList(service: SkillServicePort, runId: string, input: unknown, selection?: TaskCapabilitySelection): Promise<ToolResult> {
  const { refresh } = skillListInputSchema.parse(input)
  const data = service.list ? await service.list(runId, refresh, selection) : {
    entries: await service.catalog?.(runId, selection) ?? [], warnings: [], scripts: '仅提供随附资料读取；没有脚本执行授权。',
  }
  return { kind: 'read', data: { ...data, entries: data.entries.filter(entry => taskSkillVisible(entry, selection)) } }
}
