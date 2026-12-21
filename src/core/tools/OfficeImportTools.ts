import { z } from 'zod'
import type { ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor } from './ToolRegistration'

export const pptxImportInputSchema = z.object({ path: z.string().min(1), destination: z.string().min(1).optional() }).strict()
export type PptxImportInput = z.output<typeof pptxImportInputSchema>
export const pptxImportRegistration = toolRegistrationFor<{ import(input: PptxImportInput): Promise<ToolResult> }>()({
  name: 'office.importPptx', description: '将获授权的 PPTX 原件嵌入新 GLX 工程并保存、打开。path 为源文件，destination 可指定新的 .glx 路径。保留原件及其格式，可继续用 office.inspect 和 office.edit 编辑工程内原件。',
  inputSchema: pptxImportInputSchema, manual: { label: '导入 PowerPoint', group: 'edit', targetKinds: [] },
}, { capability: 'write', effect: 'file-write', family: 'office', targets: () => [],
  supports: context => context.pptxImport !== false && context.workbenchServices !== false && context.fileAccess !== 'read',
  handler: (context, input) => context.import(input) })
