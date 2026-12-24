import type { AnyNode } from 'acorn'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'
import type { RoutePlan } from './programRoutes'
import { pageBounds } from './programEdgeComparison'
import { viewState } from './programViewState'
import { writePageArray } from './programPageArray'
import { remapPageOverrides } from './liveEdit'
import { literal, routeSource, splice, type Patch } from './programRouteSource'

type Member = Extract<AnyNode, { type:'MemberExpression' }>
type ArrayNode = Extract<AnyNode, { type:'ArrayExpression' }>
const comparison = /^(?:===?|!==?|[<>]=?)$/

// The slot, the title and any parallel metadata columns all address the
// same page. Keep the original script and event handlers in their scopes.
// Only move code inside an array literal. For scattered assignments, change
// the destination slot rather than moving statements past declarations.
export function editableViewTable(ast: Syntax, plan: RoutePlan, sink: Member, setter: string, parameter: string, labels: ArrayNode, ordinal: string) {
  const { nodes, ref, source, script, parent, enclosing } = ast
  const { pages, fixed } = plan
  const count = pages.length, cursor = plan.cursor!, table = ref(sink.object)
  const calls = nodes.filter(n => n.type === 'CallExpression')
  const read = plan.previewBinding!.cursor
  const arrays = new Map<string, ArrayNode>()
  const bindings = new Map<string, AnyNode>()
  for (const n of nodes) if (n.type === 'VariableDeclarator' && n.init) {
    const id = ref(n.id)
    if (!id) continue
    bindings.set(id,n.init)
    if (n.init.type === 'ArrayExpression') arrays.set(id,n.init)
  }
  const array = (node: AnyNode) => node.type === 'ArrayExpression' ? node : arrays.get(ref(node) ?? '')
  const within = (n: AnyNode, outer: AnyNode) => script(n) === script(outer) && n.start >= outer.start && n.end <= outer.end
  const owner = (n: AnyNode) => pages.findIndex(page => within(n,page.node))
  const at = (n: AnyNode) => script(n).offset + n.start
  const end = (n: AnyNode) => script(n).offset + n.end
  const columns = new Set<ArrayNode>([labels])
  const starts = new Set<ArrayNode>()
  const marked = new Set<string>()
  const last = new Set<AnyNode>(), totals = new Set<AnyNode>()
  const localRead = new Set<AnyNode>()
  const positions = new Map<AnyNode, number>()
  const slot = array(sink.object)!
  const state = viewState(ast,sink.property,owner)
  const counters = new Map<string, number>()
  const inline = slot.elements.length === count
  const issue = (n: AnyNode) => { plan.orderIssue ??= '页码还用于 ' + source(n).slice(0,60) + '，请在源码中同步调整。' }
  if (!inline && slot.elements.length) return issue(sink.object)

  // Collect dependencies by lexical reference. A quiz answer, delay or CSS
  // measurement with the same value as a page number is not a reference.
  for (const n of nodes) {
    // Match the actual counter writer, including its formatting. A separate
    // score or timer with the same denominator must keep its own guards.
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' &&
        ['textContent', 'innerText'].includes(property(n.left.property, n.left.computed) ?? '') &&
        n.left.object.type === 'CallExpression' && n.right.type === 'TemplateLiteral' &&
        n.right.expressions.length === 1 && !n.right.quasis[0].value.raw.trim() &&
        Number(/^\s*\/\s*(\d+)\s*$/.exec(n.right.quasis[1].value.raw)?.[1]) === count) {
      const callee = n.left.object.callee, address = string(n.left.object.arguments[0])
      const target = address && callee.type === 'MemberExpression' && property(callee.property,callee.computed) === 'getElementById'
        ? '#' + address : address
      const expr = n.right.expressions[0]
      const width = expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression' &&
        property(expr.callee.property,expr.callee.computed) === 'padStart' && string(expr.arguments[1]) === '0'
        ? number(expr.arguments[0]) : 0
      if (target?.startsWith('#') && width !== undefined && width >= 0 && width <= 16 &&
          nodes.some(v => within(v,expr) && v.type === 'BinaryExpression' && v.operator === '+' &&
            ref(v.left) === cursor && number(v.right) === 1)) counters.set(target,width)
    }
    if (n.type === 'MemberExpression' && n.computed) {
      const index = ref(n.property)
      if (ref(n.object) === table) {
        const use = parent(n)
        if (use?.type === 'CallExpression' && index !== cursor) {
          const target = number(n.property)
          if (target === undefined || !pages[target]) issue(n)
          else positions.set(n.property,target)
        }
      } else if (index === cursor || index === ordinal) {
        const values = array(n.object)
        if (!values || values.elements.length !== count || values.elements.some(v => !v || v.type !== 'Literal')) issue(n)
        else columns.add(values)
      }
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.arguments[0]) {
      const name = property(n.callee.property,n.callee.computed)
      const target = ref(n.callee.object), index = ref(n.arguments[0])
      if (target && (index === cursor || index === ordinal) && (name === 'includes' || name === 'push')) marked.add(target)
    }
    if (n.type === 'AssignmentExpression' && ref(n.left) === cursor && n.right.type === 'CallExpression') {
      const bound = pageBounds(n.right,parameter,count,ast) ?? pageBounds(n.right,cursor,count,ast)
      if (bound?.upper) last.add(bound.upper)
      else if (!bound) issue(n.right)
    }
    if (n.type !== 'BinaryExpression') continue
    if (n.operator === '/' && number(n.right) === count &&
        (ref(n.left) === cursor || n.left.type === 'BinaryExpression' && ref(n.left.left) === cursor)) totals.add(n.right)
    if (!comparison.test(n.operator) || state?.tests.has(n)) continue
    const operand = ref(n.left) === cursor ? n.right : ref(n.right) === cursor ? n.left : undefined
    const index = number(operand)
    if (!operand || index === undefined) continue
    const out = parent(n)
    const boundary = /[<>]/.test(n.operator) || out?.type === 'AssignmentExpression' &&
      out.left.type === 'MemberExpression' && property(out.left.property,out.left.computed) === 'disabled'
    if (boundary && index === count - 1) last.add(operand)
    else if (boundary && index === count) totals.add(operand)
    else if (!(boundary && index === 0) && pages[index]) positions.set(operand,index)
  }

  for (const call of calls) {
    const arg = call.arguments[0]
    if (!arg) continue
    const index = number(arg)
    if (ref(call.callee) === setter) {
      if (index !== undefined && pages[index]) {
        const pageId = pages[owner(call)]?.id
        fixed.push({ key:ast.key(call), node:arg, target:pages[index].id, numeric:true, label:script(call).label || source(call), pageId })
      } else if (arg.type === 'MemberExpression' && arg.computed && array(arg.object)) {
        starts.add(array(arg.object)!)
      } else if (ref(arg) !== ordinal && ref(arg) !== cursor &&
          !(arg.type === 'BinaryExpression' && ref(arg.left) === cursor && ['+','-'].includes(arg.operator)) &&
          !(arg.type === 'Identifier' && /\bdataset\b/.test(source(bindings.get(ref(arg) ?? '') ?? arg)))) issue(call)
    }
    if (call.callee.type !== 'MemberExpression' || !marked.has(ref(call.callee.object) ?? '')) continue
    const method = property(call.callee.property,call.callee.computed)
    if (method !== 'includes' && method !== 'push') continue
    if (index !== undefined && pages[index]) positions.set(arg,index)
    // Completion writers receiving hard-coded ordinals in event handlers can
    // serve cloned views as well. Require calls spanning the entire table.
    const fn = enclosing(call)
    if (method !== 'push' || fn?.type !== 'FunctionDeclaration' || !fn.id || !fn.params[0] ||
        !ref(arg) || ref(arg) !== ref(fn.params[0])) continue
    const fnId = ref(fn.id)
    const args = calls.filter(c => ref(c.callee) === fnId).map(c => c.arguments[0])
    const ids = args.flatMap(n => n?.type === 'ConditionalExpression' ? [number(n.consequent),number(n.alternate)] : [number(n)])
    if (!pages.every((_,i) => ids.includes(i)) || !ids.every(i => i !== undefined && pages[i])) continue
    for (const n of args) localRead.add(n)
  }

  // A chapter menu dispatches through the inverse of a per-page column:
  // chapters[current] selects the active button, jump(first[button]) opens
  // that chapter. A chapter disappears if its final page is removed.
  const groups = new Map<ArrayNode,{ first: ArrayNode; names: ArrayNode; keys: number[] }>()
  for (const first of starts) {
    const matches = [...columns].filter(column => {
      const keys = column.elements.map(number)
      return keys.every(i => i !== undefined && !!first.elements[i]) &&
        first.elements.every((v,i) => keys.indexOf(i) === number(v))
    })
    const column = matches[0]
    if (matches.length !== 1) { issue(first); continue }
    const names = calls.flatMap(call => {
      const fn = call.arguments[0]
      if (!isFunction(fn) || !fn.params[1] || call.callee.type !== 'MemberExpression' ||
          property(call.callee.property,call.callee.computed) !== 'map') return []
      const menu = array(call.callee.object), index = ref(fn.params[1])
      if (!menu || menu.elements.length !== first.elements.length || !index) return []
      return nodes.some(n => n.type === 'BinaryExpression' && n.operator === '===' && enclosing(n) === fn &&
        [n.left,n.right].some(v => ref(v) === index) && [n.left,n.right].some(v => v.type === 'MemberExpression' &&
          array(v.object) === column && ref(v.property) === cursor)) ? [menu] : []
    })
    if (names.length !== 1) issue(first)
    else groups.set(column,{ first, names:names[0], keys:column.elements.map(v => number(v)!) })
  }
  if (plan.orderIssue) return

  for (const [index,page] of pages.entries()) {
    page.copyId = page.id + '-copy'
    if (count === 1) page.deleteIssue = '这是最后一页。'
    else if ([...positions].some(([n,i]) => i === index && owner(n) !== index))
      page.deleteIssue = '其他页面仍直接引用此页。'
  }

  // Printed sequence numbers are editable text elsewhere. Treat one as a
  // page number only when the same argument is numbered in every renderer.
  const numbered = new Map<string, Map<number,AnyNode>>()
  for (const call of calls) {
    const name = ref(call.callee), i = owner(call)
    if (!name || i < 0) continue
    for (const [j,arg] of call.arguments.entries()) {
      const prefix = /^(\d+)(?=\s*[/·:.\-])/.exec(string(arg) ?? '')
      if (!prefix || Number(prefix[1]) !== i + 1) continue
      const key = name + ':' + j
      if (!numbered.has(key)) numbered.set(key,new Map())
      numbered.get(key)!.set(i,arg)
    }
  }

  plan.editTable = (html, edits) => {
    const order = edits.find(e => e.kind === 'order')
    const seq = order ? order.ids.map(id => pages.findIndex(p => p.id === id)) : pages.map((_,i) => i)
    const resize = edits.find(e => e.kind === 'duplicate' || e.kind === 'delete')
    const { patches:changes, replace:replaceInSource, apply } = routeSource(html,ast)
    const cloneOnly: Patch[] = []
    const inner = pages.map(() => [] as Patch[])
    const labelsByIndex = pages.map(p => source(p.fields[0].node))
    const targets = new Map(fixed.map(f => [f.key,f.target]))
    let copy = -1
    if (resize) {
      const index = pages.findIndex(p => p.id === resize.id)
      if (index === -1) return
      if (resize.kind === 'duplicate') {
        const title = resize.title?.trim() ?? pages[index].title + ' 副本'
        if (!title) return
        copy = index + 1
        seq.splice(copy,0,index)
        labelsByIndex.splice(copy,0,literal(title))
      } else {
        if (pages[index].deleteIssue) return
        seq.splice(index,1)
        labelsByIndex.splice(index,1)
        for (const f of fixed) if (f.target === resize.id && f.pageId !== resize.id) {
          if (!resize.redirect || resize.redirect === resize.id) return
          targets.set(f.key,resize.redirect)
        }
      }
    }
    for (const edit of edits) {
      if (edit.kind === 'field') {
        const i = pages.findIndex(p => p.id === edit.id)
        if (i < 0 || edit.key !== 'label' || typeof edit.value !== 'string') return
        labelsByIndex[i] = literal(edit.value)
      } else if (edit.kind === 'fixed') {
        if (!targets.has(edit.key)) return
        targets.set(edit.key,edit.target)
      } else if (edit.kind === 'condition') return
    }
    const replace = (n: AnyNode, text: string, clone = false) => {
      const i = owner(n)
      if (i < 0) return replaceInSource(n,text)
      const offset = at(pages[i].node)
      const to = clone ? cloneOnly : inner[i]
      to.push({ start:at(n)-offset, end:end(n)-offset, text })
    }
    state?.apply(seq,copy,replace)
    for (const f of fixed) {
      if (resize?.kind === 'delete' && f.pageId === resize.id) continue
      const index = seq.indexOf(pages.findIndex(page => page.id === targets.get(f.key)))
      if (index < 0) return
      replace(f.node,String(index))
    }
    for (const [n,i] of positions) {
      const to = seq.indexOf(i)
      if (to >= 0) replace(n,owner(n) === i && copy > 0 && seq[copy] === i ? read : String(to))
    }
    for (const n of localRead) replace(n,read)
    if (resize) {
      for (const n of last) replace(n,String(seq.length-1))
      for (const n of totals) replace(n,String(seq.length))
    }

    const writeArray = (list: ArrayNode, values: string[]) => writePageArray(ast,list,values,changes)
    if (!writeArray(labels,order ? seq.map(i => labelsByIndex[i]) : labelsByIndex)) return
    for (const column of columns) {
      if (column === labels) continue
      const group = groups.get(column)
      if (!group) {
        if (!writeArray(column,seq.map(i => source(column.elements[i]!)))) return
      } else {
        const keys = seq.map(i => group.keys[i])
        const used = group.names.elements.map((_,i) => i).filter(i => keys.includes(i))
        if (!writeArray(group.names,used.map(i => source(group.names.elements[i]!))) ||
            !writeArray(group.first,used.map(i => String(keys.indexOf(i)))) ||
            !writeArray(column,keys.map(k => String(used.indexOf(k))))) return
      }
    }
    if (resize) {
      // Keep denominators and compact count badges aligned with the page
      // table. Exclude ordinary prose and unrelated matching numbers.
      for (const n of nodes) {
        if (n.type !== 'TemplateElement' && !(n.type === 'Literal' && typeof n.value === 'string')) continue
        if (script(n).attribute) continue
        const template = parent(n)
        const expr = n.type === 'TemplateElement' && template?.type === 'TemplateLiteral' &&
          template.expressions[template.quasis.indexOf(n)-1]
        const code = source(n)
        let text = code
        if (expr && nodes.some(v => within(v,expr) && (ref(v) === cursor ||
            v.type === 'MemberExpression' && marked.has(ref(v.object) ?? ''))))
          text = text.replace(/^(\s*\/\s*)(\d+)\b/, (s,p,d) => Number(d) === count ? p + seq.length : s)
        text = text.replace(/(>)(\d+)(?=<\/\w+>[^<\d]{0,24}\b(?:pages?|slides?|scenes?|chapters?|sections?|screens?)\b)/gi,
          (s,p,d) => Number(d) === count ? p + String(seq.length).padStart(d.length,'0') : s)
        for (const { names, keys } of groups.values()) {
          const next = new Set(seq.map(i => keys[i])).size
          if (next !== names.elements.length) text = text.replace(/(>)(\d+)(?=<\/\w+>[^<\d]{0,24}\b(?:modules?|groups?|units?)\b)/gi,
            (s,p,d) => Number(d) === names.elements.length ? p + String(next).padStart(d.length,'0') : s)
        }
        if (text !== code) replace(n,text)
      }
    }
    const rendered: string[] = []
    for (const [to,i] of seq.entries()) {
      const node = pages[i].node
      const edits = inner[i].slice()
      if (to === copy) edits.push(...cloneOnly)
      for (const sequence of numbered.values()) if (sequence.size === count && to !== i) {
        const arg = sequence.get(i)!
        const prefix = /^['"\x60](\d+)/.exec(source(arg))?.[1]
        if (!prefix) continue
        const start = arg.start-node.start+1
        edits.push({ start, end:start+prefix.length, text:String(to+1).padStart(prefix.length,'0') })
      }
      const body = splice(source(node),edits)
      if (!body) return
      rendered.push(body)
    }
    if (inline) {
      if (!writeArray(slot,rendered)) return
    } else for (const [i,page] of pages.entries()) {
      const assignment = parent(page.node), statement = assignment && parent(assignment)
      if (assignment?.type !== 'AssignmentExpression' || assignment.left.type !== 'MemberExpression' ||
          statement?.type !== 'ExpressionStatement') return
      const key = assignment.left.property
      const to = seq.indexOf(i)
      if (to < 0) { replace(statement,''); continue }
      if (to !== i) replace(key,String(to))
      if (rendered[to] !== source(page.node)) changes.push({ start:at(page.node),end:end(page.node),text:rendered[to] })
      if (copy > 0 && seq[copy] === i) {
        const clone = html.slice(at(statement),at(key)) + copy + html.slice(end(key),at(page.node)) +
          rendered[copy] + html.slice(end(page.node),end(statement))
        changes.push({ start:end(statement), end:end(statement), text:'\n' + clone })
      }
    }
    let result = apply()
    if (result && (resize || order))
      for (const [selector,width] of counters) result = remapPageOverrides(result,selector,count,seq,width)
    return result
  }
}
