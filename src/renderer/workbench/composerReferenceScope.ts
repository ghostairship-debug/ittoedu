import type { ExecutionDocumentReference } from '../../shared/workbench/executionDesktop'
import type { ExecutionFileReference } from '../../shared/workbench/fileContext'
import { fileFocusReference, type FileReferenceChoice } from './composerFileReferences'
import { referenceIdentity } from './composerReferences'
import { focusPathKey, type FocusedWorkbenchFile } from './officeFocus'

/** A restored message or an in-progress GLX draft can target a different
 * document from the foreground editor. Use the option on the clicked chip. */
export function replaceHeldDocumentScope(documents: readonly ExecutionDocumentReference[],
  reference: ExecutionDocumentReference, target: ExecutionDocumentReference): ExecutionDocumentReference[] {
  const next = { ...target, pinned: false,
    ...(!target.selection && reference.glxSelection && { glxSelection: reference.glxSelection }) }
  const pinned = documents.some(item => item.pinned && referenceIdentity(item) === referenceIdentity(next))
  return documents.flatMap(item => {
    if (item.pinned || item.documentId !== reference.documentId || item.epoch !== reference.epoch) return [item]
    return !pinned && referenceIdentity(item) === referenceIdentity(reference) ? [next] : []
  })
}

/** Whole-file choices belong to the chip. “Selected cells” and similar
 * choices use the current selection, but only within that same file. */
export function resolveFileScope(reference: ExecutionFileReference, current: FocusedWorkbenchFile | undefined,
  choice: FileReferenceChoice): ExecutionFileReference | undefined {
  if (choice === 'file') return { ...reference, scope: 'file', focus: undefined }
  if (current && focusPathKey(current.path) === focusPathKey(reference.path))
    return fileFocusReference(current, choice, reference.pinned)
}
