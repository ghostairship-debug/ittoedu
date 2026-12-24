import type { AnyNode } from 'acorn'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource } from './htmlSourceScanner'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { isFunction, number, previewSetter, property, string, type Syntax } from './programRouteSyntax'
import type { ProgramRoutes } from './programRoutes'

function member(node: AnyNode, name: string) {
  return node.type === 'MemberExpression' && property(node.property, node.computed) === name ? node.object : undefined
}

// A second common source of a page sequence is the document itself. Follow
// the actual NodeList and the active-class changes, without executing the deck.
function collection(node: AnyNode) {
  if (node.type === 'ArrayExpression' && node.elements.length === 1 && node.elements[0]?.type === 'SpreadElement') {
    node = node.elements[0].argument
  }
  if (node.type === 'CallExpression' && node.arguments.length === 1) {
    const array = member(node.callee, 'from')
    if (array?.type === 'Identifier' && array.name === 'Array') node = node.arguments[0]
  }
  if (node.type !== 'CallExpression') return
  const document = member(node.callee, 'querySelectorAll')
  const selector = string(node.arguments[0])?.trim()
  if (document?.type === 'Identifier' && document.name === 'document' && selector
    && /^(?:[a-z][\w-]*)?(?:\.[\w-]+)?$/i.test(selector)) return selector
}

/** Prove an exclusive visibility change on the same list, its own ordinal and
 * the program's numeric cursor. A loop which merely numbers cards or highlights
 * an answer is not a page setter. */
function visibilitySetter(loop: AnyNode, syntax: Syntax) {
  const { ref, enclosing, nodes } = syntax
  if (loop.type !== 'CallExpression' || !isFunction(loop.arguments[0])) return
  const callback = loop.arguments[0]
  if (callback.params.length < 2) return
  const element = ref(callback.params[0]), ordinal = ref(callback.params[1])
  if (!element || !ordinal) return
  const same = (node?: AnyNode) => node && ref(node) === element
  for (const write of nodes) {
    let test: AnyNode | undefined, positive = false
    if (write.type === 'AssignmentExpression' && write.operator === '=') {
      const style = member(write.left, 'display')
      if (same(member(write.left, 'hidden'))) test = write.right
      else if (style && same(member(style, 'style')) && write.right.type === 'ConditionalExpression') {
        const yes = string(write.right.consequent), no = string(write.right.alternate)
        if (yes === undefined || no === undefined || (yes === 'none') === (no === 'none')) continue
        positive = no === 'none'
        test = write.right.test
      }
    } else if (write.type === 'CallExpression') {
      const classes = member(write.callee, 'toggle'), key = string(write.arguments[0])
      if (classes && same(member(classes, 'classList')) && key) {
        positive = true
        test = write.arguments[1]
      } else if ((key === 'aria-hidden' && same(member(write.callee, 'setAttribute')))
        || (key === 'hidden' && same(member(write.callee, 'toggleAttribute')))) test = write.arguments[1]
    }
    if (!test || enclosing(write) !== callback) continue
    if (test.type === 'CallExpression' && test.callee.type === 'Identifier' && test.callee.name === 'String')
      test = test.arguments[0]
    if (test?.type !== 'BinaryExpression' || !(positive ? ['===', '=='] : ['!==', '!=']).includes(test.operator)) continue
    const cursor = ref(test.left) === ordinal ? ref(test.right) : ref(test.right) === ordinal ? ref(test.left) : undefined
    if (!cursor) continue
    const owner = enclosing(loop)
    if (owner?.type === 'FunctionDeclaration' && owner.params.length === 1 && cursor === ref(owner.params[0])) {
      for (const n of nodes) {
        if (n.type !== 'AssignmentExpression' || ref(n.right) !== cursor || enclosing(n) !== owner) continue
        const position = ref(n.left)
        if (position && owner.id && previewSetter(syntax, position) === owner.id.name) return owner.id.name
      }
    } else {
      const setter = previewSetter(syntax, cursor)
      if (setter) return setter
    }
  }
}

export function sectionRoutes(html: string, syntax: Syntax) {
  const { nodes, ref, enclosing } = syntax
  for (const list of nodes) {
    const variable = list.type === 'VariableDeclarator' && list.id.type === 'Identifier' ? list : undefined
    const query = variable?.init ?? (list.type === 'CallExpression' ? member(list.callee, 'forEach') : undefined)
    if (!query) continue
    const selector = collection(query), key = variable && ref(variable.id)
    if (!selector || (variable && !key)) continue
    const name = variable?.id.type === 'Identifier' ? variable.id.name : selector
    const [tag, className] = selector.split('.')
    let setter = variable ? undefined : visibilitySetter(list, syntax)
    if (variable) for (const call of nodes) {
      if (call.type !== 'CallExpression') continue
      const source = member(call.callee, 'forEach')
      if (source && ref(source) === key && (setter = visibilitySetter(call, syntax))) break
    }
    const toggles = !key || setter ? [] : nodes.flatMap(call => {
      if (call.type !== 'CallExpression' || call.arguments.length !== 1) return []
      const method = member(call.callee, 'add') ? 'add' : 'remove'
      const owner = member(call.callee, method)
      const read = owner && member(owner, 'classList')
      const active = string(call.arguments[0])
      if (read?.type !== 'MemberExpression' || !read.computed || ref(read.object) !== key || !active || /\s/.test(active)) return []
      return [{ method, active, index: ref(read.property), fn: enclosing(call) }]
    })
    const first = toggles[0]
    if (!setter && (!first?.index || toggles.length !== 2 || toggles[1].method === first.method || toggles[1].index !== first.index
      || toggles[1].active !== first.active || toggles[1].fn !== first.fn)) continue
    if (!setter && !nodes.some(n => n.type === 'VariableDeclarator' && ref(n.id) === first.index && number(n.init) === 0)) continue
    const fn = first?.fn?.type === 'FunctionDeclaration' && first.fn.id && ref(first.fn.id)
    const fixed = !setter && nodes.some(n =>
      n.type === 'MemberExpression' && n.computed && ref(n.object) === key && ref(n.property) !== first?.index
      || fn && n.type === 'CallExpression' && ref(n.callee) === fn && (number(n.arguments[0]) ?? 0) !== 0)
    const { tokens } = scanHtmlSource(html)
    const sections = indexHtmlElements(html, tokens).elements.filter(el => (!tag || el.name === tag.toLowerCase())
      && (!className || parseHtmlStartTag(html, el.startTag.start)?.attributes.find(a => a.name === 'class')
        ?.decodedValue?.split(/\s+/).includes(className)))
    if (sections.length < 2 || sections.some(el => !el.endTag || el.parent !== sections[0].parent)) continue
    const rows = sections.map(({ startTag, full, content }, i) => {
      const attr = parseHtmlStartTag(html, startTag.start)?.attributes.find(a => a.name === 'class')
      const classes = attr?.decodedValue?.split(/\s+/).filter(Boolean) ?? []
      const body = html.slice(content.start, content.end)
      const heading = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(body)?.[1] ?? body
      const title = decodeHtmlEntities(heading.replace(/<[^>]*>/g, '')).trim().replace(/\s+/g, ' ').slice(0, 50)
      return { id: '@' + full.start, title: title || '第 ' + (i + 1) + ' 页', attr, classes, startTag, full }
    })
    if (setter) {
      if (!sections.every(el => /^(?:section|article)$/.test(el.name)
        || /<h[1-6]\b/i.test(html.slice(el.content.start, el.content.end))
        || parseHtmlStartTag(html, el.startTag.start)?.attributes.some(a =>
          a.name === 'aria-roledescription' && a.decodedValue === 'slide' || a.name === 'role' && a.decodedValue === 'tabpanel'))) continue
      const issue = '页面由原程序按位置切换，请在原件中调整页序。'
      const routes: ProgramRoutes = {
        previewFunction: setter, previewSelector: selector,
        name, pages: rows.map(({ id, title }) => ({ id, title, fields: [] })), fixed: [], conditions: [],
        relative: true, orderIssue: issue, structureIssue: issue,
      }
      return { routes, order: () => undefined }
    }
    if (!first?.index) continue
    const { active } = first
    if (rows.some((row, i) => row.classes.includes(active) !== (i === 0))) continue
    const routes: ProgramRoutes = {
      previewFunction: previewSetter(syntax, first.index),
      name, pages: rows.map(({ id, title }) => ({ id, title, fields: [] })), fixed: [], conditions: [], relative: !fixed,
      ...(fixed && { orderIssue: '含指定页码的访问，请在源码中同步修改。' }),
      structureIssue: '页面由原件中的元素组成，请在源码中增删。',
    }
    function order(ids: string[]) {
      if (fixed || ids.length !== rows.length || new Set(ids).size !== rows.length) return
      let result = '', at = 0
      for (const [i, slot] of rows.entries()) {
        const row = rows.find(r => r.id === ids[i])
        if (!row) return
        result += html.slice(at, slot.full.start)
        at = slot.full.end
        const { attr, full, startTag, classes } = row
        if (classes.includes(active) === (i === 0)) result += html.slice(full.start, full.end)
        else {
          // The opening page owns the active token. Everything else, including
          // class names, IDs, inline handlers and nested content, moves as is.
          const value = (i === 0 ? [...classes, active] : classes.filter(c => c !== active)).join(' ')
          const quote = attr?.quote || '"'
          const insert = startTag.end - 1
          const before = html.slice(full.start, attr?.span.start ?? insert)
          const after = attr?.valueSpan ? attr.valueSpan.end + attr.quote.length : attr?.span.end ?? insert
          result += (value ? before + (attr ? '' : ' ') + 'class=' + quote + escapeHtmlAttribute(value, quote) + quote : before.trimEnd())
            + html.slice(after, full.end)
        }
      }
      return result + html.slice(at)
    }
    return { routes, order }
  }
}
