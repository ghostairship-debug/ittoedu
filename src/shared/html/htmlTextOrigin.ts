import type { ComponentAuthorRecord } from './preview/contracts'
import { resourceContentSha256 } from '../resourceContent'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource } from './htmlSourceScanner'
import { isFunction, property, scripts, syntax, type Syntax } from './programRouteSyntax'
import { constantHtmlRender } from './programTextBindings'
import { matchesLiteralText } from './htmlSourceLocator'

// Both the producer adapter and the emitted comments are software, so
// the author view and the next edit always see the original program.
export function textOriginRegions(source: string) {
  if (!source.includes('cw-html-authoring-records')) return []
  const spans = []
  const stamp = /<!--cw-text:t\d+-[a-f0-9]{64}-\d+-->/g
  for (const m of source.matchAll(stamp)) spans.push({ start: m.index, end: m.index + m[0].length })
  // Leave the actual callee in place. Only remove a complete pair of our
  // delimiters around it, never arbitrary text between two comment marks.
  const call = /\/\*cw-sink\*\/\(\((?:(?!\/\*cw-end\*\/)[\s\S])*?\)\.bind\(null,\/\*cw-end\*\/([\p{ID_Continue}$]+)\/\*cw-sink\*\/,\[[^/]*\]\)\)\/\*cw-end\*\//gu
  for (const m of source.matchAll(call)) {
    const start = m.index + m[0].indexOf('/*cw-end*/') + '/*cw-end*/'.length
    spans.push({ start: m.index, end: start }, { start: start + m[1]!.length, end: m.index + m[0].length })
  }
  return spans.sort((a, b) => a.start - b.start)
}

// A leaf is a candidate, even if the script never uses it. The browser must
// actually create the marked node before its origin appears in a hit record.
function* leaves(source: string, observed: boolean) {
  if (!source.includes('innerHTML')) return
  const software = new Set(scanHtmlSource(source).tokens.filter(t => t.name === 'script' && t.kind === 'start-tag'
    && t.attributes?.some(a => a.name === 'id' && ['cw-html-authoring-consumer', 'cw-html-frame-bootstrap'].includes(a.decodedValue ?? '')))
    .map(t => t.span.end))
  const inputs = scripts(source).inputs.filter(input => !software.has(input.offset))
  for (const [index, script] of inputs.entries()) {
    if (script.attribute || !script.code.includes('</')) continue
    const ast = syntax([script])
    const fields: { literal: (typeof ast.nodes)[number]; tag: string; start: number; end: number; markup: string; marker: number }[] = []
    for (const part of ast.nodes) {
      const quote = part.type === 'Literal' && typeof part.value === 'string'
      if (!quote && part.type !== 'TemplateElement') continue
      const literal = quote ? part : ast.parent(part)
      if (!literal || ast.parent(literal)?.type === 'TaggedTemplateExpression') continue
      const offset = script.offset + part.start + (quote ? 1 : 0)
      const value = source.slice(offset, script.offset + part.end - (quote ? 1 : 0))
      if (!value.includes('</') || value !== (quote ? part.value : part.type === 'TemplateElement' && part.value.cooked)) continue
      const { tokens } = scanHtmlSource(value)
      // A text run can precede a line break or an inline child. Keep the
      // complete parent as evidence and the run's own end as the marker site.
      const { elements } = indexHtmlElements(value, tokens)
      let next = 0, owner: number | null = null
      for (const text of tokens) {
        if (text.kind === 'start-tag') { owner = next++; continue }
        if (text.kind !== 'text' || text.rawKind || !value.slice(text.span.start, text.span.end).trim()) continue
        while (owner !== null && elements[owner]!.content.end <= text.span.start) owner = elements[owner]!.parent
        const tag = owner === null ? undefined : elements[owner]
        if (!tag?.endTag || text.span.end > tag.content.end) continue
        const start = offset + text.span.start, end = offset + text.span.end
        fields.push({ literal, tag: tag.name, start, end, markup: value.slice(tag.full.start, tag.full.end),
          marker: text.span.end - tag.full.start })
      }
    }
    if (!fields.length) continue
    // A caption edit must not invalidate the other edited captions. Bind
    // the actual program with its text slots, then verify each value separately.
    let offset = script.offset
    const parts = fields.map(field => {
      const part = source.slice(offset, field.start)
      offset = field.end
      return part
    })
    parts.push(source.slice(offset, script.offset + script.code.length))
    const version = resourceContentSha256(new TextEncoder().encode(JSON.stringify(parts)))
    const calls = ast.nodes.flatMap((write, site) => {
      const rhs = htmlSink(ast, write)
      if (rhs?.type !== 'CallExpression' || rhs.arguments.length || rhs.optional || rhs.callee.type !== 'Identifier'
        || ast.source(rhs.callee) !== rhs.callee.name) return []
      return [{ site, start: script.offset + rhs.callee.start, end: script.offset + rhs.callee.end }]
    })
    for (const [i, field] of fields.entries()) {
      const key = 't' + index + '-' + version + '-' + i
      const leaf = { ast, ...field, key, version }
      const parent = ast.parent(field.literal)
      if (!observed || htmlSink(ast, parent) === field.literal) {
        yield { ...leaf, call: undefined, code: undefined }
      } else if (isFunction(parent) && parent.body === field.literal && !parent.async && !parent.generator) {
        const code = ast.source(parent)
        if (source.indexOf(code) !== source.lastIndexOf(code)) continue
        // One producer can feed multiple states at the same DOM address.
        // The observed consumer is part of the binding, including on replay.
        for (const call of calls) yield { ...leaf, key: key + '-' + call.site, call, code }
      }
    }
  }
}

type Change = { from: number; to: number; inserted: number }

// Record the result of the actual call, once. Only decorate the string consumed
// by innerHTML. The producer's return value in any other context stays intact.
type RenderFields = [markup: string, key: string, marker: number][]
function renderOrigin(make: () => string, sources: [string, RenderFields][]) {
  const value = make()
  if (typeof value !== 'string') return value
  const code = Function.prototype.toString.call(make)
  const fields = sources.find(([source]) => source === code)?.[1]
  if (!fields) return value
  const marks = fields.flatMap(([field, key, marker]) => {
    const i = value.indexOf(field)
    return i < 0 || i !== value.lastIndexOf(field) ? [] : [{ at: i + marker, key }]
  })
  let marked = value
  for (const { at, key } of marks.sort((a, b) => b.at - a.at))
    marked = marked.slice(0, at) + '<!--cw-text:' + key + '-->' + marked.slice(at)
  return marked
}

function htmlSink(ast: Syntax, node: ReturnType<Syntax['parent']>) {
  if (node?.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'MemberExpression'
    && property(node.left.property, node.left.computed) === 'innerHTML' && ast.parent(node)?.type === 'ExpressionStatement')
    return node.right
}

/** In the preview, attribute the actual result consumed by the HTML sink.
 * Never change a string used as ordinary data. On save, retain only the
 * selected leaves. Never annotate the return string at its definition. */
export function markTextOrigins(source: string, records?: Record<string, ComponentAuthorRecord>, changes?: Change[]) {
  if (!records) for (const { start, end } of textOriginRegions(source).reverse())
    source = source.slice(0, start) + source.slice(end)
  const selected = records && new Set(Object.values(records).map(r => r.binding.textOrigin).filter(Boolean))
  if (selected && !selected.size) return source
  const inserts: { at: number; text: string }[] = []
  const producers = new Map<number, { end: number; list: Map<string, RenderFields> }>()
  for (const { key, end, markup, marker, call, code } of leaves(source, true)) {
    if (selected && !selected.has(key)) continue
    if (!call) {
      inserts.push({ at: end, text: '<!--cw-text:' + key + '-->' })
      continue
    }
    const target = producers.get(call.start) ?? { end: call.end, list: new Map<string, RenderFields>() }
    const fields = target.list.get(code) ?? []
    fields.push([markup, key, marker])
    target.list.set(code, fields)
    producers.set(call.start, target)
  }
  for (const [start, { end, list }] of producers) {
    const args = JSON.stringify([...list]).replace(/[<\/]/g, ch => ch === '<' ? '\\u003c' : '\\u002f')
    inserts.push({ at: start, text: '/*cw-sink*/((' + renderOrigin.toString() + ').bind(null,/*cw-end*/' })
    inserts.push({ at: end, text: '/*cw-sink*/,' + args + '))/*cw-end*/' })
  }
  for (const { at, text } of inserts.sort((a, b) => b.at - a.at)) {
    source = source.slice(0, at) + text + source.slice(at)
    changes?.push({ from: at, to: at, inserted: text.length })
  }
  return source
}

/** Return a source field, never a candidate with an optional destination. */
export function boundTextOrigin(source: string, record: ComponentAuthorRecord, text: string) {
  const origin = record.binding.textOrigin
  const fields = [...leaves(source, !!origin)].filter(leaf => origin ? leaf.key === origin : decodeHtmlEntities(source.slice(leaf.start, leaf.end)) === text)
  if (fields.length !== 1) return
  const field = fields[0]!
  if (field.tag !== record.binding.path.at(-1)?.tag || decodeHtmlEntities(source.slice(field.start, field.end)) !== text) return
  if (!origin) {
    const render = constantHtmlRender(source, field.ast)
    if (!render || render.literal !== field.literal) return
    const start = render.markup.indexOf(text)
    if (start < 0 || start !== render.markup.lastIndexOf(text)
      || !matchesLiteralText(render.markup, start, text, record, render.target)) return
  }
  return { start: field.start, end: field.end, origin, version: field.version }
}

/** Only a proved old field and an edit confined to it can issue a new key. */
export function revisedTextOrigin(source: string, next: string, record: ComponentAuthorRecord) {
  const { baseline } = record.binding
  const field = boundTextOrigin(source, record, baseline)
  const start = field?.start ?? source.indexOf(baseline)
  if (start < 0) return
  const end = start + baseline.length
  const after = end + next.length - source.length
  if (!next.startsWith(source.slice(0, start)) || !next.endsWith(source.slice(end))) return
  const value = next.slice(start, after)
  if (value === baseline) return
  if (!field || !value) return null
  const current = boundTextOrigin(next, record, value)
  if (current?.start !== start || current.end !== after) return null
  return { value, version: current.version }
}
