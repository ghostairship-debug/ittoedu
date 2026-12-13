import { z } from 'zod'
import type { ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor } from './ToolRegistration'

const identity = { attachmentId: z.uuid() }
const pages = z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).strict()
export const materialListSchema = z.object({ attachmentId: z.uuid().optional(), path: z.string().min(1).optional(),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(30) }).strict()
  .refine(input => !input.path || !input.attachmentId, '材料路径与 attachmentId 不能同时指定')
export const materialReadSchema = z.object({ ...identity, representationId: z.string().min(1).optional(),
  pages: pages.optional(), representation: z.enum(['auto', 'text', 'image']).default('auto'), cursor: z.string().min(1).optional(),
  offset: z.number().int().nonnegative().default(0), maxChars: z.number().int().min(1).default(6000) }).strict()
const materialReadRequest = materialReadSchema.partial({ attachmentId: true })
  .extend({ path: z.string().min(1).optional().describe('首次读取可直接给已授权工作区文件路径，无需先列目录。') })
  .refine(input => Boolean(input.path) !== Boolean(input.attachmentId), '请指定 path 或 attachmentId 其中之一')
  .refine(input => !input.path || !input.cursor && !input.representationId, '续读或读取指定表示时请沿用首次回执的 attachmentId')
export const materialFindSchema = z.object({ ...identity, query: z.string().min(1),
  pages: pages.optional(),
  cursor: z.string().min(1).optional(), limit: z.number().int().min(1).max(100).default(20) }).strict()
export const materialExtractSchema = z.object({ ...identity, pages: pages.optional(), images: z.enum(['auto', 'all']).default('auto') }).strict()
export const materialSchemas = { 'material.list': materialListSchema, 'material.read': materialReadRequest,
  'material.find': materialFindSchema, 'material.extract': materialExtractSchema } as const
export type MaterialToolName = keyof typeof materialSchemas
export const isMaterialTool = (name: string): name is MaterialToolName => Object.hasOwn(materialSchemas, name)

const descriptions: Record<MaterialToolName, string> = {
  'material.list': '列出本次显式材料或宿主冻结来源的不可变原件、表示、实际页段与缺口。省略 attachmentId 时列授权目录；path 可读取已授权工作空间内的具体材料，软件负责登记来源；指定 attachmentId 时分页列表示。目录不是正文，普通读取或检索直接用原材料 attachmentId，无需手工提取或搬派生编号。读取参考不扩大作品修改权限。',
  'material.read': '直接给工作区文件 path 或已授权材料 attachmentId，软件登记并读取所需页段，无需先 list 或 extract。可指定 pages 和 representation=text/image，省略时优先正文。续读用返回的 attachmentId 与 nextCursor，representationId 仅供回读命中表示。图片进入下一轮输入，准备好图片不表示已理解。不会自动全件 OCR 或执行文件内容。',
  'material.find': '在一份授权 PDF/DOCX/PPTX 或文本材料中按原文字面量检索，软件按需准备缓存，不必先提取。可指定 pages；省略时分批扫描，nextCursor 配合同一原材料/query 续扫。返回真实页/段落、短上下文、缺口与未读页段；未扫描、图片或提取失败不冒充没有命中。用 material.read 回读命中表示。',
  'material.extract': '从授权 PDF/DOCX/PPTX 原件或已有派生来源建立不可变提取快照。PDF/PPTX pages 使用真实页/slide，DOCX 只能全文/段落。auto 优先文字并保留扫描/图形页图，all 为所有选定 PDF 页准备页图；Office 保留文字与嵌入图像。软件分批、复用并保留原件及局部缺口，返回派生 attachmentId 后用 material.list/find/read，不执行文件内容。',
}

export interface MaterialToolContext {
  runId: string
  operationId: string
  host: { readMaterial(runId: string, name: MaterialToolName, input: unknown): Promise<ToolResult> }
}
const registerMaterial = toolRegistrationFor<MaterialToolContext>()
export const materialToolRegistrations = (Object.keys(materialSchemas) as MaterialToolName[]).map(name => registerMaterial({
  name, description: descriptions[name], inputSchema: materialSchemas[name],
  manual: { label: ({ 'material.list': '材料目录', 'material.read': '读取材料', 'material.find': '检索材料', 'material.extract': '提取材料' })[name], group: 'read', targetKinds: [] },
}, {
  capability: 'read', effect: null,
  supports: context => context.materials !== false,
  targets: () => [],
  handler: (context, input) => context.host.readMaterial(context.runId, name, input),
}))
export function materialToolRegistration(name: string) { return materialToolRegistrations.find(tool => tool.name === name) }
export const materialTools: ModelToolDefinition[] = materialToolRegistrations.map(tool => ({ name: tool.name,
  description: tool.description, inputSchema: z.toJSONSchema(tool.inputSchema) as ModelToolDefinition['inputSchema'] }))
