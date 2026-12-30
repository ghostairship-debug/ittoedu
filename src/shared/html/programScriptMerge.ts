import { parseExpressionAt, type AnyNode } from 'acorn'
import { mergedDocumentSource, planDocumentSourceMerge, type DocumentSourceMerge } from '../document/sourceMerge'
import { styleRules } from './htmlSourceStructure'
import { parseSourceSyntax } from './modules/sourceSyntax'
import { programDataDeclarations } from './programDataRows'
import { scripts, syntax } from './programRouteSyntax'

type Group = ReturnType<typeof programDataDeclarations>[number]

// An opaque reader may distinguish records with a field other than the
// declared key. Only an unchanged, unique value pointing to another row
// competes with that key. A new caption is an independent edit.
function competingRows(base: Group, local: Group, remote: Group) {
  const competing = new Set<string>()
  if (!base.untrackedReads && !local.untrackedReads && !remote.untrackedReads) return competing
  function owners(group: Group) {
    const byValue = new Map<string, string | null>()
    for (const row of group.model.rows) for (const field of row.fields) {
      if (field.source) continue
      const token = JSON.stringify([field.key, field.value])
      byValue.set(token, byValue.has(token) ? null : row.id)
    }
    return byValue
  }
  const mine = owners(local), theirs = owners(remote)
  for (const [token, id] of owners(base)) {
    const next = theirs.get(token)
    if (!id || !next || id === next || mine.get(token) !== id) continue
    competing.add(id)
    competing.add(next)
  }
  return competing
}

// If a run of records cannot be matched, keep independent records on either
// side out of that choice. Never split a reordered block on array positions.
function sections(competing: Set<string>, ...versions: [Group, string][]) {
  const lists = versions.map(([group]) => group.model.rows.map(row => row.id))
  const count = lists[0].length
  const whole = [[0]]
  if (lists.some(ids => ids.length !== count)) return whole
  if (lists.every(ids => ids.every(id => id.startsWith('@')))) {
    // Without a durable key we can still merge disjoint edits to whole
    // records. Never infer a move from a matching title, value or position.
    const positions = new Map<string, number>()
    const parts: number[][] = []
    for (let i = 0; i < count; i++) {
      const records = versions.map(([{ nodes, offset }, source]) =>
        source.slice(offset + nodes[i].start, offset + nodes[i].end))
      const [original, mine, incoming] = records
      if (original !== mine && original !== incoming && mine !== incoming) return whole
      for (const text of records) {
        if (positions.has(text) && positions.get(text) !== i) return whole
        positions.set(text, i)
      }
      parts.push([i, i + 1])
    }
    return parts
  }
  if (lists.some(ids => ids.some(id => id.startsWith('@')) || new Set(ids).size !== count)) return whole
  const same = (i: number) => !competing.has(lists[0][i]) && lists.every(ids => ids[i] === lists[0][i])
  let first = 0, end = count
  while (first < count && same(first)) first++
  if (first === count) return whole
  while (end > first && same(end - 1)) end--
  return [[0, first], [first, end], [end, count]].filter(([a, b]) => a < b)
}

function rows(text: string, group: Group, first: number, limit = group.nodes.length) {
  const { nodes, offset, model } = group
  const start = nodes[first].start + offset, end = nodes[limit - 1].end + offset
  const fields = new Map<string, { from: number; to: number; text: string; label: string; row: string }>()
  const list = { start, end, text: text.slice(start, end), name: model.name }
  const ids = new Set<string>()
  for (let i = first; i < limit; i++) {
    const row = model.rows[i]
    if (row.id.startsWith('@') || ids.has(row.id)) return list
    ids.add(row.id)
    const add = (key: string, span: { start: number; end: number; origin?: string }) => {
      fields.set(JSON.stringify([row.id, key, span.origin]), {
        label: [model.name, row.id, key].join(' · '), row: row.id,
        from: span.start - start, to: span.end - start, text: text.slice(span.start, span.end),
      })
    }
    for (const field of row.fields) if (!field.source) add(field.key, group.values[i].get(field.key)!)
    // Only the linked drawing and hit-test analysis can identify a movable
    // term. Replacing its origin or converting it to a scalar breaks the match.
    for (const [key, span] of group.values[i]) if (span.term) add(key, span.term)
  }
  return { ...list, fields }
}
type Rows = ReturnType<typeof rows>

function conflict(base: string, local: string, remote: string): DocumentSourceMerge {
  return { base, edits: [], conflicts: [{ id: 'whole', from: 0, to: base.length, base, local, remote,
    contextBefore: '', contextAfter: '', resolution: null }] }
}

// The incoming declaration owns row order and formatting. Only replay local
// literal edits whose keys and entire local change are accounted for.
function mergeRows(base: Rows, local: Rows, remote: Rows, competing: Set<string>) {
  if (base.text === local.text || base.text === remote.text || local.text === remote.text)
    return planDocumentSourceMerge(base.text, local.text, remote.text)
  const unresolved = () => {
    const part = conflict(base.text, local.text, remote.text)
    part.conflicts[0].label = base.name + ' · 请核对记录与手改的对应关系'
    return part
  }
  if (!('fields' in base) || !('fields' in local) || !('fields' in remote)) return unresolved()
  const replay: DocumentSourceMerge = { base: base.text, edits: [], conflicts: [] }
  const plan: DocumentSourceMerge = { base: remote.text, edits: [], conflicts: [] }
  for (const [key, field] of base.fields) {
    const mine = local.fields.get(key), theirs = remote.fields.get(key)
    if (!mine || mine.text === field.text) continue
    if (!theirs || competing.has(field.row)) return unresolved()
    replay.edits.push({ ...field, text: mine.text })
    if (theirs.text === field.text) plan.edits.push({ ...theirs, text: mine.text })
    else if (theirs.text !== mine.text) {
      const { from, to } = theirs
      plan.conflicts.push({ id: '', label: theirs.label, from, to, base: field.text, local: mine.text, remote: theirs.text,
        contextBefore: remote.text.slice(Math.max(0, from - 40), from),
        contextAfter: remote.text.slice(to, to + 40), resolution: null })
    }
  }
  return mergedDocumentSource(replay) === local.text ? plan : unresolved()
}

// Keep the sign and unit with the dimension, and each paint with its own
// components. Ignore numbers in identifiers, comments, strings and URLs.
export function styleValues(declarations: string, offset: number) {
  const ranges = []
  const tokens = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|(\b(?:url|rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)\()|([()])|(#[\da-f]{3,4}(?![\w-])|#[\da-f]{6}(?:[\da-f]{2})?(?![\w-])|(?<![\w.#-])[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:[a-z]+|%)?)/gi
  let depth = 0, paint = -1
  for (const match of declarations.matchAll(tokens)) {
    const [, fn, paren, value] = match
    const from = offset + match.index
    // Nested var() and calc() are part of the enclosing colour. A gradient
    // still contains distinct paints that can be changed independently.
    if (depth) {
      if (fn || paren === '(') depth++
      else if (paren === ')' && --depth === 0 && paint >= 0) ranges.push({ from: paint, to: from + 1 })
    } else if (fn) {
      depth = 1
      paint = fn.toLowerCase() === 'url(' ? -1 : from
    } else if (value) ranges.push({ from, to: from + value.length })
  }
  return ranges
}

export function stylesheetValues(source: string, offset = 0) {
  return styleRules(source, offset).flatMap(rule => styleValues(rule.declarations, rule.address.from))
}

export function planProgramSourceMerge(path: string, base: string, local: string, remote: string) {
  if (/\.html?$/i.test(path)) return planProgramScriptMerge(base, local, remote, 'html')
  if (/\.[cm]?js$/i.test(path)) return planProgramScriptMerge(base, local, remote)
  if (/\.(?:[cm]?ts|[jt]sx)$/i.test(path)) return planProgramScriptMerge(base, local, remote, 'typed')
  return planDocumentSourceMerge(base, local, remote, /\.css$/i.test(path) ? stylesheetValues(base) : [])
}

export function planProgramScriptMerge(base: string, local: string, remote: string, kind: 'html' | 'module' | 'typed' = 'module') {
  if (base === local || base === remote || local === remote) return planDocumentSourceMerge(base, local, remote)
  const parsed = (text: string) => {
    if (kind === 'typed') {
      const root = parseSourceSyntax(text)
      const ast = syntax(root ? [{ code: text, offset: 0, module: true, root: root as unknown as AnyNode }] : [])
      return { ast, tokens: [], opaque: root ? [] : [{ from: 0, to: text.length }] }
    }
    const { inputs, data, opaque, tokens } = scripts(text, kind)
    for (const block of data) {
      try {
        JSON.parse(block.code)
        inputs.push({ ...block, root: parseExpressionAt(block.code, 0, { ecmaVersion: 'latest' }), module: false })
      } catch { opaque.push({ from: block.offset, to: block.offset + block.code.length }) }
    }
    inputs.sort((a, b) => a.offset - b.offset)
    return { ast: syntax(inputs), opaque, tokens }
  }
  const { ast, opaque, tokens } = parsed(base)
  const groups = programDataDeclarations(ast, undefined, true)
  // The matching record logic owns its rows. In surrounding script, two
  // authors changing one literal must not synthesize a third value.
  const values: { from: number; to: number; includeBoundaryInsertions?: boolean }[] = opaque
  for (const token of tokens) {
    const { start, end } = token.span
    if (token.rawKind === 'style') for (const range of stylesheetValues(base.slice(start, end), start)) values.push(range)
    for (const attr of token.attributes ?? []) {
      if (!attr.valueSpan) continue
      const { start, end } = attr.valueSpan
      if (attr.name === 'style') for (const range of styleValues(base.slice(start, end), start)) values.push(range)
      // Unlike an expression, an input value owns both edges (e.g. adding a sign or a fraction).
      if (token.name === 'input' && attr.name === 'value') values.push({ from: start, to: end, includeBoundaryInsertions: true })
    }
  }
  for (const node of ast.nodes) {
    const script = ast.script(node)
    const attr = script.attribute?.valueSpan
    if (attr) {
      // Entity decoding changes JS offsets. Keep the raw handler together.
      if (node === script.root) values.push({ from: attr.start, to: attr.end })
      continue
    }
    // Lists without a declaration cannot be paired by position on reorder.
    // Matched rows below are merged separately and skip this outer range.
    if (node.type === 'Literal' || node.type === 'TemplateElement'
      || node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')
        && node.argument.type === 'Literal' && (typeof node.argument.value === 'number' || typeof node.argument.value === 'bigint')
      || node.type === 'ArrayExpression' && node.elements.some(item => item?.type === 'ObjectExpression'))
      values.push({ from: script.offset + node.start, to: script.offset + node.end })
  }
  values.sort((a, b) => a.from - b.from)
  let cursor = 0
  function between(start: number, end: number, mine: string, theirs: string) {
    const spans = []
    for (; cursor < values.length && values[cursor].from < end; cursor++) {
      const { from, to, includeBoundaryInsertions } = values[cursor]
      if (from >= start && to <= end) spans.push({ from: from - start, to: to - start, includeBoundaryInsertions })
    }
    return planDocumentSourceMerge(base.slice(start, end), mine, theirs, spans)
  }
  const declarations = (text: string) => programDataDeclarations(parsed(text).ast, undefined, true)
  if (!groups.length) return between(0, base.length, local, remote)
  const mine = declarations(local), theirs = declarations(remote)
  const plan: DocumentSourceMerge = { base: '', edits: [], conflicts: [] }
  function append(part: DocumentSourceMerge) {
    const offset = plan.base.length
    plan.base += part.base
    for (const edit of part.edits) plan.edits.push({ ...edit, from: offset + edit.from, to: offset + edit.to })
    for (const hunk of part.conflicts) plan.conflicts.push({ ...hunk, id: 'conflict-' + (offset + hunk.from),
      from: offset + hunk.from, to: offset + hunk.to })
  }
  // Keep ordinary source merging on both sides of each matched declaration.
  let b = 0, l = 0, r = 0
  for (const group of groups) {
    const matches = (item: Group) => item.model.name === group.model.name && item.after === group.after
    const left = mine.filter(matches), right = theirs.filter(matches)
    if (group.nodes[0].start + group.offset < b) continue
    // Identical declarations in different scopes cannot prove which copy
    // changed. A surviving sibling must never stand in for the edited one.
    const siblings = groups.filter(matches)
    if (left.length !== 1 || siblings.length !== 1) {
      // Nothing to replay inside these same-named declarations. Leave the
      // surrounding edits to the ordinary merge, without pairing any rows.
      if (left.length === siblings.length && siblings.every((entry, i) =>
        rows(base, entry, 0).text === rows(local, left[i], 0).text)) continue
      return conflict(base, local, remote)
    }
    // A remote rewrite can turn a data table into ordinary code. With no
    // local edits to its rows, leave it to the surrounding source merge.
    if (!right.length && rows(base, group, 0).text === rows(local, left[0], 0).text) continue
    if (right.length !== 1) return conflict(base, local, remote)
    const competing = competingRows(group, left[0], right[0])
    for (const [first, end] of sections(competing, [group, base], [left[0], local], [right[0], remote])) {
      const original = rows(base, group, first, end)
      const a = rows(local, left[0], first, end), c = rows(remote, right[0], first, end)
      if (a.start < l || c.start < r) return conflict(base, local, remote)
      append(between(b, original.start, local.slice(l, a.start), remote.slice(r, c.start)))
      append(mergeRows(original, a, c, competing))
      b = original.end; l = a.end; r = c.end
    }
  }
  append(between(b, base.length, local.slice(l), remote.slice(r)))
  return plan
}
