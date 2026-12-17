import { parse, type Expression, type Statement, type Program, type FunctionDeclaration } from 'acorn'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'

export interface LessonCondition {
  label: string
  detail: string
  choices: string[]
  targets: string[]
  required: string
  readonlyReason?: string
  change(targets: string[]): string
}

const named = (node: { type: string; name?: string }, name: string) => node.type === 'Identifier' && node.name === name
const text = (node?: Expression | null) => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined
const exported = (node: Expression) => node.type === 'MemberExpression' && !node.computed &&
  named(node.object, 'window') && named(node.property, 'lesson')

/** Match the actual argument of show, not an arbitrary identifier in a branch. */
function destinations(node: Expression, key: string): string[] {
  if (node.type === 'BinaryExpression' && node.operator === '===' && named(node.left, key) && text(node.right))
    return [text(node.right)!]
  if (node.type === 'LogicalExpression' && node.operator === '||') {
    const left = destinations(node.left, key), right = destinations(node.right, key)
    return left.length && right.length ? left.concat(right) : []
  }
  if (node.type === 'CallExpression' && node.arguments.length === 1 && named(node.arguments[0], key) &&
      node.callee.type === 'MemberExpression' && !node.callee.computed && named(node.callee.property, 'includes') &&
      node.callee.object.type === 'ArrayExpression') {
    const ids = node.callee.object.elements.map(n => n?.type === 'SpreadElement' ? undefined : text(n))
    if (ids.every((id): id is string => !!id)) return ids
  }
  return []
}

function reads(node: Expression, shared: string): boolean {
  if (node.type === 'LogicalExpression' && node.operator === '&&') return reads(node.left, shared) && reads(node.right, shared)
  while (node.type === 'MemberExpression' && !node.computed && node.object.type !== 'Super') node = node.object
  return named(node, shared)
}

/** Check the value available *before* a student does the task. A result
 * object may first be dereferenced deep inside a helper called by show.
 * Keep unknown values protected instead of trying to trace the call graph. */
function initialFields(body: Program['body'], shared: string) {
  const variables = body.flatMap(s => s.type === 'VariableDeclaration' ? s.declarations : [])
  const init = (name: string) => variables.find(v => named(v.id, name))?.init
  let state = init(shared)
  if (state?.type === 'CallExpression' && !state.arguments.length && state.callee.type === 'Identifier') {
    const factory = init(state.callee.name)
    state = factory?.type === 'ArrowFunctionExpression' && !factory.params.length &&
      !factory.async && factory.body.type === 'ObjectExpression' ? factory.body : undefined
  }
  const fields = new Map<string, Expression>()
  if (state?.type === 'ObjectExpression') for (const entry of state.properties) {
    if (entry.type !== 'Property' || entry.computed || entry.kind !== 'init') return new Map<string, Expression>()
    const key = entry.key.type === 'Identifier' ? entry.key.name : text(entry.key)
    if (key) fields.set(key, entry.value)
  }
  return fields
}

function canDefer(check: Expression, fields: Map<string, Expression>): boolean {
  if (check.type === 'LogicalExpression' && check.operator === '&&')
    return canDefer(check.left, fields) && canDefer(check.right, fields)
  if (check.type !== 'MemberExpression' || check.property.type !== 'Identifier') return false
  if (check.object.type === 'Identifier') {
    const value = fields.get(check.property.name)
    return value?.type === 'Literal' && ['boolean', 'number', 'string'].includes(typeof value.value)
  }
  return check.property.name === 'length' && check.object.type === 'MemberExpression' &&
    check.object.object.type === 'Identifier' && check.object.property.type === 'Identifier' &&
    fields.get(check.object.property.name)?.type === 'ArrayExpression'
}

function endsInRefusal(statement: Statement, helper: string): boolean {
  if (statement.type === 'BlockStatement') return statement.body.some(child => endsInRefusal(child, helper))
  if (statement.type === 'IfStatement') return endsInRefusal(statement.consequent, helper)
  return statement.type === 'ReturnStatement' && statement.argument?.type === 'CallExpression' &&
    named(statement.argument.callee, helper)
}

/** Only a direct rejection, optionally preceded by the choice of a message.
 * Additional statements in the same branch may perform actions of their own. */
function refusal(statement: Statement, functions: FunctionDeclaration[], pages: readonly string[]) {
  const block = statement.type === 'BlockStatement' ? statement.body : [statement]
  const exit = block.at(-1)
  if (exit?.type !== 'ReturnStatement' || exit.argument?.type !== 'CallExpression' || exit.argument.callee.type !== 'Identifier') return
  const helper = exit.argument.callee.name, last = functions.find(f => f.id.name === helper)?.body.body.at(-1)
  if (last?.type !== 'ReturnStatement' || last.argument?.type !== 'Literal' || last.argument.value !== false) return
  const args = exit.argument.arguments.map(arg => arg.type === 'SpreadElement' ? undefined : arg)
  const index = args.findIndex(arg => pages.includes(text(arg) ?? '')), action = text(args[2])
  if ((index !== 0 && index !== 1) || args.length !== 3 || !action) return
  let message = args[1 - index]
  if (block.length > 1) {
    if (block.length !== 2 || message?.type !== 'Identifier' || block[0].type !== 'VariableDeclaration' ||
        block[0].declarations.length !== 1) return
    const declaration = block[0].declarations[0]
    if (!named(declaration.id, message.name) || declaration.init?.type !== 'ConditionalExpression') return
    message = declaration.init.consequent
  }
  const label = text(message), source = text(args[index])
  if (label && source) return { label, source, action, helper }
}

function inScope(html: string, offset: number, body: Program['body'], pages: readonly string[]): LessonCondition[] {
  const functions = body.filter((s): s is FunctionDeclaration => s.type === 'FunctionDeclaration')
  const result: LessonCondition[] = []
  for (const item of body) {
    if (item.type !== 'ExpressionStatement') continue
    const expr = item.expression
    if (expr.type === 'CallExpression' && (expr.callee.type === 'FunctionExpression' || expr.callee.type === 'ArrowFunctionExpression')
      && expr.callee.body.type === 'BlockStatement') {
      result.push(...inScope(html, offset, expr.callee.body.body, pages))
      continue
    }
    if (expr.type !== 'AssignmentExpression' || expr.operator !== '=' || expr.left.type !== 'MemberExpression' ||
        !exported(expr.left) || expr.right.type !== 'ObjectExpression') continue
    const bindings = new Map<string, string>()
    for (const p of expr.right.properties) if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier'
      && p.value.type === 'Identifier') bindings.set(p.key.name, p.value.name)
    const shared = bindings.get('shared')
    const statements = functions.find(f => f.id.name === bindings.get('go'))?.body.body
    const end = statements?.at(-1)
    if (!statements || !shared || end?.type !== 'ReturnStatement' || end.argument?.type !== 'CallExpression') continue
    const show = end.argument.callee, target = end.argument.arguments[0]
    if (target?.type !== 'Identifier' || !(show.type === 'Identifier' && show.name === bindings.get('show') ||
        show.type === 'MemberExpression' && !show.computed && show.object.type !== 'Super' &&
        exported(show.object) && named(show.property, 'show'))) continue
    const key = target.name
    const fields = initialFields(body, shared)
    const branches = statements.filter(s => s.type === 'IfStatement' && !s.alternate)
    for (const branch of branches) {
      if (branch.type !== 'IfStatement' || branch.test.type !== 'LogicalExpression' || branch.test.operator !== '&&') continue
      const test = branch.test
      // A change narrows just this refusal. Keep its original range and predicate
      // intact so reopening and re-enabling a destination need no second store.
      const original = test.left.type === 'LogicalExpression' && test.left.operator === '&&' ? test.left : test
      const choices = destinations(original.left, key), check = original.right
      if (choices.length < 2 || !choices.every(id => pages.includes(id)) ||
          check.type !== 'UnaryExpression' || check.operator !== '!' || !reads(check.argument, shared)) continue
      const limit = (ids: string[]) => '&&/*glx*/' + JSON.stringify(ids).replaceAll('<', '\\u003c') + '.includes(' + key + ')'
      const targets = test === original ? choices : destinations(test.right, key)
      const from = offset + original.end, to = offset + test.end
      if (test !== original && html.slice(from, to) !== limit(targets)) continue
      const prompt = refusal(branch.consequent, functions, pages)
      if (!prompt || choices.includes(prompt.source)) continue
      // Keep the page with its own downstream checks locked regardless of
      // card order. Ambiguous or indirect guard chains stay program-owned.
      const anchors = choices.filter(id => branches.some(b => {
        if (b.type !== 'IfStatement' || !endsInRefusal(b.consequent, prompt.helper)) return false
        const condition = b.test.type === 'LogicalExpression' && b.test.operator === '&&' ? b.test.left : b.test
        const ids = destinations(condition, key)
        return ids.length === 1 && ids[0] === id
      }))
      const required = anchors[0]
      if (anchors.length !== 1 || !targets.includes(required)) continue
      const readonlyReason = canDefer(check.argument, fields) ? undefined : '无法确认本页在补做前有可用数据，保留原检查。'
      result.push({ label: prompt.label, detail: '补做「' + prompt.action + '」 · ' + html.slice(offset + check.start, offset + check.end),
        choices, required, targets, readonlyReason,
        change(ids) {
          if (readonlyReason || !ids.includes(required) || !ids.every(id => choices.includes(id))) return html
          const kept = choices.filter(id => ids.includes(id))
          return html.slice(0, from) + (kept.length === choices.length ? '' : limit(kept)) + html.slice(to)
        },
      })
    }
  }
  return result
}

/** Inspect inline source only. Never run a lesson or synthesize student state. */
export function lessonConditions(html: string, pageIds: readonly string[]): LessonCondition[] {
  const result: LessonCondition[] = []
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node && node.tagName === 'script' && !node.attrs.some(a => a.name === 'src')) {
      const type = node.attrs.find(a => a.name === 'type')?.value
      const loc = node.sourceCodeLocation
      if (type && !['text/javascript', 'application/javascript', 'module'].includes(type) || !loc?.startTag || !loc.endTag) return
      const offset = loc.startTag.endOffset
      let program: Program
      try { program = parse(html.slice(offset, loc.endTag.startOffset), { ecmaVersion: 'latest', sourceType: type === 'module' ? 'module' : 'script' }) }
      catch { return }
      result.push(...inScope(html, offset, program.body, pageIds))
    } else if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parseHtmlSourceDocument(html))
  return result
}
