import type { EditorState } from 'prosemirror-state'
import { wordParagraphs } from './wordEditorModel'

export function wordFindMatches(state: EditorState, query: string, matchCase: boolean) {
  if (!query || /[\r\n\t]/.test(query)) return []
  const needle = matchCase ? query : query.toLocaleLowerCase(), result: Array<{ from: number; to: number; paragraph: number }> = []
  for (const paragraph of wordParagraphs(state.doc)) {
    if (!paragraph.node.attrs.editable) continue
    const original = paragraph.node.textContent, text = matchCase ? original : original.toLocaleLowerCase()
    // Case conversions that change UTF-16 length cannot be mapped to the source range.
    if (text.length !== original.length) continue
    let at = text.indexOf(needle)
    while (at >= 0) {
      const insideSurrogate = (offset: number) => offset > 0 && offset < original.length && /[\uD800-\uDBFF]/.test(original[offset - 1]) && /[\uDC00-\uDFFF]/.test(original[offset])
      if (!insideSurrogate(at) && !insideSurrogate(at + needle.length)) result.push({ from: paragraph.from + at, to: paragraph.from + at + needle.length, paragraph: paragraph.index })
      at = text.indexOf(needle, at + needle.length)
    }
  }
  return result
}
