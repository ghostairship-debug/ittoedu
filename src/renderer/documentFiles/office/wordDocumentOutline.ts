import type { Node as ProseMirrorNode } from 'prosemirror-model'
import { wordParagraphs } from './wordEditorModel'

export type WordOutlineEntry = { index: number; level: number; text: string }
export function wordDocumentOutline(document: ProseMirrorNode): WordOutlineEntry[] {
  return wordParagraphs(document).flatMap(paragraph => {
    const level = paragraph.node.attrs.outlineLevel
    return typeof level === 'number' && Number.isInteger(level) && level >= 0 && level < 9 ? [{ index: paragraph.index, level, text: paragraph.node.textContent }] : []
  })
}
export function currentWordOutlineEntry(entries: WordOutlineEntry[], paragraph: number | undefined): number | undefined {
  return paragraph === undefined ? undefined : entries.filter(entry => entry.index <= paragraph).at(-1)?.index
}
