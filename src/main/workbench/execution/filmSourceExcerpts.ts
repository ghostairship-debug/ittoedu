import { parse } from '@babel/parser'
import type { Node } from '@babel/types'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'

type Cue = { at: number; kind: string; attributes: HtmlSourceNode['attributes'] }
type Hit = { label: string; from: number; to: number; priority: number }

// A source lookup, never an execution or a guess about which artwork is visible.
// Match literal records, their consumers in this draft.
export function filmSourceExcerpts(source: string, roots: HtmlSourceNode[], cues: Cue[], start: number, _stop: number,
  expose?: (from: number, to: number) => void) {
  const times = new Set(cues.map(cue => cue.at))
  const names = new Set<string>()
  const speech = cues.some(cue => cue.kind === 'speech')
  for (const { attributes: { id, src } } of cues) {
    if (id) { names.add(id); names.add('#' + id) }
    if (src && !src.startsWith('data:')) names.add(src)
  }
  const hits: Hit[] = []
  function script(text: string, offset: number) {
    const { program } = parse(text, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'], attachComment: false })
    const tables = new Set<string>(), voices = new Set<string>()
    const nodes: { node: Node; statement: Node }[] = []
    function add(label: string, node: Node, priority = 1, end = node.end!) {
      const hit = { label, from: offset + node.start!, to: offset + end, priority }
      hits.push(hit)
      return hit
    }
    function collect(node: Node, statement: Node) {
      if (node.type.endsWith('Statement') || node.type === 'VariableDeclaration') statement = node
      if (speech && node.type === 'ImportDeclaration' && node.source.value === 'guoling/voice') {
        for (const spec of node.specifiers) if (spec.type === 'ImportSpecifier'
          && spec.imported.type === 'Identifier' && spec.imported.name === 'voice') voices.add(spec.local.name)
      }
      if (node.type === 'MemberExpression' || node.type === 'StringLiteral' || speech && node.type === 'CallExpression')
        nodes.push({ node, statement })
      if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
        const dataset = node.property.name === 'at' && node.object.type === 'MemberExpression'
          && !node.object.computed && node.object.property.type === 'Identifier' && node.object.property.name === 'dataset'
        if (dataset && statement.type === 'VariableDeclaration' || speech && node.property.name === 'filmLines') {
          add(dataset ? 'dataset.at' : 'filmLines', statement)
          // Show an authored join (e.g. words[i]) and its uses, never infer row order.
          if (statement.type === 'VariableDeclaration' && statement.declarations.length === 1) {
            const { id } = statement.declarations[0]!
            if (id.type === 'Identifier') tables.add(id.name)
          }
        }
      }
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init?.type === 'ArrayExpression') {
        const table = node.id.name
        for (const row of node.init.elements) {
          if (row?.type !== 'ArrayExpression' && row?.type !== 'ObjectExpression') continue
          const fields = row.type === 'ArrayExpression' ? row.elements
            : row.properties.map(p => p.type === 'ObjectProperty' ? p.value : null)
          const at = row.type === 'ArrayExpression' ? fields[0]
            : fields[row.properties.findIndex(p => p.type === 'ObjectProperty' && !p.computed &&
              (p.key.type === 'Identifier' || p.key.type === 'StringLiteral') &&
              ['at', 'start', 'time'].includes(p.key.type === 'Identifier' ? p.key.name : p.key.value))]
          const sameTime = at?.type === 'NumericLiteral' && times.has(at.value) && fields.some(f => f?.type === 'StringLiteral')
          if (!sameTime && !fields.some(f => f?.type === 'StringLiteral' && names.has(f.value))) continue
          tables.add(table)
          add(table + (sameTime ? ' 同起播值' : ' 同标识'), row, sameTime && at.value < start ? 1 : 0)
        }
      }
      for (const field of Object.values(node)) {
        if (Array.isArray(field)) {
          for (const child of field) if (child?.type) collect(child, statement)
        } else if (field?.type) collect(field, statement)
      }
    }
    collect(program, program)
    // A speaker assignment often lies between the line lookup and the voice sample.
    let lastUse: Hit | undefined
    function use(label: string, statement: Node) {
      const from = offset + statement.start!, to = offset + statement.end!
      if (lastUse && from === lastUse.from && to === lastUse.to) return
      if (lastUse && from >= lastUse.to && from - lastUse.to < 64 && to - lastUse.from < 360) {
        if (lastUse.label !== label) lastUse.label += '、' + label
        lastUse.to = to
      } else lastUse = add(label, statement)
    }
    for (const { node, statement } of nodes) {
      if (node.type === 'StringLiteral' && names.has(node.value)) add('同标识', statement)
      if (node.type === 'MemberExpression' && node.property.type === 'Identifier' && node.property.name === 'duration'
        && node.object.type === 'MemberExpression' && node.object.property.type === 'Identifier'
        && node.object.property.name === 'dataset') use('dataset.duration', statement)
      if (node.type === 'MemberExpression' && node.object.type === 'Identifier' && tables.has(node.object.name))
        use(node.object.name + ' 同名引用', statement)
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && voices.has(node.callee.name))
        use('guoling/voice', statement)
    }
  }
  function visit(node: HtmlSourceNode) {
    if (node.name === 'template' || node.name === 'audio') return
    if (node.name === 'script') {
      const span = node.contentSpan
      if (span && node.sourceOnly && !node.attributes.src && node.attributes.type !== 'importmap') {
        try { script(source.slice(span.from, span.to), span.from) } catch { /* Keep the tags and other scripts. */ }
      }
      return
    }
    if (node.address && node.kind === 'element') {
      const at = node.attributes['data-at']
      const time = at?.trim() && times.has(Number(at))
      if (time || Object.values(node.attributes).some(value => names.has(value))) {
        const { from, to } = node.address
        const nested = node.children.some(child => child.kind !== 'text')
        hits.push({ label: time ? '同起播值' : '同标识', from, to: nested ? node.contentSpan?.from ?? to : to, priority: 0 })
      }
    }
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  const parts: string[] = [], selected: Hit[] = []
  let remaining = 2600
  for (const hit of hits.sort((a, b) => a.priority - b.priority || a.from - b.from)) {
    const { label, from, to } = hit
    if (selected.some(part => part.to > from && part.from < to)) continue
    const raw = source.slice(from, to)
    if (raw.length > 720 || raw.length > remaining) continue
    parts.push(label + ' [' + from + ',' + to + ')\n' + raw)
    expose?.(from, to)
    selected.push(hit)
    remaining -= parts.at(-1)!.length
    if (selected.length >= 16) break
  }
  return parts.length ? '\n定位原文（按字面与数值匹配）\n' + parts.join('\n') : ''
}
