import { z } from 'zod'

// This observation is local to one frame. It is never an address in another
// document, or evidence that a string matching the visible text can be edited.
export const liveTargetSchema = z.object({
  selector: z.string().min(1).max(2048).regex(/^(?:[\p{L}\p{N}_\-.#:()> ]|\[data-[a-z-]+="[\p{L}\p{N}_.:/@+% -]{0,192}"\])+$/u),
  tag: z.string(), text: z.string().optional(), index: z.int().nonnegative().optional(), isolated: z.boolean().optional(),
  textBox: z.object({
    width: z.number().positive(), height: z.number().positive(), fontSize: z.number().positive(),
    fontFamily: z.string(), fontWeight: z.string(), fontStyle: z.string(), lineHeight: z.string(),
    letterSpacing: z.string(), wordSpacing: z.string(), whiteSpace: z.string(), textTransform: z.string(),
    wordBreak: z.string(), overflowWrap: z.string(), writingMode: z.string(), textIndent: z.string(),
  }).optional(),
  display: z.string(), movable: z.boolean(), rotatable: z.boolean(),
  translate: z.string(), rotate: z.string(), scale: z.string(),
})
export type LiveTarget = z.infer<typeof liveTargetSchema>

/** Kept self-contained for use in both frame bridges. Run on a hit, never
 * once per element in the paint/discovery pass. Prefer a stable record key
 * over the selected class or the item's current position in a list. */
export function liveTarget(el: Element, node?: Node | null): LiveTarget | undefined {
  const doc = el.ownerDocument, view = doc.defaultView
  if (!view || !el.isConnected || el.getRootNode() !== doc || /^(body|html|head|script|style)$/.test(el.localName)) return
  const token = /^(?!-(?:\d|$))[\p{L}_-][\p{L}\p{N}_-]*$/u
  // Tabs and filtered lists frequently mount only one record. A selector
  // that is unique right now can point at its successor on the next paint.
  const keyName = /^data-(?:[a-z]+-)*(?:id|key|uid|uuid|code|slug)$/
  const recordKey = (a: Attr) => keyName.test(a.name) || /^data-(v|row|item)$/.test(a.name)
  let record: Element | null = el, vacant: Element | null = null
  while (record) {
    const keys = Array.from(record.attributes).filter(recordKey)
    if (keys.some(a => a.value.trim())) break
    // An empty key can mark the unselected view. Retain this constraint
    // without letting it mask an enclosing record with an actual key.
    if (keys.length) vacant ??= record
    record = record.parentElement
  }
  record ??= vacant
  let includeRecord = !!record
  let selector = '', unique = false
  for (let item: Element | null = el; item && item !== doc.documentElement; item = item.parentElement) {
    const tag = item.localName
    if (!token.test(tag)) return
    const classes = Array.from(item.classList).filter(name => token.test(name) &&
      !/^(?:(?:is|has|cw|glx)-|(?:active|selected|current|disabled|hidden|open|show|visible|hover|focus|playing|correct|wrong)$)/i.test(name))
    const attributes = Array.from(item.attributes).filter(a =>
      /^data-(?:(?:[a-z]+-)*(?:id|key|index|uid|uuid|value|code|slug|name)|v|do|page|action|row|item)$/.test(a.name) &&
      /^[\p{L}\p{N}_.:/@+% -]{0,192}$/u.test(a.value))
    // Never silently drop an unrepresentable record key and move the next
    // item mounted at the same address instead.
    if (item === record && !attributes.some(a => recordKey(a) && (item === vacant || a.value.trim()))) return
    const stable = attributes.filter(a => keyName.test(a.name) && a.value.trim())
    const keys = (stable.length ? stable : attributes).map(a => '[' + a.name + '="' + a.value + '"]').join('')
    if (item === record) includeRecord = false
    let part = item.id && token.test(item.id) ? '#' + item.id + keys :
      (keys || !classes.length ? tag : '') + classes.slice(0, 3).map(name => '.' + name).join('') + keys
    const tail = selector ? ' > ' + selector : ''
    if (part.length + tail.length > 2048) return
    let matches = doc.querySelectorAll(part + tail)
    if (matches.length > 1 && !keys && item.parentElement &&
      Array.from(item.parentElement.children).some(s => s !== item && s.matches(part))) {
      part += ':nth-child(' + (Array.prototype.indexOf.call(item.parentElement.children, item) + 1) + ')'
      matches = doc.querySelectorAll(part + tail)
    }
    selector = part + tail
    if (!includeRecord && matches.length === 1 && matches[0] === el && (keys || part.startsWith('#') || classes.length || item === doc.body)) {
      unique = true
      break
    }
  }
  if (!unique || selector.length > 2048) return
  const style = view.getComputedStyle(el)
  const movable = !/^(none|contents|table-column(?:-group)?)$/.test(style.display) &&
    !(el as HTMLElement).style?.getPropertyPriority('translate') && el.getClientRects().length === 1
  const rotatable = movable && !(el as HTMLElement).style?.getPropertyPriority('rotate') &&
    (!style.rotate || style.rotate === 'none' || /^[-+.\de]+deg$/i.test(style.rotate))
  const index = node?.nodeType === 3 ? Array.from(el.childNodes).filter(child => child.nodeType === 3).findIndex(child => child === node) : -1
  const isolated = index >= 0 && !el.childElementCount &&
    Array.from(el.childNodes).every(child => child === node || child.nodeType !== 3 || !child.nodeValue?.trim())
  // Use local CSS pixels. A screen rectangle also includes the surface zoom,
  // any rotation, the border and padding. None are available for wrapping.
  let textBox: LiveTarget['textBox']
  if (isolated && /^(block|inline-block|flow-root|list-item)$/.test(style.display)) {
    const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const height = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    const fontSize = parseFloat(style.fontSize)
    if (width > 0 && height > 0 && fontSize > 0) textBox = { width, height, fontSize,
      fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontStyle: style.fontStyle, lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, whiteSpace: style.whiteSpace,
      textTransform: style.textTransform, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap,
      writingMode: style.writingMode, textIndent: style.textIndent }
  }
  return { selector, tag: el.localName, display: style.display, movable, rotatable,
    translate: style.translate || 'none', rotate: style.rotate || 'none', scale: style.scale || 'none',
    ...(index >= 0 && { index, text: node!.nodeValue ?? '', isolated, textBox }) }
}
