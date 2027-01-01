import { textRunTags } from './authoringDom'
import type { HtmlParagraph, HtmlPreviewTargetReport } from './contracts'

type Rect = HtmlParagraph['rect']
type Part = { node: Text; start: number; end: number; sourceTextIndex: number }
type TextGroup = { owner: HTMLElement; text: string; rect: Rect; parts: Part[] }

// Only share within one paint read. Editing an inline mark or changing the
// available width can change both the group and its bounds on the next read.
export type TextGroupCache = Map<Node, TextGroup | undefined>

const action = 'a[href],button,input,select,textarea,[role=button],[role=link],[contenteditable],[tabindex],[onclick]'
const inline = (style: CSSStyleDeclaration) => /^(?:inline|inline-block|contents)$/.test(style.display)
  && /^(?:static|relative)$/.test(style.position) && style.float === 'none'

/** The text flow stops at a layout boundary, including a blockified span in
 * a flex card. A neighbouring action keeps its own hit area and address. */
export function textGroup(node: Text, cache?: TextGroupCache, isRuntimeNode?: (node: Node) => boolean): TextGroup | undefined {
  const win = node.ownerDocument.defaultView
  if (!win) return
  let owner = node.parentElement
  while (owner && textRunTags.test(owner.localName) && !owner.matches(action)
    && inline(win.getComputedStyle(owner))) owner = owner.parentElement
  if (!(owner instanceof win.HTMLElement) || !owner.childElementCount) return
  const group = cache?.has(owner) ? cache.get(owner) : readGroup(owner, win, isRuntimeNode)
  cache?.set(owner, group)
  return group?.parts.some(part => part.node === node) ? group : undefined
}

function readGroup(owner: HTMLElement, win: Window & typeof globalThis, isRuntimeNode?: (node: Node) => boolean): TextGroup | undefined {
  if (owner.closest('[contenteditable]') || /flex|grid|contents/.test(win.getComputedStyle(owner).display)) return
  let text = '', gap = '', ended = false, detached = false
  const parts: Part[] = []
  const prose = (parent: Element): boolean => {
    let nextTextIndex = 0
    for (const child of parent.childNodes) {
      if (child instanceof win.Text) {
        // Projection keeps an emptied Text alive for undo. It no longer has
        // a source token. Whitespace and text cleared by page JS still do.
        if (!child.length && !isRuntimeNode?.(child)) continue
        const sourceTextIndex = nextTextIndex++
        if (!child.data.trim()) {
          if (parts.length && !gap && child.length) gap = ' '
          continue
        }
        if (ended) return false
        if (gap.startsWith('\n') && parts.length) {
          text = text.trimEnd()
          parts.at(-1)!.end = text.length
        }
        text += gap
        gap = ''
        const start = text.length
        text += child.data
        parts.push({ node: child, start, end: text.length, sourceTextIndex })
        continue
      }
      if (!(child instanceof win.Element)) continue
      if (child.matches('[data-flow-bilateral-gap]')) return false
      if (child.localName === 'br') { if (parts.length) gap = gap.replace(/ /g, '') + '\n'; continue }
      const css = win.getComputedStyle(child)
      if (css.display === 'none') continue
      if (!(child instanceof win.HTMLElement) || child.matches(action) || child.onclick || child.shadowRoot
        || !textRunTags.test(child.localName) || !inline(css)) {
        detached = true
        // Do not join unrelated text on opposite sides of a real control.
        if (parts.length && !/^(?:absolute|fixed)$/.test(css.position)) ended = true
        continue
      }
      if (!prose(child)) return false
    }
    return true
  }
  if (!prose(owner) || parts.length < 2) return
  const bounds = detached ? textBounds(parts) : owner.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const { x, y, width, height } = bounds
  return { owner, text, rect: { x, y, width, height }, parts }
}

function textBounds(parts: Part[]): Rect {
  const range = parts[0]!.node.ownerDocument.createRange()
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const { node } of parts) {
    range.selectNodeContents(node)
    const r = range.getBoundingClientRect()
    if (!r.width || !r.height) continue
    x = Math.min(x, r.left); y = Math.min(y, r.top)
    right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom)
  }
  return { x, y, width: right - x, height: bottom - y }
}

/** Resolve only the active paragraph. A discovery scan must not serialize
 * all of its neighbours once per word. */
export function paragraphInput(group: TextGroup, describe: (node: Text) => HtmlPreviewTargetReport | null): HtmlParagraph | undefined {
  const runs: HtmlParagraph['runs'] = []
  let previous: DOMRect | undefined
  for (const { node, start, end, sourceTextIndex } of group.parts) {
    const hit = describe(node)
    if (!hit || hit.observedText || hit.authoring?.record.overrides.text !== undefined || hit.rawText !== node.data) return
    const { handle, kind, domPath, sectionOrder, rawText, attributeName, rect, scriptCreated, live, authoring, bindingStatus } = hit
    const textStyle = { ...hit.textStyle }
    // Reproduce spacing introduced by nested marks. Glyph ranges already
    // include the actual spaces in the text, but not the marks' padding.
    const range = node.ownerDocument.createRange()
    range.selectNodeContents(node)
    const boxes = Array.from(range.getClientRects())
    const first = boxes[0]
    if (previous && first && first.top < previous.bottom && first.left > previous.right) {
      const gap = group.text.slice(runs.at(-1)!.end, start)
      if (!gap) textStyle['padding-left'] = (first.left - previous.right) + 'px'
    }
    previous = boxes.at(-1)
    runs.push({ start, end, ...(!scriptCreated && { sourceTextIndex }), handle, kind, domPath, sectionOrder, rawText, attributeName,
      rect, scriptCreated, live, authoring, bindingStatus, textStyle })
  }
  const rect = textBounds(group.parts)
  if (!(rect.width > 0 && rect.height > 0)) return
  const style = { ...runs[0]!.textStyle, width: Math.ceil(rect.width + 1) + 'px', 'text-indent': '0px' }
  return { text: group.text, rect, runs, style }
}
