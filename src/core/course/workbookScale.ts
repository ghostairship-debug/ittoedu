import { parse, type AnyNode } from 'acorn'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../shared/html/htmlSourceStructure'

function name(node: AnyNode) {
  return node.type === 'Identifier' ? node.name : node.type === 'Literal' ? String(node.value) : ''
}

function member(node: AnyNode, key: string) {
  return node.type === 'MemberExpression' && name(node.property) === key ? node.object : undefined
}

function selector(node?: AnyNode) {
  if (node?.type !== 'CallExpression' || node.arguments[0]?.type !== 'Literal') return
  const arg = name(node.arguments[0])
  return member(node.callee, 'querySelector') ? arg : '#' + arg
}

// A CSS grid, its stacked widths and the marker must all describe the same
// track. Keep the original capacity expression (including any business uses)
// intact. Only rescale the arguments passed to the percentage formatter.
export function workbookScale(html: string) {
  if (!html.includes('setProperty') || !html.includes('.width')) return
  const { roots, rules } = inspectHtmlSource(html)
  const nodes = flattenHtmlSourceNodes(roots)
  const edits: { start: number; end: number; original: string; grid: boolean }[] = []
  let maximum: number | undefined, capacity = ''
  for (const script of nodes) {
    if (script.name !== 'script' || !script.contentSpan) continue
    const { from, to } = script.contentSpan
    const source = html.slice(from, to)
    if (!source.includes('setProperty')) continue
    const calls: AnyNode[] = []
    function collect(node: AnyNode) {
      if (node.type === 'AssignmentExpression' || node.type === 'CallExpression') calls.push(node)
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) { for (const child of value) if (child?.type) collect(child) }
        else if (value?.type) collect(value)
      }
    }
    try { collect(parse(source, { ecmaVersion: 'latest', sourceType: 'module' })) } catch { continue }
    const text = (node: AnyNode) => source.slice(node.start, node.end)
    for (const call of calls) {
      if (call.type !== 'CallExpression') continue
      const style = member(call.callee, 'setProperty')
      const track = style && selector(member(style, 'style'))
      const [key, ticks] = call.arguments
      if (!track || !/^[.#][\w-]+$/.test(track) || key?.type !== 'Literal' || !ticks) continue
      if (!rules.some(rule => rule.selector.split(':')[0] === track && rule.declarations.includes('var(' + name(key) + ')'))) continue
      const matches = nodes.filter(n => track.startsWith('#') ? n.attributes.id === track.slice(1)
        : n.attributes.class?.split(/\s+/).includes(track.slice(1)))
      if (matches.length !== 1 || capacity) return
      const parts = matches[0].children.filter(n => n.kind === 'element')
      if (ticks.type === 'Identifier') capacity = ticks.name
      else if (ticks.type === 'CallExpression' && text(ticks.callee) === 'Math.max'
        && ticks.arguments.length === 2 && ticks.arguments[0].type === 'Identifier'
        && ticks.arguments[1].type === 'Literal' && typeof ticks.arguments[1].value === 'number') {
        capacity = ticks.arguments[0].name
        maximum = ticks.arguments[1].value
      } else return
      const add = (node: AnyNode, original: string, grid = false) =>
        edits.push({ start: from + node.start, end: from + node.end, original, grid })
      add(ticks, capacity, true)
      const seen = new Set()
      let widths = 0, formatter = ''
      for (const assign of calls) {
        if (assign.type !== 'AssignmentExpression' || assign.left.type !== 'MemberExpression') continue
        const prop = name(assign.left.property)
        const target = selector(member(assign.left.object, 'style'))
        if (!target || !['width', 'left'].includes(prop)) continue
        const part = parts.find(n => (n.attributes.id && target === '#' + n.attributes.id)
          || n.attributes.class?.split(/\s+/).some(c => target === track + ' .' + c))
        if (!part) continue
        const rhs = assign.right
        if (seen.has(part) || assign.operator !== '=' || rhs.type !== 'CallExpression' || rhs.arguments.length !== 1) return
        seen.add(part)
        formatter ||= text(rhs.callee)
        if (formatter !== text(rhs.callee)) return
        const ratio = rhs.arguments[0]
        let original: AnyNode = ratio
        if (maximum !== undefined) {
          if (ratio.type !== 'BinaryExpression' || ratio.operator !== '/' || text(ratio.right) !== text(ticks)
            || ratio.left.type !== 'BinaryExpression' || ratio.left.operator !== '*' || text(ratio.left.right) !== capacity) return
          original = ratio.left.left
        }
        const fraction = original.type === 'ConditionalExpression' ? original.alternate : original
        if (fraction.type !== 'BinaryExpression' || fraction.operator !== '/' || text(fraction.right) !== capacity) return
        add(ratio, text(original))
        if (prop === 'width') widths++
      }
      if (widths < 2 || seen.size !== parts.length) return
    }
  }
  if (!capacity) return
  return {
    maximum,
    change(value?: number) {
      if (value === maximum) return html
      if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) throw Error('刻度上限应为正整数。')
      const axis = 'Math.max(' + capacity + ', ' + value + ')'
      let changed = html
      for (const { start, end, original, grid } of edits.sort((a, b) => b.start - a.start)) {
        const next = value === undefined ? original : grid ? axis : '(' + original + ') * ' + capacity + ' / ' + axis
        changed = changed.slice(0, start) + next + changed.slice(end)
      }
      return changed
    },
  }
}
