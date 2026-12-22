import { projectEditInputSchema, projectEditJSONSchema, type ProjectEditInput, type ProjectEditReceipt } from '../v2/projectEdit'
import type { ModelJsonObject, ModelToolDefinition } from '../../shared/workbench/modelProvider'
import { projectToolTarget, toolRegistrationFor } from './ToolRegistration'

export const projectFileToolSchemas = { 'project.edit': projectEditInputSchema } as const

// Only a writable GLX session grants this operation. A writable directory is insufficient.
export const projectEditRegistration = toolRegistrationFor<{
  projectEdit?: { edit(input: ProjectEditInput): ProjectEditReceipt | Promise<ProjectEditReceipt> }
}>()({
  name: 'project.edit',
  description: '按已读工程修订一次提交页面、原件块、镜头、命名状态或数据联动。shared 共用原件，copyPath 创建独立副本。fileMutations 按原 HTML 的 UTF-16 区间 [start,end) 提取模块，须同时在原页和另一页放置共享块。',
  inputSchema: projectFileToolSchemas['project.edit'],
  manual: { label: '编辑工程关系', group: 'edit', targetKinds: ['document'] },
}, {
  capability: 'write', effect: 'document-edit', family: 'layout', exposure: 'direct',
  supports: context => context.fileAccess !== 'read'
    && !!context.scopes?.some(scope => scope.glxV2 && scope.wholeDocumentWritable),
  targets: (input, resolver) => projectToolTarget(input, resolver),
  handler: async (context, input) => {
    if (!context.projectEdit) return { kind: 'error', code: 'service-unavailable', message: '当前文档没有获授权的 GLX v2 工程会话' }
    return { kind: 'read', data: await context.projectEdit.edit(input) }
  },
})

export const projectEditToolDefinition: ModelToolDefinition = {
  name: projectEditRegistration.name,
  description: projectEditRegistration.description,
  inputSchema: projectEditJSONSchema as ModelJsonObject,
}

export function withProjectEditTool(tools: ModelToolDefinition[], writable: boolean): ModelToolDefinition[] {
  if (!writable || tools.some(tool => tool.name === 'project.edit')) return tools
  return [...tools, projectEditToolDefinition]
}

export const projectFileTools = [projectEditRegistration]
export function projectFileRegistration(name: 'project.edit'): typeof projectEditRegistration
export function projectFileRegistration(name: string): typeof projectFileTools[number] | undefined
export function projectFileRegistration(name: string) { return projectFileTools.find(tool => tool.name === name) }
