import type { AnyNode } from 'acorn'
import { posix } from 'node:path'
import type { PageFault, ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import { parseHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'
import { isFunction, scripts, syntax, property, type Syntax } from '../../../shared/html/programRouteSyntax'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { HtmlActionObservation } from '../observation/HtmlActionService'
import { pageVerdict, type PageInspection } from './pageDelivery'
import { pageIdentity } from './effectivePageDraft'
import { indexStyleTargets, relatedStyleBlocks } from './relatedCssRules'

interface Source { file: string; source: string }
interface Hints {
  /** For independently replayed evidence only, never used to settle delivery. */
  fault?: PageFault
  selectors?: string[]
  terms?: string[]
  external?: (Source & { kind: 'module' | 'style' })[]
  expected?: unknown
  actual?: unknown
  actions?: unknown
  frames?: string[]
}
interface Candidate {
  role: 'candidate'
  runtime?: 'unbound' | 'method' | 'initializer' | 'related' | 'syntax'
  visibleNames?: string[]
  memberUses?: string[]
  file: string
  basis: string
  text: string
  startOffset: number; endOffset: number
  startLine: number; startColumn: number; endLine: number; endColumn: number
}
export interface PageFaultSlice {
  path: string
  identity: PageInspection['page']['identity']
  fault?: PageFault
  expected: unknown
  actual: unknown
  actions: unknown
  frames: string[]
  markup: Candidate[]
  styles: (Candidate & { selector: string; conditions?: string[] })[]
  scripts: Candidate[]
  unmapped: { file: string; reason: 'dynamic' | 'opaque' | 'unavailable' }[]
  missing: string[]
}

// Use the original UTF-16 string for both endpoints. Line and column are
// one-based, offsets and ranges follow the scanner's half-open convention.
function locate({ file, source }: Source) {
  const lines = [0]
  for (const match of source.matchAll(/\r\n?|\n/g)) lines.push(match.index + match[0].length)
  function point(offset: number) {
    let lo = 0, hi = lines.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (lines[mid]! <= offset) lo = mid
      else hi = mid
    }
    return { line: lo + 1, column: offset - lines[lo]! + 1 }
  }
  return (startOffset: number, endOffset: number, basis: string): Candidate => {
    const start = point(startOffset), end = point(endOffset)
    return { file, role: 'candidate', basis, text: source.slice(startOffset, endOffset), startOffset, endOffset,
      startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column }
  }
}

const observed = (r?: ToolResult) => r?.kind === 'read'
  ? r.data as Partial<HtmlActionObservation> & { check?: ViewCheckReceipt } : undefined
const selectorsIn = (s: string) => s.match(/[.#][\w\-\u0080-\uffff]+|\[[\w:-]+/gu) ?? []
const normalized = (label: unknown) => typeof label === 'string' ? label.replace(/\s+/gu, ' ').trim() : ''

// Keep the original check intact. The preview only needs a short sample of
// long arguments, with the location of the complete value in the transcript.
function summarize(value: unknown, ref: string): unknown {
  if (typeof value === 'string' && value.length > 180)
    return value.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '') + '…（共 ' + value.length + ' 字符，见 ' + ref + '）'
  if (Array.isArray(value)) return value.map((entry, i) => summarize(entry, ref + '[' + i + ']'))
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, summarize(entry, ref + '.' + key)]))
  return value
}

function sourcePath(file: string, base = '.') {
  const path = file.replaceAll('\\', '/').split(/[?#]/, 1)[0]!
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(path)) return path
  return posix.normalize(posix.isAbsolute(path) ? path : posix.join(base, path))
}

function dynamicCall(node: AnyNode) {
  if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return false
  let callee = node.callee
  while (callee.type === 'SequenceExpression') callee = callee.expressions.at(-1)!
  const name = callee.type === 'MemberExpression' ? property(callee.property, callee.computed)
    : callee.type === 'Identifier' ? callee.name : undefined
  return name === 'eval' || name === 'Function'
}

// A runtime diagnostic may have no DOM target or stack. Prefer a free use and
// the declaration in a different scope over every valid use of the same name.
function referenceSpans(ast: Syntax, name: string, dynamic: Set<AnyNode>, generated: Set<AnyNode>, onLine: (n: AnyNode) => boolean,
  add: (start: number, end: number, basis: string, score: number, use?: AnyNode) => void) {
  const uses = new Map<AnyNode, { start: number; end: number; count: number; node: AnyNode; first: boolean }>(), heads = new Set<AnyNode>()
  for (const n of ast.nodes) {
    if (n.type !== 'Identifier' || n.name !== name || dynamic.has(n)) continue
    const { offset, attribute } = ast.script(n)
    if (attribute) continue // The source offsets of decoded attributes are not AST offsets.
    const parent = ast.parent(n), scope = ast.enclosing(n)
    if (!scope || !parent || parent.type === 'MemberExpression' && parent.property === n && !parent.computed
      || (parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition')
        && parent.key === n && !parent.computed
      || parent.type === 'UnaryExpression' && parent.operator === 'typeof'
      || ['LabeledStatement', 'BreakStatement', 'ContinueStatement', 'MetaProperty'].includes(parent.type)) continue
    const binding = ast.bindingAt(n, name)
    if (binding !== undefined && binding !== n) continue
    const previous = !binding && uses.get(scope)
    if (previous) {
      previous.count++
      if (onLine(previous.node) || !onLine(n)) continue
    }
    // Prefer a complete patchable statement. On a long minified line use
    // the largest short expression around the identifier, never a prefix.
    let part: AnyNode = n
    for (let p: AnyNode | undefined = parent; p && p !== scope && p.end - p.start <= 550 && !generated.has(p); p = ast.parent(p)) {
      if (p.type === 'BlockStatement') break
      part = p
      if (p.type === 'VariableDeclaration' || p.type.endsWith('Statement')) break
    }
    // The method accepting a short callback determines its arguments. Keep
    // the arrow, parameters and body together, including an expression body.
    const owner = ast.parent(scope)
    if (isFunction(scope) && owner?.type === 'CallExpression' && owner.arguments.some(arg => arg === scope)
      && owner.end - owner.start <= 550 && !generated.has(owner)) part = owner
    if (!binding) uses.set(scope, { start: offset + part.start, end: offset + part.end, count: previous ? previous.count : 1, node: n, first: !previous })
    if (part === owner) continue
    if (binding && part !== n) add(offset + part.start, offset + part.end, 'declaration · ' + name, 14)
    if (!isFunction(scope) || heads.has(scope) || scope.params.some(p => generated.has(p))) continue
    heads.add(scope)
    const start = owner?.type === 'VariableDeclarator' && owner.id.type === 'Identifier'
      || (owner?.type === 'MethodDefinition' || owner?.type === 'Property') && !owner.computed ? owner.start : scope.start
    const end = scope.body.start + Number(scope.body.type === 'BlockStatement')
    add(offset + start, offset + end, 'function scope · ' + name, binding ? 12 : 13)
  }
  for (const { start, end, count, node, first } of uses.values()) {
    const note = count > 1 ? ' · 同一作用域共 ' + count + (first ? ' 处，列首处' : ' 处，列报错行') : ''
    add(start, end, 'unbound reference · ' + name + note, onLine(node) ? 15 : 9, node)
  }
}

// A read of a local in its own initializer can hide a similarly named member.
// Only offer actual uses whose receiver resolves to the same visible binding.
function initializerSpan(ast: Syntax, name: string, line: number | undefined, dynamic: Set<AnyNode>,
  span: ReturnType<typeof locate>): Candidate | undefined {
  const matches = ast.nodes.flatMap(n => {
    if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || n.id.name !== name
      || !n.init || dynamic.has(n) || ast.script(n).attribute) return []
    const declaration = ast.parent(n)
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind === 'var') return []
    let base: AnyNode = n.init
    while (base.type === 'MemberExpression') base = base.object
    if (base.type !== 'Identifier' || ast.bindingAt(base, base.name) !== n.id) return []
    const { offset } = ast.script(n)
    const part = span(offset + n.start, offset + n.end, 'self reference · ' + name)
    return line && (line < part.startLine || line > part.endLine) ? [] : [{ n, part }]
  })
  if (matches.length !== 1) return
  const { n, part } = matches[0]!
  const uses = new Set<string>()
  for (const m of ast.nodes) {
    if (m.type !== 'MemberExpression' || property(m.property, m.computed) !== name
      || m.object.type !== 'Identifier' || dynamic.has(m) || ast.script(m).attribute) continue
    const id = ast.bindingAt(m.object, m.object.name)
    if (id && id !== n.id && ast.bindingAt(n, m.object.name) === id) uses.add(ast.source(m))
  }
  return { ...part, runtime: 'initializer', memberUses: [...uses] }
}

/** A failing method can be correct in the callee but receive the wrong value.
 * Show direct call sites as candidates, never as an inferred runtime stack. */
function methodSpans(ast: Syntax, method: string, line: number | undefined, dynamic: Set<AnyNode>,
  span: ReturnType<typeof locate>, add: (candidate: Candidate, score: number) => void) {
  const matches = ast.nodes.flatMap(n => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || ast.source(n.callee) !== method
      || dynamic.has(n) || ast.script(n).attribute) return []
    const { offset } = ast.script(n)
    const parent = ast.parent(n)
    const part = parent?.type === 'ExpressionStatement' ? parent : n
    const use = span(offset + part.start, offset + part.end, 'failing method · ' + method)
    return line && use.startLine !== line ? [] : [{ n, receiver: n.callee.object, offset, use }]
  })
  if (matches.length !== 1) return
  const { n, receiver, offset, use } = matches[0]!
  add({ ...use, runtime: 'method' }, 16)
  if (receiver.type !== 'Identifier') return
  const binding = ast.bindingAt(receiver, receiver.name), declaration = binding && ast.parent(binding)
  if (declaration?.type === 'VariableDeclarator' && declaration.init && !dynamic.has(declaration)
    && !ast.script(declaration).attribute) {
    const start = ast.script(declaration).offset
    add(span(start + declaration.start, start + declaration.end, 'receiver · ' + receiver.name), 15)
  }
  const owner = ast.enclosing(n)
  if (owner?.type !== 'FunctionDeclaration' || !owner.id) return
  const index = owner.params.findIndex(p => p === binding)
  if (index < 0) return
  add(span(offset + owner.start, offset + owner.body.start + 1, 'function scope · ' + receiver.name), 15)
  const seen = new Map<string, number>()
  for (const call of ast.nodes) {
    if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== owner.id.name
      || ast.bindingAt(call, owner.id.name) !== owner.id || dynamic.has(call) || ast.script(call).attribute) continue
    const arg = call.arguments[index], value = arg ? ast.source(arg) : ''
    const count = seen.get(value) ?? 0
    if (count >= 2) continue
    seen.set(value, count + 1)
    const start = ast.script(call).offset
    add(span(start + call.start, start + call.end, 'argument · ' + receiver.name), 14 - count)
  }
}

/** All sources are supplied by the caller. A DOM hit or an external reference
 * never authorizes opening another file. These are reading hints, not edits. */
export function slicePageFault(inspection: PageInspection, hints: Hints = {}, limit = 6000): PageFaultSlice {
  const { page, source } = inspection
  const verdict = pageVerdict(inspection)
  const last = observed(inspection.checked)
  const check = last?.check, step = check?.steps.at(-1)
  const issue = verdict.issue
  const blocker = issue?.kind === 'control-center-covered' || issue?.kind === 'control-center-hit-other'
    ? issue.blocker : last?.actionReceipt?.blocker
  const blockedBy = issue?.kind === 'control-center-covered' ? issue.blockedBy : last?.actionReceipt?.blockedBy
  const actions = Array.isArray(page.steps) ? page.steps.slice(0, step ? step.index + 1 : undefined)
    : check?.steps.map(s => ({ action: s.tool.slice(5), target: s.target })) ?? []
  const actionTarget = step?.target ?? actions.at(-1)?.target
  const target = issue && 'target' in issue ? issue.target : actionTarget?.label
  const label = normalized(target)
  const targetRole = (issue && 'targetRole' in issue ? issue.targetRole : undefined)
    ?? (label === normalized(actionTarget?.label) ? actionTarget?.role : undefined)
  const hit = issue?.kind === 'control-center-hit-other' ? normalized(issue.hitTarget) : ''
  const captures = [...inspection.observations, check?.initial, ...check?.steps.map(s => s.result) ?? [], inspection.checked]
  const slice: PageFaultSlice = { path: page.path, identity: page.identity, fault: verdict.fault ?? hints.fault,
    expected: hints.expected ?? actions.at(-1)?.expect ?? target ?? null,
    actual: hints.actual ?? issue ?? (last?.actionReceipt?.reason ? last.actionReceipt : step?.expectation) ?? verdict.detail,
    actions: hints.actions ?? actions,
    frames: hints.frames ?? [...new Set(captures.flatMap(r => observed(r)?.image?.resourceId ?? []))],
    markup: [], styles: [], scripts: [], unmapped: [], missing: [] }
  if (JSON.stringify(slice).length > limit / 2) {
    slice.actions = summarize(slice.actions, hints.actions ? 'actions' : 'steps')
    slice.expected = summarize(slice.expected, 'expected')
    slice.actual = summarize(slice.actual, 'actual')
    if (Array.isArray(slice.actions) && slice.actions.length > 1 && JSON.stringify(slice).length > limit / 2) {
      slice.missing.push('仅列末步，完整操作见原检查的 ' + slice.actions.length + ' 个步骤。')
      slice.actions = slice.actions.slice(-1)
    }
  }
  if (verdict.versionChanged || verdict.status === 'partial' && !verdict.fault && !(hints.fault === 'confirmed_defect' && !inspection.observations.length)) {
    slice.missing.push(verdict.detail)
    return slice
  }
  // pageVerdict rejects stale frames. A partial identity cannot locate a
  // source revision even if the preview was able to report the exception.
  const runtime = issue?.kind === 'runtime-error' && verdict.fault === 'confirmed_defect' && pageIdentity(page.identity)
    && (!inspection.effectiveDraft || inspection.effectiveDraft.status === 'verified')
    && captures.every(result => {
      const id = observed(result)?.identity
      return !id || pageIdentity(id)
    }) && issue.message
  const reference = runtime && /^(?:Uncaught(?: \(in promise\))? )?ReferenceError:\s*([$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*) is not defined\b/u.exec(runtime)?.[1]
  const method = runtime && /^(?:Uncaught(?: \(in promise\))? )?TypeError: (\S+) is not a function$/.exec(runtime)?.[1]
  const initializer = runtime && /^(?:Uncaught(?: \(in promise\))? )?ReferenceError: Cannot access '([^']+)' before initialization$/.exec(runtime)?.[1]
  const isSyntaxError = !!runtime && /(?:Uncaught(?: \(in promise\))? )?SyntaxError\b/i.test(runtime)
  const diagnostic = runtime && captures.map(observed).map(r => r?.errors?.find(e =>
    e.level === 'error' && e.message === runtime && (e.sourceLine || e.source && e.source === r.currentUrl))).find(Boolean)
  const entry = { file: page.path, source }, span = locate(entry)
  const supplied = hints.external ?? []
  const base = posix.dirname(sourcePath(page.path))
  const linked = new Set<Source>()
  let hasLinks = false
  const selectors = new Set([...(hints.selectors ?? []).flatMap(selectorsIn), ...selectorsIn(blockedBy ?? ''),
    ...blocker?.ancestors ?? [], ...blocker?.className.split(/\s+/).filter(Boolean).map(c => '.' + c) ?? []])
  const tag = blocker?.tag ?? blockedBy?.match(/^[a-z][\w-]*/i)?.[0]
  if (tag) selectors.add(tag)
  if (blocker?.id) selectors.add('#' + blocker.id)
  // Keep earlier steps in the transcript, but only the failed control and
  // the reported obstruction are evidence for selecting source candidates.
  const terms = new Set([...hints.terms ?? [], label, hit].filter(Boolean))
  const document = parseHtmlSourceDocument(source)
  const entryScripts = scripts(source, 'html', undefined, document)
  const files: { text: string; offset: number; span: typeof span }[] = []
  const handlerScores = new Map<number, number>()
  const targetSelectors = new Set<string>()
  const index = indexStyleTargets(document)
  const candidates: { score: number; add(): void; size: number }[] = []
  const offer = <T extends Candidate>(list: T[], candidate: T, score: number) => {
    candidates.push({ score, add: () => list.push(candidate), size: JSON.stringify(candidate).length + 1 })
  }
  if (isSyntaxError && diagnostic && diagnostic.sourceLine) {
    const lineStarts = [0]
    for (const m of source.matchAll(/\r\n?|\n/g)) lineStarts.push(m.index + m[0].length)
    const targetLine = Math.max(1, Math.min(lineStarts.length, diagnostic.sourceLine))
    const startLineIdx = Math.max(0, targetLine - 1 - 15)
    const endLineIdx = Math.min(lineStarts.length - 1, targetLine - 1 + 15)
    const startOffset = lineStarts[startLineIdx] ?? 0
    const endOffset = endLineIdx + 1 < lineStarts.length ? lineStarts[endLineIdx + 1]! : source.length
    offer(slice.scripts, { ...span(startOffset, endOffset, 'syntax-error-context'), runtime: 'syntax' }, 20)
  }
  // Count full references, even when several long URLs share a prefix.
  // Leave most of the preview for source spans, including the target CSS.
  const reported = new Set<string>()
  let fileBudget = Math.floor(limit / 6), longTags = 0
  const unmapped = (file: string, reason: PageFaultSlice['unmapped'][number]['reason']) => {
    const key = reason + ':' + file
    if (reported.has(key)) return
    reported.add(key)
    const item = { file: file.length > 200 ? file.slice(0, 120) + '…' + file.slice(-60) : file, reason }
    const size = JSON.stringify(item).length + 1
    if (size > fileBudget) return
    slice.unmapped.push(item)
    fileBudget -= size
  }
  for (const token of entryScripts.tokens) {
    const { start, end } = token.span
    if (token.rawKind === 'style') files.push({ text: source.slice(start, end), offset: start, span })
    if (token.kind !== 'start-tag') continue
    const attrs = token.attributes ?? []
    const get = (name: string) => attrs.find(a => a.name === name)?.decodedValue
    const ref = token.name === 'script' ? get('src')
      : token.name === 'link' && get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet') ? get('href') : undefined
    if (ref) {
      hasLinks = true
      const kind = token.name === 'script' ? 'module' : 'style'
      const path = sourcePath(ref.trim(), base)
      const file = supplied.find(e => e.kind === kind && sourcePath(e.file) === path)
      if (file) linked.add(file)
      else unmapped(ref, 'unavailable')
    }
    const id = get('id'), classes = get('class')?.split(/\s+/).filter(Boolean) ?? []
    const name = entryScripts.names.get(start)
    const role = get('role')?.trim() || (token.name === 'a' && attrs.some(a => a.name === 'href') ? 'link' : token.name)
    const primary = label && (!targetRole || role === targetRole)
      && (name === label || issue?.kind === 'image-load-failed' && normalized(get('alt')) === label)
    const keys = [...(id ? ['#' + id] : []), ...classes.map(c => '.' + c)]
    const match = primary ? label : name === hit && hit !== label ? hit
      : [...keys, ...attrs.map(a => '[' + a.name)].find(s => selectors.has(s))
    if (!match) continue
    handlerScores.set(start, primary ? 11 : 9)
    if (primary) for (const key of keys) targetSelectors.add(key)
    index.select(start)
    if (id) terms.add(id)
    for (const a of attrs) if (a.name.startsWith('data-')) terms.add(a.name.slice(5))
    if (end - start <= 600) offer(slice.markup, span(start, end, match), primary ? 10 : 5)
    else longTags++
  }
  // Standalone source excerpts need not include link tags. For a linked
  // document only the exact referenced sources can supply candidates.
  const external = hasLinks ? supplied.filter(file => linked.has(file)) : supplied
  for (const file of external) if (file.kind === 'style') files.push({ text: file.source, offset: 0, span: locate(file) })
  for (const s of selectors) terms.add(s.replace(/^[.#\[]/, ''))
  const cssFirst = !!issue || !!blockedBy
  for (const { block, offset, text, selector, conditions } of relatedStyleBlocks(files, [...selectors], index.targets)) {
    const start = block.offset + offset
    const keys = selectorsIn(selector)
    const direct = keys.some(key => selectors.has(key))
    offer(slice.styles, { ...block.span(start, start + text.length, direct ? 'selector' : 'related-style'), selector, conditions },
      cssFirst && direct ? 9 + Number(!conditions) : keys.some(key => targetSelectors.has(key)) ? 8 : (cssFirst ? 5 : 1) + Number(direct) + Number(!conditions))
  }

  for (const file of [entry, ...external.filter(e => e.kind === 'module')]) {
    const js = file === entry ? entryScripts : scripts(file.source, 'module', source)
    if (js.opaque.length) unmapped(file.file, 'opaque')
    const ast = syntax(js.inputs), position = file === entry ? span : locate(file)
    const generated = new Set<AnyNode>()
    const insideDynamic = new Set<AnyNode>()
    const aliases = new Set<AnyNode>()
    for (const n of ast.nodes) {
      // syntax() visits parents first. Exclude the argument subtree and
      // enclosing expressions, while keeping neighboring statements eligible.
      const parent = ast.parent(n)
      if (parent && insideDynamic.has(parent)) {
        insideDynamic.add(n)
        continue
      }
      if (dynamicCall(n)) {
        unmapped(file.file, 'dynamic')
        insideDynamic.add(n)
        for (let a: AnyNode | undefined = n; a; a = ast.parent(a)) generated.add(a)
      }
      if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init?.type === 'CallExpression'
        && !dynamicCall(n.init)
        && n.init.arguments.some(arg => arg.type === 'Literal' && typeof arg.value === 'string' && terms.has(arg.value.replace(/^[.#]/, ''))))
        aliases.add(n.id)
    }
    const onLine = (node: AnyNode) => {
      if (!diagnostic || !diagnostic.sourceLine) return true
      const start = ast.script(node).offset + node.start
      return position(start, start, '').startLine === diagnostic.sourceLine
    }
    if (reference && file === entry) referenceSpans(ast, reference, insideDynamic, generated, onLine,
      (start, end, basis, score, use) => {
        const candidate = position(start, end, basis)
        if (diagnostic && !use) candidate.runtime = 'related'
        if (use && diagnostic && onLine(use)) {
          candidate.runtime = 'unbound'
          const names = ast.visibleNames(use)
          if (JSON.stringify(names).length <= limit / 4) candidate.visibleNames = names
        }
        offer(slice.scripts, candidate, score)
      })
    if (method && diagnostic && file === entry) methodSpans(ast, method, diagnostic.sourceLine, new Set([...insideDynamic, ...generated]), position,
      (candidate, score) => offer(slice.scripts, { runtime: 'related', ...candidate }, score))
    if (initializer && diagnostic && file === entry) {
      const part = initializerSpan(ast, initializer, diagnostic.sourceLine, new Set([...insideDynamic, ...generated]), position)
      if (part) offer(slice.scripts, part, 16)
    }
    for (const input of js.inputs) {
      const raw = input.attribute?.valueSpan
      const score = input.elementOffset !== undefined && handlerScores.get(input.elementOffset)
      if (raw && !generated.has(input.root) && score)
        offer(slice.scripts, position(raw.start, raw.end, input.attribute!.name + ' valueSpan'), score)
    }
    // Walk from a literal or identifier to its nearest useful statement,
    // comparison or data property. Never take the first N characters of a program.
    const picked = new Map<AnyNode, { term: string; score: number }>()
    for (const n of ast.nodes) {
      const script = ast.script(n)
      if (script.attribute || insideDynamic.has(n)) continue
      const term = n.type === 'Identifier' ? n.name : n.type === 'Literal' && typeof n.value === 'string' ? n.value : ''
      if (!term) continue
      const binding = n.type === 'Identifier' && ast.bindingAt(n, term)
      const alias = binding && aliases.has(binding)
      if (!alias && !terms.has(term) && !selectors.has(term)) continue
      let part = ast.parent(n)
      const dataset = part?.type === 'MemberExpression' && part.object.type === 'MemberExpression'
        && property(part.object.property, part.object.computed) === 'dataset'
      while (part && !['ExpressionStatement', 'VariableDeclaration', 'ReturnStatement', 'BinaryExpression', 'Property'].includes(part.type))
        part = ast.parent(part)
      if (!part || generated.has(part)) continue
      const score = part.type === 'BinaryExpression' || dataset ? 8 : alias || part.type === 'Property' ? 6 : 3
      if (score > (picked.get(part)?.score ?? 0)) picked.set(part, { term, score })
    }
    // Prefer the inner statement over enclosing callbacks sharing its text.
    for (const n of picked.keys()) {
      for (let parent = ast.parent(n); parent; parent = ast.parent(parent)) picked.delete(parent)
    }
    for (const [part, { term, score }] of picked) {
      const { offset } = ast.script(part)
      offer(slice.scripts, position(offset + part.start, offset + part.end, part.type + ' · ' + term), score)
    }
  }
  if (longTags) slice.missing.push(longTags + ' 个长标签需按选择器补读。')
  if (reported.size) slice.missing.push('需补充原始脚本、外链文件或运行时来源映射。'
    + (reported.size > slice.unmapped.length ? '另省略 ' + (reported.size - slice.unmapped.length) + ' 条。' : ''))
  let remaining = limit - JSON.stringify(slice).length - 32
  let omitted = false
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (candidate.size > remaining) { omitted = true; continue }
    candidate.add()
    remaining -= candidate.size
  }
  if (omitted) slice.missing.push('预算外候选需按选择器或脚本标识符补读。')
  if (!candidates.length) slice.missing.push('缺少目标选择器或事件绑定，请补充同版观察。')
  return slice
}
