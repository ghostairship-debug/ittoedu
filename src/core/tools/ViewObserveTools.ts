import { viewObserveInputSchema, type ViewObserveInput } from '../../shared/workbench/viewObservation'
import type { ObservationServicePort } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'

/** A log read can open an explicitly named page. An implicit read stays on the live preview. */
export function htmlObservationAction(input: ViewObserveInput) {
  const { query, offset, limit, cursor, purpose, viewport, detail, clip, inspect } = input
  if (detail === 'errors') return { name: 'html.errors', input: {
    ...('path' in input || 'target' in input ? { openIfNeeded: true } : {}), ...(viewport && { viewport }),
  } } as const
  return { name: 'html.observe', input: { query, offset, limit, cursor, purpose, viewport, ...(clip && { clip }), ...(inspect && { inspect }),
    // The cursor already carries its capture's detail level.
    ...(detail && { detail: detail === 'state' ? 'state' : detail === 'high' ? 'full' : 'overview' }) } } as const
}

type ObserveTarget = { documentId: string; epoch: string; revision: number;
  projectId: string; locationId: string; stateId?: string | null; viewGeneration?: string }
export interface ViewObserveToolContext {
  runId: string
  operationId: string
  resolveTarget(handle: string): Promise<ObserveTarget | null>
  resolveCurrent?(): Promise<ObserveTarget | null>
  resolveFileTarget?(project: string | undefined, path: string): Promise<ObserveTarget | null>
}

export async function executeViewObserveTool(service: ObservationServicePort,
  context: ViewObserveToolContext, raw: unknown): Promise<ToolResult> {
  const parsed = viewObserveInputSchema.safeParse(raw)
  if (!parsed.success) return { kind: 'error', code: 'invalid-input', message: '查看页面参数无效：' + parsed.error.issues.map(issue => issue.message).join('；') }
  if (parsed.data.detail === 'errors') return { kind: 'error', code: 'invalid-input', message: 'errors 只适用于当前 HTML 预览' }
  if (parsed.data.inspect) return { kind: 'error', code: 'invalid-input', message: 'inspect 只适用于独立 HTML 预览，请指定网页路径或文档目标' }
  const target = 'target' in parsed.data ? await context.resolveTarget(parsed.data.target)
    : 'path' in parsed.data ? await context.resolveFileTarget?.(parsed.data.project, parsed.data.path) : await context.resolveCurrent?.()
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
