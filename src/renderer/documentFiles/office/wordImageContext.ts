import type { EditorState } from 'prosemirror-state'
import type { ExecutionFileReference } from '../../../shared/workbench/fileContext'
import type { OfficeSelection } from './OfficeSelectionTools'
import { wordParagraphs } from './wordEditorModel'
import { wordSelectedImage } from './wordImagePlugin'

/** Image indices are version-local context, never a strict object write grant. */
export function wordImageContext(state: EditorState): OfficeSelection | null {
  const selected = wordSelectedImage(state)
  if (!selected || !state.selection.empty || state.selection.from !== selected.pos) return null
  const paragraph = wordParagraphs(state.doc).find(value => selected.pos >= value.from && selected.pos <= value.to)
  if (!paragraph) return null
  const { image } = selected
  const focus: NonNullable<ExecutionFileReference['focus']> = { image: image.index, paragraph: paragraph.index, imageName: image.name,
    ...(image.part ? { part: image.part } : {}) }
  return { scope: 'object', focus, label: `图片 ${image.index + 1} · ${image.name}` }
}
