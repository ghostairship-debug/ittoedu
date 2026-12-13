import type { EditorState } from 'prosemirror-state'
import type { DocxParagraphStyle, DocxTextStyle } from '../../../shared/workbench/officeFiles'
import { docxParagraphPropertyKeys } from '../../../shared/workbench/docxFormatting'
import { wordFormatting, wordFormattingParagraphs, type WordEdit } from './wordEditorModel'

export type WordCopiedFormat = { text: DocxTextStyle; paragraph: DocxParagraphStyle }

/** Copy only properties represented by the editor; mixed text properties remain unset. */
export function copyWordFormat(state: EditorState): WordCopiedFormat | null {
  const paragraphs = wordFormattingParagraphs(state), first = paragraphs[0]
  if (!first || paragraphs.some(paragraph => paragraph.node.attrs.editable === false)) return null
  const style = first.node.attrs.style as DocxParagraphStyle
  return { text: { ...wordFormatting(state) }, paragraph: Object.fromEntries(docxParagraphPropertyKeys.filter(key => style[key] !== undefined).map(key => [key, style[key]])) }
}
export function applyWordCopiedFormat(state: EditorState, format: WordCopiedFormat): WordEdit[] {
  const paragraphs = wordFormattingParagraphs(state)
  if (paragraphs.some(paragraph => paragraph.node.attrs.editable === false)) throw new Error('所选范围包含保留的原件结构，请选择可编辑文字。')
  const edits: WordEdit[] = []
  for (const paragraph of paragraphs) {
    if (state.selection.empty) {
      edits.push({ type: 'paragraphStyle', index: paragraph.index, style: { ...format.paragraph, ...format.text } })
      continue
    }
    if (Object.keys(format.paragraph).length) edits.push({ type: 'paragraphStyle', index: paragraph.index, style: { ...format.paragraph } })
    for (const range of state.selection.ranges) {
      const from = Math.max(paragraph.from, range.$from.pos), to = Math.min(paragraph.to, range.$to.pos)
      if (to > from && Object.keys(format.text).length) edits.push({ type: 'textStyle', index: paragraph.index, from: from - paragraph.from, to: to - paragraph.from, style: { ...format.text } })
    }
  }
  return edits
}
