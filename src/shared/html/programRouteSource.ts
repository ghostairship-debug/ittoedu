import type { AnyNode } from 'acorn'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import type { Script, Syntax } from './programRouteSyntax'
import type { Scalar } from './programDataRows'

export type Patch = { start: number; end: number; text: string }

export function splice(source: string, patches: Patch[]) {
  if (!patches.length) return source
  // Keep offsets in the original source. Repeatedly slicing the modified
  // string flattens all embedded media again at every instrumentation site.
  const parts: string[] = []
  let boundary = source.length
  for (const patch of patches.sort((a, b) => b.start - a.start)) {
    if (patch.end > boundary) return
    parts.push(source.slice(patch.end, boundary), patch.text)
    boundary = patch.start
  }
  parts.push(source.slice(0, boundary))
  return parts.reverse().join('')
}

export function literal(value: Scalar) {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

// Inline event scripts have decoded offsets. Apply their changes together
// before re-encoding the attribute, once for each original HTML location.
export function routeSource(html: string, ast: Syntax) {
  const patches: Patch[] = []
  const attributes = new Map<Script, Patch[]>()
  function replace(node: AnyNode, text: string) {
    const script = ast.script(node)
    if (script.attribute) {
      const inside = attributes.get(script) ?? []
      inside.push({ start: node.start, end: node.end, text })
      attributes.set(script, inside)
    } else patches.push({ start: script.offset + node.start, end: script.offset + node.end, text })
  }
  function apply() {
    for (const [script, edits] of attributes) {
      const value = splice(script.code, edits)
      if (value === undefined) return
      const attribute = script.attribute!
      patches.push({ ...attribute.valueSpan!, text: escapeHtmlAttribute(value, attribute.quote) })
    }
    return splice(html, patches)
  }
  return { patches, replace, apply }
}
