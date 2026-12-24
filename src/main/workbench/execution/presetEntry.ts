import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { PresetRead } from './presetMaterial'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { preparePdfEntry } from './pdfWorkflow'
import { prepareTableEntry } from './tableWorkflow'
import { generalEntry } from './htmlCreation'

// Questions about individual records should not pay for loading every editing tool.
export function presetMenu(tool: ModelToolDefinition, read?: ModelToolDefinition) {
  if (!read) return [tool, generalEntry]
  const props = read.inputSchema.properties as ModelToolDefinition['inputSchema']
  const fields = ['path', 'target', 'view', 'limit', 'offset', 'cursor']
  return [tool, { ...read, description: '用于在聊天里查答原始数据。制作文件时 workflow 会自行读取。读打开文档传 target，其他传 path。续读传 cursor。',
    inputSchema: { ...read.inputSchema, properties: Object.fromEntries(Object.entries(props).filter(([k]) => fields.includes(k))) } }, generalEntry]
}

/** Only the material that fits in the first request is offered for direct composition.
 * Ineligible or unreadable material must not block a question or an ordinary edit. */
export async function presetEntry(kind: 'table' | 'pdf', run: PresetRead, files?: AgentFileService) {
  // Automatic focus is useful for choosing the full workflow, but it does
  // not request that the current contents be sent before the user asks.
  const { documents, fileContext } = run.record.input
  if (documents.some(d => !d.pinned) || fileContext?.references.some(ref => !ref.pinned)) return
  try {
    const entry = await (kind === 'table' ? prepareTableEntry : preparePdfEntry)(run, files)
    if (entry.summary.length <= 2400) return entry
  } catch {
    run.controller.signal.throwIfAborted()
  }
}
