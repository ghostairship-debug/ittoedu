import { z } from 'zod'
import type { HtmlImportDestination, HtmlImportReceipt, HtmlImportServicePort } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'

export const createCourseFromHtmlInputSchema = z.object({ sourcePath: z.string().min(1), name: z.string().min(1).optional(), path: z.string().min(1).describe('输出目录，不是 .glx 文件路径；文件名由 name 生成。省略时使用宿主默认目录。').optional() }).strict()
export const createCourseFromHtmlTool = {
  name: 'course.createFromHtml',
  description: '从已有 HTML 文件创建可编辑的果铃工程（.glx）并保存。只提供源文件路径和可选作品名、目标文件夹；软件负责新建、保真导入、保存及恢复，不需已有课件或内部句柄。',
  inputSchema: createCourseFromHtmlInputSchema,
  manual: { label: '从 HTML 创建作品', group: 'edit' as const, targetKinds: [] as const },
}

export const htmlImportDestinationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('slide-new'), surface: z.string().min(1), after: z.string().min(1).optional() }).strict(),
  z.object({ kind: z.literal('slide-existing'), location: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('flow-insert'), container: z.string().min(1) }).strict(),
])

export const htmlImportInputSchema = z.object({
  source: z.string().min(1).max(200),
  target: z.string().min(1).max(200),
  mode: z.enum(['auto', 'sections', 'whole']).default('auto'),
  destinations: z.array(htmlImportDestinationSchema).default([]),
}).strict()

export type HtmlImportInput = z.infer<typeof htmlImportInputSchema>

export function htmlImportReceiptResult(receipt: HtmlImportReceipt): ToolResult {
  if (receipt.commit) return { kind: 'document-operation', result: receipt.commit, affected: receipt.pages.map(page => page.runtimeId),
    ...(receipt.warnings?.length ? { advisories: receipt.warnings.map(warning => ({ step: 0, code: 'html-import-warning' as const, message: warning.message })) } : {}) }
  if (receipt.status === 'cancelled') return { kind: 'error', code: 'html-import-cancelled', message: 'HTML 导入已取消；本次没有新的课件提交，先前已应用的修改保留。' }
  return { kind: 'error', code: 'html-import-failed', message: (receipt.reason ?? 'HTML 导入未完成') + '；请保留交互脚本与已确认内容，修复具体诊断后重试。applied 仅表示已提交，交付仍需 file.save。' }
}

/** Single canonical tool schema projected by both the built-in gateway and external MCP. */
export const htmlImportTool = {
  name: 'html.import' as const,
  description: '将已授权 HTML text 文档按页拆分或整份导入正式工程（Project V11），执行页内脚本并保留公共样式。source、target 使用当前任务的 t... 文档句柄；destinations 的位置字段可填同一课件本轮 listChildren 返回的当前 t... 目标句柄，或 read(课件文档句柄) 返回的稳定 id。省略 destinations 时，宿主在唯一 Slide 表面按页顺序导入，复用空白初始页且不覆盖已有内容；有多个 Slide 表面时需明确目标。一次准入和提交，支持单次撤销。',
  inputSchema: htmlImportInputSchema,
  manual: { label: '导入 HTML 页面', group: 'edit' as const, targetKinds: ['document'] as const },
}

export async function executeHtmlImport(
  service: HtmlImportServicePort,
  context: {
    runId: string
    operationId: string
    requestDigest: string
    resolveHandle(handle: string, access: 'read' | 'write'): Promise<{ documentId: string; epoch: string; revision: number; bindingVersion: number | null } | null>
    signal?: AbortSignal
  },
  input: unknown,
): Promise<ToolResult> {
  const parsed = htmlImportInputSchema.safeParse(input)
  if (!parsed.success) {
    return { kind: 'error', code: 'invalid-input', message: 'HTML 导入参数无效：' + parsed.error.issues.map(i => i.message).join('；') }
  }

  // Idempotency lookup先于重新解析句柄与读取当前源文
  const existing = await service.lookup({
    runId: context.runId,
    operationId: context.operationId,
    requestDigest: context.requestDigest,
  })
  if (existing) return htmlImportReceiptResult(existing)

  const sourceDoc = await context.resolveHandle(parsed.data.source, 'read')
  if (!sourceDoc) {
    return { kind: 'error', code: 'source-not-found', message: '未找到来源 HTML 文档或未授权' }
  }

  const targetDoc = await context.resolveHandle(parsed.data.target, 'write')
  if (!targetDoc) {
    return { kind: 'error', code: 'target-not-found', message: '未找到目标课程文档或未授权' }
  }

  const receipt = await service.import({
    runId: context.runId,
    operationId: context.operationId,
    requestDigest: context.requestDigest,
    sourceDocumentId: sourceDoc.documentId,
    sourceEpoch: sourceDoc.epoch,
    sourceRevision: sourceDoc.revision,
    sourceBindingVersion: sourceDoc.bindingVersion,
    targetDocumentId: targetDoc.documentId,
    targetEpoch: targetDoc.epoch,
    targetRevision: targetDoc.revision,
    mode: parsed.data.mode,
    destinations: parsed.data.destinations as readonly HtmlImportDestination[],
    signal: context.signal,
  })

  return htmlImportReceiptResult(receipt)
}
