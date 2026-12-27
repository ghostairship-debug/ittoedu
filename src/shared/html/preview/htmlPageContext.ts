import type { InnerItem } from './htmlInnerPages'
import type { HtmlFocus } from '../../workbench/executionDesktop'

/** Serialized into native previews too. Read the mounted page, never invoke
 * application navigation or include field values, script or hidden content. */
export function htmlPageContext(doc: Document, items: InnerItem[]): NonNullable<HtmlFocus['page']> {
  const visible = (node: Element) => !node.closest('[hidden],[inert],[aria-hidden=true],script,style,noscript,template,input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]')
    && node.checkVisibility?.({ checkVisibilityCSS: true }) !== false
  const clean = (value: string) => value.replace(/\s+/g, ' ').trim()
  const read = (root: Element, limit: number) => {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const words: string[] = []
    let size = 0
    for (let i = 0, node = walker.nextNode(); node && i < 500 && size < limit; i++, node = walker.nextNode()) {
      if (!node.parentElement || !visible(node.parentElement)) continue
      const word = clean((node.nodeValue ?? '').slice(0, limit))
      if (word) { words.push(word); size += word.length + 1 }
    }
    return words.join(' ').slice(0, limit)
  }
  const main = Array.from(doc.querySelectorAll('main,[role=main]')).find(visible) ?? doc.body
  const heading = main && Array.from(main.querySelectorAll('h1,h2,h3,[role=heading]')).find(visible)
  const text = main && read(main, 1200)
  const page = (index: number, count: number, title?: string) => ({
    index, count, title: (clean(title || '') || (heading && read(heading, 120)) || '当前页').slice(0, 120),
    ...(text ? { text } : {}),
  })
  const rows = items.filter(v => v.kind !== 'segment' && v.kind !== 'heading')
  const current = rows.findIndex(v => v.active)
  const selected = current >= 0 && !rows.some((v, i) => i !== current && v.active) ? rows[current] : undefined
  if (selected && selected.kind !== 'tab') return page(current, rows.length, selected.title)
  // A numbered page navigator is more specific than section tabs. Derive
  // its ordinal only when the whole sequence agrees, never from a score.
  for (const node of doc.querySelectorAll('[aria-current=page]')) {
    if (!node.parentElement) continue
    const siblings = Array.from(node.parentElement.children)
    if (siblings.length < 2 || siblings.filter(e => e.matches('[aria-current=page]')).length !== 1) continue
    const labels = siblings.map(e => /^(?:第\s*)?(\d+)\s*(?:页|[.、·]\s*|$)\s*(.*)$/.exec(
      clean(e.getAttribute('aria-label') || e.getAttribute('title') || read(e, 120))))
    const index = siblings.indexOf(node)
    if (!labels.every((v, i) => v && Number(v[1]) === i + 1)) continue
    if (visible(node)) return page(index, siblings.length, labels[index]?.[2])
    // Narrow layouts can hide the page strip while preserving its counter.
    // Corroborate both numbers with the visible footer, never quote hidden text.
    const footer = node.closest('footer,[role=contentinfo]')
    if (footer && [...read(footer, 320).matchAll(/(\d+)\s*\/\s*(\d+)/g)]
      .some(([, current, count]) => Number(current) === index + 1 && Number(count) === siblings.length))
      return page(index, siblings.length)
  }
  return selected ? page(current, rows.length, selected.title) : page(0, 1)
}
