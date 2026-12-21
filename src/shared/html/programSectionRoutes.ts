import type { AnyNode } from 'acorn'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource } from './htmlSourceScanner'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { number, previewSetter, property, string, type Syntax } from './programRouteSyntax'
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
  if (node.type !== 'CallExpression') return
  const document = member(node.callee, 'querySelectorAll')
  const tag = string(node.arguments[0])
  if (document?.type === 'Identifier' && document.name === 'document' && tag && /^[a-z][a-z0-9-]*$/i.test(tag)) {
    return tag.toLowerCase()
  }
}

export function sectionRoutes(html: string, syntax: Syntax) {
  const { nodes, ref, enclosing } = syntax
  for (const list of nodes) {
    if (list.type !== 'VariableDeclarator' || !list.init || list.id.type !== 'Identifier') continue
    const name = list.id.name, tag = collection(list.init), key = ref(list.id)
    if (!tag || !key) continue
    const toggles = nodes.flatMap(call => {
      if (call.type !== 'CallExpression' || call.arguments.length !== 1) return []
      const method = member(call.callee, 'add') ? 'add' : 'remove'
      const owner = member(call.callee, method)
      const read = owner && member(owner, 'classList')
      const active = string(call.arguments[0])
      if (read?.type !== 'MemberExpression' || !read.computed || ref(read.object) !== key || !active || /\s/.test(active)) return []
      return [{ method, active, index: ref(read.property), fn: enclosing(call) }]
    })
    const first = toggles[0]
    if (!first?.index || toggles.length !== 2 || toggles[1].method === first.method || toggles[1].index !== first.index
      || toggles[1].active !== first.active || toggles[1].fn !== first.fn) continue
    if (!nodes.some(n => n.type === 'VariableDeclarator' && ref(n.id) === first.index && number(n.init) === 0)) continue
    const fn = first.fn?.type === 'FunctionDeclaration' && first.fn.id && ref(first.fn.id)
    const fixed = nodes.some(n =>
      n.type === 'MemberExpression' && n.computed && ref(n.object) === key && ref(n.property) !== first.index
      || fn && n.type === 'CallExpression' && ref(n.callee) === fn && (number(n.arguments[0]) ?? 0) !== 0)
    const { tokens } = scanHtmlSource(html)
    const sections = indexHtmlElements(html, tokens).elements.filter(el => el.name === tag)
    if (sections.length < 2 || sections.some(el => !el.endTag || el.parent !== sections[0].parent)) continue
    const rows = sections.map(({ startTag, full, content }, i) => {
      const attr = parseHtmlStartTag(html, startTag.start)?.attributes.find(a => a.name === 'class')
      const classes = attr?.decodedValue?.split(/\s+/).filter(Boolean) ?? []
      const body = html.slice(content.start, content.end)
      const heading = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(body)?.[1] ?? body
      const title = decodeHtmlEntities(heading.replace(/<[^>]*>/g, '')).trim().replace(/\s+/g, ' ').slice(0, 50)
      return { id: '@' + full.start, title: title || '第 ' + (i + 1) + ' 页', attr, classes, startTag, full }
    })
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
