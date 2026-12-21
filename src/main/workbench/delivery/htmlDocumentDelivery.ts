import path from 'node:path'
import type { AgentFileContext } from '../../../core/tools/AgentFileTools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostService } from '../DocumentHostService'
import { portableHtmlWarnings, preparePortableHtml } from '../htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'

/** Use the same current document and local dependency capture as manual
 * export. A grant to a single external file gives no access to neighbours.
 * The interactive Vite fallback is intentionally left to the author. */
export async function buildHtmlDocumentDelivery(host: DocumentHostService, snapshot: DocumentSnapshot, access?: AgentFileContext,
  options?: { readerProfile?: 'safe' | 'enhanced'; signal?: AbortSignal }) {
  const { documentId, epoch, revision, model, binding } = snapshot
  if (model.kind !== 'text' || access?.permission === 'read-only') throw new Error('请先选择已授权的 HTML 文档。')
  const base = binding.kind === 'file' ? path.dirname(binding.path) : undefined
  let inRoot = !base
  if (base && access) {
    try { await host.agentFiles.authorizeTaskInput(access, base); inRoot = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'file-not-authorized') throw error }
  }
  const captured = inRoot
    ? await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
      bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
    : { filename: 'index.html', text: model.source, closure: await captureHtmlClosure({ html: model.source, portableData: true,
      readRelative: async relative => {
        if (!access || !base) return
        return (await host.agentFiles.readCurrentMaterial(access, path.resolve(base, relative))).bytes
      } }) }
  const warnings = portableHtmlWarnings(captured.closure)
  return { bytes: await preparePortableHtml(captured, warnings, options), warnings }
}
