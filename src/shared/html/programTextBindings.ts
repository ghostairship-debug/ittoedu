import type { AnyNode } from 'acorn'
import { documentWrites, type AuthorScenePart } from './v2/documentWrites'
import { analyzeRouteSyntax } from './programRoutes'
import { hasLargeScript, isFunction, number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'
import { writeProgramValue } from './programDataRows'
import { observedTextField, type ObservedText } from './observedText'
import { scanHtmlSource } from './htmlSourceScanner'
import { editProgramStructure } from './programStructure'
import { applyDirectEdit, mapDirectEdit } from './v2/directEditFacade'
import type { ComponentAuthorRecord } from './preview/contracts'

// A direct read of a scalar on a local record need not be a page route.
// Follow the actual binding, never another literal with the displayed value.
function recordRead(ast: Syntax, ref: AnyNode, record: AnyNode, key: string) {
  if (ref.type !== 'Identifier' || record.type !== 'ObjectExpression') return
  let node: AnyNode | undefined
  for (const field of record.properties) {
    if (field.type !== 'Property') return
    const name = property(field.key, field.computed)
    if (!name) return
    if (name !== key) continue
    if (node || field.kind !== 'init') return
    node = field.value
  }
  if (!node) return
  const value = number(node) ?? string(node)
  if (value === undefined || typeof value === 'number' && !Number.isFinite(value)) return
  const binding = ast.bindingAt(ref, ref.name)
  if (!binding) return
  for (const use of ast.nodes) {
    if (use === binding || use.type !== 'Identifier' || use.name !== ref.name || ast.bindingAt(use, ref.name) !== binding) continue
    const access = ast.parent(use)
    if (access?.type !== 'MemberExpression' || access.object !== use) return
    const name = property(access.property, access.computed)
    const parent = ast.parent(access)
    if (parent?.type === 'CallExpression' && parent.callee === access) return
    if (name && name !== key) continue
    if (parent?.type === 'AssignmentExpression' && parent.left === access || parent?.type === 'UpdateExpression'
      || parent?.type === 'UnaryExpression' && parent.operator === 'delete') return
  }
  return { name: ref.name, key, node, value, record }
}

/** Without an observed origin we can bind only a closed, constant render.
 * Start at the page entry and account for the entire computation. A writer
 * found by documentWrites on its own is only a navigation candidate. */
function constantDomRender(html: string, ast: Syntax, asText = false) {
  const dom = documentWrites(html, ast)
  const write = dom?.assignments[0]
  if (!dom || dom.assignments.length !== 1 || !write || !write.target.leaf) return
  if (asText ? !['textContent', 'innerText'].includes(write.prop) : write.prop !== 'innerHTML') return
  const { node, target } = write
  if (node.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression') return
  const lookup = dom.resolve(node.left.object)
  if (lookup.type !== 'CallExpression' || lookup.arguments.length !== 1) return

  const entry = ast.script(node)
  const tags = scanHtmlSource(html).tokens.filter(t => t.kind === 'start-tag')
  const script = tags.filter(t => t.name === 'script')
  if (script.length !== 1 || script[0]!.span.end !== entry.offset || entry.attribute || entry.module
    || tags.some(t => t.attributes?.some(a => /^on/.test(a.name) || t.name === 'script' && a.name === 'src'))) return

  // All effects must belong to this one straight-line computation. Unknown
  // code is not evidence of either execution or exclusivity.
  const root = entry.root
  if (root.type !== 'Program') return
  const bindings = new Map<AnyNode, AnyNode>()
  const consumed = new Set<AnyNode>()
  const take = (ref: AnyNode) => {
    const id = ref.type === 'Identifier' && ast.bindingAt(ref, ref.name)
    if (id && bindings.has(id)) { consumed.add(id); return bindings.get(id)! }
    return ref
  }
  let effect: AnyNode | undefined
  for (const statement of root.body) {
    if (statement.type === 'EmptyStatement') continue
    if (statement.type === 'ExpressionStatement' && !effect) { effect = statement.expression; continue }
    if (statement.type === 'FunctionDeclaration' && statement.id) bindings.set(statement.id, statement)
    else if (statement.type === 'VariableDeclaration' && statement.kind === 'const' && !effect) {
      for (const item of statement.declarations) {
        if (item.id.type !== 'Identifier' || !item.init) return
        bindings.set(item.id, item.init)
      }
    } else return
  }
  // Follow only an actual invocation with fixed inputs, never a declaration
  // or a possible return site. No program code is executed by the editor.
  const result = (expression: AnyNode | undefined, output: boolean) => {
    if (!expression) return
    const value = take(expression)
    if (value.type !== 'CallExpression') return value
    const callee = take(value.callee)
    if (!isFunction(callee) || callee.async || callee.generator || callee.params.length !== value.arguments.length) return
    for (const [i, param] of callee.params.entries()) {
      const arg = value.arguments[i]!
      if (param.type !== 'Identifier' || string(arg) === undefined) return
      bindings.set(param, arg)
    }
    if (callee.body.type !== 'BlockStatement') return callee.body
    const [only] = callee.body.body
    if (callee.body.body.length !== 1) return
    if (output) return only?.type === 'ReturnStatement' ? only.argument : undefined
    return only?.type === 'ExpressionStatement' ? only.expression : undefined
  }
  if (result(effect, false) !== node || take(node.left.object) !== lookup) return
  const literal = result(node.right, true)
  if (!literal) return
  let markup = string(literal)
  if (literal.type === 'TemplateLiteral') {
    markup = ''
    for (const [i, part] of literal.quasis.entries()) {
      const arg = literal.expressions[i]
      const text = arg ? string(take(arg)) : ''
      if (text === undefined || part.value.cooked == null) return
      markup += part.value.cooked + text
    }
  }
  if (markup == null || consumed.size !== bindings.size) return
  return { target, literal, markup, prop: write.prop }
}

export function constantHtmlRender(html: string, ast: Syntax) {
  return constantDomRender(html, ast)
}

/** A textContent assignment would erase an image inserted inside its
 * paragraph. The caller may group them as siblings only if the program
 * still reaches that same paragraph after the structural edit. */
export function constantParagraph(html: string, binding: ComponentAuthorRecord['binding']) {
  const { inputs } = scripts(html)
  if (!inputs.length || binding.textIndex) return
  const render = constantDomRender(html, syntax(inputs), true)
  if (!render || render.markup !== binding.baseline || render.target.part.tag !== 'p') return
  const path = binding.path.slice(binding.path[0]?.tag === 'body' ? 1 : 0)
  const { elementPath, part } = render.target
  if (path.length !== elementPath.length || path.some((step, i) => step.index !== elementPath[i])) return
  const id = path.at(-1)?.attributes?.id
  if (id && id !== part.id) return
  return render.target
}

// Use the same cursor and literals as page reordering. Project direct text
// writes only. No program creation, event dispatch or call to the renderer.
export function routeTextBindings(html: string, module?: string, interactive = false) {
  const { inputs, labels } = scripts(module ?? html, module === undefined ? 'html' : 'module', undefined, interactive ? 'interactive' : 'complete')
  if (!inputs.length) return
  const ast = syntax(inputs)
  const plan = analyzeRouteSyntax(ast, labels, true)
  const dom = documentWrites(html, ast, true)
  if (!dom) return
  const { resolve, assignments } = dom
  const writes = new Map<AuthorScenePart, { key: string; elementPath: number[] }>()
  const records = new Map<AuthorScenePart, NonNullable<ReturnType<typeof recordRead>>>()
  const destinations = new Map<AuthorScenePart, { elementPath: number[]; unconfirmed: boolean; fields: Set<string> }>()
  for (const { node, target, prop, possible } of assignments) {
    // The preview already identifies editable text. The assignment and the
    // exact leaf path determine its data source, independent of the tag.
    if (!target.leaf) continue
    // A computed or conditional second write can replace an earlier direct
    // value, even when its result happens to equal a different row's text.
    const competing = destinations.get(target.part)
    const fields = competing?.fields ?? new Set<string>()
    destinations.set(target.part, { elementPath: target.elementPath, unconfirmed: !!possible && !competing, fields })
    if (competing) { writes.delete(target.part); records.delete(target.part) }
    if (possible || node.type !== 'AssignmentExpression' || node.operator !== '=' || ast.parent(node)?.type !== 'ExpressionStatement'
      || prop !== 'textContent') continue
    // A branch or competing writer can suggest an existing data-panel field,
    // but only an unambiguous direct assignment can select it automatically.
    const rhs = node.right
    for (const read of rhs.type === 'ConditionalExpression' ? [rhs.consequent, rhs.alternate] : [rhs]) {
      if (read.type !== 'MemberExpression') continue
      const key = property(read.property, read.computed)
      if (!key) continue
      const receiver = resolve(read.object)
      if (plan?.pageReads?.includes(receiver)) {
        fields.add(key)
        if (!competing && read === rhs) writes.set(target.part, { key, elementPath: target.elementPath })
      } else if (!competing && read === rhs) {
        const direct = recordRead(ast, read.object, receiver, key)
        if (direct) records.set(target.part, direct)
      }
    }
  }
  return { ast, pages: plan?.pages ?? [], name: plan?.name, writes, records, destinations }
}

/** A rendered string alone cannot locate program data. Resolve the real DOM
 * destination and the indexed read first, then disambiguate its records. */
type ProgramHit = {
  observedText?: ObservedText
  domPath: readonly { name: string; index: number }[]
  rawText?: string
  scriptCreated?: boolean
  sectionOrder?: number | null
  authoring?: { record: ComponentAuthorRecord }
}
type Script = { path: string; text: string }
export type ProgramTextChoice = { file: Script; id: string; key: string; label: string }

export function programTextLookup(html: string, modules: readonly Script[], purpose: 'edit' | 'describe' = 'edit', interactive = false) {
  const writers = [{ path: '', text: html }, ...modules].flatMap(file => {
    const bindings = routeTextBindings(html, file.path ? file.text : undefined, interactive)
    if (!bindings) return []
    return [...bindings.destinations].map(([part, destination]) => ({
      file, tag: part.tag, key: bindings.writes.get(part)?.key, direct: bindings.records.get(part), ...destination, bindings,
    }))
  })
  return ({ domPath, rawText }: ProgramHit, choices?: ProgramTextChoice[]) => {
    const body = domPath.findIndex(step => step.name === 'body')
    if (body < 0) return
    const path = domPath.slice(body + 1)
    const matches = writers.filter(({ tag, elementPath }) =>
      tag === path.at(-1)?.name && elementPath.length === path.length
      && elementPath.every((index, i) => index === path[i].index))
    // No assignment and an ambiguous assignment are different: a generic
    // overlay on the latter would change every row that reuses this element.
    if (!matches.length) return
    if (choices && rawText) for (const { file, fields, bindings } of matches) {
      bindings.pages.forEach((page, index) => {
        for (const { key, value } of page.fields) {
          if (!fields.has(key) || value !== rawText) continue
          const label = [file.path, bindings.name, `第 ${index + 1} 项`, page.title, key].filter(Boolean).join(' · ')
          choices.push({ file, id: page.id, key, label })
        }
      })
    }
    if (matches.length !== 1) return null
    // A lone helper suggests a possible repaint, not a verified data field.
    // It still vetoes a write or a fallback to unrelated markup.
    if (matches[0].unconfirmed) return purpose === 'describe' ? undefined : null
    const { file, key, direct, bindings: { pages, ast, name } } = matches[0]
    if (direct) {
      if (String(direct.value) !== rawText) return null
      const script = ast.script(direct.node)
      if (script.attribute) return null
      const span = (part: AnyNode) => ({ from: script.offset + part.start, to: script.offset + part.end })
      return { file, id: direct.name, key: direct.key, value: rawText, literal: direct.value,
        range: span(direct.node), context: [span(direct.record)],
        identity: { file: file.path, name: direct.name, field: direct.key } }
    }
    if (!key) {
      if (file.path || modules.length) return null
      const rendered = constantDomRender(html, ast, true)
      if (!rendered || rawText === undefined || string(rendered.literal) !== rawText) return null
      const { literal, prop, target } = rendered
      const script = ast.script(literal)
      const range = { from: script.offset + literal.start, to: script.offset + literal.end }
      return { file, id: target.part.id || target.part.tag, key: prop, value: rawText, literal: rawText,
        range, context: [range], identity: undefined }
    }
    const rows = pages.filter(page => page.fields.some(field => field.key === key && field.value === rawText))
    if (rows.length !== 1) return null
    const node = rows[0].fields.find(field => field.key === key)!.node
    const script = ast.script(node)
    const range = script.attribute ? undefined : { from: script.offset + node.start, to: script.offset + node.end }
    const property = ast.parent(node)
    const owner = property?.type === 'Property' ? property : node
    const context = script.attribute ? [] : [owner, rows[0].node].map(part =>
      ({ from: script.offset + part.start, to: script.offset + part.end }))
    const identity = rows[0].identityNode ? { file: file.path, name, row: rows[0].id, field: key } : undefined
    return { file, id: rows[0].id, key, value: rawText, range, context, identity }
  }
}

export function programTextField(html: string, modules: readonly Script[], report: ProgramHit, choices?: ProgramTextChoice[]) {
  return programTextReader(html, modules)(report, choices)
}

// Build the writer index only when a hit needs it. A preview retires this
// reader with its source and modules. Each hit still resolves its own row,
// current caption and candidates, including repeated labels.
export function programTextReader(html: string, modules: readonly Script[]) {
  let writers: ReturnType<typeof programTextLookup> | undefined, large: boolean | undefined
  return (report: ProgramHit, choices?: ProgramTextChoice[]) => {
    if (report.observedText) {
      // A live writer supersedes path-based guesses, including when it became
      // ambiguous or was invalidated by the program after rendering.
      if (report.rawText === undefined) return
      const observed = observedTextField(html, report.observedText, report.rawText)
      if (!observed) return
      const range = { from: observed.from, to: observed.to }
      return { file: { path: '', text: html }, id: String(report.observedText.writer), key: '本处文字',
        value: observed.value, range, context: [range], identity: undefined, literal: undefined, observed }
    }
    const field = (writers ??= programTextLookup(html, modules, 'edit', true))(report, choices)
    // A direct writer with ambiguous ownership cannot fall through to an
    // unrelated template. Only the live preview supplies scriptCreated.
    if (field !== undefined) return field ?? undefined
    const { domPath, rawText, sectionOrder } = report
    const tag = domPath.at(-1)?.name
    if (!report.scriptCreated || !tag || !rawText || modules.length || (large ??= hasLargeScript(html))) return
    const record: ComponentAuthorRecord = report.authoring?.record ?? {
      kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: rawText,
        path: domPath.map(({ name, index }) => ({ tag: name, index })) },
    }
    const { binding, scope } = record
    if (record.kind !== 'text' || binding.baseline !== rawText || binding.path.at(-1)?.tag !== tag ||
      binding.textSlot || binding.textRevision || record.overrides.text !== undefined ||
      scope?.['html:frame'] || scope?.['document:path']) return
    // Require the actual observed producer (or a closed constant render and
    // matching destination) AND a single, non-repeated, writable template.
    const template = { kind: 'text' as const, hit: { tag, rawText, pageIndex: sectionOrder ?? undefined }, record }
    const mapped = mapDirectEdit(html, template)
    if (mapped.status !== 'mapped' || !('kind' in mapped) || mapped.kind === 'html-text') return
    const range = { from: mapped.start, to: mapped.end }
    return { file: { path: '', text: html }, id: binding.textOrigin ?? tag, key: '模板文字', value: rawText,
      range, context: [range], identity: undefined, literal: undefined, template }
  }
}

export type ProgramTextHit = NonNullable<ReturnType<typeof programTextField>>

/** A double click and an ordinary reply edit the same scalar, including its type. */
export function replaceProgramText(hit: ProgramTextHit, value: string) {
  if ('observed' in hit && hit.observed) return hit.observed.replace(value)
  if ('template' in hit && hit.template) {
    const edit = applyDirectEdit(hit.file.text, hit.template, value)
    if (edit.status === 'applied' && edit.start === hit.range.from && edit.end === hit.range.to) return edit.source
    return
  }
  if (hit.literal !== undefined && hit.range) {
    const next = typeof hit.literal === 'number' ? Number(value) : value
    if (typeof next === 'number' && (!Number.isFinite(next) || String(next) !== value.trim())) return
    return writeProgramValue(hit.file.text, { start: hit.range.from, end: hit.range.to }, next)
  }
  return editProgramStructure(hit.file.text, { kind: 'field', id: hit.id, key: hit.key, value }, hit.file.path ? 'module' : 'html')
}
