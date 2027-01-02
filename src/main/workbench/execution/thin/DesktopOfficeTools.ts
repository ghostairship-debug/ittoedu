import path from 'node:path'
import { sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { z } from 'zod'
import { agentFileSchemas, fileReadDescription, type AgentFileContext } from '../../../../core/tools/AgentFileTools'
import { isOfficeContentTool, officeCardMutationSchema, officeContentSchemas, projectOfficePath } from '../../../../core/tools/OfficeContentTools'
import { ToolError } from '../../../../core/tools/ToolError'
import { compactToolInputError } from '../../../../core/tools/ToolInputDiagnostic'
import { loadToolsDefinition, loadToolsSchema, requestedTools } from '../../../../core/tools/ToolRegistration'
import { modelAcceptsImages, type ModelJsonObject, type ModelToolDefinition } from '../../../../shared/workbench/modelProvider'
import type { ExecutionToolRecord } from '../../../../shared/workbench/execution'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { contextReadSchema, contextReadTool, readContextMessage } from '../ContextReadTool'
import { toolResultSource, toolResultSourceId } from '../ExecutionContextProjection'
import { conflictsWithUnresolvedEffects } from '../executionEffectScope'
import { officeCardProposal, officeSelectionLocked, prepareOfficeCardEdit, validateOfficeCardPath } from '../officeCardScope'
import { errorMessage } from '../executors/types'
import type { DesktopInput } from './DesktopInput'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { TurnJournal } from './TurnJournal'

async function authorizeOfficeWrite({ documents, gateway }: ThinExecutionEngineOptions, log: TurnJournal,
  desktop: DesktopInput, context: AgentFileContext, tool: ExecutionToolRecord, destination?: string) {
  const { runId, input, tools } = log.record
  const { call, callId } = tool
  const { name } = call
  if (!isOfficeContentTool(name) || name === 'office.inspect') return
  const card = input.fileContext?.officeCard
  const project = projectOfficePath(call) !== undefined
  if (card) {
    if (!!card.project !== project) throw new ToolError('office-selection', '请修改这张卡片引用的原件。')
    prepareOfficeCardEdit(card, tool, tools.slice(0, tools.indexOf(tool)))
  }
  const scope = project ? { paths: [], outside: false } : await documents.agentFiles.preflightOffice(context, name, call.input)
  if (destination && !sameWorkspacePath(scope.paths[0], destination)) throw new ToolError('office-selection', '只能修改受托的 Office 原件')
  if (card && !project) validateOfficeCardPath(card, scope.paths[0]!)
  tool.effectPaths = scope.paths
  const unknown = tools.filter(t => isOfficeContentTool(t.call.name) && t.result?.kind === 'error'
    && t.result.code === 'tool-outcome-unknown').map(t => ({ names: ['office'], paths: t.effectPaths }))
  if (conflictsWithUnresolvedEffects(unknown, ['office'], undefined, scope.paths))
    throw new ToolError('unresolved-prior-tool', '此原件上次写入结果未知，未重复写入。')
  await log.save()
  await desktop.authorize(scope.paths[0] ?? card?.project?.documentId ?? card?.path ?? '工程原件', { name,
    preview: card && name === 'office.edit' ? officeCardProposal(card, call) : undefined })
  if (scope.outside) gateway.authorizeOperationPaths(runId, callId, scope.paths)
}

/** Card tools and delegated discovery share the gateway's catalog. A reference
 * alone grants only the file reader, never discovery or an Office writer. */
export async function installOfficeTools(options: ThinExecutionEngineOptions,
  log: TurnJournal, desktop: DesktopInput, signal: AbortSignal, author?: { destination: string; tools: DesktopInput['tools']; draftOnly: boolean }) {
  const mounted = author?.tools ?? desktop.tools
  const { gateway, documents } = options
  const { input, runId, delegatedBy, tools: journal } = log.record
  const card = input.fileContext?.officeCard
  const access = gateway.runFileAccess(runId)!
  const files = documents.agentFiles
  const context = { ...access, runId, signal, assertActive: () => signal.throwIfAborted(),
    workspaceRoot: access.workspaceRoot!, boundPaths: Object.values(access.boundPaths ?? {}) }
  const locked = () => !!card && (card.separateBlockId || officeSelectionLocked(card, journal))
  const vision = modelAcceptsImages(input.selection.connection.capabilities.vision)
  const family = (name: string) => isOfficeContentTool(name) ? 'office' : name === 'compute.run' ? 'jobs' : null
  const compute = card && !card.project && !locked() && access.permission !== 'read-only'
    ? gateway.ordinaryTools().find(t => t.name === 'compute.run') : undefined
  const office = new Map<string, ModelToolDefinition>()

  function mount({ name, description, inputSchema }: ModelToolDefinition) {
    if (mounted.some(tool => tool.name === name)) return
    mounted.push({ name, label: name, description, parameters: inputSchema, executionMode: 'sequential',
      async execute(id) {
        const tool = log.currentTool
        let receipt: ToolResult, pictures: ModelJsonObject[] = []
        try {
          signal.throwIfAborted()
          if (name === 'context.read') {
            const query = contextReadSchema.parse(tool.call.input)
            const source = toolResultSource(query.sourceId)
            const original = source?.runId === runId && journal.find(t => t.callId === source.callId)?.result
            if (!original) throw new Error('本任务没有这条回执')
            const archived = readContextMessage({ role: 'user', content: [
              { type: 'text', text: JSON.stringify(original) }, ...await proof(original, query.sourceId),
            ] }, query)
            pictures = archived.modelMessage?.content as ModelJsonObject[] ?? []
            receipt = { kind: 'read', data: archived.data }
          } else receipt = await dispatch(tool)
        } catch (error) {
          signal.throwIfAborted()
          receipt = error instanceof z.ZodError ? compactToolInputError(error, tool.call)
            : { kind: 'error', code: (error as { code?: string }).code ?? (card && isOfficeContentTool(name)
              ? 'office-selection' : 'invalid-operation'), message: errorMessage(error) }
        }
        if (receipt.kind === 'read' && receipt.images?.length)
          pictures = await proof(receipt, toolResultSourceId(runId, tool.callId))
        return { content: [{ type: 'text', text: JSON.stringify(receipt) }], isError: receipt.kind === 'error',
          details: { receipt, pictures } }
      } })
  }

  async function proof(result: ToolResult, source: string): Promise<ModelJsonObject[]> {
    if (result.kind !== 'read' || !result.images?.length) return []
    if (!vision) return [{ type: 'text', text: '本连接不接收图片，尚未看图。' }]
    const images = await gateway.prepareResultImages(runId, result)
    const parts: ModelJsonObject[] = [{ type: 'text', text: `印样（sourceId=${source}）` }]
    for (const { bytes, mimeType, label, detail } of images) {
      if (label) parts.push({ type: 'text', text: label })
      parts.push({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`, ...(detail && { detail }) } })
    }
    return parts
  }

  async function dispatch(tool: ExecutionToolRecord): Promise<ToolResult> {
    const { call, callId } = tool
    const { name } = call
    if (name === 'file.read') {
      const { data } = await files.execute(context, name, call.input, gateway.operationIdentity(runId, callId))
      return { kind: 'read', data }
    }
    if (name === 'tools.load') {
      const { families = [], names = [] } = loadToolsSchema.parse(call.input)
      const allowed = [...office.values(), ...compute && !locked() ? [compute] : []]
      const available = (await gateway.availableToolFamilies(runId)).flatMap(entry => {
        const count = allowed.filter(t => family(t.name) === entry.family).length
        return count ? [{ ...entry, count }] : []
      })
      const selected = requestedTools(allowed, families, names, family, key => !!family(key))
      for (const definition of selected.tools) mount(definition)
      return { kind: 'read', data: { loaded: selected.loaded, available, unavailable: selected.unavailable } }
    }
    if (name === 'compute.run') {
      if (locked()) return { kind: 'error', code: 'office-selection', message: '仅修改选区，不能用计算绕过范围限制。' }
      const js = (call.input as { language?: string }).language === 'javascript'
      const native = !js && gateway.usesNativePython && access.permission !== 'full'
        ? await gateway.prepareNativeCompute(runId, callId, call.input) : undefined
      await desktop.authorize(js ? 'JavaScript' : 'Python', { name, native: !!native, preview: JSON.stringify(native?.preview ?? call.input) })
      native?.approve()
    }
    await authorizeOfficeWrite(options, log, desktop, context, tool, author?.destination)
    signal.throwIfAborted()
    return gateway.execute(runId, callId, call)
  }

  if (access.workspaceRoot) mount({ name: 'file.read', description: fileReadDescription,
    inputSchema: z.toJSONSchema(agentFileSchemas['file.read']) as ModelJsonObject })
  if (!author) {
    if (!card && (!delegatedBy || desktop.selectionOnly)) return
    mount(loadToolsDefinition)
    mount(contextReadTool)
  }
  const names = author ? [...author.draftOnly ? [] : ['office.create'], 'office.inspect', 'office.edit', 'office.deepEdit']
    : card ? ['office.inspect', 'office.edit', 'office.deepEdit', ...card.project ? [] : ['office.acceptCandidate']]
    : Object.keys(officeContentSchemas)
  const format = card && path.extname(card.path).slice(1).toLowerCase()
  await gateway.loadToolFamilies(runId, [], author && !author.draftOnly ? [...names, 'office.save'] : names, signal)
  for (const { name, description, schema } of await gateway.describeRun(runId)) {
    if (!names.includes(name) || access.permission === 'read-only' && name !== 'office.inspect') continue
    const inputSchema = officeCardMutationSchema(name, format, card?.selection) ?? schema as ModelJsonObject
    const definition = { name, description, inputSchema }
    office.set(name, definition)
    if (card || author) mount(definition)
  }
}
