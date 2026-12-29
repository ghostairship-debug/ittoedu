import { useLayoutEffect, useRef } from 'react'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { glxFocusLabel, type ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import type { ExecutionFileContext } from '../../../shared/workbench/fileContext'
import { glxFocusReferences, type GlxAiFocus } from '../../glx/glxAiFocus'
import { workbenchSelection } from '../../workbench/SelectionContextController'
import { captureOfficeSelection } from './captureOfficeSelection'
import type { OfficeSelection, OfficeSelectionHostValue } from './OfficeSelectionTools'

export type GlxOfficeScope = 'selection' | 'only' | 'page' | 'file' | 'lesson'
type Prepare = () => Promise<ExecutionFileContext>
type Capture = (reference: ExecutionDocumentReference, readOnly: boolean) => Prepare | undefined
const editors = new Map<string, Capture>()

/** Compact caption only. Never use a display label to resolve a tool target. */
export function officeQuoteCaption(reference: ExecutionDocumentReference) {
  const quoted = glxFocusLabel(reference)?.match(/^(?:Office|表格) · (.+?\.(?:docx|xlsx|pptx))(?: · (.+))?$/i)
  if (!quoted) return
  const [, path, detail] = quoted
  const caption = detail?.replace(/ · (?:ppt|xl|word)\/.+\.xml$/i, '')
    .replace(/^当前可见段落 · /, '可见 ').replace(/^原件与课件联动.*/, '课件联动')
    .replace(/(\d) (页|段)/g, '$1$2').replace(/第 (\d)/g, '第$1').replace('对象 ', '对象')
  return { name: path.split('/').at(-1)!, path, caption: caption || '原件' }
}

/** A document quote is the opt-in. Never silently add an editor that the user
 * removed, an older pinned location or a different document to a submission. */
export function captureGlxOfficeConversation(documents: readonly ExecutionDocumentReference[], readOnly = false) {
  const reference = documents.length === 1 && documents[0]
  if (!reference || !glxFocusLabel(reference)) return
  return editors.get(reference.documentId)?.(reference, readOnly)
}

export function useGlxOfficeConversation(documentId: string | undefined, host: OfficeSelectionHostValue | null,
  project: ProjectData | undefined, focus: GlxAiFocus | undefined, scope: GlxOfficeScope,
  page: OfficeSelection | undefined, fallback?: OfficeSelection) {
  const latest = useRef(host)
  useLayoutEffect(() => {
    latest.current = host
    if (!documentId || !project || !host?.project || host.closing || !focus) return
    const capture: Capture = (reference, readOnly) => {
      if (JSON.stringify(workbenchSelection.getGlxFocus(documentId)) !== JSON.stringify(focus)) return
      const [quote] = glxFocusReferences(project, reference, focus, reference.glxSelection)
      if (quote.referenceId !== reference.referenceId) return
      const selected = host.project?.selectionRef?.current ?? fallback
      const target: OfficeSelection | undefined = scope === 'file' || scope === 'lesson'
        ? { scope: 'file', label: host.path, focus: {} }
        : scope === 'page' ? page : scope === 'only' ? selected : selected ?? page
      if (!target) throw new Error(scope === 'page' ? '当前页尚未就绪，请稍后再发送。' : '请先在原件中选择内容，或将 AI 范围切换到整个文档。')
      const { prepareContext } = captureOfficeSelection(target, host, latest)
      return async () => {
        const { fileContext } = await prepareContext(scope === 'only', readOnly ? 'all' : undefined)
        if (fileContext.officeCard.project?.epoch !== reference.epoch || latest.current?.path !== host.path)
          throw new Error('工程或原件已切换，请重新选择。')
        fileContext.references[0].pinned = !!reference.pinned
        return fileContext
      }
    }
    editors.set(documentId, capture)
    return () => {
      latest.current = null
      if (editors.get(documentId) === capture) editors.delete(documentId)
    }
  })
}

export function mergeGlxOfficeContext(context: ExecutionFileContext, embedded?: ExecutionFileContext): ExecutionFileContext {
  if (!embedded) return context
  const path = embedded.officeCard?.path
  return { ...context, officeCard: embedded.officeCard,
    openFiles: [...embedded.openFiles, ...context.openFiles.filter(file => file.path !== path)],
    references: [...embedded.references, ...context.references.filter(file => file.path !== path)] }
}
