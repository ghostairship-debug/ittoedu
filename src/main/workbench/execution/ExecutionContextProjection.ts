import type { ModelChatMessage, ModelNativeToolCall, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { createHash } from 'node:crypto'
import type { ToolResult, ToolTarget } from '../../../shared/workbench/tools'
import path from 'node:path'
import { z } from 'zod'
import { agentFileSchemas, isAgentFileMutation, type AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { officeCardMutationSchema } from '../../../core/tools/OfficeContentTools'
import { isOrdinaryTool, ordinaryToolCapability } from '../../../core/tools/ordinaryTools'
import { executionAdvancementModeSchema } from '../../../shared/workbench/conversations'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { userQuestionToolDefinition } from '../../../shared/workbench/userQuestion'
import { contextReadTool } from './ContextReadTool'
import { officeCardAuxiliaryAllowed } from './officeCardScope'
import type { ProgrammaticJournalEntry } from '../../../shared/workbench/programmatic'
import { agentFileReceipt, contentApplyFact, exportFact, modelToolResult, operationFact, pairedPreviewResult, projectObservationResult, saveFact, viewCheckModelResult } from '../../../core/tools/modelToolResult'
import { modelToolWireName } from '../providers/OpenAIChatProvider'
import { historicalImageBytes, observationTools, retireSupersededObservationMessages, type ObservationDocument } from './observationModelInput'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits, type ModelValueOmission } from '../../../core/tools/modelDeliveryBudget'
import { isViewObservationTool } from '../../../shared/workbench/viewObservation'
import { projectProgrammaticModelResult } from './ProgrammaticToolRunner'
import type { InitialToolProfile } from '../../../core/tools/ToolCatalog'
import type { DocumentKind } from '../../../shared/workbench/document'
import type { TaskCapabilityProfile } from '../../../shared/workbench/taskCapabilities'

type TaskCapabilityContext = Pick<ExecutionStart, 'documents' | 'contentOutput' | 'fileContext' | 'capabilityProfile' | 'skills' | 'initialToolProfile'>
type ContextDocumentKind = DocumentKind | 'glx-v2'
/** Only explicit task metadata and referenced files select a domain. Open tabs and prose do not. */
export function executionContextCapabilityProfile(input: TaskCapabilityContext, documentKinds: readonly ContextDocumentKind[] = []): TaskCapabilityProfile {
  if (input.capabilityProfile) return input.capabilityProfile
  if (documentKinds.includes('glx-v2') || input.documents.some(document => !!document.glxSelection
      || [...document.writable, ...document.selection ?? []].some(target => target.kind === 'course-surface'))) return 'glx'
  if (input.fileContext?.officeCard) return 'office'
  for (const reference of input.fileContext?.references ?? []) {
    const file = input.fileContext?.openFiles.find(open => open.path === reference.path)
    const format = file?.format.toLowerCase() ?? reference.path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase()
    if (format === 'glx' || format === 'glx-v2') return 'glx'
    if (format === 'docx' || format === 'xlsx' || format === 'pptx') return 'office'
  }
  return 'general'
}

/** Initial schema focus is independent of the task's domain and existing write grants. */
function targetContextToolProfile(target?: ToolTarget): 'general' | 'text' | 'content-edit' {
  if (target?.kind === 'markdown-range' || target?.kind === 'text-selection') return 'text'
  if (target?.kind === 'html-author-field') return target.field === 'text' ? 'text' : 'content-edit'
  return 'general'
}
export function executionContextToolProfile(input: TaskCapabilityContext, documentKinds: readonly ContextDocumentKind[] = []): InitialToolProfile {
  const profile = executionContextCapabilityProfile(input, documentKinds)
  if (profile === 'office') return profile
  if (profile === 'general' && input.initialToolProfile === 'workflow-html') return input.initialToolProfile
  if (input.capabilityProfile === 'general') return 'general'
  if (input.contentOutput) {
    const focus = targetContextToolProfile(input.contentOutput.target)
    return focus === 'general' ? profile : focus
  }
  const reference = input.documents.length === 1 ? input.documents[0] : undefined
  const selection = reference?.selection ?? []
  if (selection.length === 1) {
    const focus = targetContextToolProfile(selection[0])
    if (focus !== 'general') return focus
  }
  // A page grant is a deterministic host fact, not a keyword or an ambient tab.
  // Keep full-document, cross-document and object-focused work on their existing
  // profiles. One or several explicitly granted pages share the smaller route.
  const writable = reference?.writable ?? []
  const pages = writable.filter((target): target is Extract<ToolTarget, { kind: 'course-surface' }> => target.kind === 'course-surface')
  if (profile === 'glx' && pages.length > 0 && pages.length === writable.length
    && selection.every(target => target.kind === 'course-surface' && pages.some(page => target.surfaceId === page.surfaceId
      && (target.stateId ?? null) === (page.stateId ?? null)))) return 'glx-page'
  return profile
}

type RunningTask = { record: Pick<ExecutionRunRecord, 'workflow'>; controller: AbortController; stopped: boolean }
const frozenReviewToolNames = new Set(['context.read', 'view.observe', 'view.check'])
const taskModeInput = z.object({ advancementMode: executionAdvancementModeSchema, sourceRef: z.string().min(1) }).strict()
const taskModeTool: ModelToolDefinition = {
  name: 'task.setMode', inputSchema: z.toJSONSchema(taskModeInput) as ModelToolDefinition['inputSchema'],
  description: '仅当用户本次原话或新回答明确要求改变推进方式时记录该要求。sourceRef 使用 task:instruction、steering:<提交编号> 或 tool:<已回答 ask_user 调用编号>。通常直接按任务判断并推进，无需询问模式或先调用本工具。',
}

/** Project only this run's connected services into model context. Ordinary
 * conversations retain their static definitions and never load this catalog. */
export async function createRunToolContext(
  { gateway, files }: { gateway: DocumentToolGateway; files?: AgentFileService },
  runId: string, permission: ExecutionPermissionMode, input: ExecutionStart,
  profile: InitialToolProfile, inheritedWorkflow: boolean, signal: AbortSignal,
) {
  const [{ toolRegistration, toolEffectNames, familyOfTool, initialHostToolVisible, isFocusedToolProfile, describeInput },
    { loadToolsDefinition, loadToolsSchema, requestedTools }, { workbenchServiceSchemas }, { workflowTool },
    { agentFileTools }, { programmaticTools }, { taskNoteTool }] = await Promise.all([
    import('../../../core/tools/ToolCatalog.js'), import('../../../core/tools/ToolRegistration.js'),
    import('../../../core/tools/WorkbenchServiceTools.js'), import('../../../core/tools/WorkflowTools.js'),
    import('../../../core/tools/AgentFileExtensions.js'), import('../../../core/tools/ProgrammaticTools.js'),
    import('../../../core/tools/TaskNoteTools.js'),
  ])
  signal.throwIfAborted()
  const frozen = gateway.isFrozenReviewRun(runId)
  const workflowHtml = profile === 'workflow-html'
  const writable = permission !== 'read-only'
  const card = input.fileContext?.officeCard
  const format = card && path.extname(card.path).slice(1).toLowerCase()
  const allowed = (name: string) => !(card?.project && name === 'office.acceptCandidate')
    && (!card?.restrictToSelection || officeCardAuxiliaryAllowed(name))
  const host = new Map<string, ModelToolDefinition>()
  const visible = new Set<string>()
  if (!frozen) {
    const core = gateway.ordinaryTools().filter(tool => writable || ordinaryToolCapability(tool.name) === 'read')
    for (const tool of [...core, ...programmaticTools, workflowTool, loadToolsDefinition, contextReadTool, taskNoteTool, userQuestionToolDefinition, taskModeTool])
      if (allowed(tool.name)) host.set(tool.name, tool)
    if (files && input.workspaceRoot) for (const tool of agentFileTools)
      if (allowed(tool.name) && (writable || !isAgentFileMutation(tool.name))) host.set(tool.name, tool)
    for (const name of host.keys()) if (initialHostToolVisible(name, profile)) visible.add(name)
    if (!workflowHtml && (input.orchestration || input.workflow || inheritedWorkflow)) visible.add(workflowTool.name)
    if (card) await gateway.loadToolFamilies(runId, [], writable
      ? ['office.inspect', 'office.edit', 'office.deepEdit', 'office.acceptCandidate'] : ['office.inspect'], signal)
  }

  let fileReadExpanded = false
  async function definitions() {
    const current = new Map<string, ModelToolDefinition>()
    for (const { name, description, schema } of await gateway.describeRun(runId)) {
      if (frozen ? !frozenReviewToolNames.has(name) : !allowed(name)) continue
      // The gateway can supply a message-only delegate even without native delegation.
      if (workflowHtml && name === 'delegate.agent' && !visible.has(name)) continue
      const inputSchema = officeCardMutationSchema(name, format, card?.selection) ?? schema as ModelToolDefinition['inputSchema']
      const config = { inheritedModel: input.selection.model, maxConcurrentNative: input.nativeConcurrencyLimit ?? null }
      current.set(name, { name, inputSchema, description: name === 'delegate.agent'
        ? description + ' 本次默认模型与全树共享的并发上限（根任务不占名额，空值表示未知）' + JSON.stringify(config) : description })
    }
    if (frozen) current.set(contextReadTool.name, contextReadTool)
    else for (const name of visible) {
      const tool = host.get(name)
      if (tool) current.set(name, tool)
    }
    if (workflowHtml && !fileReadExpanded && current.has('file.read')) current.set('file.read', {
      name: 'file.read', description: '按工作区相对路径读取当前稿。offset、limit 按 UTF-16 计，续读用 cursor=nextCursor。',
      inputSchema: describeInput(agentFileSchemas['file.read']) as ModelToolDefinition['inputSchema'],
    })
    return [...current.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  const tools = await definitions()
  signal.throwIfAborted()

  function assertActive(active: RunningTask) {
    active.controller.signal.throwIfAborted()
    if (active.stopped) throw new Error('任务已停止，未继续披露工具')
  }
  async function refresh(active: RunningTask) {
    assertActive(active)
    if (!workflowHtml && active.record.workflow) visible.add(workflowTool.name)
    const next = await definitions()
    assertActive(active)
    tools.splice(0, tools.length, ...next)
    return tools
  }

  async function load(active: RunningTask, raw: unknown) {
    assertActive(active)
    const request = loadToolsSchema.parse(raw)
    const families = request.families ?? []
    const names = request.names?.map(name => {
      if (tools.some(tool => tool.name === name)) return name
      const matches = tools.filter(tool => modelToolWireName(tool.name) === name)
      if (matches.length > 1) throw new Error('工具别名不唯一，请使用实际工具名称')
      return matches[0]?.name ?? name
    }) ?? []
    const directory = !families.length && !names.length
    const scripts: { workspaceScripts?: string[]; scriptNotice?: string } = {}
    const { workspaceRoot } = input
    if (workspaceRoot && files?.workspaceScripts && writable && !card?.restrictToSelection
      && (directory || families.includes('jobs') || names.includes('compute.run'))) {
      try {
        const paths = await files.workspaceScripts({ runId, workspaceRoot, permission })
        if (paths.length) scripts.workspaceScripts = paths
      } catch (error) { scripts.scriptNotice = error instanceof Error ? error.message : String(error) }
      assertActive(active)
    }
    if (directory) {
      const available = await gateway.availableToolFamilies(runId)
      assertActive(active)
      const hidden = [...host.keys()].filter(name => !visible.has(name)).map(name => ({ name }))
      return { loaded: [], available, ...scripts, ...(hidden.length ? { tools: hidden } : {}) }
    }
    const available = await gateway.loadToolFamilies(runId, families, names, active.controller.signal)
    assertActive(active)
    if (workflowHtml) fileReadExpanded = true
    for (const name of workflowHtml ? [...host.keys(), 'delegate.agent'] : host.keys()) {
      const family = familyOfTool(name)
      if (names.includes(name) || family && families.includes(family)) visible.add(name)
    }
    const selected = requestedTools(await refresh(active), families, names, familyOfTool,
      name => isOrdinaryTool(name) || !!toolRegistration(name))
    return { loaded: selected.loaded, ...scripts, available,
      ...(request.names && { tools: selected.tools.filter(tool => names.includes(tool.name)).map(({ name }) => ({ name })),
        unavailable: selected.unavailable }) }
  }

  async function workflowToolNames() {
    const registered = new Set((await gateway.describe()).map(tool => tool.name))
    // A preceding workflow node can create the authorized GLX draft.
    if (writable && host.has('file.write')) registered.add('project.edit')
    for (const name of host.keys()) if (initialHostToolVisible(name, 'general')) registered.add(name)
    for (const tool of tools) if (!host.has(tool.name)) registered.add(tool.name)
    return registered
  }

  async function guidance({ delegated, delivery }: { delegated: boolean; delivery: string }) {
    const messages: ModelChatMessage[] = []
    if (workflowHtml) return messages
    const add = (content: string) => messages.push({ role: 'system', content })
    if (input.workflow && input.orchestration === 'workflow')
      add('画布工作图已绑定。依据节点保存回执交付已写入的文件，不重复生成或另存。明确标注仅作候选的文件留在内部。其余成果依照原任务授权核对并交付，指出尚未保存或无法验证的项目。不要重新启动同一张图。')
    else if (input.orchestration === 'workflow' && !delegated)
      add('用户通过 /workflow 明确要求本次任务使用现有 Workflow。请按实际目标建立并执行工作图。可用单个工具节点，不强制阶段、worker 数、GLX、模型或终稿检查。沿本 run 的 workflow/start、队列和 Job 执行，不另开根任务。无法执行时如实保留未完成。')
    if (isFocusedToolProfile(profile) && !visible.has(workflowTool.name))
      add('局部编辑直接使用所选目标和已有工具。需要更多能力时，tools.load({}) 查目录，按 names 或 families 展开。复杂任务可按名加载 workflow。')
    add(delivery + '遵从用户最新要求、已给授权和明确审阅点。不要询问用户选择自动或逐步模式，不逐项确认。长任务可用 task.note 记录决定和来源，remaining 只留必要事项，可选精修、额外验用和未要求的导出写入 followUps，不因此继续执行。笔记不代替回执，也不阻止正常结束。')
    if (input.inputContext?.context.length) add('明确续作时可用 task.note 的 continuationRunId 指向本会话历史 runId，承接原目标与笔记。新任务不继承旧待办。')
    if (tools.some(tool => tool.name === 'file.read') && tools.some(tool => tool.name === 'compute.run' || tool.name === 'local.run'))
      add('file.read 的 source="jobs" 配 job 和 waitMs 可等待作业。取消计算或本机命令时，用原执行工具传 job 和 cancel=true。')
    if (!input.contentOutput) add('本次授权内可用能力族与结果用途，缺少具体工具时按需展开。展开不增加权限。\n'
      + JSON.stringify(await gateway.initialToolFamilies(runId)))
    return messages
  }

  return { tools, refresh, load, workflowToolNames, guidance, registration: toolRegistration, effectNames: toolEffectNames,
    familyOfTool, taskModeInput, frozenReviewToolNames,
    workerInput: { 'delegate.agent': workbenchServiceSchemas['delegate.agent'], 'delegate.acp': workbenchServiceSchemas['delegate.acp'] } }
}

/** Project a completed tool's working value; execution and original receipts stay with their owners. */
export function projectContentApplyNavigation(result: ToolResult, sourceId: string): ToolResult {
  if (result.kind !== 'read' || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return result
  const data = result.data as Record<string, unknown>
  if (!['committed', 'unchanged'].includes(String(data.commit)) || !Array.isArray(data.insertedIds)) return result
  if (Array.isArray(data.operations)) {
    const targets = data.operations.flatMap((item, operationIndex) => {
      const operation = item as ToolResult
      if (operation.kind !== 'read' || !operation.data || typeof operation.data !== 'object' || Array.isArray(operation.data)) return []
      const value = operation.data as Record<string, unknown>
      if (!['committed', 'unchanged'].includes(String(value.commit))
        || typeof value.path !== 'string' && typeof value.currentPath !== 'string') return []
      return [{ operationIndex: value.operationIndex ?? operationIndex, path: value.path, currentPath: value.currentPath, commit: value.commit,
        frame: value.frame, viewport: value.viewport }]
    })
    const { targets: previousTargets, ...rest } = data
    return { ...result, data: { targets, fileDetailsSource: { sourceId, read: { tool: 'context.read', input: { sourceId } } },
      ...rest, ...(previousTargets === undefined ? {} : { originalTargets: previousTargets }),
      operations: data.operations.map(item => projectContentApplyNavigation(item as ToolResult, sourceId)) } }
  }
  if (!Array.isArray(data.files)) return result
  let reduced = false
  const files = data.files.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const file = value as Record<string, unknown>
    if (!['source', 'style'].includes(String(file.type)) || typeof file.path !== 'string'
      || file.path === data.path || file.path === data.currentPath || 'complete' in file || 'content' in file) return value
    reduced = true
    // Every real path remains discoverable. Repeated outer geometry and builtin
    // implementation instructions are available in the unchanged tool journal.
    const { frame: _frame, viewport: _viewport, summary: _summary, ...retained } = file
    return retained
  })
  return reduced ? { ...result, data: { ...data, files, fileDetailsSource: { sourceId,
    read: { tool: 'context.read', input: { sourceId } }, notice: '保留所有实际文件路径；源码/样式的重复目录元数据按需回读，正文未因列出路径而视为已读取。' } } } : result
}

/** Catalog replies retain the actual request outcome while the full directory stays
 * in the original tool receipt. Compare registered family snapshots, not prose. */
type FamilyOfTool = (name: string) => string | null
function projectToolCatalogResult(tool: ProgrammaticJournalEntry, records: readonly ProgrammaticJournalEntry[], sourceId: string,
  familyOfTool?: FamilyOfTool): ToolResult | undefined {
  const result = tool.result
  if (tool.call.name !== 'tools.load' || result?.kind !== 'read' || !result.data || typeof result.data !== 'object'
    || Array.isArray(result.data)) return result
  type Family = { family: string; description: string; count: number }
  const directory = (value: unknown): value is Family[] => Array.isArray(value) && value.every(item => item && typeof item === 'object'
    && typeof item.family === 'string' && typeof item.description === 'string' && typeof item.count === 'number')
  const data = result.data as Record<string, unknown>
  if (!directory(data.available)) return result
  const current = data.available
  const position = records.findIndex(record => record.callId === tool.callId)
  const prior = (position < 0 ? records : records.slice(0, position)).findLast(record => record.call.name === 'tools.load'
    && record.result?.kind === 'read' && record.result.data && typeof record.result.data === 'object'
    && directory((record.result.data as Record<string, unknown>).available))
  const previous = prior?.result?.kind === 'read' ? (prior.result.data as { available: Family[] }).available : undefined
  const input = tool.call.input as { families?: unknown; names?: unknown }
  const requested = new Set([
    ...(Array.isArray(input?.families) ? input.families.filter((value): value is string => typeof value === 'string') : []),
    ...(Array.isArray(input?.names) ? input.names.flatMap(value => typeof value === 'string' && familyOfTool?.(value) ? [familyOfTool(value)!] : []) : []),
  ])
  const old = new Map(previous?.map(item => [item.family, item]))
  const available = current.filter(item => previous
    ? JSON.stringify(old.get(item.family)) !== JSON.stringify(item) : requested.has(item.family))
  const removed = previous?.filter(item => !current.some(value => value.family === item.family)).map(item => item.family) ?? []
  return { ...result, data: { ...data, available, availableFamilies: current.map(({ family, count }) => ({ family, count })),
    ...(removed.length ? { unavailableFamilies: removed } : {}),
    catalogSource: { sourceId, read: { tool: 'context.read', input: { sourceId } },
      notice: previous ? 'available 仅含目录变化；loaded、tools、unavailable 保留本次实际结果，完整目录可按来源回读。'
        : 'available 仅含本次涉及能力族；完整目录可按来源回读，已加载工具参数见本轮定义。' } } }
}

type HtmlPage = Partial<import('../observation/HtmlActionService').HtmlActionObservation> & { fullObservation?: unknown; detail?: string }

const historyRead = (ordinary: boolean, sourceId: string) => ordinary
  ? { tool: 'file.read', input: { source: 'history', sourceId } }
  : { tool: 'context.read', input: { sourceId } }

export function projectCurrentToolResult(tool: ProgrammaticJournalEntry, records: readonly ProgrammaticJournalEntry[], sourceId: string, ordinary = false, familyOfTool?: FamilyOfTool): ToolResult | undefined {
  if (!tool.result) return tool.result
  const read = ordinary ? 'file.read source=history' : 'context.read'
  const observation = observationTools.includes(tool.call.name)
  const precision = (tool.call.input as { detail?: string } | null)?.detail
  if (observation) {
    const index = records.findIndex(record => record.callId === tool.callId)
    const previous = records.findLast((entry, i) => (index === -1 || i < index) && entry.result?.kind === 'read'
      && observationTools.includes(entry.call.name) && (!('origin' in entry) || entry.origin !== 'host'))
    const compact = projectObservationResult(tool.call.name, tool.result, { detail: precision,
      reload: tool.call.name === 'view.check' && (tool.call.input as { reload?: boolean })?.reload,
      previous: previous?.result, read: historyRead(ordinary, sourceId) })
    if (compact) return compact
  }
  const result = tool.call.name === 'view.check' ? viewCheckModelResult(tool.result, true) : tool.result
  let projected = modelToolResult(tool.call.name, tool.call.name === 'programmatic.execute'
    ? projectProgrammaticModelResult(tool, records)! : tool.call.name === 'project.apply'
      ? projectContentApplyNavigation(tool.result, sourceId) : tool.call.name === 'tools.load'
        ? projectToolCatalogResult(tool, records, sourceId, familyOfTool)! : agentFileReceipt(tool.call.name, result, tool.call.input), { sourceId })
  if (tool.call.name === 'compute.run' && projected.kind === 'read' && typeof (tool.call.input as { code?: unknown }).code === 'string') {
    projected = { ...projected, data: { ...projected.data as object,
      codeRead: historyRead(ordinary, sourceId + '#/input/code') } }
  }
  if (observation && projected.kind === 'read' && projected.data && typeof projected.data === 'object') {
    const data = projected.data as HtmlPage
    const action = data.actionReceipt
    const actionNotice = action?.application === 'applied' && action.observation === 'complete' && action.goal === 'unverified'
      ? '动作已应用，回执包含动作后的观察。请用本次结构与可用画面判断实际目标；只有缺少具体证据或状态随后变化时才补观察。' : ''
    const stateOnly = !data.image && (data.detail === 'state' || tool.call.name === 'html.observe')
    projected = { ...projected, data: { ...data, fullObservationSource: { sourceId,
      notice: stateOnly ? '仅观察文字和控件，未截图。' + read + ' 可回读完整状态。看画布或布局用 '
        + (isViewObservationTool(tool.call.name) ? 'view.observe' : 'html.observe') + ' 的默认截图。'
        : actionNotice + '按来源用 ' + read + ' 回读同次完整观察；imageIndexes 显式取回同次原图。历史图和句柄不代表当前活动页。' } } }
  }
  return projected
}

/** Join only the two host views requested together. Their original, individually
 * readable tool receipts and image resources remain in the run. */
export function projectPagePreviews(record: { runId: string; tools: readonly ProgrammaticJournalEntry[] },
  views: readonly ProgrammaticJournalEntry[], ordinary: boolean): ToolResult[] {
  const results = views.flatMap(view => {
    const result = projectCurrentToolResult(view, record.tools, toolResultSourceId(record.runId, view.callId), ordinary)
    return result ? [result] : []
  })
  const pair = results.length === 2 && pairedPreviewResult(results[0]!, results[1]!)
  return pair ? [pair] : results
}

/** A source-backed working value. The caller supplies a trusted original source. */
export function projectModelDeliveryValue(value: unknown, sourceId: string, maxBytes = MODEL_DELIVERY_BYTES, maxTextChars?: number, ordinary = false): unknown {
  const characterLimit = maxTextChars === undefined ? Infinity : Math.max(1024, maxTextChars)
  if (modelJsonFits(value, maxBytes) && (maxTextChars === undefined || (JSON.stringify(value)?.length ?? 0) <= characterLimit)) return value
  const position = contextSourceIndex(sourceId)
  const prior = (value as { modelDelivery?: { source?: { sourceId?: string }; omitted?: ModelValueOmission[] } })?.modelDelivery
  const original = prior?.source?.sourceId
  const priorOmissions = position && typeof original === 'string' && toolResultSource(original)?.runId === position.runId
    && Array.isArray(prior?.omitted) ? prior.omitted : undefined
  const make = (bytes: number) => {
    const page = boundedModelValue(value, { maxBytes: bytes, prioritizeScalars: true, contextSourceId: position ? sourceId : undefined })
    const { value: preview, ...delivery } = page
    // A second cut into an existing excerpt must still reach the stored
    // result, not stop at the end of the first preview.
    if (priorOmissions) for (const part of delivery.omitted ?? []) {
      if (!part.read) continue
      const previous = priorOmissions.find(item => item?.type === 'string' && item.nextOffset === part.total
        && JSON.stringify(item.path) === JSON.stringify(part.path))
      if (!previous) continue
      part.total = previous.total
      part.read.input.sourceId = original + part.read.input.sourceId.slice(sourceId.length)
    }
    return { ...(preview && typeof preview === 'object' && !Array.isArray(preview) ? preview : { excerpt: preview }),
      modelDelivery: { ...delivery, complete: false, sourceId,
        read: historyRead(ordinary, sourceId),
        notice: '仅交付有界片段。省略处有 read 时用其续读，原消息按 sourceId 回读。未展示不表示全部成功或已经读取。' } }
  }
  let bytes = Math.max(1024, maxBytes - 700), projected = make(bytes)
  // textLimit is the existing character-scale request-reduction hint. Measure
  // the encoded JSON characters separately from UTF-8 bytes; the Engine still
  // measures the complete provider payload and its token estimate afterwards.
  while (JSON.stringify(projected).length > characterLimit && bytes > 1024) {
    bytes = Math.max(1024, Math.floor(bytes * .6))
    projected = make(bytes)
  }
  return projected
}

/**
 * The newest tool output has the same delivery limit as older output. Native
 * assistant blocks, signatures, actual arguments and call pairing stay exact.
 * Only host-proven data messages may join this projection; a human user input
 * cannot be silently shortened into a different instruction.
 */
export function projectFinalDeliveryContext(runId: string, messages: readonly ModelChatMessage[], maxBytes = MODEL_DELIVERY_BYTES,
  hostMessageIndexes: ReadonlySet<number> = new Set(), maxTextChars?: number, ordinary = false): ModelChatMessage[] {
  return messages.map((message, index) => {
    if (message.role !== 'tool' && !(hostMessageIndexes.has(index) && ['user', 'assistant'].includes(message.role)
      && !message.tool_calls && !message.nativeResponses && !message.nativeAnthropic) || typeof message.content !== 'string'
      || modelJsonFits(message.content, maxBytes) && (maxTextChars === undefined || message.content.length <= Math.max(1024, maxTextChars))) return message
    let value: unknown = message.content
    try { value = JSON.parse(message.content) } catch { /* Plain text has the same source/range access. */ }
    const content = JSON.stringify(projectModelDeliveryValue(value, contextMessageId(runId, index), maxBytes, maxTextChars, ordinary))
    return { ...message, content }
  })
}

// Only these named envelopes need business receipt interpretation. Stored native
// history retains the previous opaque spelling; recognize it here without
// renaming calls or making old/approximate aliases executable.
const receiptWireNames = new Map(['project.edit', 'project.read', 'project.apply', 'project.save', 'file.open', 'file.read', 'file.write', 'file.patch', 'file.save', 'document.export', 'task.delivery', 'task.note', 'programmatic.execute',
  'view.navigate', ...observationTools,
  'job.status', 'job.wait', 'job.cancel', 'delegate.agent', 'delegate.resume', 'delegate.readonly', 'delegate.start', 'local.run',
].flatMap(name => [
  [modelToolWireName(name), name],
  [`tool_${createHash('sha256').update(name).digest('hex').slice(0, 48)}`, name],
]))

const imagePart = (part: unknown): part is { type: 'image_url'; image_url: { url: string } } => !!part && typeof part === 'object'
  && (part as { type?: unknown }).type === 'image_url' && typeof (part as { image_url?: { url?: unknown } }).image_url?.url === 'string'

function archivedReceiptFacts(name: string, content: string): unknown {
  try {
    const original = JSON.parse(content)
    const apply = contentApplyFact(name, original as ToolResult)
    const operation = operationFact(name, original as ToolResult)
    const saved = saveFact(name, original as ToolResult)
    const exported = exportFact(name, original as ToolResult)
    return { kind: original?.kind, ...(operation ? { operation: {
      operationId: operation.operationId, documentId: operation.documentId, status: operation.status,
      ...('revision' in operation ? { revision: operation.revision } : {}),
    } } : {}), ...(apply ? { commit: apply.commit, usability: apply.usability, diagnostics: apply.diagnostics } : {}),
      ...(saved ? { save: saved } : {}), ...(exported ? { export: exported } : {}) }
  } catch { /* The complete source remains readable even when a diagnostic wasn't JSON. */ }
}

/** Accepted messages are append-only within an active Run. Cache only their
 * immutable metadata; retention, recent rounds and live host facts stay policy
 * inputs to every projection. Weak keys also release disposable projections. */
export class ContextProjectionMetadata {
  private readonly images = new WeakMap<object, number>()
  private readonly facts = new WeakMap<ModelChatMessage, { name: string; value: unknown }>()
  private readonly receipts = new WeakMap<ModelChatMessage, { name: string; message: ModelChatMessage }>()
  private readonly sizes = new WeakMap<ModelChatMessage, number>()
  private readonly contentSizes = new WeakMap<ModelChatMessage, number>()

  imageBytes(part: { image_url: { url: string } }): number {
    let bytes = this.images.get(part)
    if (bytes === undefined) { bytes = Buffer.byteLength(part.image_url.url, 'utf8'); this.images.set(part, bytes) }
    return bytes
  }
  archiveFacts(message: ModelChatMessage, name: string): unknown {
    const previous = this.facts.get(message)
    if (previous?.name === name) return previous.value
    const value = archivedReceiptFacts(name, String(message.content))
    this.facts.set(message, { name, value })
    return value
  }
  receipt(message: ModelChatMessage, name: string): ModelChatMessage {
    const previous = this.receipts.get(message)
    if (previous?.name === name) return previous.message
    const projected = { ...message, content: JSON.stringify(modelToolResult(name, JSON.parse(String(message.content)))) }
    this.receipts.set(message, { name, message: projected })
    return projected
  }
  contentBytes(message: ModelChatMessage): number {
    let bytes = this.contentSizes.get(message)
    if (bytes === undefined) { bytes = Buffer.byteLength(String(message.content ?? ''), 'utf8'); this.contentSizes.set(message, bytes) }
    return bytes
  }
  messageBytes(message: ModelChatMessage): number {
    let bytes = this.sizes.get(message)
    if (bytes === undefined) { bytes = modelJsonBytes(message); this.sizes.set(message, bytes) }
    return bytes
  }
}

export const contextMessageId = (runId: string, index: number) => `run:${runId}:${index}`
/** Match frozen history provenance to its first unused original position in one pass.
 * The temporary serialized keys die with this lookup; no live document fact is cached. */
export function initialHistorySources(record: Pick<ExecutionRunRecord, 'runId' | 'messages' | 'initialMessageCount'> & {
  input: Pick<ExecutionRunRecord['input'], 'inputContext' | 'context'>
}): Map<number, string> {
  const entries = record.input.inputContext ? record.input.inputContext.context.filter(entry => entry.provenance.kind === 'history')
    .map(entry => ({ message: entry.message, sourceId: entry.provenance.id }))
    : (record.input.context ?? []).map(message => ({ message, sourceId: undefined }))
  if (!entries.length) return new Map()
  const positions = new Map<string, { indexes: number[]; next: number }>()
  const keys = entries.map(entry => {
    const key = JSON.stringify(entry.message)
    if (!positions.has(key)) positions.set(key, { indexes: [], next: 0 })
    return key
  })
  record.messages.slice(0, record.initialMessageCount).forEach((message, index) => {
    positions.get(JSON.stringify(message))?.indexes.push(index)
  })
  const sources = new Map<number, string>()
  entries.forEach((entry, index) => {
    const queue = positions.get(keys[index]!)!, position = queue.indexes[queue.next++]
    if (position !== undefined) sources.set(position, entry.sourceId ?? contextMessageId(record.runId, position))
  })
  return sources
}
/** The text-only working view: image payloads stay host-retained; the model sees a reference note. */
export function projectImagesForTextModel(messages: readonly ModelChatMessage[], ordinary = false): ModelChatMessage[] {
  return messages.map(message => {
    if (!Array.isArray(message.content) || !message.content.some(imagePart)) return message
    let imageIndex = -1
    const content = message.content.map(part => {
      if (!imagePart(part)) return part
      imageIndex++
      return { type: 'text' as const, text: `图片由宿主保留；本连接不接收图片。需要时用 ${ordinary ? 'file.read source=history' : 'context.read'} 配合 imageIndexes=[${imageIndex}] 或独立视觉观察取回。` }
    })
    return { ...message, content }
  })
}
export function contextSourceIndex(sourceId: string): { runId: string; index: number } | null {
  const matched = /^run:([^:]+):(\d+)$/.exec(sourceId), index = matched ? Number(matched[2]) : -1
  return matched && Number.isSafeInteger(index) && index >= 0 ? { runId: matched[1], index } : null
}
export const toolResultSourceId = (runId: string, callId: string) => `run:${runId}:tool:${encodeURIComponent(callId)}`
export function toolResultSource(sourceId: string) {
  const match = /^run:([^:]+):tool:(.+)$/.exec(sourceId)
  if (!match) return null
  try { return { runId: match[1]!, callId: decodeURIComponent(match[2]!) } } catch { return null }
}

// A limit explicitly requests that page, including its version and cursor.
// Use the same frozen read as context.read, never reopen the path.
function requestedSourcePage(runId: string, content: string, journal: readonly ProgrammaticJournalEntry[]) {
  let source
  try { source = toolResultSource(JSON.parse(content)?.modelDelivery?.source?.sourceId) }
  catch { return }
  if (source?.runId !== runId) return
  const tool = journal.findLast(entry => entry.callId === source.callId)
  if (tool?.result?.kind !== 'read') return
  const input = tool.call.input as { limit?: number; cursor?: string }
  if (tool.call.name === 'read' && (input.cursor || input.limit) && typeof (tool.result.data as { text?: string })?.text === 'string')
    return JSON.stringify(tool.result)
  if (tool.call.name === 'file.read' && typeof input.limit === 'number') return JSON.stringify({ kind: 'read', data: tool.result.data })
}

/** A disposable model working view. Original messages and native tool pairing remain owned by RunStore. */
export function projectExecutionContext(runId: string, messages: readonly ModelChatMessage[], initialCount: number, mode: 'full' | 'bounded' = 'full', textLimit?: number, historicalMessageIndexes: ReadonlySet<number> = new Set(), hostMessageIndexes: ReadonlySet<number> = new Set(), metadata?: ContextProjectionMetadata,
  journal: readonly (ProgrammaticJournalEntry & { providerCallId?: string; origin?: 'host' })[] = [],
  ordinary?: { delivered?: ReadonlyMap<string, string> },
  documents: readonly ObservationDocument[] = []) {
  // History is evidence, not authority. Ordinary turns keep the representation
  // that first reached the model. Only an explicit pressure pass may retire it.
  const reducing = mode === 'bounded'
  // A newly requested observation batch must reach the next model turn intact.
  // Older working images are cached by individual image, not by a message that may contain six pages.
  const lastAssistant = messages.map(message => message.role).lastIndexOf('assistant')
  const retained = new Set<string>(), seenImages = new Set<string>()
  let retainedBytes = 0, retainedCount = 0
  for (let index = messages.length - 1; reducing && index >= 0; index--) {
    const parts = messages[index]!.content
    if (!Array.isArray(parts)) continue
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex--) {
      const part = parts[partIndex]
      if (!imagePart(part)) continue
      const bytes = metadata ? metadata.imageBytes(part) : Buffer.byteLength(part.image_url.url, 'utf8')
      const fresh = index < initialCount && lastAssistant < initialCount || lastAssistant >= initialCount && index > lastAssistant
      if (fresh || !seenImages.has(part.image_url.url) && retainedCount < 2
        && (retainedCount === 0 || retainedBytes + bytes <= historicalImageBytes)) {
        retained.add(`${index}:${partIndex}`)
        retainedCount++; retainedBytes += bytes; seenImages.add(part.image_url.url)
      }
    }
  }
  // Only the newest, not-yet-consumed round is protected. An old user message
  // cannot pin every later completed tool round for the rest of a long task.
  // Steering and observations after this assistant remain in the same round.
  const lastUser = messages.map(message => message.role).lastIndexOf('user')
  const protectedStart = lastAssistant >= initialCount || historicalMessageIndexes.has(lastAssistant) ? lastAssistant
    : lastUser >= initialCount ? lastUser : messages.length
  const archiveThreshold = Number.isSafeInteger(textLimit) && textLimit! > 0 ? textLimit! : 8000
  // A native run can be a page, command or question. Consult the admitted
  // operation, never infer it from the receipt or rewrite signed call history.
  // Provider ids need only be unique within one assistant response.
  const operations = new Map<string, string[]>()
  for (const entry of journal) if (entry.providerCallId && !entry.origin) {
    const names = operations.get(entry.providerCallId)
    if (names) names.push(entry.call.name)
    else operations.set(entry.providerCallId, [entry.call.name])
  }
  const callNames = new Map<string, string>(), messageTools = new Map<number, string>()
  messages.forEach((message, index) => {
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if (!call || typeof call !== 'object' || Array.isArray(call) || typeof call.id !== 'string'
        || !call.function || typeof call.function !== 'object' || Array.isArray(call.function)
        || typeof call.function.name !== 'string') continue
      const name = receiptWireNames.get(call.function.name) ?? call.function.name
      const operation = index >= initialCount && operations.get(call.id)?.shift()
      callNames.set(call.id, name === 'run' && operation ? operation : name)
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string' && callNames.has(message.tool_call_id))
      messageTools.set(index, callNames.get(message.tool_call_id)!)
  })
  const read = ordinary ? 'file.read source=history' : 'context.read'
  const workingMessages = reducing ? retireSupersededObservationMessages(runId, messages, protectedStart, documents, read, messageTools) : messages
  const sourceExcerpts = new Map<number, ModelChatMessage>()
  const latestNoteIndex = [...messageTools].findLast(([, name]) => name === 'task.note')?.[0]
  let imagesArchived = 0, encodedImageBytesRemoved = 0, toolBytesRemoved = 0
  const projected = workingMessages.map((message, index): ModelChatMessage => {
    const name = messageTools.get(index)
    if (message.role === 'tool' && typeof message.content === 'string'
      && name && (/^job\.(?:status|wait|cancel)$/.test(name) || /^delegate\./.test(name) || name === 'local.run')) {
      try { message = metadata ? metadata.receipt(message, name) : { ...message, content: JSON.stringify(modelToolResult(name, JSON.parse(message.content))) } }
      catch { /* The raw journal stays readable; an unrecognized receipt is not reinterpreted. */ }
    }
    if (historicalMessageIndexes.has(index) && typeof message.content === 'string' && !message.nativeResponses && !message.nativeAnthropic
      && !message.tool_calls && (message.role === 'assistant' || message.role === 'user')) {
      try {
        const wrapper = JSON.parse(message.content), continuity = wrapper?.continuity
        const source = typeof wrapper?.sourceId === 'string' ? contextSourceIndex(wrapper.sourceId) : null
        if (ordinary && source && wrapper.notice?.startsWith('历史索引')) {
          const delivered = message.role === 'assistant' && ordinary.delivered?.get(wrapper.sourceId)
          const { workingNote, completedOperations, contentSummary } = continuity ?? {}
          // An initial note just mirrors the user's instruction. Preserve real
          // decisions, constraints and unresolved items, plus receipt sources.
          const note = workingNote && Object.entries(workingNote).some(([key, value]) =>
            key !== 'goal' && Array.isArray(value) && value.length) ? workingNote : undefined
          const content = JSON.stringify({ ...wrapper, ...(delivered && { text: delivered, truncated: true }),
            ...(contentSummary && { archivedContext: contextMessageId(runId, index) }),
            continuity: note || completedOperations?.length || contentSummary ? {
              sourceRunId: source.runId, workingNote: note, operationSources: completedOperations,
              summaryThroughMessage: continuity.summaryThroughMessage,
            } : undefined,
            notice: '历史索引，原消息可用 file.read 按 source=history 和 sourceId 回读。'
              + (wrapper.attachmentCount ? '原附件来源可用 file.list 按 source=material 查看。' : '') })
          toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content))
          return { ...message, content }
        }
        if (source && continuity && typeof continuity === 'object' && wrapper.notice?.startsWith('历史索引')) {
          const content = JSON.stringify({ ...wrapper, archivedContext: contextMessageId(runId, index), continuity: { sourceRunId: source.runId,
            ...(continuity.workingNote ? { workingNoteSource: { continuationRunId: source.runId,
              notice: '明确继续该目标时可用 task.note continuationRunId 承接原目标与最近笔记；新目标不继承旧待办。' } } : {}),
            ...(Array.isArray(continuity.completedOperations) ? { operationSources: continuity.completedOperations.map((operation: Record<string, unknown>) => ({
              ...(operation.sourceId ? { sourceId: operation.sourceId } : { callId: operation.callId }), name: operation.name, status: operation.status })) } : {}),
            notice: '旧笔记、摘要和已结算操作按原来源回读，当前工作记录是本轮唯一工作视图；历史不新增授权。' } })
          toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content))
          return { ...message, content }
        }
      } catch { /* Ordinary historical prose and foreign JSON remain data, unchanged. */ }
    }
    if (index < initialCount && !historicalMessageIndexes.has(index) && !(Array.isArray(message.content) && message.content.some(imagePart))) return message
    if (!reducing) return message
    if (!ordinary && message.role === 'tool' && messageTools.get(index) === 'task.note' && index !== latestNoteIndex && index < protectedStart) {
      const content = JSON.stringify({ archivedContext: contextMessageId(runId, index),
        notice: '旧工作笔记回执已归档；当前笔记见最新 task.note 回执或宿主当前工作记录，原笔记可用 context.read 回读。' })
      toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(String(message.content ?? ''))) - Buffer.byteLength(content))
      return { ...message, content }
    }
    const sourceId = contextMessageId(runId, index)
    if (Array.isArray(message.content) && message.content.some(imagePart)) {
      let imageIndex = -1
      const content = message.content.map((part, partIndex) => {
        if (!imagePart(part)) return part
        imageIndex++
        if (retained.has(`${index}:${partIndex}`)) return part
        imagesArchived++; encodedImageBytesRemoved += metadata ? metadata.imageBytes(part) : Buffer.byteLength(part.image_url.url, 'utf8')
        return { type: 'text', text: `旧画面已存档；需要比较时用 ${read} 的 sourceId=${sourceId}, imageIndexes=[${imageIndex}] 取回。无需为完成流程重复读取旧图；当前页面请重新观察。` }
      })
      return { ...message, content }
    }
    // The observation owner has already retired only superseded structure and
    // kept unique feedback/diagnostics. A generic excerpt must not undo it.
    if (/^(?:html|view)\.(?:observe|navigate|click|input|check)$/.test(messageTools.get(index) ?? '')) return message
    // Do not let bounded/generic excerpts alter the current function-call chain.
    if (index >= protectedStart && message.role === 'tool') return message
    if (message.role === 'tool' && typeof message.content === 'string' && message.content.length > archiveThreshold) {
      const name = messageTools.get(index) ?? ''
      const receipt = metadata ? metadata.archiveFacts(message, name) : archivedReceiptFacts(name, message.content)
      const excerptLimit = Math.max(200, Math.floor(archiveThreshold * 0.55)), tailLimit = Math.max(100, Math.floor(archiveThreshold * .25))
      const content = JSON.stringify({ archivedContext: sourceId, receipt, characters: message.content.length,
        excerpt: message.content.slice(0, excerptLimit), tail: { offset: Math.max(excerptLimit, message.content.length - tailLimit),
          text: message.content.slice(Math.max(excerptLimit, message.content.length - tailLimit)) },
        notice: '工作上下文片段，非完整结果；' + read + ' 可按原位置重读。' })
      toolBytesRemoved += (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content, 'utf8')) - Buffer.byteLength(content, 'utf8')
      return { ...message, content }
    }
    if (message.role === 'assistant' && !message.nativeResponses && !message.nativeAnthropic) {
      // Native call history must describe actual tool inputs. An archive wrapper
      // in function.arguments teaches the model to submit that wrapper as a new
      // business call. Archive prose/results only; originals remain Run-owned.
      const content = typeof message.content === 'string' && message.content.length > archiveThreshold
        ? `历史过程文本（${message.content.length}字符）已保留于 ${sourceId}；${read} 可重读，当前以正式回执和目标为准。` : message.content
      if (typeof message.content === 'string' && typeof content === 'string') toolBytesRemoved += (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content)
      return { ...message, content }
    }
    return message
  })
  // Retire a complete old native round as one unit. Editing only `content`
  // leaves Responses replaying the original source in nativeResponses.output;
  // rewriting individual signed items/arguments would corrupt continuation.
  // Keep indexes stable for context.read and boundedThroughMessage.
  const archiveIndexes = new Set(hostMessageIndexes)
  for (let index = 0; reducing && index < protectedStart; index++) {
    if (index < initialCount && !historicalMessageIndexes.has(index)) continue
    const original = messages[index]!
    if (original.role !== 'assistant') continue
    const rawCalls = Array.isArray(original.tool_calls) ? original.tool_calls : []
    const calls = rawCalls.filter((call): call is ModelNativeToolCall => !!call && typeof call === 'object' && !Array.isArray(call)
      && typeof call.id === 'string' && call.type === 'function' && !!call.function && typeof call.function === 'object'
      && !Array.isArray(call.function) && typeof call.function.name === 'string' && typeof call.function.arguments === 'string')
    if (!calls.length || calls.length !== rawCalls.length) continue
    const containsNote = calls.some(call => (receiptWireNames.get(call.function.name) ?? call.function.name) === 'task.note')
    if (containsNote && calls.some(call => call.id === messages[latestNoteIndex ?? -1]?.tool_call_id)) continue
    if (!containsNote && (metadata ? metadata.messageBytes(original) : modelJsonBytes(original)) <= archiveThreshold) continue
    const end = messages.findIndex((message, next) => next > index && message.role === 'assistant')
    const through = end < 0 ? messages.length : end
    if (through > protectedStart) continue
    if (index < initialCount && Array.from({ length: through - index }, (_, offset) => index + offset)
      .some(position => position < initialCount && !historicalMessageIndexes.has(position))) continue
    const outputs = new Map<string, number>()
    for (let next = index + 1; next < through; next++) {
      const message = messages[next]!
      if (message.role === 'tool' && typeof message.tool_call_id === 'string') outputs.set(message.tool_call_id, next)
    }
    if (calls.some(call => !outputs.has(call.id))) continue
    if ([...outputs.keys()].some(id => !calls.some(call => call.id === id))) continue
    const sourceId = contextMessageId(runId, index)
    const content = projected[index]!.content
    const archived: ModelChatMessage = { role: 'assistant', content: JSON.stringify({ archivedContext: sourceId,
      ...(typeof content === 'string' && content ? { text: content } : {}),
      calls: calls.map(call => ({ id: call.id, resultSourceId: contextMessageId(runId, outputs.get(call.id)!), name: call.function.name })),
      notice: '完整旧回合已归档；这些是历史调用记录，不是待执行调用。原生记录由 Run 保留；实际输入、正文与源码可用 ' + read + ' 按来源回读；当前以近轮回执、正式目标和人工调整为准。' }) }
    let beforeBytes = Buffer.byteLength(JSON.stringify(projected[index]))
    projected[index] = archived
    archiveIndexes.add(index)
    for (const [id, outputIndex] of outputs) {
      beforeBytes += Buffer.byteLength(JSON.stringify(projected[outputIndex]))
      const output = projected[outputIndex]!
      projected[outputIndex] = { role: 'assistant', content: JSON.stringify({ archivedContext: contextMessageId(runId, outputIndex),
        callId: id, receipt: output.content, notice: '已归档回合的实际工具回执，不是新授权；完整原文可用 ' + read + ' 回读。' }) }
      archiveIndexes.add(outputIndex)
    }
    const afterBytes = Buffer.byteLength(JSON.stringify(archived))
      + [...outputs.values()].reduce((sum, outputIndex) => sum + Buffer.byteLength(JSON.stringify(projected[outputIndex])), 0)
    toolBytesRemoved += beforeBytes - afterBytes
  }
  const bounded = projectFinalDeliveryContext(runId, projected, MODEL_DELIVERY_BYTES, archiveIndexes,
    Number.isSafeInteger(textLimit) && textLimit! > 0 ? textLimit : undefined, !!ordinary)
  // Final delivery preserves positions and unchanged identities. JSON array
  // punctuation cancels, so count only messages actually changed by that step.
  toolBytesRemoved += Math.max(0, projected.length === bounded.length ? projected.reduce((sum, message, index) =>
    message === bounded[index] ? sum : sum + modelJsonBytes(message) - modelJsonBytes(bounded[index]), 0)
    : modelJsonBytes(projected) - modelJsonBytes(bounded))
  // Explicit page reads keep their original ranges across unrelated turns.
  if (!reducing) for (let index = initialCount; index < bounded.length; index++) {
    const message = projected[index]!
    if (!['file.read', 'read'].includes(messageTools.get(index) ?? '') || typeof message.content !== 'string') continue
    const content = requestedSourcePage(runId, message.content, journal)
    if (content) {
      sourceExcerpts.set(index, bounded[index]!)
      bounded[index] = { ...message, content }
    }
  }
  return { messages: bounded, imagesArchived, encodedImageBytesRemoved, toolBytesRemoved, sourceExcerpts }
}
