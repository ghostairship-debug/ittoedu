import type { AnyNode } from 'acorn'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import type { Script, Syntax } from './programRouteSyntax'
import type { Scalar } from './programDataRows'

export type Patch = { start: number; end: number; text: string }

export function splice(source: string, patches: Patch[]) {
  let boundary = source.length
  for (const patch of patches.sort((a, b) => b.start - a.start)) {
    if (patch.end > boundary) return
    source = source.slice(0, patch.start) + patch.text + source.slice(patch.end)
    boundary = patch.start
  }
  return source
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
