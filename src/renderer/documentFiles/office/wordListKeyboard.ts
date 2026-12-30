import { splitBlockAs } from 'prosemirror-commands'
import { Plugin, TextSelection } from 'prosemirror-state'
import { goToNextCell, isInTable } from 'prosemirror-tables'
import type { DocxParagraphStyle } from '../../../shared/workbench/officeFiles'
import { canRestructureWordParagraph, wordParagraphSplitMeta, wordSelectedParagraphs } from './wordEditorModel'

/** List shortcuts project ordinary PM transactions; the Office owner remains the only history. */
export function wordListKeyboard(error: (message: string) => void) {
  return new Plugin({ props: { handleKeyDown(view, event) {
    if (!view.editable || view.composing || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return false
    const tab = event.key === 'Tab', enter = event.key === 'Enter' && !event.shiftKey
    if (!tab && !enter) return false
    // A list inside a cell must never take Tab away from table navigation,
    // including a boundary cell where goToNextCell deliberately returns false.
    if (tab && isInTable(view.state)) return goToNextCell(event.shiftKey ? -1 : 1)(view.state, view.dispatch, view)
    const paragraphs = wordSelectedParagraphs(view.state)
    if (!paragraphs.some(paragraph => ['bullet', 'decimal'].includes(paragraph.node.attrs.style.list))) return false
    if (!(view.state.selection instanceof TextSelection) || paragraphs.length !== 1) {
      error('请将光标或文字选区放在同一个列表项内，再使用列表快捷键。'); return true
    }
    const paragraph = paragraphs[0], attrs = paragraph.node.attrs, style = attrs.style as DocxParagraphStyle
    if (attrs.editable === false || !canRestructureWordParagraph(paragraph.node) || attrs.images.length || attrs.sectionBreakAfter) {
      error('当前列表项含只读文字或受保护对象，列表快捷键尚未应用；原件结构已保留。'); return true
    }
    const level = style.listLevel ?? 0
    if (!Number.isInteger(level) || level < 0 || level > 8) {
      error('当前列表层级无法安全映射到原件，列表快捷键尚未应用。'); return true
    }
    if (tab) {
      const next = Math.max(0, Math.min(8, level + (event.shiftKey ? -1 : 1)))
      if (next !== level) view.dispatch(view.state.tr.setNodeMarkup(paragraph.pos, undefined, { ...attrs, style: { ...style, listLevel: next } }).scrollIntoView())
      return true
    }
    if (!paragraph.node.content.size && view.state.selection.empty) {
      view.dispatch(view.state.tr.setNodeMarkup(paragraph.pos, undefined, { ...attrs, style: { ...style, list: 'none', listLevel: 0 } }).scrollIntoView())
      return true
    }
    // The native range writer clones pPr on a split. Carry the same attributes
    // in PM and omit a redundant paragraph-style write so numId and unknown
    // original paragraph properties are retained rather than recreated.
    return splitBlockAs(() => ({ type: paragraph.node.type, attrs }))(
      view.state, transaction => view.dispatch(transaction.setMeta(wordParagraphSplitMeta, transaction.steps.length - 1)), view,
    )
  } } })
}
