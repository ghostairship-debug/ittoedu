import { z } from 'zod'
import { programmaticExecuteInputSchema } from '../../shared/workbench/programmatic'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'
import type { ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor } from './ToolRegistration'

export interface ProgrammaticToolHandlers { executeProgrammatic(name: 'programmatic.execute', input: unknown): Promise<ToolResult> }
const register = toolRegistrationFor<ProgrammaticToolHandlers>()
export const programmaticToolRegistrations = [register({
  name: 'programmatic.execute', inputSchema: programmaticExecuteInputSchema,
  description: '在隔离环境中执行异步 JavaScript。await tools.describe(names?) 仅查询本次明确授权的操作，await tools.call(name,input) 逐项执行。多次调用分别生效，未确认的写入不可重放。用 return 交回计算结果，大值按回执的 file.read 来源续读。',
  manual: { label: 'programmatic.execute', group: 'edit', targetKinds: [] },
}, {
  capability: 'resource', effect: 'programmatic-execute',
  family: 'jobs', supports: context => context.workbenchServices !== false, targets: () => [],
  handler: (context, input) => context.executeProgrammatic('programmatic.execute', input),
})]
/** Engine-managed tools retain the canonical metadata without becoming an external Gateway writer. */
export const programmaticTools = programmaticToolRegistrations.map(tool => ({ name: tool.name, description: tool.description,
  inputSchema: z.toJSONSchema(tool.inputSchema) as ModelJsonObject }))
