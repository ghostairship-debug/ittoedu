import type { Node as ProseMirrorNode } from 'prosemirror-model'
import { wordParagraphs } from './wordEditorModel'

const paragraphCounts = new WeakMap<ProseMirrorNode, number>()
const totals = new WeakMap<ProseMirrorNode, { characters: number; paragraphs: number }>()

/** Count Unicode code points excluding whitespace, paragraph delimiters and page furniture. */
export function wordCharacters(value: string) {
  let count = 0
  for (const point of value) if (!/\s/u.test(point)) count++
  return count
}

export function wordStatistics(doc: ProseMirrorNode) {
  const cached = totals.get(doc)
  if (cached) return cached
  let characters = 0
  const paragraphs = wordParagraphs(doc)
  for (const { node } of paragraphs) {
    let count = paragraphCounts.get(node)
    if (count === undefined) {
      count = wordCharacters(node.textContent)
      paragraphCounts.set(node, count)
    }
    characters += count
  }
  const result = { characters, paragraphs: paragraphs.length }
  totals.set(doc, result)
  return result
}
