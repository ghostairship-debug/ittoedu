import type { DefaultTreeAdapterTypes } from 'parse5'
import { readHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'

function elements(parent?: DefaultTreeAdapterTypes.ParentNode) {
  return parent?.childNodes.filter((node): node is DefaultTreeAdapterTypes.Element => 'tagName' in node) ?? []
}

/** Append current source slices to productionOutline. Only use the template's
 * own slots, never matching markup inside a lesson or the instrument script. */
export function courseEditSource(html: string): string | undefined {
  if (!/data-bench/i.test(html)) return
  const root = elements(readHtmlSourceDocument(html)).find(node => node.tagName === 'html')
  const parts = elements(root)
  const body = parts.find(node => node.tagName === 'body')
  const attrs = new Set(body?.attrs.map(attr => attr.name))
  if (!attrs.has('data-course') || !attrs.has('data-bench')) return

  const slots = elements(body)
  const slot = (tag: string, name: string) => slots.find(node => node.tagName === tag
    && node.attrs.some(attr => attr.name === 'class' && attr.value.split(/\s+/).includes(name)))
  const archive = slot('dialog', 'r-archive')
  const deck = slot('main', 'c-deck')
  if (!archive?.sourceCodeLocation?.endTag || !deck?.sourceCodeLocation?.endTag) return

  const head = elements(parts.find(node => node.tagName === 'head'))
  const custom = [...head, ...slots].filter(node => (node.tagName === 'style' || node.tagName === 'script')
    && node.attrs.some(attr => attr.name === 'id' && attr.value === 'lesson-' + node.tagName))
  const ranges = [head.find(node => node.tagName === 'title'), slot('header', 'c-top'), archive, deck, ...custom]
    .flatMap(node => node?.sourceCodeLocation?.endTag ? [node.sourceCodeLocation] : [])
    .sort((a, b) => a.startOffset - b.startOffset)
  let result = '\n当前稿原文节选（可直接局改，仪表等其余源码按上方索引用 read 扩读）'
  for (const { startOffset: from, endOffset: to } of ranges) {
    if (result.length + to - from > 24_000) return
    result += '\n[' + from + ',' + to + ')\n' + html.slice(from, to)
  }
  return result
}
