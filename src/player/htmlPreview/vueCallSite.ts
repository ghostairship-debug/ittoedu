import type { HtmlPreviewRequest } from '../../shared/workbench/htmlPreview'

type Call = Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>['call']

/** Vue's dev renderer keeps the current VNode on the element even when it
 * reuses DOM after a sort. Report the call that produced it and the nearest
 * keyed host in the same module. No project path is read from the frame. */
export function vueCallSite(element: Element, text: Text): Call | undefined {
  const symbol = Symbol.for('guoling.vue.call')
  const vnode = Reflect.get(element, '__vnode')
  const site = vnode?.props?.[symbol]
  if (!site || vnode.el !== element || new URL(site.url).host !== element.ownerDocument.location.host) return
  let vueKey: string | number | undefined
  for (let node: Element | null = element; node; node = node.parentElement) {
    const parent = Reflect.get(node, '__vnode')
    if (parent?.props?.[symbol]?.url !== site.url) break
    if (parent.key == null) continue
    if (typeof parent.key === 'string' || typeof parent.key === 'number') vueKey = parent.key
    break
  }
  return { url: site.url, line: site.line, column: site.column, vueKey,
    child: Array.prototype.indexOf.call(element.childNodes, text), count: element.childNodes.length }
}
