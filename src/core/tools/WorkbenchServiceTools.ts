import { acpExternalAgentIds } from '../../shared/workbench/acp'
import { z } from 'zod'
import { webReadSchemas } from './WebReadInput'
import type { ToolDefinition } from '../../shared/workbench/tools'
import { assetSourceDescriptions, assetSourceSchemas, assetSourceRegistrations, type AssetSourceToolContext } from './AssetSourceTools'
import type { HostToolCoordinator } from './HostToolServices'
import { supportsWorkbenchService, toolRegistrationFor } from './ToolRegistration'
import { nativeTask, nativeAgentCall, fileDelivery, textDelivery } from './NativeTaskDelivery'

const handle = z.string().min(1)
const contentText = z.string().min(1)
const noInput = z.object({}).strict()
const sourceVersion = z.enum(['current', 'disk']).optional()
const acpExecutor = z.object({ kind: z.literal('acp'), agentId: z.enum(acpExternalAgentIds),
  modelId: handle.optional(), effort: handle.optional(), configuration: z.record(z.string(), z.union([z.string(), z.boolean()])).optional() }).strict()
const acpTask = nativeTask.omit({ target: true, model: true }).extend({ executor: acpExecutor })
/** Agent-facing schemas are kept in the canonical catalog even when a connection is unavailable. */
export const workbenchServiceSchemas = {
  'delegate.start': z.object({ goal: contentText, materials: z.array(z.string().min(1)).optional(), sourceVersion,
    expectedArtifacts: z.array(z.string().min(1)).min(1) }).strict(),
  'delegate.readonly': z.object({ goal: contentText, sources: z.array(handle), sourceVersion }).strict(),
  'delegate.agent': nativeAgentCall,
  'delegate.acp': z.union([acpTask.extend(fileDelivery).strict(), acpTask.extend(textDelivery).strict()]),
  ...webReadSchemas,
  'mcp.invoke': z.object({ name: handle, arguments: z.record(z.string(), z.unknown()), snapshotId: handle.optional() }).strict(),
  'media.discover': noInput,
  'media.start': z.object({ kind: z.enum(['speech', 'video', 'music', 'sfx']),
    prompt: contentText.describe('语音填台词原文。配乐和音效按 media.discover 的 notation 自写，或从 cues 选预设名，可加 #正整数 选择变体。'),
    durationSeconds: z.number().positive().optional(), language: z.string().min(1).optional(),
    voice: z.string().min(1).max(200).optional(), role: handle.optional(), format: z.enum(['mp3', 'wav']).optional(),
    engine: z.enum(['local', 'remote', 'codex']).optional(),
    instructions: z.string().trim().min(1).max(4096).describe('仅限支持表演的引擎。这里写情绪、语调、重音和停顿，台词另填 prompt。').optional(),
    speed: z.number().min(0.25).max(4).optional(),
    referenceResources: z.array(handle).optional() }).strict(),
  ...assetSourceSchemas,
} as const
export type WorkbenchServiceToolName = keyof typeof workbenchServiceSchemas
export type WorkbenchMediaInput = z.infer<typeof workbenchServiceSchemas['media.start']>
export const isWorkbenchServiceTool = (name: string): name is WorkbenchServiceToolName => Object.hasOwn(workbenchServiceSchemas, name)
const descriptions: Record<WorkbenchServiceToolName, string> = {
  'delegate.start': '兼容入口：通过现有 Codex ACP 渠道把点名来源冻结到独立工作副本，沿原Job保存与封存成果。默认取当前打开稿；sourceVersion=disk选磁盘版。模型配置沿Agent原生设置，不再使用独立固定模型循环；缺少ACP入口时明确blocked，不安装、不换渠道。新Workflow用delegate.acp明确executor。',
  'delegate.acp': '把一个独立工作单元交给明确选择的外部ACP Agent。executor指定codex/claude/opencode/antigravity，modelId/effort/configuration只接受所选Agent实际宣告并确认的精确值；省略沿原生默认，不静默换渠道。goal和sharedBrief仅含本节点目标与必要约定，sources由宿主冻结字节及完整依赖；每job有独立原生session和候选目录。文件用outputs声明真实相对文件；文字用delivery:text并省略outputs，宿主封存最后工具调用后的公开正文。返回job，用 file.read source=jobs 查状态，用 file.read source=artifact 读取已封存成果。权限继承本任务，原生磁盘能力不等于副本沙箱；结束、候选可用、正式采用及保存分别判断。取消先撤权再停止原生进程；重开只核对原回执，未知副作用不重发任务。内置worker继续delegate.agent，不包ACP。',
  'delegate.readonly': '提交有明确目标和来源的只读子任务，使用父任务冻结的模型连接、参数与真实输出窗口。sources 原样传入已授权文件路径或材料文本来源；子任务没有工具、主文档 writer 或再次委派权限，只返回分析或候选正文，宿主自动保存报告，无需模型写文件。返回 job；候选保留来源引用，提前结束时标明完整程度，父任务回读审阅后决定正式应用。',
  'delegate.agent': '原生子任务可交付文档、文件或文字。只传 job 和 text 时，定向发给同一协作树中已知的父任务、同伴或子任务。传已结束子任务的 job 和新的 goal 及交付要求，沿该子任务历史续接，按本轮权限重新核定。省略 job 新建。默认继承父任务冻结模型和执行权限，model仅可选已有费用授权的配置。goal指定局部目标，宿主提供原业务要求、已应用调整及实际来源；sharedBrief只补必要共同约定。正式内容用delivery:document和已观察target，省略outputs；target.paths可将同一文档的若干整页组成一个工作单元，宿主派生精确写权并排除并发writer冲突。producer完成正文和功能后提交候选，不自行追加全作品视觉或交互检查；creation Workflow负责封存、机械校验、按需独立检查、有限返修和保存，父任务负责设计与关键判断。文档交付需要已有可写目标。文件/源码用outputs声明真实相对文件；工具辅助文字交付用delivery:text，宿主封存完整正文为report.md；纯分析用delegate.readonly。sources冻结已授权材料（默认当前稿，sourceVersion=disk取磁盘）；target按已观察project/path/region定位，纯素材可省略。返回job后沿file.read waitMs读取，准备完成才有childRunId。文件/文字候选需 file.read source=artifact 回读或由受信Workflow节点消费。ready不代表正式采用或质量通过，缺失文件不降级成文字成功。正式内容回执保留原事务及子报告，作者报告不代替独立检查。并发按实际容量，排队不重复派工。',
  'web.search': '使用已授权搜索连接查询公开网页；未配置连接时明确反馈，不编造搜索结果。',
  'web.open': '打开公网 http(s) 页面或本任务搜索来源；裸公网域名自动使用 https。相对素材路径请使用 file.*，此工具不读取本地文件。返回正文、URL 和版本；逐跳校验公网目标，长文用 offset 续读。',
  'mcp.invoke': '调用当前任务发现且获授权的外部 MCP 工具；外部写操作需宿主逐项核准，未知结果不自动重发。',
  'media.discover': '列出语音、视频、配乐、音效的可用状态、声音写法 notation 和预设名 cues。语音按引擎列出配置依据、语言、声音、格式、费用类型和表演参数。配置可调用不等于已完成供应商实调。不从文本或图片登录推断语音可用。不可用时明确返回，不模拟生成。',
  'media.start': '语音省略 engine 沿用用户默认配音。离线指定 local，已启用的 Codex Sound 为 codex，另行配置的语音 API 为 remote。按 discover 的引擎能力选择 voice、format、instructions 和 speed。Codex Sound 用 instructions 描述每句的语气、节奏和重音。music 配乐和 sfx 音效在本机合成 WAV，durationSeconds 可指定秒数。job.status 为 ready 时音频已生成，无需再等作业。job.jobId 只标识媒体回执。直接把 job.resources[].source 原样交给 file.save，不当作 compute 输入路径。失败不自动换引擎，所需表现能力不可用时如实说明。',
  ...assetSourceDescriptions,
}
export interface WorkbenchServiceToolContext extends AssetSourceToolContext {
  operationId: string
  host: AssetSourceToolContext['host'] & Pick<HostToolCoordinator, 'runDelegate' | 'runReadonlyDelegate' | 'runNativeDelegate'
    | 'messageNativeDelegate' | 'resumeNativeDelegate'
    | 'runAcpDelegate' | 'webSearch' | 'webOpen' | 'mcpInvoke' | 'mediaDiscover' | 'mediaStart'>
}
const registerService = toolRegistrationFor<WorkbenchServiceToolContext>()
const serviceDescriptor = <Name extends WorkbenchServiceToolName>(name: Name, group: 'read' | 'edit') => ({ name,
  description: descriptions[name], inputSchema: workbenchServiceSchemas[name],
  manual: { label: name, group, targetKinds: [] as ToolDefinition['manual']['targetKinds'] },
})
export const workbenchServiceRegistrations = [
  registerService(serviceDescriptor('delegate.start', 'edit'), { capability: 'write', effect: 'delegation-job', family: 'jobs', supports: context => supportsWorkbenchService(context, 'delegation'),
    targets: () => [], handler: (context, input) => context.host.runDelegate(context.runId, context.operationId, input) }),
  registerService(serviceDescriptor('delegate.readonly', 'read'), { capability: 'read', effect: 'delegation-job', family: 'jobs', supports: context => supportsWorkbenchService(context, 'delegation'),
    targets: () => [], handler: (context, input) => context.host.runReadonlyDelegate(context.runId, context.operationId, input) }),
  registerService(serviceDescriptor('delegate.agent', 'edit'), { capability: 'write',
    effect: input => 'text' in input ? 'delegation-message' : 'delegation-job', exposure: 'direct', family: 'jobs',
    supports: context => supportsWorkbenchService(context, 'delegation') && context.nativeDelegation !== false && context.fileAccess !== 'read',
    targets: () => [], handler: ({ host, runId, operationId }, input) => {
      if ('text' in input) return host.messageNativeDelegate(runId, operationId, input)
      if (input.job !== undefined) return host.resumeNativeDelegate(runId, operationId, { ...input, job: input.job })
      return host.runNativeDelegate(runId, operationId, input)
    } }),
  registerService(serviceDescriptor('delegate.acp', 'edit'), { capability: 'write', effect: 'delegation-job', family: 'jobs',
    supports: context => supportsWorkbenchService(context, 'delegation') && context.acpDelegation !== false && context.fileAccess !== 'read',
    targets: () => [], handler: (context, input) => context.host.runAcpDelegate(context.runId, context.operationId, input) }),
  registerService(serviceDescriptor('web.search', 'read'), { capability: 'read', effect: null, family: 'external', supports: context => supportsWorkbenchService(context, 'web'),
    targets: () => [], handler: (context, input) => context.host.webSearch(context.runId, input) }),
  registerService(serviceDescriptor('web.open', 'read'), { capability: 'read', effect: null, family: 'external', supports: context => supportsWorkbenchService(context, 'web'),
    targets: () => [], handler: (context, input) => context.host.webOpen(context.runId, input) }),
  registerService(serviceDescriptor('mcp.invoke', 'edit'), { capability: 'write', effect: 'external-mcp', family: 'external', supports: context => supportsWorkbenchService(context, 'mcp'),
    targets: () => undefined, handler: (context, input) => context.host.mcpInvoke(context.runId, context.operationId, input.name, input.arguments, input.snapshotId) }),
  registerService(serviceDescriptor('media.discover', 'read'), { capability: 'read', effect: null, supports: context => supportsWorkbenchService(context, 'media'),
    targets: () => [], handler: async context => context.host.mediaDiscover(context.runId) }),
  registerService(serviceDescriptor('media.start', 'edit'), { capability: 'write', effect: 'media-job', family: 'media', supports: context => supportsWorkbenchService(context, 'media'),
    targets: () => [], handler: (context, input) => context.host.mediaStart(context.runId, input) }),
  ...assetSourceRegistrations,
] as const
export function workbenchServiceRegistration(name: string) { return workbenchServiceRegistrations.find(tool => tool.name === name) }
export const workbenchServiceToolCatalog = workbenchServiceRegistrations
