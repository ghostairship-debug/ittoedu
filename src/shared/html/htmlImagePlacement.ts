import { applyHtmlSourceEdit } from './htmlSourceEdits'
import { htmlInlineImageStyle } from './htmlInlineImageStyle'
import { HTML_AUTHORING_CONSUMER_ID, HTML_IMAGE_LAYOUT_ID, updateHtmlParagraphLayout } from './htmlAuthoringRecords'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { parseHtmlStartTag } from './htmlSourceScanner'
import type { HtmlSourceNode } from './htmlSourceStructure'

type Analysis = { source: string; nodes: readonly HtmlSourceNode[] }
export type HtmlImagePlacement = { paragraph: HtmlSourceNode; side: 'left' | 'right' | 'both' } | { x: number; y: number; width?: number }
type NewImage = { src: string; alt: string; width: number; height: number }

function styleTag(tag: string, patch: Record<string, string | null>) {
  const edit = applyHtmlSourceEdit(tag, { type: 'style', target: { kind: 'element', from: 0, to: tag.length }, patch })
  if (!edit.ok) throw new Error(edit.message)
  return edit.source
}

/** Move the original tag, including author attributes, without serializing any
 * surrounding text, embedded program or other instance of the same image. */
export function placeHtmlImage({ source, nodes }: Analysis, image: NewImage | HtmlSourceNode, placement: HtmlImagePlacement) {
  let tag: string
  let at: number
  let opening = '', replaced = 0
  const wrap = 'paragraph' in placement
  if (wrap) {
    const { paragraph } = placement
    if (!paragraph.address || !nodes.includes(paragraph)) throw new Error('网页已变化，请重新选择段落。')
    const start = paragraph.address.from
    const end = paragraph.contentSpan?.from ?? parseHtmlStartTag(source, start)?.end
    if (!end) throw new Error('无法定位段落开头。')
    // Keep a tall float inside even a one-line introduction.
    opening = styleTag(source.slice(start, end), { display: 'flow-root' })
    replaced = end - start
    at = start
  } else {
    const body = nodes.find(node => node.name === 'body')
    const last = body?.children.at(-1)
    // Omitted body tags have no stable outer span. An unclosed final p
    // would absorb a trailing img, so place it before that paragraph.
    const consumer = body?.children.find(child => child.name === 'script' && (child.attributes.id === HTML_AUTHORING_CONSUMER_ID || child.attributes.id === HTML_IMAGE_LAYOUT_ID))
    at = consumer?.address ? consumer.address.from
      : last?.name === 'p' && !last.contentSpan && last.address ? last.address.from
      : body?.contentSpan?.to ?? last?.address?.to ?? nodes.find(node => node.name === 'html')?.contentSpan?.to ?? source.length
  }
  if ('name' in image) {
    if (image.name !== 'img' || !image.address || !nodes.includes(image)) throw new Error('网页已变化，请重新选择图片。')
    const { from, to } = image.address
    tag = source.slice(from, to)
    source = source.slice(0, from) + source.slice(to)
    if (to <= at) at -= to - from
  } else {
    const src = escapeHtmlAttribute(image.src, '"'), alt = escapeHtmlAttribute(image.alt, '"')
    tag = `<img src="${src}" alt="${alt}" width="${image.width}" height="${image.height}" style="height: auto;">`
  }
  const reset: Record<string, null> = tag.includes('--flow-bilateral') ? { '--flow-bilateral': null, display: null } : {}
  tag = styleTag(tag, wrap ? {
    ...reset,
    ...htmlInlineImageStyle(placement.side), left: null, top: null, translate: null,
  } : {
    ...reset,
    position: 'absolute', left: placement.x + 'px', top: placement.y + 'px',
    translate: null, float: null, 'max-width': '100%', margin: '0',
    ...(placement.width ? { width: placement.width + 'px' } : {}),
  })
  const changed = source.slice(0, at) + opening + tag + source.slice(at + replaced)
  return { source: updateHtmlParagraphLayout(changed), from: at + opening.length }
}
