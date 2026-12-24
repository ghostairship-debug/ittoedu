import type { AnyNode } from 'acorn'
import { escapeHtmlText } from './htmlSourceEscaping'
import { decodeHtmlEntities, scanHtmlSource } from './htmlSourceScanner'
import { property, string, type Syntax } from './programRouteSyntax'

const quoted = (text: string) => JSON.stringify(text).replace(/</g, '\\u003c')

// A literal template can be installed on many hosts, including ones that
// have not mounted yet. Specialize only the observed host at the assignment
// itself. No lookup by caption or second invocation of attachShadow.
export function observedShadowTextField(source: string, ast: Syntax, writer: AnyNode, field: AnyNode,
  shadow: { host: string; run: number }, text: string) {
  if (!shadow.host || writer.type !== 'AssignmentExpression' || writer.operator !== '=' ||
      writer.left.type !== 'MemberExpression' || property(writer.left.property, writer.left.computed) !== 'innerHTML') return
  const markup = string(field)
  if (!markup) return
  const token = scanHtmlSource(markup).tokens.filter(t => t.kind === 'text')[shadow.run]
  if (!token || token.rawKind || decodeHtmlEntities(markup.slice(token.span.start, token.span.end).replace(/\r\n?/g, '\n')) !== text) return
  const object = writer.left.object
  const receiver = object.type === 'Identifier' && ast.bindingAt(object, object.name) ? object.name : undefined
  const variable = receiver ?? 'root'
  const guard = variable + '.nodeType === 11 && ' + variable + '.host?.id === ' + quoted(shadow.host)
  // If several hosts read the same const template, specialize the read
  // at this writer. Changing the declaration would change every copy.
  const declaration = ast.parent(field)
  const statement = declaration && ast.parent(declaration)
  let read = field
  if (declaration?.type === 'VariableDeclarator' && declaration.init === field &&
      statement?.type === 'VariableDeclaration' && statement.kind === 'const' && declaration.id.type === 'Identifier') {
    const uses: AnyNode[] = []
    const visit = (value: AnyNode) => {
      if (value.type === 'ConditionalExpression') { visit(value.consequent); visit(value.alternate) }
      else if (value.type === 'Identifier' && ast.bindingAt(value, value.name) === declaration.id) uses.push(value)
    }
    visit(writer.right)
    if (uses.length !== 1) return
    read = uses[0]!
  }
  // Assignment chains pass the result to another host and are not local.
  let current = read, specialized = false
  while (current !== writer.right) {
    const branch = ast.parent(current)
    if (!receiver || branch?.type !== 'ConditionalExpression' || current === branch.test) return
    if (current === branch.consequent && ast.source(branch.test) === guard) specialized = true
    current = branch
  }
  const parent = ast.parent(writer)
  if (parent?.type !== 'ExpressionStatement' && !(parent?.type === 'ArrowFunctionExpression' && parent.body === writer)) return
  const target = receiver ? read : writer
  const { offset } = ast.script(target)
  const from = offset + target.start, to = offset + target.end
  return { from, to, key: '', value: text, replace(value: string) {
    if (value === text) return source
    const next = quoted(markup.slice(0, token.span.start) + escapeHtmlText(value) + markup.slice(token.span.end))
    const conditional = specialized ? next : '(' + guard + ' ? ' + next + ' : ' + ast.source(read) + ')'
    const change = receiver ? conditional : '((root) => root.innerHTML = ' + conditional + ')((' + ast.source(object) + '))'
    return source.slice(0, from) + change + source.slice(to)
  } }
}
