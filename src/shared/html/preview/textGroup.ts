import { textRunTags } from './authoringDom'

type TextGroup = {
  owner: HTMLElement
  text: string
  rect: { x: number; y: number; width: number; height: number }
}

// Only share within one paint read. Editing an inline mark or changing the
// available width can change both the group and its bounds on the next read.
export type TextGroupCache = Map<Node, TextGroup | undefined>

/** One visual paragraph, with independent source and caret addresses for
 * each run. Unlike a layout spacer, an inline style must survive edits. */
export function textGroup(node: Text, cache?: TextGroupCache): TextGroup | undefined {
  let owner = node.parentElement
  while (owner && textRunTags.test(owner.localName)) owner = owner.parentElement
  if (!owner || !owner.childElementCount || !/^(?:p|h[1-6]|div|blockquote|li|figcaption|button)$/.test(owner.localName)) return
  if (cache?.has(owner)) return cache.get(owner)
  const group = readGroup(owner)
  cache?.set(owner, group)
  return group
}

function readGroup(owner: HTMLElement): TextGroup | undefined {
  const win = owner.ownerDocument.defaultView
  if (!win || owner.closest('[contenteditable]')) return
  const style = win.getComputedStyle(owner)
  if (/flex|grid|contents/.test(style.display)) return
  let words = 0
  const prose = (parent: Element): boolean => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3 && child.nodeValue?.trim()) words++
      if (child.nodeType !== 1) continue
      if (child instanceof win.SVGSVGElement && /^(absolute|fixed)$/.test(win.getComputedStyle(child).position)) continue
      if (!(child instanceof win.HTMLElement) || child.matches('[role],[contenteditable],[tabindex],[onclick],[data-flow-bilateral-gap]')
        || child.onclick || child.shadowRoot) return false
      if (child.localName === 'br') continue
      if (!textRunTags.test(child.localName)) return false
      const css = win.getComputedStyle(child)
      if (css.display !== 'inline' && css.display !== 'contents' || !/^(?:static|relative)$/.test(css.position)
        || css.float !== 'none' || css.cursor === 'pointer' && style.cursor !== 'pointer' || !prose(child)) return false
    }
    return true
  }
  if (!prose(owner) || words < 2) return
  const { x, y, width, height } = owner.getBoundingClientRect()
  if (!width || !height) return
  return { owner, text: owner.innerText.trim().replace(/\s+/g, ' '), rect: { x, y, width, height } }
}
