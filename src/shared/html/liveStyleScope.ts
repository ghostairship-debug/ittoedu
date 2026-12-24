import type { LiveTarget, liveReactRecord } from './liveTarget'

export const scopeReaderStart = '<script id="gl-live-scope">'

export type FrameStyleChange = { frame: string; expected: string; css: string }

export function scopeReaderEnd(source: string, start: number) {
  if (!source.startsWith(scopeReaderStart, start)) return start
  const end = source.indexOf('</script>', start)
  if (end < 0) throw new Error('局部样式读取代码已变化，请核对原文。')
  return end + '</script>'.length
}

/** Serialized for standalone HTML and used by both hot-patch paths. Enable
 * only the matching media rules, without changing authored elements or the
 * source CSS. A page switch can recycle a node and even its entire subtree. */
export function scopeLiveStyles(style: HTMLStyleElement & { glStop?: () => void; glRead?: (read: () => void) => void },
  record: typeof liveReactRecord) {
  style.glStop?.()
  const css = style.textContent
  if (!css?.includes('@media not all{/*')) return
  const doc = style.ownerDocument
  const layer = style.sheet?.cssRules[0] as CSSLayerBlockRule
  if (!layer?.cssRules) return
  const guards = Array.from(css.matchAll(/@media not all\{\/\*(.+?)\*\//g),
    m => JSON.parse(m[1]) as NonNullable<LiveTarget['guard']>)
  const keys = new Set(['id', 'class', 'aria-selected', 'aria-current', 'aria-label'])
  const texts = new Set<string>()
  let react = false
  const rules = Array.from(layer.cssRules).filter((r): r is CSSMediaRule => 'media' in r).map((r, i) => {
    const selector = (r.cssRules[0] as CSSStyleRule).selectorText, guard = guards[i]
    for (const m of selector.matchAll(/\[(data-[a-z-]+)=/g)) keys.add(m[1])
    if ('react' in guard) react = true
    else texts.add('view' in guard ? guard.view.text : guard.text)
    return { selector, guard, media: r.media }
  })
  const apply = () => {
    // A single mounted panel may have edits on dozens of other pages.
    // Resolve its navigation state once and skip those pages' selectors.
    const matches = new Map<string, Element | null>()
    const unique = (selector: string) => {
      if (!matches.has(selector)) {
        const nodes = doc.querySelectorAll(selector)
        matches.set(selector, nodes.length === 1 ? nodes[0] : null)
      }
      return matches.get(selector)
    }
    const records = new Map<string, string | undefined>()
    for (const { selector, guard, media } of rules) {
      const visible = !('view' in guard) || unique(guard.view.selector)?.textContent === guard.view.text
      const node = visible && unique(selector)
      let ok = !!node
      if (node && 'react' in guard) {
        if (!records.has(selector)) records.set(selector, record(node))
        ok = records.get(selector) === guard.react
      } else if (node && 'up' in guard) {
        let label: Element | null | undefined = node
        for (let j = 0; j < guard.up; j++) label = label?.parentElement
        for (const j of guard.path) label = label?.children[j]
        ok = label?.textContent === guard.text
      }
      const next = ok ? 'all' : 'not all'
      if (media.mediaText !== next) media.mediaText = next
    }
  }
  apply()
  const observer = new MutationObserver(changes => (style.glRead ?? (f => f()))(() => {
    if (!style.isConnected) return observer.disconnect()
    if (react || changes.some(m => m.type === 'attributes' || texts.has(m.oldValue!) || texts.has(m.target.nodeValue!) ||
      [...m.addedNodes, ...m.removedNodes].some(n => n.nodeType === 1 || texts.has(n.nodeValue!)))) apply()
  }))
  observer.observe(doc.documentElement, { subtree: true, childList: true, attributeFilter: [...keys],
    characterData: react || !!texts.size, characterDataOldValue: !!texts.size })
  style.glStop = () => observer.disconnect()
}
