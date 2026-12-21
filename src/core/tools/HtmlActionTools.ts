import type { ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor } from './ToolRegistration'
import { htmlActionToolSchemas } from './ViewActionTools'
export { htmlActionToolSchemas, type HtmlActionToolName } from './ViewActionTools'

export const htmlActionToolCatalog = [{
  name: 'html.navigate',
  description: '将当前 HTML 预览翻到指定页码（从 0 开始），随后返回该页真实状态和截图。只在本任务绑定的页面内操作。',
  inputSchema: htmlActionToolSchemas['html.navigate'],
  manual: { label: 'HTML 翻页', group: 'read', targetKinds: ['document'] },
}] as const
const registerHtmlAction = toolRegistrationFor<{ execute(name: 'html.navigate', input: unknown): Promise<ToolResult> }>()
export const htmlActionToolRegistrations = htmlActionToolCatalog.map(tool => registerHtmlAction(tool, {
  capability: 'read', effect: null,
  supports: context => context.htmlActions !== false, targets: () => [],
  handler: (context, input) => context.execute(tool.name, input),
}))
export function htmlActionToolRegistration(name: string) { return htmlActionToolRegistrations.find(tool => tool.name === name) }
