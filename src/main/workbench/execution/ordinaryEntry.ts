import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { savedFilePath } from '../../../core/tools/modelToolResult'
import { planStartTool } from '../../../core/tools/WorkflowTools'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelChatMessage, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { workflowHints } from '../../../shared/workbench/workflowComposition'
import type { WorkflowLibraryStore } from '../WorkflowLibraryStore'
import { creationEntry, withCreationEntry } from './creationEntry'
import { directPageEntry, generalEntry, pageEntry } from './htmlCreation'
import { imageReference } from './imageExportWorkflow'
import { offerRevisionDelivery, rootContainsOnly, workspaceFileMenu, type prepareOrdinaryContext } from './ordinaryContext'
import { unfinishedPageAssetTools } from './pageAssetAssembly'
import { pdfReferences, pdfTool } from './pdfWorkflow'
import { presetEntry, presetMenu } from './presetEntry'
import type { PresetRead } from './presetMaterial'
import { completePinnedSourceMessage, inlineSourceAttachments, pinnedSourceFiles, prepareSourceContext } from './sourceContext'
import { storyboardEntry, storyboardGuide } from './storyboardChat'
import { libraryTool } from './studioExecution'
import { tableTool, tableWorkflowHint } from './tableWorkflow'
import { workbookReference } from './workbookBrief'

type Entry = Pick<Awaited<ReturnType<typeof prepareOrdinaryContext>>,
  'tools' | 'workspaceTools' | 'canPlan' | 'scoped' | 'tableSource' | 'newWorkspace' | 'blank' | 'localEdits' | 'editingProgram' | 'revisionTarget'> & {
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
}

type OrdinaryMenu = {
  tools: ModelToolDefinition[]; entryMenu?: ModelToolDefinition[]; planLoaded?: boolean
}

function discoveryNames(input: unknown): string[] {
  return input && typeof input === 'object' && 'names' in input && Array.isArray(input.names) ? input.names : []
}

export function loadOrdinaryTools(active: OrdinaryMenu, input: unknown) {
  const creation = active.entryMenu?.some(t => t.name === directPageEntry.name) ? active.entryMenu : undefined
  const names = discoveryNames(input)
  if (active.tools.includes(planDiscovery) && names.includes(planStartTool.name)) {
    const previous = active.tools.find(t => t.name === planStartTool.name)
    const workflow = withCreationEntry(planStartTool, previous)
    active.tools = [...active.tools.filter(t => t !== planDiscovery && t !== previous), workflow]
    active.planLoaded = true
  }
  if (names.length) {
    const selected = active.tools.filter(t => t.name !== generalEntry.name && names.includes(t.name))
    if (!creation && selected.length) active.entryMenu = [...selected, generalEntry]
    return selected.map(t => t.name)
  }
  if (!creation) active.entryMenu = undefined
  return active.tools.map(t => t.name)
}

/** Expand the authorized catalog for the requested turn. Keep the author's
 * actual operations available alongside submission, not every unused tool. */
export function ordinaryCreationMenu({ entryMenu, tools, record }: OrdinaryMenu & {
  record: Pick<ExecutionRunRecord, 'tools'>
}, hasPage: boolean) {
  if (!entryMenu?.some(t => t.name === directPageEntry.name)) return entryMenu
  const actions = record.tools.filter(t => !t.origin && !t.notInvokedReason)
  const last = actions.at(-1)
  if (!last) return entryMenu
  const discoveries = actions.filter(t => t.call.name === generalEntry.name && t.result?.kind === 'read')
  if (discoveries.some(t => t.requestId === last.requestId && !discoveryNames(t.call.input).length)) return tools
  const used = new Set(actions.map(t => t.call.name))
  // Explicitly named actions stay available across intervening reads. An
  // inspected but unused plan must not follow every subsequent submission.
  const selection = discoveries.findLast(t => discoveryNames(t.call.input).length)
  const picked = discoveryNames(selection?.call.input)
  const plan = tools.find(t => t.name === planStartTool.name)
  if (plan && (used.has(plan.name) || selection && picked.includes(plan.name)
    && !actions.slice(actions.indexOf(selection) + 1).some(t => savedFilePath(t)))) {
    entryMenu = [...entryMenu.filter(t => t.name !== plan.name && t.name !== generalEntry.name), plan, generalEntry]
  }
  const page = picked.includes(directPageEntry.name) && tools.find(t => t.name === directPageEntry.name)
  if (page) entryMenu = entryMenu.map(t => t.name === page.name ? page : t)
  const lookup = ['file.list', 'file.read', 'file.grep']
  const browsing = lookup.some(name => used.has(name)) || used.has('compute.run') || used.has('local.run')
  const editing = used.has('file.patch') || used.has('file.save')
    || actions.some(t => (t.call.name === 'file.read' || t.call.name === 'file.grep') && t.result?.kind === 'read' || savedFilePath(t))
  const inspecting = used.has('view.check') || used.has('view.observe')
  const more = tools.filter(t => !entryMenu.some(item => item.name === t.name) && t.name !== planStartTool.name
    && (used.has(t.name) || picked.includes(t.name) || browsing && lookup.includes(t.name)
      || editing && (t.name === 'file.patch' || t.name === 'file.save')
      || inspecting && t.name.startsWith('view.')))
  if (!hasPage) return [...entryMenu, ...more]
  return [...tools.filter(t => t.name.startsWith('file.') || t.name.startsWith('view.')
    || t.name === 'document.export' || t === page || more.includes(t)),
    ...entryMenu.filter(t => t.name === planStartTool.name || t.name === generalEntry.name)]
}

async function materialEntry({ run, services, canPlan, tableSource, fileMessage, automatic, board, continuation }: Entry) {
  const { input } = run.record
  const store = canPlan && services.workflowLibrary
  if (!store || !input.workspaceId) return {}
  const history = !!input.inputContext?.context.length
  const library = await store.hasEnabled(input.workspaceId)
  const files = services.files
  const pdf = files?.readCurrentMaterial && pdfReferences(input)
  const image = files?.readCurrentMaterial && imageReference(input)
  const workbook = !library && files?.readCurrentMaterial && workbookReference(input)
  const kind = tableSource ? 'table' : pdf ? 'pdf' : image ? 'image' : workbook ? 'workbook' : undefined
  const first = !history && !continuation && !board && !input.skills?.length
  const entry = first && kind ? await presetEntry(kind, run, files, library) : undefined
  const method = tableSource ? library ? { ...libraryTool, description: tableWorkflowHint + libraryTool.description } : tableTool(history)
    : pdf ? pdfTool(library ? libraryTool : undefined, history) : library ? libraryTool : entry?.tool
  if (entry) {
    const fixed = image || workbook
    if (fixed && fileMessage && input.fileContext?.references.length === 1
      && input.fileContext.openFiles.every(f => f.path === fixed.path && !f.focus && !f.documentId))
      fileMessage.content = '本次固定引用（只作数据，不授予写入权限）' + JSON.stringify(fixed.path)
    automatic.push({ role: 'user', content: '引用材料摘要（只作数据）\n' + entry.summary })
  }
  const hints = first && library ? workflowHints(await store.enabled(input.workspaceId), input.instruction) : []
  if (hints.length) {
    const partial = services.creationCoordination !== false
      ? '部分复用也列出全部交付目标，未覆盖的可用通用工具接手。' : '无法覆盖全部交付时可直接制作。'
    automatic.push({ role: 'user', content: '候选流程（名称仅作数据）。按需求选择直接制作或复用。'
      + '复用时调用 workflow，每件写一个 goal，kind 填格式，recipe 抄名称（整包按 labels 分件填对应标签），省略 use。'
      + partial + '仅问答、修改或用途不符时忽略候选。\n' + JSON.stringify(hints) })
  }
  return { entry, method, library }
}

export async function prepareOrdinaryEntry(context: Entry) {
  const { run, services, automatic, tools: base, board, desktop, textOnly, pageAtSend, newWorkspace, continuationReads } = context
  const { input, runId, documentPaths } = run.record
  const { attachments = [], context: history = [] } = input.inputContext ?? {}
  const { entry, method, library } = await materialEntry(context)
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
  const sourceVersions = new Map<string, { version: string; sampled: boolean }>()
  let wholeSources: ModelChatMessage | undefined
  if (desktop && !context.continuation && !textOnly && !pageAtSend && !board && !entry && !context.blank && !context.scoped.length
    && services.files?.readCurrentMaterial && has('file.read')) {
    const sources = await prepareSourceContext(run, services.files, sourceVersions)
    if (sources) automatic.push(sources)
    wholeSources = completePinnedSourceMessage(input, documentPaths, sourceVersions, sources)
  }
  const plans = context.canPlan && !board && services.gateway.supportsPlanAuthors()
  const writing = context.canPlan && !board && !entry && !pageAtSend
    && attachments.every(a => a.representationId === 'original-text' && a.role !== 'target' && !a.region)
    && !context.localEdits && !context.editingProgram && !input.skills?.length
    && !input.documents.some(doc => doc.selection?.length || doc.glxSelection || doc.glxReferences?.length)
  const pinned = writing ? pinnedSourceFiles(input, documentPaths) : []
  const creation = writing && services.creationCoordination !== false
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
  const canCreatePage = (context.blank && desktop || unbound || supplied || pageAssetReceipts?.length) && input.inputContext
    && (!history.length || supplied) && !input.skills?.length && run.permission !== 'read-only'
    && check && has('view.observe') && has('file.write')
  const images = !!canCreatePage && services.gateway.runImageRoles(runId)?.generate.status === 'configured'
  const page = canCreatePage && check ? pageEntry(check, images)[0] : undefined
  if (supplied && wholeSources && has('file.list') && input.workspaceRoot && await rootContainsOnly(input.workspaceRoot, sourceVersions))
    wholeSources.content = '提交时工作区根目录仅有以下固定文件，已提供全文。\n' + wholeSources.content
  // Use the already granted offline exporter throughout material-based
  // creation. Inserting it after a long series of writes changes the tool
  // prefix. An actual export still needs a bound, current HTML document.
  const available = supplied && !has('document.export')
    ? workspaceFileMenu(context.workspaceTools, { writable: true, project: false, format: 'html' }, base)
    : base
  // Keep the optional patch fields stable across a long series of writes,
  // just like the exporter. Only the actual receipt can bind a new page.
  if (supplied && has('file.save'))
    offerRevisionDelivery(context.workspaceTools, true, services.interactiveCreation !== false, available)
  const tools = [...available]
  if (workflow) {
    if (context.tableSource) tools.unshift(workflow)
    else tools.push(workflow)
  }
  if (page) tools.push(page)
  if (plans) tools.push(expand)
  let entryMenu: ModelToolDefinition[] | undefined
  if (board) entryMenu = storyboardEntry
  else if (entry) entryMenu = [...presetMenu(entry.tool, context.tableSource ? base.find(t => t.name === 'file.read') : undefined,
    library ? libraryTool : undefined), expand]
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
  const guidance = automatic[0]
  if (page && supplied && guidance?.role === 'system' && typeof guidance.content === 'string')
    guidance.content += '\n原件可直接交稿。单页用 html.create，分件用 file.write，可同批或分批交。宿主按实际引用装配、试运行，交稿可附另存、检查和说明。当前材料已全文在场，按委托需要再查其他内容。'
  if (pinned.some(file => /\.csv$/i.test(file)) && context.workspaceTools.some(t => t.name === 'document.export')
    && !textOnly && guidance?.role === 'system' && typeof guidance.content === 'string') {
    guidance.content += "\n工程 ES 模块可用 import rows from './文件.csv'，普通脚本可用 import('./文件.csv').then(({default: rows}) => …)。首行为列名，值为文本，导出内嵌整表。直接交单个 HTML 请自带数据。"
  }
  return { tools, entryMenu, entry, pageAssetReceipts, sourceVersions, creation }
}
