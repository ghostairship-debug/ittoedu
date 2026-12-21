import type { ComponentDefinition, ComponentLayoutInput } from '../../shared/contracts/component-platform'

interface MeasuredWebBoxInput {
  definitionId: string
  frame?: { width: number; height: number }
  implementationOverride?: { kind: string; key?: string }
  style?: Readonly<Record<string, unknown>>
}

/** A formal Web frame owns the outer box; CSS snapshots are not an ownership tag. */
export function isMeasuredWebFragmentBox(instance: MeasuredWebBoxInput, documentKind: 'document' | 'fragment',
  _rootStyle?: Readonly<Record<string, unknown>>, definition?: Pick<ComponentDefinition, 'implementation'>): boolean {
  if (documentKind !== 'fragment' || !instance.frame) return false
  const implementation = instance.implementationOverride ?? definition?.implementation
  return implementation ? implementation.kind === 'builtin' && implementation.key === 'guoling.web'
    : instance.definitionId === 'guoling.web'
}

/** Only the measured outer element is normalized; its descendants keep their authored layout/scrolling. */
export function measuredFragmentBoxStyle(style: Readonly<Record<string, string>>, layout?: ComponentLayoutInput,
  outerStyle?: Readonly<Record<string, unknown>>): Record<string, string>
export function measuredFragmentBoxStyle(style: Readonly<Record<string, unknown>>, layout?: ComponentLayoutInput,
  outerStyle?: Readonly<Record<string, unknown>>): Record<string, string | number>
export function measuredFragmentBoxStyle(style: Readonly<Record<string, unknown>>, layout?: ComponentLayoutInput,
  outerStyle?: Readonly<Record<string, unknown>>): Record<string, string | number> {
  const placement = /^(?:position|inset(?:-.+)?|top|right|bottom|left|(?:min-|max-)?(?:width|height|inline-size|block-size)|margin(?:-.+)?|box-sizing|transform(?:-.+)?|translate|rotate|scale|zoom|z-index|float|clear|order|flex(?:-(?:basis|grow|shrink))?|grid(?:-(?:area|row(?:-start|-end)?|column(?:-start|-end)?))?|align-self|justify-self)$/
  const result: Record<string, string | number> = {}
  let movedOuterGeometry = outerStyle === undefined
  for (const [key, value] of Object.entries(style)) {
    // At assembly all root placement is moved into frame. At runtime only those
    // same outer declarations are removed; unrelated authored internal sizes survive.
    if (placement.test(key) && (outerStyle === undefined || outerStyle[key] === value)) { movedOuterGeometry = true; continue }
    if (typeof value === 'string' || typeof value === 'number') result[key] = value
  }
  if (!movedOuterGeometry) return result
  const display = result.display
  if (display === 'inline' || display === 'inline-block') result.display = 'block'
  else if (display === 'inline-flex') result.display = 'flex'
  else if (display === 'inline-grid') result.display = 'grid'
  else if (display === 'inline-table') result.display = 'table'
  return { position: 'static', width: '100%', height: layout?.mode === 'flow-content' ? 'auto' : '100%', margin: '0px', 'box-sizing': 'border-box', ...result }
}

/** Visible overflow is a runtime projection. Explicit scrolling/clipping remains an internal author boundary. */
export function measuredFragmentExtent(element: Element, frame: { width: number; height: number },
  mode: ComponentLayoutInput['mode'] = 'free-frame', includeOrigin = false): { width: number; height: number; left?: number; top?: number } {
  const origin = element.getBoundingClientRect(), view = element.ownerDocument.defaultView
  let width = frame.width, height = mode === 'flow-content' ? origin.height : frame.height
  let left = 0, top = 0
  const include = (rect: DOMRect, horizontal: boolean, vertical: boolean) => {
    if (horizontal) width = Math.max(width, rect.right - origin.left)
    if (vertical) height = Math.max(height, rect.bottom - origin.top)
    if (includeOrigin && horizontal) left = Math.min(left, rect.left - origin.left)
    if (includeOrigin && vertical) top = Math.min(top, rect.top - origin.top)
  }
  const walk = (parent: Element, horizontal: boolean, vertical: boolean) => {
    const style = view?.getComputedStyle(parent)
    horizontal &&= !/^(?:auto|scroll|hidden|clip)$/.test(style?.overflowX || style?.overflow || '')
    vertical &&= !/^(?:auto|scroll|hidden|clip)$/.test(style?.overflowY || style?.overflow || '')
    if (!horizontal && !vertical) return
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
        const range = element.ownerDocument.createRange(); range.selectNodeContents(node)
        if (typeof range.getBoundingClientRect === 'function') include(range.getBoundingClientRect(), horizontal, vertical)
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const child = node as Element, childStyle = view?.getComputedStyle(child)
        if (childStyle?.display === 'none' || childStyle?.visibility === 'hidden' || !child.getClientRects().length) continue
        include(child.getBoundingClientRect(), horizontal, vertical); walk(child, horizontal, vertical)
      }
    }
  }
  walk(element, true, true)
  if (includeOrigin) return { left: Math.floor(left), top: Math.floor(top), width: Math.ceil(width) - Math.floor(left), height: Math.ceil(height) - Math.floor(top) }
  return { width: Math.ceil(width), height: Math.ceil(height) }
}
