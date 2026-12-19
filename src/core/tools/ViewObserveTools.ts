import { viewObserveInputSchema } from '../../shared/workbench/viewObservation'
import type { ObservationServicePort } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'

export const viewObserveTool = { name: 'view.observe' as const,
  description: '在隔离预览试运行已授权的课件或 HTML，观察真实画面、结构和元素 handle，使用 view.click 点击或 view.input 输入。核对文字、数字和控件用 detail=state，保留真实状态和句柄，跳过截图。看布局或画布用默认截图。课件用 project.list 的页面/对象 path 与可选 project，或 target。整工程从正式入口播放，页面从作者设置的初始状态播放，已绑定状态或基底的 target 精确观察该状态。HTML 用已打开文件 target/path，已通过 file.open 固定唯一 HTML 后可省略目标。HTML 支持 query/offset/limit/cursor，cursor 续同次观察。课件截图可用 clip:{x,y,width,height}（viewport CSS 像素），结构仍为全 viewport，元素保留原坐标。可用 viewport:{width,height} 设置预览尺寸，同版本后续省略沿用，尺寸变更须新捕获并使用新句柄。回执 source/identity/coverage 说明版本与范围。同版本隔离会话保留运行状态，源码变化后重建。观察和输入不改作者工程或用户现场。purpose 默认 required，可选诊断用 diagnostic，不可用时明确未验证。',
  inputSchema: viewObserveInputSchema,
  manual: { label: '查看页面', group: 'read' as const, targetKinds: ['course-surface', 'course-instance', 'course-location', 'course-owner', 'course-state', 'course-object', 'document'] as const },
}

type ObserveTarget = { documentId: string; epoch: string; revision: number;
  projectId: string; locationId: string; stateId?: string | null; viewGeneration?: string }
export interface ViewObserveToolContext {
  runId: string
  operationId: string
  resolveTarget(handle: string): Promise<ObserveTarget | null>
  resolveFileTarget?(project: string | undefined, path: string): Promise<ObserveTarget | null>
}

export async function executeViewObserveTool(service: ObservationServicePort,
  context: ViewObserveToolContext, raw: unknown): Promise<ToolResult> {
  const parsed = viewObserveInputSchema.safeParse(raw)
  if (!parsed.success) return { kind: 'error', code: 'invalid-input', message: '查看页面参数无效：' + parsed.error.issues.map(issue => issue.message).join('；') }
  const target = 'target' in parsed.data ? await context.resolveTarget(parsed.data.target)
    : 'path' in parsed.data ? await context.resolveFileTarget?.(parsed.data.project, parsed.data.path) : null
  if (!target) return { kind: 'error', code: 'target-not-found', message: '页面目标不存在、已过期或没有读取授权' }
  try {
    const observation = await service.observe({ runId: context.runId, requestId: context.operationId, ...target,
      ...(parsed.data.detail === 'state' ? { detail: parsed.data.detail } : {}),
      ...(parsed.data.viewport ? { viewport: parsed.data.viewport } : {}),
      ...(parsed.data.clip ? { clip: parsed.data.clip } : {}) })
    return { kind: 'read', data: { ...observation, detail: parsed.data.detail ?? 'auto' } }
  } catch (error) {
    return { kind: 'error', code: 'observation-failed', message: error instanceof Error ? error.message : String(error) }
  }
}
