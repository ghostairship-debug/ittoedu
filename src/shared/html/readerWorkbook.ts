import type { AnyNode } from 'acorn'
import { escapeHtmlText } from './htmlSourceEscaping'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from './htmlSourceStructure'
import type { LiveTarget } from './liveTarget'
import { number, property, scripts, string, syntax } from './programRouteSyntax'

type Node = AnyNode | null | undefined
function literalField(node: Node, key: string) {
  if (node?.type !== 'ObjectExpression') return
  let value: Node
  for (const item of node.properties) {
    if (item.type !== 'Property' || item.computed || item.kind !== 'init') return
    if (property(item.key, false) === key) {
      if (value) return
      value = item.value
    }
  }
  return value
}

// The standalone reader calls a factory with an array of public sheets.
// Parse the actual JS, including minified object keys, without running a
// factory, iframe or event handler and without following arbitrary aliases.
function publishedCell(source: string, sheet: string, address: string) {
  const ast = syntax(scripts(source, 'html', undefined, 'interactive').inputs)
  const assignments = ast.nodes.filter(node => {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression') return false
    const { object, property: key, computed } = node.left
    return object.type === 'Identifier' && object.name === 'window' && ast.bindingAt(object, 'window') === undefined &&
      property(key, computed) === 'workbook' && !ast.script(node).attribute
  })
  const call = assignments.length === 1 && assignments[0].type === 'AssignmentExpression' && assignments[0].right
  if (!call || call.type !== 'CallExpression' || call.arguments.length !== 1 ||
      !['ArrowFunctionExpression', 'FunctionExpression'].includes(call.callee.type)) return
  const books = call.arguments[0]
  if (books.type !== 'ArrayExpression') return
  const matches = books.elements.filter(item => string(literalField(item, 'name')) === sheet)
  if (matches.length !== 1) return
  const value = literalField(literalField(matches[0], 'cells'), address)
  const scalar = string(value) ?? number(value)
  if (!value || scalar === undefined || typeof scalar === 'number' && !Number.isFinite(scalar)) return
  const { offset } = ast.script(value)
  return { from: offset + value.start, to: offset + value.end, value: String(scalar), numeric: typeof scalar === 'number' }
}

function plain(node?: HtmlSourceNode) {
  return node?.children.length === 1 && node.children[0].kind === 'text' ? node.children[0].value : undefined
}
function tableRows(table: HtmlSourceNode) {
  return table.children.filter(n => n.name === 'tbody').flatMap(n => n.children.filter(n => n.name === 'tr'))
    .map(row => row.children.filter(c => c.name === 'td'))
}

/** A published worksheet has two consumers of the same value: static cells
 * with explicit physical addresses and the script API. Never adopt unrelated
 * equal strings in captions, scripts or the embedded pages. */
export function readerWorkbookField(source: string, target?: LiveTarget) {
  const observation = target?.workbookCell
  if (!observation || !target?.text || !target.isolated || !source.includes('workbook')) return
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
  const pages = nodes.filter(n => n.attributes['data-page'] === observation.page)
  if (pages.length !== 1) return
  const tables = (nodes: HtmlSourceNode[]) => nodes.filter(n => n.attributes['data-block'])
    .flatMap(n => n.children.filter(c => c.name === 'table' && c.attributes.class?.split(/\s+/).includes('workbook')))
  const matches = tables(flattenHtmlSourceNodes(pages[0].children).filter(n => n.attributes['data-block'] === observation.block))
  if (matches.length !== 1) return
  const table = matches[0], label = (t: HtmlSourceNode) => plain(t.children.find(n => n.name === 'caption'))
  const sheet = label(table)
  if (!sheet) return
  const rows = tableRows(table)
  let address = observation.address
  const grid = observation.grid
  if (grid) {
    // A replacement table can use th for the first row or column. It only
    // inherits the placement's addresses when the entire numbered rectangle
    // survives in order. A compact gap without an address is never writable.
    if (rows.length !== grid.rows.length || rows.some((row, i) => row.length !== grid.rows[i].length ||
        row.some((c, j) => Number(c.attributes.colspan ?? 1) !== 1 ||
          !!c.attributes.title && plain(c) !== (i === grid.row && j === grid.column ? target.text : grid.rows[i][j])))) return
    address = rows[grid.row]?.[grid.column]?.attributes.title
  }
  if (!address || !/^[A-Z]+[1-9]\d*$/.test(address)) return
  const cells = rows.flat().filter(c => c.attributes.title === address)
  if (cells.length !== 1 || plain(cells[0]) !== target.text) return
  const field = publishedCell(source, sheet, address)
  if (!field || field.value !== target.text) return
  const spans = tables(nodes).filter(t => label(t) === sheet).flatMap(t => tableRows(t).flat())
    .filter(c => c.attributes.title === address && plain(c) === target.text && c.contentSpan)
    .map(c => c.contentSpan!)
  if (!spans.length) return
  return { from: field.from, to: field.to, value: target.text, override: false,
    program: { record: '工作表快照', key: sheet + '!' + address },
    replace(value: string) {
      if (value === field.value) return source
      // The script can still use this snapshot for arithmetic. Keep the
      // scalar type and the visible fallback in sync after reopening.
      const scalar = field.numeric ? Number(value) : value
      if (typeof scalar === 'number' && (!Number.isFinite(scalar) || String(scalar) !== value.trim()))
        throw new Error('这格参与数字读取，请输入数字。')
      const literal = JSON.stringify(scalar).replaceAll('<', '\\u003c')
      const changes = [...spans.map(span => ({ ...span, text: escapeHtmlText(String(scalar)) })), { ...field, text: literal }]
      return changes.sort((a, b) => b.from - a.from).reduce((html, { from, to, text }) =>
        html.slice(0, from) + text + html.slice(to), source)
    } }
}
