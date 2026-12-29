/** Common subset of the browser and the parsed HTML tree. */
export interface SpeechNode {
  nodeName: string
  parentNode?: SpeechNode | null
  childNodes?: ArrayLike<SpeechNode>
  nodeValue?: string | null
  value?: string
  attrs?: ArrayLike<{ name: string; value: string }>
  attributes?: ArrayLike<{ name: string; value: string }>
  setAttribute?(name: string, value: string): void
}

/** Called before replacing a Text node. Each subsequent run sees the previous
 * run's updated caption and can use the same rule, including during undo.
 * This function is also embedded in the standalone HTML text reader. */
export function syncReadAloud(node: SpeechNode, next: string,
  write?: (element: SpeechNode, name: string, value: string) => void): void {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
  const tag = (el: SpeechNode) => el.nodeName.toLowerCase()
  const children = (el: SpeechNode) => Array.from(el.childNodes ?? [])
  const attributes = (el: SpeechNode) => Array.from(el.attrs ?? el.attributes ?? [])
  const command = /(?:^|[^a-z])(?:speak|say|speech|tts|pronounce|listen|read(?:[-_ ]?aloud)?)(?:[^a-z]|$)|朗读|发音|跟读|读音/i
  const payload = /^data-(?:say|speak|speech|tts|pronounce|read-aloud)(?:-text)?$/
  const skipped = /^(?:svg|script|style|template|noscript|audio|video|canvas|select|textarea|input)$/
  const inline = /^(?:span|b|strong|i|em|mark|u|a|small|sup|sub|code|s|q|abbr|label|font|ruby|bdi|bdo|ins|del)$/
  const isAction = (el: SpeechNode) => tag(el) === 'button' || attributes(el).some(a =>
    a.name === 'role' && a.value === 'button' || a.name === 'onclick' || payload.test(a.name))
  const read = (root: SpeechNode, changed: boolean): string => {
    const text = (el: SpeechNode): string => {
      if (el === node && changed) return next
      const name = tag(el)
      if (name === '#text') return el.nodeValue ?? el.value ?? ''
      if (name === 'br') return ' '
      if (skipped.test(name) || el !== root && (isAction(el) || attributes(el).some(a =>
        a.name === 'hidden' || a.name === 'aria-hidden' && a.value === 'true'))) return ''
      return children(el).map(text).join('')
    }
    return clean(text(root))
  }
  const update = (el: SpeechNode, name: string, value: string) => {
    if (write) write(el, name, value)
    else el.setAttribute?.(name, value)
  }
  const controls = (root: SpeechNode, result: SpeechNode[]) => {
    if (skipped.test(tag(root)) || root.nodeName[0] === '#') return
    const attrs = attributes(root)
    if (attrs.some(a => payload.test(a.name)) || attrs.some(a => a.name === 'data-text') &&
      attrs.some(a => /^(?:title|aria-label|id|class|data-(?:a|act|action|command|role)|onclick)$/.test(a.name) && command.test(a.value)))
      result.push(root)
    else for (const child of children(root)) controls(child, result)
  }
  // A speaker may be inline or in an adjacent heading of the same card.
  // Do not search another card, section, or the entire document for a match.
  let block = node.parentNode
  if (!block || tag(node) !== '#text') return
  while (inline.test(tag(block)) && block.parentNode && !/^(?:body|html|#document)$/.test(tag(block.parentNode))) block = block.parentNode
  const local: SpeechNode[] = []
  controls(block, local)
  const nearby: SpeechNode[] = []
  if (block.parentNode && !/^(?:body|html|article|section|li|tr|td|th|button)$/.test(tag(block))) {
    const siblings = children(block.parentNode).filter(el => el.nodeName[0] !== '#')
    const index = siblings.indexOf(block)
    for (const step of [-1, 1]) {
      const sibling = siblings[index + step]
      if (!sibling || !/^(?:button|a|span|label|i|div|header|footer|h[1-6])$/.test(tag(sibling))) continue
      // A neighbouring passage with its own speaker owns that speaker.
      if (!isAction(sibling) && children(sibling).some(el => /^(?:p|div|article|section|li)$/.test(tag(el)))) continue
      const candidates: SpeechNode[] = []
      controls(sibling, candidates)
      if (!candidates.length) continue
      const caption = read(block, false), other = siblings[index + step * 2]
      if (!isAction(sibling) && read(sibling, false) === caption) continue
      // A standalone control between identical lines is ambiguous.
      if (other && !isAction(other) && read(other, false) === caption) continue
      nearby.push(...candidates)
    }
  }
  if (!local.length && !nearby.length) return
  for (let scope: SpeechNode | null | undefined = node.parentNode; scope; scope = scope.parentNode) {
    const before = read(scope, false)
    const matches = (el: SpeechNode) => attributes(el).some(a =>
      (payload.test(a.name) || a.name === 'data-text') && clean(a.value) === before)
    let linked = local.filter(matches)
    if (!linked.length && scope === block) linked = nearby.filter(matches)
    if (linked.length === 1) {
      const control = linked[0]!, after = read(scope, true)
      if (after === before) return
      for (const { name, value } of attributes(control)) {
        if ((payload.test(name) || name === 'data-text') && clean(value) === before) update(control, name, after)
        if (name === 'aria-label' || name === 'title') {
          const prefix = value.match(/^(.{1,24}?[：:]\s*)/)?.[0] ?? ''
          if ((!prefix || command.test(prefix)) && clean(value.slice(prefix.length)) === before)
            update(control, name, prefix + after)
        }
      }
      return
    }
    if (scope === block) break
  }
}
