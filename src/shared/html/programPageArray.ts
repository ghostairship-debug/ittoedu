import type { AnyNode } from 'acorn'
import type { Syntax } from './programRouteSyntax'

// A structural edit moves existing cells, or changes the size by one. Keep
// script comments and whitespace outside individual cells at their locations.
export function writePageArray(ast: Syntax, list: Extract<AnyNode,{type:'ArrayExpression'}>, values: string[],
  changes: { start: number; end: number; text: string }[]) {
  const { code, offset, attribute } = ast.script(list)
  const count = list.elements.length
  if (!count || !values.length || attribute || Math.abs(count-values.length) > 1 || list.elements.includes(null)) return false
  for (let i=0; i<Math.min(count,values.length); i++) {
    const old = list.elements[i]!
    const text = values[i] + (i+1 === count && values.length > count ? ', ' + values[i+1] : '')
    if (text !== ast.source(old)) changes.push({ start:offset+old.start, end:offset+old.end, text })
  }
  if (values.length < count) {
    const prev = list.elements[count-2]!, old = list.elements[count-1]!
    const sep = code.slice(prev.end,old.start)
    const comma = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*,/.exec(sep)
    if (!comma) return false
    const start = offset + prev.end + comma[0].length - 1
    changes.push({ start, end:start+1, text:'' },{ start:offset+old.start, end:offset+old.end, text:'' })
  }
  return true
}
