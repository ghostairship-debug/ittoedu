import type { HtmlSourceNode } from './htmlSourceStructure'

// Keep the source order and raw spans. Repeated sounds can have interleaved
// start times, and a script or template can contain unrelated audio markup.
export function filmAudioTags(roots: HtmlSourceNode[]) {
  const items: { from: number; to: number; kind: 'speech' | 'music' | 'sfx' | 'other'; at: number | undefined; end?: number
    src?: string; attributes: HtmlSourceNode['attributes']; caption: boolean }[] = []
  function visit(node: HtmlSourceNode) {
    if (node.name === 'template') return
    if (node.name === 'audio' && node.address) {
      const a = node.attributes, value = Number(a['data-at']), length = Number(a['data-duration'])
      const at = a['data-at']?.trim() && Number.isFinite(value) ? value : undefined
      const tag = a['data-video-track']
      items.push({ src: a.src ?? node.children.find(child => child.name === 'source')?.attributes.src,
        from: node.address.from, to: node.address.to, at,
        end: 'loop' in a ? Infinity : at !== undefined && length > 0 && Number.isFinite(length) ? at + length : undefined,
        kind: tag === 'speech' || tag === 'music' || tag === 'sfx' ? tag : 'other',
        attributes: a, caption: 'data-content' in a || 'data-translation' in a || 'data-line' in a })
    }
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  return items
}
