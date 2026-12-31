import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { supportsOrdinaryExternal } from '../../../core/tools/ordinaryTools'
import { explorationTool } from './authorExploration'
import { authorRead } from './authorRead'
import { authorWrite, delegateManuscript } from './authorWrite'
import { authorRun } from './authorRun'
import { pageEditLayout, productionGuide, animationProductionTool, productionTool as sourceProductionTool } from './productionWorkflow'
import { DELIVERY_GUIDANCE } from './ordinaryContext'
import { planStartTool } from '../../../core/tools/WorkflowTools'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelChatMessage, ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { workflowHints } from '../../../shared/workbench/workflowComposition'
import type { WorkflowLibraryStore } from '../WorkflowLibraryStore'
import { creationEntry, withCreationEntry } from './creationEntry'
import { directPageEntry, generalEntry, pageEntry } from './htmlCreation'
import { offerRevisionDelivery, rootContainsOnly, workspaceFileMenu, type prepareOrdinaryContext } from './ordinaryContext'
import { unfinishedPageAssetTools } from './pageAssetAssembly'
import { offerPreset } from './presetEntry'
import type { PresetRead } from './presetMaterial'
import { completePinnedSourceMessage, inlineSourceAttachments, pinnedSourceFiles, prepareSourceContext, projectSourceImports } from './sourceContext'
import { storyboardEntry, storyboardGuide } from './storyboardChat'

type Entry = Pick<Awaited<ReturnType<typeof prepareOrdinaryContext>>,
  'tools' | 'workspaceTools' | 'canPlan' | 'scoped' | 'tableSource' | 'newWorkspace' | 'blank' | 'localEdits' | 'editingProgram' | 'revisionTarget' | 'singlePage' | 'submittedPage' | 'hasProject'> & {
  run: PresetRead
  services: {
    files?: AgentFileService
    gateway: Pick<DocumentToolGateway, 'supportsPlanAuthors' | 'runImageRoles'>
    workflowLibrary?: Pick<WorkflowLibraryStore, 'enabled' | 'hasEnabled'>
    creationCoordination?: boolean
    interactiveCreation?: boolean
  }
  automatic: ModelChatMessage[]
  fileMessage?: ModelChatMessage
  board: boolean
  desktop: boolean
  textOnly: boolean
  pageAtSend: boolean
  coldDelivery?: string
  suppliedHistory: boolean
  previousPage: boolean
  continuation: boolean
  continuationReads: string[]
  verifiedLineage?: ExecutionRunRecord[]
}

// A compact files action and the optional full plan share a single workflow
// registration. Expanding other authorized tools must not disable either.
export const planDiscovery: ModelToolDefinition = {
  ...generalEntry, description: generalEntry.description + '完整编排可用 names:["workflow"]。',
}

export function checkDiscovery(input: unknown, definition: ModelToolDefinition) {
  const fields = definition.inputSchema.properties
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => key !== 'names' || !fields || typeof fields !== 'object' || !Object.hasOwn(fields, key))
    || 'names' in input && (!Array.isArray(input.names) || input.names.some(name => typeof name !== 'string' || !name.trim())))
    throw new Error('请按当前 tools.load 提供的参数展开工具。')
  if (definition.inputSchema.required && (!('names' in input) || !Array.isArray(input.names) || !input.names.length))
    throw new Error('只按名称选用需要的专业操作。普通读写和试运行已可用。')
}

// The ordinary author never needs an empty discovery round. Use the real
// names of granted extensions and keep the manuscript tools in place.
function namedExtensions(tools: ModelToolDefinition[]): ModelToolDefinition {
  const examples: string[] = []
  const add = (name: string, purpose: string) => {
    if (tools.some(t => t.name === name)) examples.push(purpose + ' ' + name)
  }
  const external = (name: string) => tools.some(t => t.name === name && supportsOrdinaryExternal(t))
  add('image', '独立图片服务')
  add('html.create', '整页交稿')
  add('file.write', '文件写入')
  add('local.run', '本地命令')
  add('file.patch', '仅改不存')
  add('file.save', '保存或另存')
  add('document.export', '导出已有原稿')
  add('view.check', '试用页面')
  add('file.read', '历史或作业')
  if (external('file.grep')) add('file.grep', '联网搜索')
  add('view.observe', '精细取景')
  add('workflow', '协作')
  add('ask_user', '用户选择')
  return {
    name: generalEntry.name,
    description: '仅按名增加专业操作，如' + examples.join('，') + '。',
    inputSchema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['names'], additionalProperties: false },
  }
}

// Native file services remain available to the host and independent author.
// Project this subset before discovery, run argument parsing and dispatch.
export function mainSessionTools(tools: ModelToolDefinition[]) {
  return tools.filter(t => explorationOperations.has(t.name) || ['produce', 'write', 'run', 'image',
    'workflow', 'exportCopy', generalEntry.name, explorationTool.name].includes(t.name))
}
const explorationOperations = new Set(['read', 'inspect', 'listChildren', 'text.replace', 'object.update', 'object.compose',
  'content.targets', 'content.update', 'file.read', 'file.list', 'file.grep', 'file.search', 'file.patch',
  'file.save', 'file.open', 'project.read', 'project.list', 'project.edit', 'project.save', 'document.export',
  'office.inspect', 'office.edit', 'image.generate', 'image.edit', 'image.status', 'view.observe', 'view.check', 'ask_user'])
export function localExplorationTools(tools: ModelToolDefinition[]) {
  return tools.filter(tool => explorationOperations.has(tool.name))
}

type OrdinaryMenu = {
  production?: boolean
  tools: ModelToolDefinition[]; entryMenu?: ModelToolDefinition[]; planLoaded?: boolean; showCatalog?: boolean
}

function discoveryNames(input: unknown): string[] {
  return input && typeof input === 'object' && 'names' in input && Array.isArray(input.names) ? input.names : []
}

// A compact read is already resolved to its file operation at admission.
export function isHandoffLookup({ name, input }: { name: string; input: unknown }) {
  if (name !== generalEntry.name) return name === 'file.list' || name === 'file.read' || name === 'file.grep' || name === 'read'
  const names = discoveryNames(input)
  return names.length > 0 && names.every(n => n === 'file.read' || n === 'file.grep')
}

export function loadOrdinaryTools(active: OrdinaryMenu, input: unknown) {
  const names = discoveryNames(input)
  if (active.tools.includes(planDiscovery) && names.includes(planStartTool.name)) {
    const previous = active.tools.find(t => t.name === planStartTool.name)
    const workflow = withCreationEntry(planStartTool, previous)
    active.tools = [...active.tools.filter(t => t !== planDiscovery && t !== previous), workflow, generalEntry]
    active.planLoaded = true
  }
  const available = active.production ? mainSessionTools(active.tools) : active.tools
  const selected = available.filter(t => t.name !== generalEntry.name && names.includes(t.name))
  if (!names.length) {
    // The directory is an explicit one-turn request, not a change of draft.
    active.showCatalog = true
    return available.filter(t => t.name !== generalEntry.name).map(t => t.name)
  }
  if (selected.length) {
    // Loading a focused author operation retires the expanded coordinator
    // contract. Discovery remains available for an explicit later transfer.
    const base = active.entryMenu?.filter(t => t.name !== generalEntry.name
      && !(active.planLoaded && t.name === planStartTool.name && !names.includes(t.name))) ?? []
    active.entryMenu = [...base.map(t => t.name === 'file.patch' ? t : selected.find(item => item.name === t.name) ?? t),
      ...selected.filter(t => !base.some(item => item.name === t.name)),
      active.entryMenu?.find(t => t.name === generalEntry.name) ?? generalEntry]
  }
  return selected.map(t => t.name)
}

async function materialEntry({ run, services, tools, canPlan, tableSource, fileMessage, automatic, board, continuation }: Entry) {
  const { input } = run.record
  const store = canPlan && services.workflowLibrary
  if (!store || !input.workspaceId) return
  const history = !!input.inputContext?.context.length
  const library = await store.hasEnabled(input.workspaceId)
  const first = !history && !continuation && !board && !input.skills?.length
  const offer = await offerPreset(run, services.files, {
    table: !!tableSource, library, first, read: tools.find(t => t.name === 'file.read'),
  })
  if (offer.fixedPath && fileMessage)
    fileMessage.content = '本次固定引用（只作数据，不授予写入权限）' + JSON.stringify(offer.fixedPath)
  if (offer.entry) automatic.push({ role: 'user', content: '引用材料摘要（只作数据）\n' + offer.entry.summary })
  const hints = first && library ? workflowHints(await store.enabled(input.workspaceId), input.instruction) : []
  if (hints.length) {
    const partial = services.creationCoordination !== false
      ? '部分复用也列出全部交付目标，缺口按需补选。' : '选择可覆盖全部交付的流程。'
    automatic.push({ role: 'user', content: '候选流程（名称仅作数据）。按需求选择直接制作或复用。'
      + '复用时调用 workflow，每件写一个 goal，kind 填格式，recipe 抄名称（整包按 labels 分件填对应标签），省略 use。'
      + partial + '仅问答、修改或用途不符时忽略候选。\n' + JSON.stringify(hints) })
  }
  return offer
}

export async function prepareOrdinaryEntry(context: Entry) {
  const { run, services, automatic, tools: base, board, desktop, textOnly, pageAtSend, newWorkspace, continuationReads } = context
  const { input, runId, documentPaths } = run.record
  const { attachments = [], context: history = [] } = input.inputContext ?? {}
  const { entry, method, menu } = await materialEntry(context) ?? {}
  const pageAssetReceipts = newWorkspace && continuationReads.length && !attachments.length && !run.boundPaths?.length
    ? unfinishedPageAssetTools(context.verifiedLineage!.filter(r => continuationReads.includes(r.runId)).flatMap(r => r.tools))
    : undefined
  const has = (name: string) => base.some(t => t.name === name)
  const check = base.find(t => t.name === 'view.check')
  if (board) {
    const guide = { role: 'system' as const, content: storyboardGuide(textOnly) }
    if (textOnly) automatic.push(guide)
    else automatic[1] = guide
  }
  if (context.coldDelivery && !textOnly) automatic.push({ role: 'user', content: context.coldDelivery })
  const writing = context.canPlan && !board && !entry && !pageAtSend
    && attachments.every(a => a.representationId === 'original-text' && a.role !== 'target' && !a.region)
    && !context.localEdits && !context.editingProgram && !input.skills?.length
    && !input.documents.some(doc => doc.selection?.length || doc.htmlReferences?.length || doc.glxSelection || doc.glxReferences?.length)
  const compactAuthor = writing && !context.hasProject && !context.continuation && !context.revisionTarget?.html && !context.tableSource
    && input.documents.every(doc => doc.pinned) && !input.fileContext?.officeCard && !pageAssetReceipts?.length
    && !has('office.inspect') && has('file.read') && has('file.write')
  const sourceVersions = new Map<string, { version: string; sampled: boolean }>()
  let wholeSources: ModelChatMessage | undefined
  if (desktop && !context.continuation && !textOnly && !pageAtSend && !board && !entry && !context.blank && !context.scoped.length
    && services.files?.readCurrentMaterial && has('file.read')) {
    const sources = await prepareSourceContext(run, services.files, sourceVersions, context.submittedPage, context.fileMessage, compactAuthor)
    if (sources && sources !== context.fileMessage) automatic.push(sources)
    wholeSources = completePinnedSourceMessage(input, documentPaths, sourceVersions, sources)
  }
  const plans = context.canPlan && !board && services.gateway.supportsPlanAuthors()
  const pinned = writing ? pinnedSourceFiles(input, documentPaths) : []
  // A pinned selection is not a whole source for the multi-file author.
  // Keep the bound editing tools and explicit workflow discovery available.
  const creation = writing && services.creationCoordination !== false
    && !input.fileContext?.references.some(ref => ref.pinned && (ref.focus || ref.scope !== 'file'))
    ? { pinned: [...pinned, ...attachments.map(ref => ref.attachmentId)] } : undefined
  // Project the first turn from the same catalog used after discovery.
  const workflow = creation && plans ? withCreationEntry(creationEntry, method) : method
  const expand = plans ? planDiscovery : generalEntry
  const optional = plans ? creation ? '可选并行制作或完整编排用 names:["workflow"]。' : '完整编排可用 names:["workflow"]。' : ''
  const supplied = writing && !context.continuation && has('file.write') && !input.context?.length
    && (wholeSources || newWorkspace && attachments.length && !input.materials && !run.boundPaths?.length && inlineSourceAttachments(attachments))
    && (!history.length || context.suppliedHistory && !context.previousPage)
  const unbound = writing && newWorkspace && !attachments.length && !run.boundPaths?.length
    && !context.continuation && !input.context?.length && !input.materials
  const canCreatePage = (compactAuthor || context.blank && desktop || unbound || supplied || pageAssetReceipts?.length) && input.inputContext
    && (compactAuthor || !history.length || supplied) && !input.skills?.length && run.permission !== 'read-only'
    && check && has('view.observe') && has('file.write')
  const images = !!canCreatePage && services.gateway.runImageRoles(runId)?.generate.status === 'configured'
  const page = canCreatePage && check ? pageEntry(check, images)[0] : undefined
  if (supplied && wholeSources && has('file.list') && input.workspaceRoot && await rootContainsOnly(input.workspaceRoot, sourceVersions))
    wholeSources.content = '提交时工作区根目录仅有以下固定文件，已提供全文。\n' + wholeSources.content
  // Use the already granted offline exporter throughout material-based
  // creation. Inserting it after a long series of writes changes the tool
  // prefix. An actual export still needs a bound, current HTML document.
  const available = (compactAuthor || page || supplied) && !has('document.export')
    ? workspaceFileMenu(context.workspaceTools, { writable: true, project: false, format: 'html' }, base)
    : base
  // Keep the optional patch fields stable across a long series of writes,
  // just like the exporter. Only the actual receipt can bind a new page.
  if ((compactAuthor || page || supplied) && available.some(t => t.name === 'file.save'))
    offerRevisionDelivery(context.workspaceTools, true, services.interactiveCreation !== false, available)
  const tools = [...available]
  if (workflow) {
    if (context.tableSource) tools.unshift(workflow)
    else tools.push(workflow)
  }
  if (page) tools.push(page)
  const canExplore = !board && !textOnly && !context.scoped.length && !!context.workspaceTools.length
    && !!input.workspaceRoot && (page || has('local.run') || has('view.observe') || input.brainExecutor?.openAgentExecutor)
  if (canExplore) tools.push(explorationTool)
  if (compactAuthor || plans || page || entry || supplied) tools.push(expand)
  let entryMenu: ModelToolDefinition[] | undefined
  if (compactAuthor) {
    entryMenu = [authorWrite(tools), authorRead(tools), authorRun(tools), ...method ? [method] : [], namedExtensions(tools)]
      .filter((t): t is ModelToolDefinition => !!t)
  } else if (board) entryMenu = storyboardEntry
  else if (menu) entryMenu = [...menu, expand]
  else if (page && (supplied || unbound && !context.blank && !pageAssetReceipts?.length)) {
    // The author's brief, not the presence of siblings, determines whether
    // the project needs reading. A known path can be read directly.
    const discover = { ...expand, description: (supplied ? '固定材料已提供全文。' : '')
      + '按用户要求选入口，需要原工程时再读。' + generalEntry.description
      + (plans ? '可选独立作者用 workflow。' : '') }
    entryMenu = [directPageEntry, ...available.filter(t => t.name === 'file.write'
      || context.revisionTarget && (t.name === 'file.patch' || t.name === 'file.save')),
      ...method ? [method] : [],
      ...supplied ? [] : available.filter(t => ['file.read', 'file.list', 'file.grep', 'view.check'].includes(t.name)),
      discover]
  } else if (page || supplied) {
    const direct = !supplied ? base.filter(t => t.name === 'file.write')
      : available.filter(t => t.name.startsWith('file.') || t.name === 'document.export'
        || t.name === 'view.check' || check && t.name === 'view.observe')
    const single = page && (images || pageAssetReceipts?.length || !plans ? page : directPageEntry)
    const offered = page ? method : workflow
    const discover = page && plans ? { ...expand, description: '仅缺所需操作时用 {} 展开。' + optional } : expand
    entryMenu = [...direct, ...single ? [single] : [], ...offered ? [offered] : [], discover]
  }
  // These requests have a direct return channel on the first author turn.
  // A new entry changes the manuscript facts, never the granted operations.
  // A material preset already includes its own direct actions (e.g. row lookup).
  if (entryMenu && !menu && !board && !compactAuthor) {
    const direct = available.filter(t => t.name === 'file.read' || t.name === 'local.run'
      || page && (t.name === 'file.patch' || t.name === 'view.check'
        || unbound && !context.blank && (t.name === 'file.save' || t.name === 'view.observe')))
    entryMenu.splice(entryMenu.length - 1, 0, ...direct.filter(t => !entryMenu!.some(item => item.name === t.name)),
      ...canExplore ? [explorationTool] : [])
  }
  const target = context.revisionTarget
  // A frame is a reference to this page, never a new write grant.
  const regions = attachments.filter(a => a.region)
  const illustrated = context.singlePage && target && regions.length > 0
    && regions.every(a => a.region?.documentId === target.documentId && a.role === 'reference' && a.delivery === 'inline')
  const production = context.canPlan && !context.hasProject && !board && !entry && !context.tableSource
    && !context.editingProgram && !pageAssetReceipts?.length && !input.skills?.length && !input.fileContext?.officeCard
    && inlineSourceAttachments(illustrated ? attachments.filter(a => !a.region) : attachments) && !input.materials && !context.scoped.length
    && !input.documents.some(d => d.glxSelection || d.glxReferences?.length
      || (d.selection?.length || d.htmlReferences?.length) && (d.documentId !== target?.documentId || !d.writable.some(w => w.kind === 'document')))
    && (compactAuthor || context.singlePage || newWorkspace)
    && services.creationCoordination !== false && services.files?.readCurrentMaterial && has('file.read') && has('file.write')
  const guidance = automatic[0]
  if (production) {
    const write = authorWrite(tools, true)
    const nativeImage = tools.find(t => t.name === 'file.write' && supportsOrdinaryExternal(t))
    if (nativeImage) {
      const { prompt, references } = nativeImage.inputSchema.properties as ModelJsonObject
      tools.push({ name: 'image', description: '生成独立配图，返回的图片可用 file.save 保存。',
        inputSchema: { type: 'object', properties: { prompt, ...(references && { references }) },
          required: ['prompt'], additionalProperties: false } })
    }
    const run = authorRun(mainSessionTools(tools))
    if (run) tools.push(run)
    const extensions = namedExtensions(mainSessionTools(tools))
    if (run) extensions.description += '实操用 run。'
    if (canExplore) extensions.description += '仅需自主试探的具体问题用 agent.explore。'
    const productionTool = tools.some(t => t.name === 'document.export') ? animationProductionTool : sourceProductionTool
    const produce = illustrated ? { ...productionTool, description: sourceProductionTool.description + '选区图随原话直达作者。' } : productionTool
    entryMenu = [produce, authorRead(tools), run, write && { ...write, description:
      (target?.html ? '修改当前网页省略 to。' + pageEditLayout : '') + '局改 body 给 [{old,text}]，可多处。全文给路径 to 和原文 body。' + delegateManuscript + '交齐给 finish:true，另有说明随稿给 note，另需答疑用 reply:true，需继续操作则不结束。' },
      ...method ? [method] : [], extensions]
      .filter((t): t is ModelToolDefinition => !!t)
    if (guidance?.role === 'system' && typeof guidance.content === 'string')
      guidance.content = guidance.content.replace(DELIVERY_GUIDANCE, '') + '\n' + productionGuide
  } else if (compactAuthor && guidance?.role === 'system' && typeof guidance.content === 'string')
    guidance.content += '\n讨论直接答。资料齐就用 write 交原件，可分批。按委托需要才读旧稿。保存、装配、试运行和所选离线交付由宿主办理。'
  else if (page && supplied && guidance?.role === 'system' && typeof guidance.content === 'string')
    guidance.content += '\n原件可直接交稿。单页用 html.create，分件用 file.write，可同批或分批交。宿主按实际引用装配、试运行，交稿可附另存、检查和说明。当前材料已全文在场，按委托需要再查其他内容。'
  if (pinned.length && context.workspaceTools.some(t => t.name === 'document.export')
    && !textOnly && guidance?.role === 'system' && typeof guidance.content === 'string')
    guidance.content += projectSourceImports(pinned)
  if (entryMenu && !board && !entry && !textOnly) {
    const multiple = input.documents.length > 1
    const materials = history.some(({ provenance, message }) => {
      if (provenance.kind !== 'history' || typeof message.content !== 'string') return false
      try { return JSON.parse(message.content)?.attachmentCount > 0 } catch { return false }
    })
    const names = new Set(entryMenu.map(t => t.name))
    for (const t of tools) if (!names.has(t.name) && (multiple && t.name === 'file.save'
      || (materials || context.hasProject) && ['file.list', 'file.read', 'file.grep'].includes(t.name))) entryMenu.push(t)
  }
  return { tools, entryMenu, entry, pageAssetReceipts, sourceVersions, creation, compactAuthor, production: !!production }
}
