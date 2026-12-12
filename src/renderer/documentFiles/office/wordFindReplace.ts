import type { Node as ProseMirrorNode } from 'prosemirror-model'
import type { EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { wordParagraphs } from './wordEditorModel'

type Match = { from: number; to: number; paragraph: number }
type Search = { query: string; matchCase: boolean; wholeWord: boolean; matches: Match[]; highlights?: DecorationSet }
const lastSearch = new WeakMap<ProseMirrorNode, Search>()
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

/** Literal Unicode search. Source offsets stay in UTF-16, as required by both PM and the DOCX owner. */
export function wordFindMatches(state: EditorState, query: string, matchCase: boolean, wholeWord = false): Match[] {
  if (!query || /[\r\n\t]/.test(query)) return []
  const previous = lastSearch.get(state.doc)
  if (previous && previous.query === query && previous.matchCase === matchCase && previous.wholeWord === wholeWord) return previous.matches
  const matches: Match[] = []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'gu' : 'giu')
  for (const paragraph of wordParagraphs(state.doc)) {
    if (!paragraph.node.attrs.editable) continue
    const original = paragraph.node.textContent
    let boundaries: Set<number> | undefined
    for (const match of original.matchAll(pattern)) {
      const start = match.index!, end = start + match[0].length
      if (wholeWord) {
        boundaries ??= new Set([original.length, ...Array.from(segmenter.segment(original), item => item.index)])
        if (!boundaries.has(start) || !boundaries.has(end)) continue
      }
      matches.push({ from: paragraph.from + start, to: paragraph.from + end, paragraph: paragraph.index })
    }
  }
  lastSearch.set(state.doc, { query, matchCase, wholeWord, matches })
  return matches
}

/** View decorations only. They do not affect marks, history or the serialized document. */
export function wordSearchHighlights(state: EditorState, query: string, matchCase: boolean, wholeWord: boolean): DecorationSet {
  const matches = wordFindMatches(state, query, matchCase, wholeWord)
  if (!matches.length) return DecorationSet.empty
  const search = lastSearch.get(state.doc)!
  return search.highlights ??= DecorationSet.create(state.doc, matches.map(match =>
    Decoration.inline(match.from, match.to, { class: 'office-word-search-hit' })))
}
