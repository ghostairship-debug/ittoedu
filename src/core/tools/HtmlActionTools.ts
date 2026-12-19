import { z } from 'zod'
import type { ToolDefinition, ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor } from './ToolRegistration'
import { observationViewportSchema } from '../../shared/workbench/viewObservation'

const noInput = z.object({}).strict()
/** Transient handle from the most recent html.observe or action receipt. */
const handle = z.string().min(1).max(256)
const detail = z.enum(['state', 'overview', 'full']).optional()

/** Only intent crosses the model boundary. Run, source revision, loadId and
 * action operationId are supplied and checked by Main. */
export const htmlActionToolSchemas = {
  'html.observe': z.object({ purpose: z.enum(['required', 'diagnostic']).optional(), query: z.string().optional(),
    viewport: observationViewportSchema.optional(),
    offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional(),
    cursor: z.string().min(1).optional(), detail }).strict(),
  'html.navigate': z.object({ index: z.number().int().min(0).max(10_000) }).strict(),
  'html.click': z.object({ handle, detail }).strict(),
  'html.input': z.object({ handle, value: z.string().max(8192), detail }).strict(),
  'html.errors': noInput,
} as const

export type HtmlActionToolName = keyof typeof htmlActionToolSchemas
export const isHtmlActionTool = (name: string): name is HtmlActionToolName =>
  Object.hasOwn(htmlActionToolSchemas, name)

const descriptions: Record<HtmlActionToolName, string> = {
  'html.observe': '可用 viewport:{width,height} 指定隔离预览 CSS 尺寸；后续省略沿用，尺寸变更不与 cursor 同传，新观察使用新句柄并保留同版本运行状态。核对数字、文字和控件状态用 detail=state，读取真实页面而不截图。看布局、画布或视觉效果用默认 overview 或 full，附截图。返回本次观察的 generation 和短元素句柄。无 cursor 时新捕获；query 过滤元素，offset/limit 分页，full 返回所需完整详情。cursor 续页沿用原 generation 和过滤条件；旧 cursor 失效时直接 html.observe 携原 query 重新捕获，无需先查目录。优先复用当前版本预览；没有可用预览时由宿主准备任务独立预览，不切换用户标签。源码修改后重新观察；未观察到真实画面时明确失败。purpose 默认 required；用户明确要求的检查必须保持 required，仅你自行添加的可选诊断可用 diagnostic。诊断不可用保留未验证说明，不表示检查通过，也不改变权限。',
  'html.navigate': '将当前 HTML 预览翻到指定页码（从 0 开始），随后返回该页真实状态和截图；只在本任务绑定的页面内操作。',
  'html.click': '点击观察到的控件。可连续操作不同且未变化的控件，已点或变化的控件用新句柄。返回当前状态与截图，detail=state 只取状态。结果未知勿重试。',
  'html.input': '向观察到的可编辑控件输入 value，返回当前状态与截图，detail=state 只取状态。不可输入密码或文件控件。',
  'html.errors': '读取当前 HTML 预览会话已捕获的页面错误与警告；仅涵盖会话建立后的诊断，不把缺失日志说成页面无错误。',
}

export const htmlActionToolCatalog = (Object.keys(htmlActionToolSchemas) as HtmlActionToolName[])
  .map(name => ({ name, description: descriptions[name], inputSchema: htmlActionToolSchemas[name],
    manual: { label: name, group: (name === 'html.click' || name === 'html.input' ? 'edit' : 'read') as 'read' | 'edit',
      targetKinds: ['document'] as ToolDefinition['manual']['targetKinds'] } }))
const registerHtmlAction = toolRegistrationFor<{ execute(name: HtmlActionToolName, input: unknown): Promise<ToolResult> }>()
export const htmlActionToolRegistrations = htmlActionToolCatalog.map(tool => registerHtmlAction(tool, {
  capability: 'read', effect: tool.name === 'html.click' || tool.name === 'html.input' ? 'html-preview-action' : null,
  supports: context => context.htmlActions !== false, targets: () => [],
  handler: (context, input) => context.execute(tool.name, input),
}))
export function htmlActionToolRegistration(name: string) { return htmlActionToolRegistrations.find(tool => tool.name === name) }
