import { z } from 'zod'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'
import type { ToolResult } from '../../shared/workbench/tools'
import { agentFileSchemas, fileCapabilities, type AgentFileToolName } from './AgentFileTools'
import { toolRegistrationFor } from './ToolRegistration'

const professionalDescriptions = {
  'file.versions': '按工作空间相对路径查这份文件保存过的本地版本。按版本名称和实际日期核对，无法唯一确认请用户选择。路径用 / 分隔。',
  'file.archive': '仅将选定的本地历史版本文件打包为 ZIP。commit 和 paths 取自 file.versions，仅收录用户要交付的完整文件，destination 用工作空间相对路径。保留当前文件，不对外发送。',
  'file.mkdir': '在工作空间或已明确授权的位置新建文件夹，目标已存在时失败。path 指定父文件夹，name 只填写单独的文件夹名称；path 省略时放在工作空间根目录。',
  'file.copy': '复制 sources 到 destination 目录，保留原名，逐项返回结果，目标已存在时不覆盖。单个源可用 name 指定副本名称（含后缀，不含路径）。单文件可传 prepareParent=true 创建工作区目标目录。同目录改编可直接传 {"sources":["母稿.glx"],"destination":".","name":"改编稿.glx"}。sourceVersion=disk（默认）复制磁盘版本，未保存的源在 outcome 标记 copied=disk-version。sourceVersion=current 序列化当前已提交的编辑草稿，源文件保持未保存，不先保存源文件。flushFirst=true 等价 current。',
  'file.move': '把 sources 移动到 destination 文件夹，已打开文档的路径绑定由宿主协调；逐项返回结果。',
  'file.rename': '重命名文件或文件夹，已打开文档的路径绑定由宿主协调；不默认覆盖。',
  'file.trash': '把指定文件或文件夹移入系统回收站；逐项返回结果，不永久删除。',
} as const
const fileDescriptors = (Object.keys(professionalDescriptions) as (keyof typeof professionalDescriptions)[]).map(name => ({
  name, description: professionalDescriptions[name], inputSchema: agentFileSchemas[name],
}))

export interface AgentFileToolHandler {
  /** Engine retains file preflight, opened-document attachment and the existing physical writer. */
  execute(name: AgentFileToolName, input: unknown): Promise<ToolResult>
}
const registerFile = toolRegistrationFor<AgentFileToolHandler>()
export const agentFileRegistrations = fileDescriptors.map(tool => registerFile({ ...tool,
  manual: { label: tool.name, group: fileCapabilities[tool.name] === 'read' ? 'read' : 'edit', targetKinds: [] },
}, {
  capability: fileCapabilities[tool.name], effect: fileCapabilities[tool.name] === 'write' ? 'file-write' : null,
  supports: context => context.files === true,
  // Physical paths come from the existing file preflight, rather than model-supplied document identities.
  targets: () => undefined,
  handler: (context, input) => context.execute(tool.name, input),
}))
export function agentFileRegistration(name: string) { return agentFileRegistrations.find(tool => tool.name === name) }
export const agentFileTools = agentFileRegistrations.map(tool => ({ name: tool.name, description: tool.description,
  inputSchema: z.toJSONSchema(tool.inputSchema) as ModelJsonObject,
}))
