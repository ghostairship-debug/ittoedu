import { NodeSelection, TextSelection } from 'prosemirror-state'
import { CellSelection } from 'prosemirror-tables'
import type { EditorView } from 'prosemirror-view'

/** Browser selectionchange may arrive after a toolbar input has taken focus. */
export function captureWordToolbarSelection(view: EditorView): boolean {
  if (view.composing || view.state.selection instanceof CellSelection || view.state.selection instanceof NodeSelection) return false
  const native = view.dom.ownerDocument.getSelection()
  if (!native?.anchorNode || !native.focusNode || !view.dom.contains(native.anchorNode) || !view.dom.contains(native.focusNode)) return false
  try {
    const anchor = view.posAtDOM(native.anchorNode, native.anchorOffset), head = view.posAtDOM(native.focusNode, native.focusOffset)
    if (!view.state.doc.resolve(anchor).parent.inlineContent || !view.state.doc.resolve(head).parent.inlineContent) return false
    const selection = TextSelection.create(view.state.doc, anchor, head)
    if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection))
    return true
  } catch { return false }
}
