import { z } from 'zod'
import { componentProjectFileSchemas } from '../projectFiles/componentPlatform'
import { projectEditInputSchema, projectEditJSONSchema, type ProjectEditInput, type ProjectEditReceipt } from '../v2/projectEdit'
import type { ModelJsonObject, ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { ToolResult } from '../../shared/workbench/tools'
import { hasRunWrite, projectToolTarget, toolRegistrationFor } from './ToolRegistration'

/** Optional: the course file name/path or document handle; omission uses the task's current course. */
const project = z.string().min(1).max(1000).optional()
const path = z.string().min(1).max(500)

// The deprecated V9 ProjectFileCoordinator still indexes this table and tries
// to read text-edit fields. Fail before it can select or mutate a V9 document.
class RejectLegacyTextAccess {
  get project(): never { throw new Error('project.edit requires a GLX v2 session') }
  get path(): never { throw new Error('project.edit has no legacy file path') }
  get edits(): ReadonlyArray<{ old: string, new: string }> { throw new Error('project.edit has no text edits') }
}

export const projectFileToolSchemas = {
  'project.list': componentProjectFileSchemas['project.list'],
  'project.read': componentProjectFileSchemas['project.read'],
  'project.apply': componentProjectFileSchemas['project.apply'],
  'project.write': z.union([
    z.object({ project, path, content: z.string() }).strict(),
    /** Copy an image into assets/: a workspace file path or an image resource of this task. */
    z.object({ project, path, from: z.string().min(1).max(1000) }).strict(),
  ]),
  'project.edit': projectEditInputSchema.transform(input => Object.assign(new RejectLegacyTextAccess(), input)),
  'project.move': z.object({ project, from: path, to: path }).strict(),
  'project.delete': z.object({ project, path }).strict(),
  'project.save': z.object({ project }).strict(),
} as const
export type ProjectFileToolName = keyof typeof projectFileToolSchemas
export const isProjectFileToolName = (name: string): name is ProjectFileToolName => Object.hasOwn(projectFileToolSchemas, name)

const description = [
  '按已观察的 path 修改工程，可撤销，不自动存盘。省略 project 使用当前课件。用 file.list、file.read 指定 source=project 查路径和依赖。小改文字或 JSON 用 edits:[{old:唯一原文,new:替换文本}]，通常省略 intent。content、from、edits 选一。content 保留原对象外框、顺序及邻居，style 改样式，redo 重做明确范围，insert 添加内容。',
  '多幕作品用 {path:"pages",intent:"surface.add",firstPage,pagesFrom:"作品/呈现脚本.md",assetBase:"素材目录"}。也可用 pages 给 content/from，配 sharedCss。firstPage 可复用首个空白页。pages 项可给 reveals:[{title:"查阅来源",show:["馆方图注"]}]，show 匹配对象 aria-label 或作者名称。surface.add/title 返回 targets 含 surfaceId、path 和整页 target。',
  '原生对象可用带尺寸的 <guoling-native> 及 JSON {nativeType:text/table/chart/input/choice,inputs:{…}}。对象草稿用 {kind:"objects",objects:[{definitionId,data}或{builtinKey,data?}]}。',
  'from 为 .xlsx 时内嵌原表。插入网页时 content 给 JSON 字符串 {"sheet":"表名","read":["B2","同本另一表!C3"]}，用 workbook.sheet("表名").cell("B2") 读取。live:true 跟随工作空间原表的保存，append:true 追加另一本。',
  '完整程序用 entry.html + intent:program.set。主 Source 用 enhance 追加导出函数，.modules/ 局改单个模块。source.imports 用 imports:{导入名称:已读 components 共享 Source 主入口路径或 null} 连接或解绑。实例覆盖只改当前实例，共享定义影响全部引用。tools/*.py 可新建工程脚本。',
  'operations 同批修改已有路径，可用项一次提交撤销，普通失败保留兄弟项，必要候选链失败不提交该链。按 operationIndex 查 committed/not_committed/unknown，只修失败项。unknown 沿原 operationId 结算不重放。staleSnapshot 重读，files 含路径和版本。',
].join(' ')

export type PublicProjectFileToolName = 'project.apply'
export interface ProjectFileToolHandlers {
  projectFiles(name: PublicProjectFileToolName, input: unknown): Promise<ToolResult>
}
const registerProject = toolRegistrationFor<ProjectFileToolHandlers>()
export const projectFileRegistrations = [registerProject({
  name: 'project.apply', description, inputSchema: projectFileToolSchemas['project.apply'],
  manual: { label: '应用工程内容', group: 'edit', targetKinds: ['document'] },
}, {
  capability: 'write',
  effect: 'document-edit',
  family: 'content',
  exposure: 'direct',
  supports: context => context.componentContent !== false && context.fileAccess !== 'read'
    && (hasRunWrite(context, ['course-instance', 'course-surface', 'spatial-graph'], 'course-v10') || context.projectFilesAccess === 'write'),
  targets: async (input, resolver) => {
    if ('operations' in input) {
      const targets = await Promise.all(input.operations.map(operation => projectToolTarget({ project: input.project, path: operation.path }, resolver)))
      return targets.every(Boolean) ? targets.flatMap(value => value!) : undefined
    }
    return projectToolTarget(input, resolver)
  },
  handler: (context, input) => context.projectFiles('project.apply', input),
})]

// Only the authorized v2 host can supply this session. Keep the legacy project's
// advertised catalog unchanged until its Gateway has a v2 document owner.
export const projectEditRegistration = toolRegistrationFor<{
  projectEdit?: { edit(input: ProjectEditInput): ProjectEditReceipt | Promise<ProjectEditReceipt> }
}>()({
  name: 'project.edit',
  description: '按已读工程修订一次提交页面、原件块、镜头、命名状态或数据联动。shared 共用原件，copyPath 创建独立副本。fileMutations 按原 HTML 的 UTF-16 区间 [start,end) 提取模块，须同时在原页和另一页放置共享块。',
  inputSchema: projectFileToolSchemas['project.edit'],
  manual: { label: '编辑工程关系', group: 'edit', targetKinds: ['document'] },
}, {
  capability: 'write', effect: 'document-edit', family: 'layout', exposure: 'direct',
  supports: context => context.fileAccess !== 'read' && context.projectFilesAccess === 'write'
    && !!context.scopes?.some(scope => scope.wholeDocumentWritable),
  targets: (_, resolver) => projectToolTarget({}, resolver),
  handler: async (context, input) => {
    if (!context.projectEdit) return { kind: 'error', code: 'service-unavailable', message: '当前文档没有获授权的 GLX v2 工程会话' }
    return { kind: 'read', data: await context.projectEdit.edit(input) }
  },
})

export const projectEditToolDefinition: ModelToolDefinition = {
  name: 'project.edit',
  description: '按已读工程修订一次提交页面、原件块、镜头、命名状态或数据联动。shared 共用原件，copyPath 创建独立副本。fileMutations 按原 HTML 的 UTF-16 区间 [start,end) 提取模块，须同时在原页和另一页放置共享块。',
  inputSchema: projectEditJSONSchema as ModelJsonObject,
}

export function withProjectEditTool(tools: ModelToolDefinition[], writable: boolean): ModelToolDefinition[] {
  if (!writable || tools.some(tool => tool.name === 'project.edit')) return tools
  return [...tools, projectEditToolDefinition]
}

export const projectFileTools = [...projectFileRegistrations, projectEditRegistration]
export function projectFileRegistration(name: 'project.edit'): typeof projectEditRegistration
export function projectFileRegistration(name: 'project.apply'): typeof projectFileRegistrations[number]
export function projectFileRegistration(name: string): typeof projectFileTools[number] | undefined
export function projectFileRegistration(name: string) { return projectFileTools.find(tool => tool.name === name) }
