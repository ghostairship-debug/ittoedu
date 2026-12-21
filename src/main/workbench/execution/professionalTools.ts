import path from 'node:path'
import { z } from 'zod'
import { agentFileTools } from '../../../core/tools/AgentFileExtensions'
import { isAgentFileMutation, type AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { workbenchServiceSchemas } from '../../../core/tools/WorkbenchServiceTools'
import { createCourseFromHtmlTool } from '../../../core/tools/HtmlImportTools'
import { officeCardMutationSchema } from '../../../core/tools/OfficeContentTools'
import { isOrdinaryTool, ordinaryToolCapability } from '../../../core/tools/ordinaryTools'
import { programmaticTools } from '../../../core/tools/ProgrammaticTools'
import { taskNoteTool } from '../../../core/tools/TaskNoteTools'
import { familyOfTool, initialHostToolVisible, isFocusedToolProfile, toolFamilies,
  toolEffectNames, toolRegistration, type InitialToolProfile } from '../../../core/tools/ToolCatalog'
import { workflowTool } from '../../../core/tools/WorkflowTools'
import { executionAdvancementModeSchema } from '../../../shared/workbench/conversations'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import type { ModelChatMessage, ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { coursewarePlanningStage } from '../../../shared/workbench/taskCapabilities'
import { userQuestionToolDefinition } from '../../../shared/workbench/userQuestion'
import { modelToolWireName } from '../providers/OpenAIChatProvider'
import { contextReadTool } from './ContextReadTool'
import { officeCardAuxiliaryAllowed } from './officeCardScope'

export const frozenReviewToolNames = new Set(['context.read', 'view.observe', 'view.check'])
export const LOAD_TOOLS = 'tools.load'
export const TASK_MODE = 'task.setMode'
export const taskModeInput = z.object({ advancementMode: executionAdvancementModeSchema, sourceRef: z.string().min(1) }).strict()
const taskModeTool: ModelToolDefinition = { name: TASK_MODE,
  description: '仅当用户本次原话或新回答已经明确要求改变推进方式时，记录该要求。sourceRef 使用 task:instruction、steering:<提交编号> 或 tool:<已回答 ask_user 调用编号>。通常直接按任务判断并推进，无需询问模式或先调用本工具；用户正文的明确要求始终有效。',
  inputSchema: z.toJSONSchema(taskModeInput) as ModelJsonObject }
export const loadToolsSchema = z.object({ families: z.array(z.enum(toolFamilies)).max(toolFamilies.length).optional(),
  names: z.array(z.string().min(1)).optional() }).strict()
export const loadToolsDefinition: ModelToolDefinition = { name: LOAD_TOOLS,
  description: '空参数读取可用工具族目录；按 names 展开具体工具，或按 families 展开完整相关工具族，已有定义直接使用。披露不限制合法调用，不增加文档或文件授权；未知名称逐项诊断，有效项仍展开。资产库维护按需展开：asset.save（将组件存入库）、asset.import（导入组件归档）、asset.delete（删除库条目）。',
  inputSchema: z.toJSONSchema(loadToolsSchema) as ModelJsonObject }

function disclosedToolName(name: string, current: readonly ModelToolDefinition[]) {
  if (current.some(tool => tool.name === name)) return name
  // A provider alias identifies only an operation already disclosed in this run.
  const matches = current.filter(tool => modelToolWireName(tool.name) === name)
  if (matches.length > 1) throw new Error('工具别名不唯一；请使用实际工具名称')
  return matches[0]?.name ?? name
}

const NATIVE_CREATION_GUIDANCE = '可运行且可继续编辑的互动作品默认交付原生 .glx。用户明确指定其他形式时按要求交付。创建完整新作时，按需读取 orchestrate-courseware 和 references/production.md。'
  + '按需推进内容策划、呈现脚本和正式制作。复用已有构思和分镜，局改直接接续。需要新策划时默认审阅策划，已有确认或自动推进授权无需重复 ask_user。'
  + '原生分页讲演在呈现作者的 task 说明创作目标，每幕用一个 html 围栏自由构图，上屏正文和互动各写一次，讲者说明在围栏外，共用 CSS 只写一次。素材在 materials 中列出，交接已核实的画面事实。呈现作者随稿收到图片缩略图，主任务按需另读原图。'
  + '明确授权制作和保存时，讲演用 output.slides:{create:"作品名.glx",save:true}，assetBase 指向素材目录。稿件保存后软件装配并保存工程。连续程序可用 output:{path:"index.html",program:{create:"作品名.glx",save:true}}，按相对路径引用材料。软件装配保存，按实际回执区分保存与运行验证。'
const FOCUSED_EDIT_GUIDANCE = '局部编辑直接使用所选目标和已有工具。需要更多文件操作或专业能力时，tools.load({}) 查目录，按 names 或 families 展开。复杂任务可按名加载 workflow。'

type Running = { record: Pick<ExecutionRunRecord, 'workflow'>; controller: AbortController; stopped: boolean }
function assertActive(active: Running, signal: AbortSignal) {
  signal.throwIfAborted()
  if (active.stopped || active.controller.signal.aborted) throw new Error('任务已停止；未继续披露工具')
}

/** One professional run. Only the Gateway can grant access or resolve a document. */
export class ProfessionalTools {
  readonly workerInput = { 'delegate.agent': workbenchServiceSchemas['delegate.agent'], 'delegate.acp': workbenchServiceSchemas['delegate.acp'] }
  readonly importInput = createCourseFromHtmlTool.inputSchema
  readonly registration = toolRegistration
  readonly effectNames = toolEffectNames
  readonly familyOfTool = familyOfTool
  readonly taskModeInput = taskModeInput
  readonly frozenReviewToolNames = frozenReviewToolNames
  private readonly tools: ModelToolDefinition[] = []
  private readonly frozenReview: boolean
  private readonly host = new Map<string, ModelToolDefinition>()
  private readonly visibleHost = new Set<string>()

  constructor(private readonly services: { gateway: DocumentToolGateway; files?: AgentFileService },
    private readonly runId: string, private readonly permission: ExecutionPermissionMode, private readonly input: ExecutionStart,
    private readonly profile: InitialToolProfile, inheritedWorkflow: boolean) {
    this.frozenReview = services.gateway.isFrozenReviewRun(runId)
    if (this.frozenReview) return
    const core = services.gateway.ordinaryTools().filter(tool => permission !== 'read-only' || ordinaryToolCapability(tool.name) === 'read')
    for (const tool of [...core, ...programmaticTools, workflowTool, loadToolsDefinition, contextReadTool, taskNoteTool, userQuestionToolDefinition, taskModeTool])
      this.host.set(tool.name, tool)
    if (services.files && input.workspaceRoot) {
      for (const tool of agentFileTools) if (permission !== 'read-only' || !isAgentFileMutation(tool.name)) this.host.set(tool.name, tool)
      if (permission !== 'read-only') {
        const { name, description, inputSchema } = createCourseFromHtmlTool
        this.host.set(name, { name, description, inputSchema: z.toJSONSchema(inputSchema) as ModelJsonObject })
      }
    }
    for (const name of this.host.keys()) if (initialHostToolVisible(name, profile)) this.visibleHost.add(name)
    if (input.orchestration || input.workflow || inheritedWorkflow) this.visibleHost.add(workflowTool.name)
  }

  async guidance({ delegated, coursewareMethod, delivery }: { delegated: boolean; coursewareMethod: boolean; delivery: string }): Promise<ModelChatMessage[]> {
    const { input } = this
    const messages: ModelChatMessage[] = []
    const add = (content: string) => messages.push({ role: 'system', content })
    if (input.workflow && input.orchestration === 'workflow')
      add('画布工作图已绑定。依据节点保存回执交付已写入的文件，不重复生成或另存。明确标注仅作候选的文件留在内部。其余成果依照原任务授权核对并交付，指出尚未保存或无法验证的项目。不要重新启动同一张图。')
    else if (input.orchestration === 'workflow' && !delegated)
      add('用户通过 /workflow 明确要求本次任务使用现有 Workflow。请按实际目标建立并执行工作图；仅口头描述、普通工具调用或插入提示文字不能履行该意图。可用单个工具节点，不强制阶段、worker 数、GLX、模型或终稿检查；沿本 run 的 workflow/start、队列和 Job 执行，不另开根任务。无法执行时如实保留未完成。')
    if (isFocusedToolProfile(this.profile) && !this.visibleHost.has(workflowTool.name) && !coursewareMethod) add(FOCUSED_EDIT_GUIDANCE)
    else if (coursewareMethod && !coursewarePlanningStage(input) && !input.contentOutput && !delegated && !input.fileContext?.officeCard
      && input.workspaceRoot && this.services.files && this.permission !== 'read-only') add(NATIVE_CREATION_GUIDANCE)
    add(delivery + '遵从用户最新要求、已给授权和明确审阅点。不要询问用户选择自动或逐步模式，不逐项确认。长任务可用 task.note 记录决定和来源，remaining 只留必要事项，可选精修、额外验用和未要求的导出写入 followUps，不因此继续执行。笔记不代替回执，也不阻止正常结束。')
    if (input.inputContext?.context.length) add('明确续作时可用 task.note 的 continuationRunId 指向本会话历史 runId，承接原目标与笔记。新任务不继承旧待办。')
    if (this.tools.some(tool => tool.name === 'file.read') && this.tools.some(tool => tool.name === 'compute.run' || tool.name === 'local.run'))
      add('file.read 的 source="jobs" 配 job 和 waitMs 可等待作业。取消计算或本机命令时，用原执行工具传 job 和 cancel=true。')
    if (!input.contentOutput) add('本次冻结授权内可用能力族与结果用途（不是新增权限，缺少具体工具时按需展开）：\n'
      + JSON.stringify(await this.services.gateway.initialToolFamilies(this.runId)))
    return messages
  }

  async workflowToolNames() {
    // Workflow nodes also use connected tools outside the worker's focused profile.
    const registered = new Set((await this.services.gateway.describe()).map(tool => tool.name))
    for (const name of this.host.keys()) if (initialHostToolVisible(name, 'general')) registered.add(name)
    for (const tool of this.tools) if (!this.host.has(tool.name)) registered.add(tool.name)
    // WorkflowIntent emits this internal node for a new project. It is never a model definition.
    if (this.services.files && this.input.workspaceRoot && this.permission !== 'read-only') registered.add('file.create')
    return registered
  }

  private async catalog(workflow: boolean): Promise<ModelToolDefinition[]> {
    const { gateway } = this.services
    const definitions = await gateway.describeRun(this.runId)
    const card = this.input.fileContext?.officeCard
    const format = card && path.extname(card.path).slice(1).toLowerCase()
    const tools: ModelToolDefinition[] = definitions.map(({ name, description, schema }) => ({ name, description,
      inputSchema: officeCardMutationSchema(name, format, card?.selection) ?? schema as ModelJsonObject }))
    if (this.frozenReview) return [...tools.filter(tool => frozenReviewToolNames.has(tool.name)), contextReadTool].sort(byName)
    if (workflow) this.visibleHost.add(workflowTool.name)
    for (const name of this.visibleHost) tools.push(this.host.get(name)!)
    return tools.filter(tool => !card?.restrictToSelection || officeCardAuxiliaryAllowed(tool.name)).map(tool => {
      if (tool.name !== 'delegate.agent') return tool
      const config = { inheritedModel: this.input.selection.model, maxConcurrentNative: this.input.nativeConcurrencyLimit ?? null }
      return { ...tool, description: tool.description
        + ' 本次默认模型与全树共享的并发上限（根任务不占名额，空值表示未知）' + JSON.stringify(config) }
    }).sort(byName)
  }

  async initial(signal: AbortSignal) {
    // A card selects these capabilities once. Resolve them together against the same grant.
    if (this.input.fileContext?.officeCard) {
      const names = this.permission === 'read-only' ? ['office.inspect']
        : ['office.inspect', 'office.edit', 'office.deepEdit', 'office.acceptCandidate']
      await this.services.gateway.loadToolFamilies(this.runId, [], names, signal)
    }
    this.tools.push(...await this.catalog(false))
    signal.throwIfAborted()
    return this.tools
  }

  async refresh(active: Running, signal = active.controller.signal) {
    assertActive(active, signal)
    const tools = await this.catalog(!!active.record.workflow)
    assertActive(active, signal)
    this.tools.splice(0, this.tools.length, ...tools)
    return tools
  }

  async load(active: Running, raw: unknown) {
    const { signal } = active.controller
    assertActive(active, signal)
    const input = loadToolsSchema.parse(raw)
    const families = input.families ?? []
    const names = input.names?.map(name => disclosedToolName(name, this.tools)) ?? []
    const directory = !families.length && !names.length
    const { gateway, files } = this.services
    const { workspaceRoot } = this.input
    const scripts: { workspaceScripts?: string[]; scriptNotice?: string } = {}
    if (workspaceRoot && files?.workspaceScripts && this.permission !== 'read-only' && !this.input.fileContext?.officeCard?.restrictToSelection
      && (directory || families.includes('jobs') || names.includes('compute.run'))) {
      try {
        const paths = await files.workspaceScripts({ runId: this.runId, workspaceRoot, permission: this.permission })
        if (paths.length) scripts.workspaceScripts = paths
      } catch (error) { scripts.scriptNotice = error instanceof Error ? error.message : String(error) }
      assertActive(active, signal)
    }
    if (directory) {
      const available = await gateway.availableToolFamilies(this.runId)
      assertActive(active, signal)
      const tools = [...this.host.keys()].filter(name => !this.visibleHost.has(name)
        && (!this.input.fileContext?.officeCard?.restrictToSelection || officeCardAuxiliaryAllowed(name))).map(name => ({ name }))
      return { loaded: [], available, ...scripts, ...(tools.length ? { tools } : {}) }
    }
    const available = await gateway.loadToolFamilies(this.runId, families, names, signal)
    assertActive(active, signal)
    for (const name of names) if (this.host.has(name)) this.visibleHost.add(name)
    if (families.length) for (const name of this.host.keys()) {
      const family = familyOfTool(name)
      if (family && families.includes(family)) this.visibleHost.add(name)
    }
    await this.refresh(active, signal)
    const visible = new Set(this.tools.map(tool => tool.name))
    const unavailable = names.filter(name => !visible.has(name)).map(name => isOrdinaryTool(name) || toolRegistration(name)
      ? { name, code: 'service-unavailable', message: '当前宿主服务未接通；有效工具已展开' }
      : { name, code: 'unknown-tool', message: '未注册此工具名；有效工具已展开' })
    return { loaded: families.filter(family => this.tools.some(tool => familyOfTool(tool.name) === family)), ...scripts,
      ...(input.names && { tools: this.tools.filter(tool => names.includes(tool.name)).map(({ name }) => ({ name })), unavailable }),
      available }
  }
}

const byName = (a: ModelToolDefinition, b: ModelToolDefinition) => a.name.localeCompare(b.name)
