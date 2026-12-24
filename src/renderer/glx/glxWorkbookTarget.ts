import type { AnyNode } from 'acorn'
import { number, property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { documentWrites } from '../../shared/html/v2/documentWrites'
import type { EditorHit } from './glxSourceEditing'

export type WorkbookTarget = { sheet: string; occurrence: number; cell: string }

/** Follow actual cell reads into DOM text, a CSS bar or an SVG attribute.
 * This only locates the source for inspection. It never executes page code
 * again, guesses from a repeated value or writes through an expression. */
export function workbookTarget(html: string, hit: EditorHit): WorkbookTarget | undefined {
  if (!html.includes('workbook') || !hit.path.length) return
  const { inputs } = scripts(html, 'html', undefined, 'interactive')
  const ast = syntax(inputs)
  const writes = documentWrites(html, ast)
  if (!writes) return
  const { resolve, destination } = writes
  const leaf = hit.path.at(-1)!
  const root = hit.path.findIndex(n => n.name === 'body')
  const steps = hit.path.slice(root + 1)
  const found = new Map<string, WorkbookTarget>()
  const seen = new Set<AnyNode>()
  function read(raw: AnyNode) {
    const node = resolve(raw)
    if (seen.has(node)) return
    seen.add(node)
    if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
      read(node.left); read(node.right)
    } else if (node.type === 'TemplateLiteral') node.expressions.forEach(read)
    else if (node.type === 'ConditionalExpression') {
      read(node.test); read(node.consequent); read(node.alternate)
    } else if (node.type === 'UnaryExpression' || node.type === 'SpreadElement') read(node.argument)
    else if (node.type === 'ChainExpression') read(node.expression)
    else if (node.type === 'CallExpression') {
      const callee = node.callee
      if (callee.type === 'MemberExpression' && property(callee.property, callee.computed) === 'cell') {
        const book = resolve(callee.object)
        if (book.type !== 'CallExpression' || book.callee.type !== 'MemberExpression' ||
            property(book.callee.property, book.callee.computed) !== 'sheet') return
        const api = resolve(book.callee.object)
        const root = api.type === 'MemberExpression' && property(api.property, api.computed) === 'workbook'
          ? api.object : api
        if (root.type !== 'Identifier' || ast.bindingAt(root, root.name) ||
            (api === root ? root.name !== 'workbook' : !['window', 'globalThis'].includes(root.name))) return
        const sheet = book.arguments[0] && string(resolve(book.arguments[0]))
        const occurrence = book.arguments[1] ? number(resolve(book.arguments[1])) : 0
        const cell = node.arguments[0] && string(resolve(node.arguments[0]))?.replaceAll('$', '').toUpperCase()
        if (sheet && occurrence !== undefined && cell) {
          const target = { sheet, occurrence, cell }
          found.set(JSON.stringify(target), target)
        }
      } else {
        if (callee.type === 'MemberExpression') read(callee.object)
        node.arguments.forEach(read)
      }
    }
  }
  for (const node of ast.nodes) {
    const lhs = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : undefined
    if (lhs?.type !== 'MemberExpression') continue
    const key = property(lhs.property, lhs.computed)
    if (node.type === 'CallExpression' && key !== 'setAttribute' && key !== 'setProperty') continue
    const object = resolve(lhs.object)
    const css = object.type === 'MemberExpression' && property(object.property, object.computed) === 'style'
    const target = destination(css ? resolve(object.object) : object)?.target
    if (!target || target.part.tag !== leaf.name || target.part.id !== leaf.id) continue
    if (!leaf.id && (root < 0 || steps.length !== target.elementPath.length ||
        steps.some((part, i) => part.index !== target.elementPath[i]))) continue
    if (node.type === 'AssignmentExpression') read(node.right)
    if (node.type === 'CallExpression' && node.arguments[1]) read(node.arguments[1])
  }
  if (found.size === 1) return [...found.values()][0]
}
