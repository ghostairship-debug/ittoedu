import { parse } from 'acorn'
import { readerCall } from './glxBehaviorOutlets'
import type { HtmlSourceNode } from './htmlSourceStructure'

// A single, literal, page-addressed action. Never substitute IDs in general
// program text. Multiple placements of the same file have one definition.
export function sourcePageAction(node: HtmlSourceNode) {
  const attr = node.attributes
  if (attr['data-jump'] && !attr.onclick) {
    return { target: attr['data-jump'], patch(id: string): Record<string, string | null> {
      return { 'data-jump': id || null,
        ...('data-camera' in attr && { 'data-camera': null }),
        ...('data-state' in attr && { 'data-state': null }),
        ...(!id && 'data-jump-when' in attr && { 'data-jump-when': null }) }
    } }
  }
  const code = attr.onclick
  if (!code || 'data-jump' in attr) return
  try {
    const body = parse(code, { ecmaVersion: 'latest' }).body
    const call = body.length === 1 && body[0].type === 'ExpressionStatement' && readerCall(body[0].expression)
    if (call && call.kind === 'go') {
      return { target: call.id, patch: (id: string) => ({
        onclick: id ? code.slice(0, call.arg.start) + JSON.stringify(id) + code.slice(call.arg.end) : null,
      }) }
    }
  } catch { /* Incomplete and compound handlers remain in the program. */ }
}
