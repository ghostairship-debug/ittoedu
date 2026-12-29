import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { presetSummaryLimit, type PresetRead, type PresetRun } from './presetMaterial'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowNode } from '../../../shared/workbench/workflow'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { libraryInputSchema, libraryTool } from './studioExecution'
import { pdfReferences, pdfTool, compilePdfWorkflow, pdfAssembly, pdfRequest, pdfSaveCall, preparePdfEntry } from './pdfWorkflow'
import { imageReference, compileImageExport, imageAssembly, imageExportRequest, imageSaveCall, prepareImageEntry } from './imageExportWorkflow'
import { compileTableWorkflow, expandTableRequest, prepareTableEntry, readSiteTable, requestsTable, tableTool, tableWorkflowHint } from './tableWorkflow'
import { prepareWorkbookEntry, workbookReference } from './workbookBrief'
import { siteAssembly, siteSaveCall } from './dataSiteWorkflow'
import { briefTool } from '../office/workflowBrief'

// Questions about individual records should not pay for loading every editing tool.
function presetMenu(preset: ModelToolDefinition, read?: ModelToolDefinition, library?: ModelToolDefinition) {
  // Both routes use the same workflow action. Their required arguments differ.
  const tool: ModelToolDefinition = library ? {
    ...preset, description: preset.description + ' 或复用库流程，按 goals 提交，不混填两种参数。' + library.description,
    inputSchema: { ...preset.inputSchema, properties: { ...library.inputSchema.properties as object,
      ...preset.inputSchema.properties as object } },
  } : preset
  if (library) delete tool.inputSchema.required
  // Brief input already includes every row and note, including unsaved changes.
  if (!read || preset === briefTool) return [tool]
  const props = read.inputSchema.properties as ModelToolDefinition['inputSchema']
  const fields = ['path', 'target', 'view', 'limit', 'offset', 'cursor']
  return [tool, { ...read, description: '用于在聊天里查答原始数据。制作文件时 workflow 会自行读取。读打开文档传 target，其他传 path。续读传 cursor。',
    inputSchema: { ...read.inputSchema, properties: Object.fromEntries(Object.entries(props).filter(([k]) => fields.includes(k))) } }]
}

/** Only the material that fits in the first request is offered for direct composition.
 * Ineligible or unreadable material must not block a question or an ordinary edit. */
async function presetEntry(kind: 'table' | 'pdf' | 'image' | 'workbook', run: PresetRead, files?: AgentFileService, library = false) {
  // Automatic focus is useful for choosing the full workflow, but it does
  // not request that the current contents be sent before the user asks.
  const { documents, fileContext } = run.record.input
  if (documents.some(d => !d.pinned) || kind !== 'workbook' && fileContext?.references.some(ref => !ref.pinned)) return
  try {
    const entry = await ({ table: prepareTableEntry, pdf: preparePdfEntry, image: prepareImageEntry, workbook: prepareWorkbookEntry })[kind](run, files)
    if (library && entry.tool === briefTool) return
    if (entry.summary.length <= presetSummaryLimit) return entry
  } catch {
    run.controller.signal.throwIfAborted()
  }
}

export type PresetEntry = Awaited<ReturnType<typeof presetEntry>>

// Keep material summaries, the compact first menu and its expanded action in agreement.
export async function offerPreset(run: PresetRead, files: AgentFileService | undefined, options: {
  table: boolean; library: boolean; first: boolean; read?: ModelToolDefinition
}) {
  const { input } = run.record
  const { table, library, first, read } = options
  const history = !!input.inputContext?.context.length
  const pdf = files?.readCurrentMaterial && pdfReferences(input)
  const image = files?.readCurrentMaterial && imageReference(input)
  const workbook = !library && files?.readCurrentMaterial && workbookReference(input)
  const kind = table ? 'table' : pdf ? 'pdf' : image ? 'image' : workbook ? 'workbook' : undefined
  const entry = first && kind ? await presetEntry(kind, run, files, library) : undefined
  const method = table ? library ? { ...libraryTool, description: tableWorkflowHint + libraryTool.description } : tableTool(history)
    : pdf ? pdfTool(library ? libraryTool : undefined, history) : library ? libraryTool : entry?.tool
  const menu = entry && presetMenu(entry.tool, table ? read : undefined, library ? libraryTool : undefined)
  const fixed = image || workbook
  const fixedPath = entry && fixed && input.fileContext?.references.length === 1
    && input.fileContext.openFiles.every(f => f.path === fixed.path && !f.focus && !f.documentId) ? fixed.path : undefined
  return { entry, method, menu, fixedPath }
}

// Only explicit tool arguments select a built-in operation. Unbound goals and
// supplements go through the same library lookup, without fabricating goals.
export function materialRequest(input: unknown, instruction: string) {
  const pdf = pdfRequest(input)
  const image = pdf ? undefined : imageExportRequest(input)
  const parsed = pdf || image ? undefined : libraryInputSchema.parse(expandTableRequest(input, instruction))
  if (parsed && (parsed.choices || !requestsTable(parsed))) {
    const { choices, ...request } = parsed
    return { request, choices }
  }
  return { compile: (run: PresetRun & { preset?: PresetEntry }, files: AgentFileService | undefined, callId: string) => {
    const entry = { input, callId, versions: run.preset?.versions }
    return pdf ? compilePdfWorkflow(pdf, run, files, entry) : image ? compileImageExport(image, run, files, entry)
      : compileTableWorkflow(parsed!, run, files, entry)
  } }
}

export function presetSaveCall(node: WorkflowNode, call: ModelToolCall) {
  return siteSaveCall(node, call) ?? imageSaveCall(node, call) ?? pdfSaveCall(node, call)
}

export function presetAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun, files?: AgentFileService) {
  return siteAssembly(node, call, run, async pin => (await readSiteTable(run, files, pin)).rows)
    ?? imageAssembly(node, call, run, files) ?? pdfAssembly(node, call, run, files)
}
