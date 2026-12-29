import { z } from 'zod'
import type { LiveTarget } from '../liveTarget'

const ink = z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i)
export const svgPaintSchema = z.array(z.object({
  suffix: z.string().regex(/^(?:>[a-zA-Z][a-zA-Z\d-]*:nth-child\([1-9]\d*\))+$/),
  fill: ink.optional(), stroke: ink.optional(), width: z.number().nonnegative().optional(),
}).strict())
export type SvgPaint = z.infer<typeof svgPaintSchema>
export type SvgPaintPatch = {
  color?: string; from?: string; fill?: string; stroke?: string; 'stroke-width'?: string; reset?: boolean
}

// getComputedStyle resolves inherited paint, currentColor, and CSS variables.
// Preserve individual alpha values even if the palette groups the same hue.
function solid(value: string) {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([.\d]+))?\)$/.exec(value)
  if (!match) return
  const alpha = Math.round(Number(match[4] ?? 1) * 255)
  if (!alpha) return
  const channels = match.slice(1, 4).map(Number)
  if (alpha !== 255) channels.push(alpha)
  return '#' + channels.map(v => v.toString(16).padStart(2, '0')).join('')
}

/** Only rendered drawing parts of the selected inline picture. Never change
 * the shared definition of a symbol, a clipping path, or an invisible hit area. */
export function readSvgPaint(element: Element): SvgPaint | undefined {
  const win = element.ownerDocument.defaultView
  if (!win || element.localName !== 'svg') return
  const paint: SvgPaint = []
  const visit = (parent: Element, prefix: string) => {
    let index = 0
    for (const child of parent.children) {
      index++
      const tag = child.localName
      if (!/^(svg|g|a|switch|path|rect|circle|ellipse|polygon|polyline|line|use|text|textPath|tspan)$/.test(tag)) continue
      const style = win.getComputedStyle(child)
      if (style.display === 'none' || style.opacity === '0') continue
      const suffix = prefix + '>' + tag + ':nth-child(' + index + ')'
      if (!/^(svg|g|a|switch)$/.test(tag) && style.visibility !== 'hidden') {
        const fill = tag !== 'line' && style.fillOpacity !== '0' ? solid(style.fill) : undefined
        const stroke = style.strokeOpacity !== '0' ? solid(style.stroke) : undefined
        const width = stroke && style.strokeWidth.endsWith('px') ? parseFloat(style.strokeWidth) : undefined
        if (fill || stroke) paint.push({ suffix, fill, stroke, width })
      }
      if (child.childElementCount) visit(child, suffix)
    }
  }
  visit(element, '')
  return paint.length ? paint : undefined
}

/** A neighbouring-label guard counts up from the addressed node. Page
 * constraints belong at the end of the selector, including on descendants. */
export function descendantTarget<T extends Pick<LiveTarget, 'selector' | 'guard'>>(target: T, suffix: string): T {
  const { selector, guard } = target
  const page = selector.indexOf(':where(')
  const path = page < 0 ? selector + suffix : selector.slice(0, page) + suffix + selector.slice(page)
  return { ...target, selector: path, ...(guard && 'up' in guard && {
    guard: { ...guard, up: guard.up + suffix.split('>').length - 1 },
  }) }
}
export { descendantTarget as svgPaintTarget }

/** Each change is relative to one selected root. The caller commits all
 * paint changes in one style update, preserving authored nodes and events. */
export function svgPaintChanges(paint: SvgPaint, change: SvgPaintPatch) {
  const addStroke = !!change.stroke && !paint.some(item => item.stroke)
  return paint.flatMap(item => {
    const patch: Record<string, string | null> = {}
    if (change.reset) {
      patch.fill = patch.stroke = patch['stroke-width'] = null
    } else {
      for (const channel of ['fill', 'stroke'] as const) {
        const original = item[channel], replacement = change[channel] ?? change.color
        if (!original || !replacement || change.from && original.slice(0, 7) !== change.from) continue
        const value = replacement.slice(0, 7) + original.slice(7)
        if (value !== original) patch[channel] = value
      }
      if (addStroke) patch.stroke = change.stroke!
      if ((item.stroke || addStroke) && change['stroke-width'] !== undefined)
        patch['stroke-width'] = change['stroke-width']
    }
    return Object.keys(patch).length ? [{ suffix: item.suffix, patch }] : []
  })
}
