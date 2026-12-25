import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { presetSummaryLimit, type PresetRead, type PresetRun } from './presetMaterial'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowNode } from '../../../shared/workbench/workflow'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { compilePdfWorkflow, pdfAssembly, pdfRequest, pdfSaveCall, preparePdfEntry } from './pdfWorkflow'
import { compileImageExport, imageAssembly, imageExportRequest, imageSaveCall, prepareImageEntry } from './imageExportWorkflow'
import { prepareTableEntry, readSiteTable } from './tableWorkflow'
import { prepareWorkbookEntry } from './workbookBrief'
import { siteAssembly, siteSaveCall } from './dataSiteWorkflow'
import { generalEntry } from './htmlCreation'
import { briefTool } from '../office/workflowBrief'

// Questions about individual records should not pay for loading every editing tool.
export function presetMenu(preset: ModelToolDefinition, read?: ModelToolDefinition, library?: ModelToolDefinition) {
  // Both routes use the same workflow action. Their required arguments differ.
  const tool: ModelToolDefinition = library ? {
    ...preset, description: preset.description + ' 或复用库流程，按 goals 提交，不混填两种参数。' + library.description,
    inputSchema: { ...preset.inputSchema, properties: { ...library.inputSchema.properties as object,
      ...preset.inputSchema.properties as object } },
  } : preset
  if (library) delete tool.inputSchema.required
  // Brief input already includes every row and note, including unsaved changes.
  if (!read || preset === briefTool) return [tool, generalEntry]
  const props = read.inputSchema.properties as ModelToolDefinition['inputSchema']
  const fields = ['path', 'target', 'view', 'limit', 'offset', 'cursor']
  return [tool, { ...read, description: '用于在聊天里查答原始数据。制作文件时 workflow 会自行读取。读打开文档传 target，其他传 path。续读传 cursor。',
    inputSchema: { ...read.inputSchema, properties: Object.fromEntries(Object.entries(props).filter(([k]) => fields.includes(k))) } }, generalEntry]
}

/** Only the material that fits in the first request is offered for direct composition.
 * Ineligible or unreadable material must not block a question or an ordinary edit. */
export async function presetEntry(kind: 'table' | 'pdf' | 'image' | 'workbook', run: PresetRead, files?: AgentFileService, library = false) {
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

export function mediaPreset(input: unknown) {
  const pdf = pdfRequest(input)
  const image = pdf ? undefined : imageExportRequest(input)
  if (!pdf && !image) return
  return (run: PresetRun, files: AgentFileService | undefined, entry: { callId: string; versions?: string[] }) =>
    pdf ? compilePdfWorkflow(pdf, run, files, entry) : compileImageExport(image!, run, files, entry)
}

export function presetSaveCall(node: WorkflowNode, call: ModelToolCall) {
  return siteSaveCall(node, call) ?? imageSaveCall(node, call) ?? pdfSaveCall(node, call)
}

export function presetAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun, files?: AgentFileService) {
  return siteAssembly(node, call, run, async pin => (await readSiteTable(run, files, pin)).rows)
    ?? imageAssembly(node, call, run, files) ?? pdfAssembly(node, call, run, files)
}
