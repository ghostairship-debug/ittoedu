import { parse } from 'parse5'

/** Insert the batch's local stylesheet before authored page styles, without serializing the source. */
export function applyPageDraftStyle(content: string, sharedCss?: string): string {
  // A surface structure also accepts an object draft as JSON.
  if (!sharedCss || content.trimStart().startsWith('{')) return content
  // parse5 receives decoded text. A byte-order mark here would create
  // a synthetic body before the real head, placing CSS before the doctype.
  const bom = content.startsWith('\uFEFF') ? 1 : 0
  const document = parse(content.slice(bom), { sourceCodeLocationInfo: true })
  const html = document.childNodes.find(node => 'tagName' in node && node.tagName === 'html')
  const head = html && 'childNodes' in html
    ? html.childNodes.find(node => 'tagName' in node && node.tagName === 'head') : undefined
  const doctype = document.childNodes.find(node => node.nodeName === '#documentType')
  let offset = head && 'tagName' in head ? head.sourceCodeLocation?.startTag?.endOffset : undefined
  offset ??= html && 'tagName' in html ? html.sourceCodeLocation?.startTag?.endOffset : undefined
  offset ??= doctype?.sourceCodeLocation?.endOffset ?? 0
  if (head && 'childNodes' in head) {
    // Keep leading encoding/base metadata and titles ahead of the injected stylesheet.
    for (const node of head.childNodes) {
      if ('tagName' in node && !['meta', 'base', 'title'].includes(node.tagName)) break
      offset = node.sourceCodeLocation?.endOffset ?? offset
    }
  }
  const css = sharedCss.replace(/<(?=\/style[\t\n\f\r />])/gi, '<\\')
  offset += bom
  return content.slice(0, offset) + '<style>' + css + '</style>' + content.slice(offset)
}
