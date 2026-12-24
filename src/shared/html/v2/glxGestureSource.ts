import { parse, type AnyNode, type IfStatement, type Literal, type Program, type Statement } from 'acorn'
import { indexHtmlElements, scanHtmlSource } from '../htmlSourceScanner'
import { number, string } from '../programRouteSyntax'
import type { GlxAction, GlxBranch, GlxCondition, GlxGesture, GlxTrigger } from './glxGesture'
import { gestureCode, revealTarget, ruleCode, triggerValue } from './glxGestureCode'
import { glxGestureStart } from './glxGesture'

const unknown = () => new Error('这段互动已由程序接管，请从源码修改。')
type Edit = { from: number; to: number; value: string }
type Script = {
  from: number; to: number; selector: string; rules?: GlxGesture[]
  // Rebuilding a preview is only valid for a fully accounted-for program.
  legacyTiming?: boolean; legacyAnimation?: boolean
  patch?: (rules: GlxGesture[]) => Edit[] | undefined
}

type Node = AnyNode | null | undefined
function member(node: Node) {
  if (node?.type === 'ChainExpression') node = node.expression
  if (node?.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') throw unknown()
  return { name: node.property.name, subject: node.object }
}
function call(node: Node) {
  if (node?.type === 'ChainExpression') node = node.expression
  if (node?.type !== 'CallExpression') throw unknown()
  return node
}
function text(node: Node) {
  const value = string(node)
  if (typeof value !== 'string') throw unknown()
  return value
}
function literal(node: Node) {
  const value = number(node) ?? (node?.type === 'Literal' ? node.value : undefined)
  if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw unknown()
  return value
}

// Extract candidate operands. We check the rest of the tree, including the
// receiver, event wiring and branch guards, against the writer below.
function action(node: Node): GlxAction {
  if (node?.type === 'LogicalExpression' && node.operator === '&&') node = node.right
  if (node?.type === 'AssignmentExpression')
    return { kind: literal(node.right) ? 'hide' : 'show', target: text(call(member(node.left).subject).arguments[0]) }
  const { callee, arguments: [first, second] } = call(node)
  if (callee.type === 'ArrowFunctionExpression' && callee.body.type === 'ConditionalExpression')
    return { kind: 'togglePlayback', target: text(call(first).arguments[0]) }
  if (callee.type === 'Identifier') {
    if (callee.name === 'animate') return { kind: 'animate', target: text(first),
      ...(second && { element: text(call(second).arguments[0]) }) }
    if (callee.name === 'reveal' && second?.type === 'ArrowFunctionExpression') {
      const inner = action(second.body)
      if (!inner.reveal && revealTarget(inner) === text(first)) return { ...inner, reveal: true }
    }
    throw unknown()
  }
  const { name, subject } = member(callee)
  switch (name) {
    case 'setVariable': case 'addVariable': return { kind: name, target: text(first), value: literal(second) }
    case 'clearVariable': return { kind: name, target: text(first) }
    case 'back': return { kind: 'back' }
    case 'then': {
      if (first?.type !== 'Identifier' || first.name !== 'confirmPptStep') throw unknown()
      const step = call(subject)
      if (member(step.callee).name !== 'pptStep') throw unknown()
      return { kind: 'pptStep', target: text(step.arguments[0]), step: number(step.arguments[1]) }
    }
    case 'go': case 'outlet': case 'camera': case 'state': return { kind: name === 'go' ? 'page' : name, target: text(first) }
    case 'toggleAttribute': case 'play': case 'pause':
      return { kind: name === 'toggleAttribute' ? 'toggle' : name, target: text(call(subject).arguments[0]) }
    case 'dispatchEvent':
      if (first?.type === 'NewExpression') return { kind: 'event', target: text(first.arguments[0]) }
  }
  throw unknown()
}

function condition(node: Node): GlxCondition {
  if (node?.type === 'AwaitExpression') {
    const {callee,arguments:[name,op,value]} = call(node.argument)
    if (member(callee).name !== 'testVariable') throw unknown()
    return { source:'variable', target:text(name), op:text(op) as GlxCondition['op'], value:literal(value) }
  }
  const [input, compare] = call(node).arguments
  if (compare?.type !== 'ArrowFunctionExpression' || compare.body.type !== 'BinaryExpression') throw unknown()
  const test = { op: compare.body.operator.slice(0, 2) as GlxCondition['op'], value: literal(compare.body.right) }
  if (input?.type === 'ChainExpression' && input.expression.type === 'CallExpression') {
    const [sheet, occurrence] = call(member(input.expression.callee).subject).arguments
    const n = number(occurrence)
    return { source: 'cell', sheet: text(sheet), ...(n && { occurrence: n }), target: text(input.expression.arguments[0]), ...test }
  }
  if (input?.type === 'CallExpression') {
    const split = call(member(input.callee).subject)
    return { source: 'event', target: text(member(split.callee).subject), ...test }
  }
  const { name, subject } = member(input)
  if (!['textContent', 'value', 'checked'].includes(name)) throw unknown()
  return { source: name === 'textContent' ? 'text' : name as 'value' | 'checked', target: text(call(subject).arguments[0]), ...test }
}

function branch(node: IfStatement, extra: Set<Statement>): GlxBranch {
  if (node.consequent.type !== 'BlockStatement') throw unknown()
  const actions: GlxAction[] = []
  function group(stmt: Statement, nextClick: boolean) {
    if (stmt.type !== 'ExpressionStatement' || stmt.expression.type !== 'AwaitExpression') return
    const array = call(stmt.expression.argument).arguments[0]
    if (array?.type !== 'ArrayExpression') throw unknown()
    for (const [i, item] of array.elements.entries()) {
      const [, wait, enabled, callback] = call(item).arguments
      if (callback?.type !== 'ArrowFunctionExpression') throw unknown()
      const delay = number(wait)
      actions.push({ ...action(callback.body), ...(nextClick && !i && { nextClick: true }), ...(i && { parallel: true }),
        ...(delay && { delay }), ...(literal(enabled) === false && { disabled: true }) })
    }
  }
  for (const stmt of node.consequent.body) {
    if (stmt.type === 'IfStatement' && stmt.consequent.type === 'BlockStatement' && stmt.test.type === 'BinaryExpression') {
      const start = actions.length
      for (const part of stmt.consequent.body) group(part, start === actions.length && start > 0)
    } else if (stmt.type === 'ExpressionStatement' && stmt.expression.type !== 'AwaitExpression' &&
      !(stmt.expression.type === 'CallExpression' && stmt.expression.callee.type === 'Identifier' && stmt.expression.callee.name === 'report')) {
      // A hand-added effect alongside a group must stay exactly where it was.
      extra.add(stmt)
    } else group(stmt, false)
  }
  if (node.test.type === 'Literal' && node.test.value === true) return { actions }
  const { name, subject } = member(call(node.test).callee)
  if (subject.type !== 'ArrayExpression') throw unknown()
  return { when: subject.elements.map(condition), ...(name === 'some' && { match: 'any' }), actions }
}

function trigger(kind: GlxTrigger['kind'], arg: Node): GlxTrigger {
  switch (kind) {
    case 'time': return { kind, seconds: number(arg) }
    case 'drop': return text(arg) ? { kind, target: text(arg) } : { kind }
    case 'swipe': return { kind, direction: text(arg) as GlxTrigger['direction'] }
    case 'animationend':
    case 'state': case 'event': return text(arg) ? { kind, name: text(arg) } : { kind }
    case 'click': case 'dblclick': case 'drag': case 'enter': case 'ended': return { kind }
    default: throw unknown()
  }
}

// Parse the executable structure, ignoring formatting only. Keep literal offsets
// in the original script so a target/timing edit never reprints the author's JS.
function shape(tree: Program, extra?: Set<Statement>) {
  const operands: { token: Literal; minus?: number }[] = []
  const structure = JSON.stringify(tree, (key, value) => {
    if (key === 'start' || key === 'end' || key === 'raw') return
    if (key === 'body' && extra?.size && Array.isArray(value)) return value.filter(s => !extra.has(s))
    if (value?.type === 'UnaryExpression' && number(value) !== undefined) {
      // The sign has its own span: "- /* threshold */ 20" may become positive.
      operands.push({ token: value.argument, minus: value.start })
      return 'Literal'
    }
    if (value?.type === 'Literal') {
      operands.push({ token: value })
      return 'Literal'
    }
    return value
  })
  return { structure, operands }
}

const parseScript = (code: string, comment?: () => void) =>
  parse(code, { ecmaVersion: 'latest', onComment: comment })

function decode(script: Script, tree: Program, statements: Statement[], offset: number, comment: boolean) {
  const { selector } = script, rules: GlxGesture[] = []
  const constants = new Map<string, Node>(), extra = new Set<Statement>()
  for (const stmt of statements) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind === 'const') {
      for (const binding of stmt.declarations) if (binding.id.type === 'Identifier') constants.set(binding.id.name, binding.init)
    }
    if (stmt.type !== 'FunctionDeclaration') continue
    const name = stmt.id.name, match = /^([a-z]+)\d+$/.exec(name)
    if (!match || !constants.has(name + 'Enabled')) continue
    const branches = stmt.body.body.flatMap(s =>
      s.type === 'IfStatement' && s.consequent.type === 'BlockStatement' ? [branch(s, extra)] : [])
    rules.push({ selector, trigger: trigger(match[1] as GlxTrigger['kind'], constants.get(name + 'Target')),
      branches, ...(literal(constants.get(name + 'Enabled')) === false && { enabled: false }) })
  }
  if (!rules.length) throw unknown()
  const legacyTiming = !constants.has('clock')
  const original = shape(tree, extra)
  function compare(next: GlxGesture[], legacyAnimation: boolean) {
    const expected = shape(parseScript(gestureCode(selector, next, legacyAnimation, legacyTiming)))
    if (original.structure !== expected.structure) return
    const edits: Edit[] = []
    for (const [index, { token, minus }] of original.operands.entries()) {
      const replacement = expected.operands[index]
      if (minus !== undefined && replacement.minus === undefined)
        edits.push({ from: minus + offset, to: minus + offset + 1, value: '' })
      const sign = minus === undefined && replacement.minus !== undefined ? '-' : ''
      if (sign || token.value !== replacement.token.value)
        edits.push({ from: token.start + offset, to: token.end + offset, value: sign + replacement.token.raw! })
    }
    return edits
  }
  for (const legacyAnimation of [false, true]) {
    if (compare(rules, legacyAnimation)?.length !== 0) continue
    script.rules = rules
    if (!extra.size) Object.assign(script, { legacyTiming, legacyAnimation })
    script.patch = next => {
      const edits = next.length ? compare(next, legacyAnimation) : undefined
      if (!edits && (comment || extra.size)) throw unknown()
      return edits
    }
    return
  }
}

export function gestureScripts(source: string): Script[] {
  if (!source.includes('querySelector') || !source.includes('element')) return []
  const { tokens } = scanHtmlSource(source)
  const found: Script[] = []
  for (const [i, token] of tokens.entries()) {
    if (token.rawKind !== 'script' || tokens[i + 1]?.kind !== 'end-tag') continue
    const open = tokens[i - 1]
    if (open.attributes?.length) continue
    const code = source.slice(token.span.start, token.span.end)
    if (!code.includes('querySelector') || !code.includes('element')) continue
    // The generated program always starts with a block. A leading comment
    // still needs parsing to recognize an authored variant of that block.
    if (!/^\s*[{/]/.test(code)) continue
    try {
      let comment = false
      const tree = parseScript(code, () => { comment = true })
      const block = tree.body[0]
      if (block?.type !== 'BlockStatement') continue
      const [start, guard] = block.body
      if (start?.type !== 'VariableDeclaration' || start.kind !== 'const' ||
          guard?.type !== 'IfStatement' || guard.consequent.type !== 'BlockStatement') continue
      // A custom event name or outer guard must not obscure a generated rule.
      // An unrelated addEventListener alone is not evidence of one.
      if (!guard.consequent.body.some(stmt => stmt.type === 'VariableDeclaration' && stmt.kind === 'const' &&
        stmt.declarations.some(binding => binding.id.type === 'Identifier' && /^[a-z]+\d+Enabled$/.test(binding.id.name))) &&
          !code.includes('glx.branch')) continue
      const binding = start.declarations[0]
      if (binding.id.type !== 'Identifier' || binding.id.name !== 'element') continue
      const init = call(binding.init), { name, subject } = member(init.callee)
      if (name !== 'querySelector' || subject.type !== 'Identifier' || subject.name !== 'document') continue
      const script: Script = { selector: text(init.arguments[0]), from: open.span.start, to: tokens[i + 1].span.end }
      // Keep an unrecognized handler reserved so adding another click cannot double-fire.
      found.push(script)
      decode(script, tree, guard.consequent.body, token.span.start, comment)
    } catch { /* Preserve author code, including unsupported operands and conditions. */ }
  }
  return found
}

function guardTarget(source: string, rule: GlxGesture) {
  const { selector, trigger } = rule
  if (!['body'].includes(selector) && glxGestureStart(source, selector) === undefined)
    throw new Error('触发对象不存在或有重名，请重新选择。')
  if (trigger.kind === 'drop' && trigger.target && glxGestureStart(source, trigger.target) === undefined)
    throw new Error('拖入目标不存在或有重名。')
  if (trigger.kind === 'event' && (trigger.name === 'glx.branch' || rule.branches.some(branch =>
    branch.actions.some(action => action.kind === 'event' && action.target === trigger.name))))
    throw new Error('请勿让事件触发自己。')
  const actions = rule.branches.flatMap(b => b.actions)
  // Seeking a second position cancels the first seek in this player. It
  // cannot acknowledge both positions in the same concurrent group.
  if (actions.some(a=>a.kind==='pptStep')) for (const branch of rule.branches) {
    const players = new Set<string>()
    for (const action of branch.actions) {
      if (!action.parallel || action.nextClick) players.clear()
      if (action.kind!=='pptStep' || action.disabled || !action.target) continue
      if (players.has(action.target)) throw new Error('同一 PPT 不能同时播放多个步骤，请改为接续或逐次单击。')
      players.add(action.target)
    }
  }
  if (actions.some(a => a.nextClick) && (selector === 'body' || trigger.kind !== 'click'))
    throw new Error('逐次单击需要指定一个具体的单击对象。')
  if (actions.some(a => a.reveal)) {
    const { elements } = indexHtmlElements(source, scanHtmlSource(source).tokens)
    const start = glxGestureStart(source, selector)
    const pointer = ['click', 'dblclick', 'drag', 'drop', 'swipe'].includes(trigger.kind)
    for (const item of actions.filter(a => a.reveal && !a.disabled)) {
      const at = glxGestureStart(source, revealTarget(item))
      const target = elements.find(el => el.full.start === at)
      if (!target) throw new Error('显现对象不存在或有重名，请重新选择。')
      if (pointer && (selector === 'body' || start !== undefined && target.full.start <= start && target.full.end > start))
        throw new Error('请选择独立的触发对象，不能先隐藏它或它所在的区域。')
    }
  }
  if (!['click', 'dblclick'].includes(trigger.kind)) return
  // An effect-only listener does not intercept the click or repeat an
  // existing onclick (e.g. a score update). Keep navigation exclusive.
  if (trigger.kind === 'click' && actions.every(a => a.kind === 'animate' && !a.reveal)) return
  const start = glxGestureStart(source, selector)
  const tag = scanHtmlSource(source).tokens.find(token => token.span.start === start)
  if (tag?.attributes?.some(a => ['onclick', 'ondblclick', 'data-jump', 'data-state', 'data-camera'].includes(a.name)
    || a.name === 'href' && a.decodedValue && a.decodedValue !== '#'))
    throw new Error('对象已绑定链接或点击操作，请先修改现有互动。')
}

export function gestureSource(source: string, gesture: GlxGesture | null, previous?: GlxGesture) {
  if (!gesture && !previous) return source
  if (gesture) guardTarget(source, gesture)
  const scripts = gestureScripts(source)
  const edits: { from: number; to: number; value: string }[] = []
  for (const selector of new Set([previous?.selector, gesture?.selector])) {
    if (!selector) continue
    const hits = scripts.filter(script => script.selector === selector)
    const script = hits[0]
    if (hits.length > 1 || script && !script.rules) throw unknown()
    const rules = script?.rules?.slice() ?? []
    let index = rules.length
    if (previous?.selector === selector) {
      index = rules.findIndex(rule => ruleCode(rule, 0) === ruleCode(previous, 0))
      if (index < 0) throw new Error('这条互动已改变，请重新选择。')
      rules.splice(index, 1)
    }
    if (gesture?.selector === selector) {
      if (rules.some(rule => rule.trigger.kind === gesture.trigger.kind && triggerValue(rule.trigger) === triggerValue(gesture.trigger)))
        throw new Error('该事件已有互动，请为原互动添加分支或动作。')
      rules.splice(index, 0, gesture)
    }
    const patch = script?.patch?.(rules)
    if (patch) { edits.push(...patch); continue }
    const value = rules.length ? '<script>\n' + gestureCode(selector, rules) + '\n</script>' : ''
    if (script) edits.push({ ...script, value })
    else {
      const end = scanHtmlSource(source).tokens.find(t => t.kind === 'end-tag' && (t.name === 'body' || t.name === 'html'))
      const offset = end?.span.start ?? source.length
      edits.push({ from: offset, to: offset, value })
    }
  }
  for (const { from, to, value } of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, from) + value + source.slice(to)
  return source
}
