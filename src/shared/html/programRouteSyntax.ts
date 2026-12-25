import { parse, tokenizer, type AnyNode } from 'acorn'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { readHtmlSourceDocument } from './htmlSourceParser'
import { scanHtmlSource, type HtmlAttributeSpan } from './htmlSourceScanner'
import { legacyConsumerId, legacyRuleScript } from './v2/legacyReplay'

type Input = { code: string; offset: number; attribute?: HtmlAttributeSpan; elementOffset?: number; label?: string }
export type Script = Input & { root: AnyNode; module: boolean; documentSource?: string; dataId?: string }
export const string = (node?: AnyNode | null) =>
  node?.type === 'Literal' && typeof node.value === 'string' ? node.value
    : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : undefined
export function number(node?: AnyNode | null) {
  if (node?.type === 'Literal' && typeof node.value === 'number') return node.value
  if (node?.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal'
    && typeof node.argument.value === 'number') return -node.argument.value
}
export const property = (node: AnyNode, computed: boolean) =>
  node.type === 'Identifier' && !computed ? node.name : string(node)
export const isFunction = (node?: AnyNode) => node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression'
  || node?.type === 'ArrowFunctionExpression'

type Element = DefaultTreeAdapterTypes.Element
const attr = (element: Element, name: string) => element.attrs.find(a => a.name === name)?.value
const normalized = (value = '') => value.replace(/\s+/gu, ' ').trim()

// Parse text and ID references in the element's own root. Keep the start tag
// offset as the join key: decoded text has no reliable offset in the source.
function elementNames(document: DefaultTreeAdapterTypes.Document) {
  const names = new Map<number, string>()
  function collect(root: DefaultTreeAdapterTypes.Document | DefaultTreeAdapterTypes.DocumentFragment) {
    const ids = new Map<string, Element>()
    const content = new Map<Element, string>()
    function visit(element: Element): string {
      const tag = element.tagName
      if (tag === 'template') {
        if (attr(element, 'shadowrootmode') === 'open') collect((element as DefaultTreeAdapterTypes.Template).content)
        return ''
      }
      if (['script', 'style', 'noscript', 'head'].includes(tag)) return ''
      const id = attr(element, 'id')
      if (id && !ids.has(id)) ids.set(id, element)
      const hidden = attr(element, 'aria-hidden')?.toLowerCase() === 'true' || attr(element, 'hidden') !== undefined
        || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr(element, 'style') ?? '')
      let text = ''
      for (const child of element.childNodes) {
        if ('value' in child) text += child.value
        else if ('tagName' in child) text += visit(child)
      }
      // A later action can reveal this subtree. Preserve each element's own
      // name while excluding hidden descendants from their parent's text.
      content.set(element, normalized(text))
      if (hidden) return ''
      if (tag === 'br') return ' '
      if (['button', 'a', 'input', 'textarea', 'select', 'summary', 'output'].includes(tag)) return ''
      return /^(div|p|li|section|article|h[1-6])$/.test(tag) ? ' ' + text + ' ' : text
    }
    for (const child of root.childNodes) if ('tagName' in child) visit(child)
    for (const [element, text] of content) {
      const start = element.sourceCodeLocation?.startTag?.startOffset
      if (start === undefined) continue
      const referenced = normalized(attr(element, 'aria-labelledby')).split(' ').map(id => {
        const target = ids.get(id)
        return target && (normalized(attr(target, 'aria-label')) || content.get(target))
      }).filter(Boolean).join(' ')
      const label = normalized(attr(element, 'aria-label')) || referenced || normalized(attr(element, 'title'))
        || normalized(attr(element, 'placeholder')) || text || attr(element, 'id')
      if (label) names.set(start, label)
    }
  }
  collect(document)
  return names
}

// Synchronous discovery scales with syntax, not file size. A base64 string
// or a long template without expressions is a handful of tokens. Count on
// the original text so escapes, regexes and all write offsets stay intact.
const interactiveTokenLimit = 64 * 1024
export function exceedsScriptBudget(code: string) {
  if (code.length <= interactiveTokenLimit) return false
  let count = 0
  try {
    for (const _ of tokenizer(code, { ecmaVersion: 'latest' })) {
      if (++count > interactiveTokenLimit) return true
    }
  } catch { /* The normal parser still decides whether this script is valid. */ }
  return false
}

type Analysis = 'complete' | 'interactive' | 'writers'
function scriptType(attrs: readonly HtmlAttributeSpan[]) {
  if (attrs.some(a => a.name === 'src')) return
  const type = attrs.find(a => a.name === 'type')?.decodedValue?.toLowerCase().trim()
  if (type === 'application/json') return 'json'
  if (type === 'module') return 'module'
  if (!type || /^(?:text|application)\/(?:java|ecma)script$/.test(type)) return 'script'
}

export function hasLargeScript(html: string) {
  if (html.length <= interactiveTokenLimit) return false
  return scanHtmlSource(html).tokens.some((t, i, tokens) => {
    if (t.rawKind !== 'script' || t.span.end - t.span.start <= interactiveTokenLimit) return false
    const type = scriptType(tokens[i - 1].attributes ?? [])
    if (type !== 'module' && type !== 'script') return false
    const facts = scriptFacts(html, t.span.start)
    return facts.overBudget ??= exceedsScriptBudget(html.slice(t.span.start, t.span.end))
  })
}

// Consecutive editor passes can read the same page in different modes.
// Share only the parser's read-only facts for the exact HTML and offset.
// Each pass still applies its own admission rules and owns its Script list.
type ScriptFacts = { overBudget?: boolean; root?: AnyNode }
let recent: WeakRef<{ source: string; blocks: Map<number, ScriptFacts> }> | undefined
function scriptFacts(source: string, offset: number) {
  let doc = recent?.deref()
  if (doc?.source !== source) {
    doc = { source, blocks: new Map() }
    recent = new WeakRef(doc)
  }
  let facts = doc.blocks.get(offset)
  if (!facts) doc.blocks.set(offset, facts = {})
  return facts
}

function inspectBody(code: string, mode: Analysis, facts?: ScriptFacts) {
  if (mode === 'complete') return true
  // A previous preview pass can enlarge an admitted script or add its own
  // toString() adapter. Do not drop that script on a later pass: doing so
  // would shift the writer and record ordinals of every subsequent script.
  if (mode === 'writers' && /\/\*cw-sink\*\/|<!--cw-text:t\d+-|globalThis\.__(?:guolingText|glxTextWriter|glxCanvas)\b/.test(code))
    return true
  if (facts ? (facts.overBudget ??= exceedsScriptBudget(code)) : exceedsScriptBudget(code)) return false
  // Code copied into another realm is data as well as executable text.
  // Do not add editor references to a serialized function's source.
  return mode !== 'writers' || !/\btoString\s*(?:\(|\.\s*(?:call|apply)\b)/.test(code)
    || !/\b(?:(?:Blob|Worker|SharedWorker|postMessage|srcdoc|iframe|createObjectURL|importScripts|eval)\b|Function\s*\()/.test(code)
}

// Read the author script and event attributes without mounting the program or
// performing a click. Keep attribute offsets in decoded JS until final encoding.
export function scripts(html: string, kind: 'html' | 'module' = 'html', entryHtml?: string,
  modeOrDocument: Analysis | DefaultTreeAdapterTypes.Document = 'complete') {
  const mode = typeof modeOrDocument === 'string' ? modeOrDocument : 'complete'
  const inputs: Script[] = []
  const data: { code: string; offset: number; dataId: string }[] = []
  const opaque: { from: number; to: number }[] = []
  const tokens = kind === 'html' ? scanHtmlSource(html).tokens : []
  // Only label consumers need a DOM. The page fault slicer already has one,
  // while script-only and writer passes can skip markup parsing altogether.
  let names: Map<number, string> | undefined, labels: Map<string, string> | undefined
  const result = {
    inputs, data, opaque, tokens,
    get names(): Map<number, string> {
      return names ??= kind === 'html' ? elementNames(typeof modeOrDocument === 'string'
        ? readHtmlSourceDocument(html) : modeOrDocument) : new Map<number, string>()
    },
    get labels(): Map<string, string> {
      if (labels) return labels
      labels = new Map<string, string>()
      for (const token of tokens) {
        if (token.kind !== 'start-tag') continue
        const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
        if (!id) continue
        const label = this.names.get(token.span.start)
        if (label) labels.set(id, labels.has(id) ? '' : label)
      }
      return labels
    },
  }
  const read = (input: Input, module = false) => {
    const facts = kind === 'html' && !input.attribute && input.code.length > interactiveTokenLimit
      ? scriptFacts(html, input.offset) : undefined
    if (inspectBody(input.code, mode, facts)) try {
      const root = facts?.root ?? parse(input.code, {
        ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowReturnOutsideFunction: !!input.attribute,
      })
      if (facts) facts.root = root
      inputs.push({ ...input, module, documentSource: kind === 'html' ? html : entryHtml, root,
        get label(): string | undefined {
          return input.elementOffset === undefined ? undefined : result.names.get(input.elementOffset)
        } })
      return
    } catch { /* Unfinished JavaScript is opaque to this analysis. */ }
    opaque.push({ from: input.offset, to: input.attribute?.valueSpan?.end ?? input.offset + input.code.length })
  }
  if (kind === 'module') {
    read({ code: html, offset: 0 }, true)
    return result
  }
  for (const [i, token] of tokens.entries()) {
    if (token.rawKind === 'script') {
      const attrs = tokens[i - 1].attributes ?? []
      const type = scriptType(attrs)
      if (type === 'json') data.push({ code: html.slice(token.span.start, token.span.end),
        offset: token.span.start, dataId: attrs.find(a => a.name === 'id')?.decodedValue ?? '' })
      if (type !== 'module' && type !== 'script') continue
      const code = html.slice(token.span.start, token.span.end)
      // Replay adapters supply neither author data nor page actions. Skip
      // them before tokenizing, in the same order on projection and write.
      if (mode !== 'complete' && (attrs.some(a => a.name === 'id' && legacyConsumerId.test(a.decodedValue ?? '')) ||
        legacyRuleScript.test(code))) continue
      read({ code, offset: token.span.start }, type === 'module')
    }
    if (token.kind !== 'start-tag') continue
    for (const attribute of token.attributes ?? []) {
      if (!/^on[a-z]+$/.test(attribute.name) || !attribute.valueSpan || !attribute.decodedValue) continue
      read({ code: attribute.decodedValue, offset: attribute.valueSpan.start, attribute, elementOffset: token.span.start })
    }
  }
  return result
}

/** Track a variable by its lexical declaration. A loop counter, a click
 * parameter and the page cursor often all have the same one-letter name. */
export function syntax(inputs: Script[]) {
  const nodes: AnyNode[] = []
  // Ordinary expression nodes share their lexical scope. Walk only real
  // scope boundaries for each reference, even in deeply nested bundles.
  type Scope = { outer?: Scope; names?: Map<string, AnyNode | null> }
  const global: Scope = {}
  const context = new Map<AnyNode, { parent?: AnyNode; script: Script; frame: Scope }>()
  function add(scope: Scope, id: AnyNode) {
    if (id.type === 'Identifier') {
      const names = scope.names ??= new Map()
      names.set(id.name, names.has(id.name) ? null : id)
    } else if (id.type === 'AssignmentPattern') add(scope, id.left)
    else if (id.type === 'RestElement') add(scope, id.argument)
    else if (id.type === 'ArrayPattern') {
      for (const item of id.elements) if (item) add(scope, item)
    } else if (id.type === 'ObjectPattern') {
      for (const item of id.properties) add(scope, item.type === 'Property' ? item.value : item.argument)
    }
  }
  function walk(script: Script, node: AnyNode, parent?: AnyNode, frame = global) {
    nodes.push(node)
    if (node.type === 'VariableDeclarator') add(frame, node.id)
    if (node.type === 'ImportDeclaration') for (const item of node.specifiers) add(frame, item.local)
    if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id) add(frame, node.id)
    if (node.type === 'CatchClause' && node.param) {
      frame = { outer: frame }
      add(frame, node.param)
    }
    if (isFunction(node) || node.type === 'BlockStatement' || node.type === 'ForStatement' || node.type === 'ForOfStatement'
      || node.type === 'Program' && (script.module || script.attribute)) frame = { outer: frame }
    if (isFunction(node)) {
      for (const param of node.params) add(frame, param)
      if (node.type === 'FunctionExpression' && node.id) add(frame, node.id)
    }
    context.set(node, { parent, script, frame })
    if (node.type === 'Identifier' || node.type === 'Literal') return
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) { for (const child of value) if (child?.type) walk(script, child, node, frame) }
      else if (value?.type) walk(script, value, node, frame)
    }
  }
  for (const script of inputs) walk(script, script.root)
  function bindingAt(node: AnyNode, name: string) {
    for (let scope: Scope | undefined = context.get(node)!.frame; scope; scope = scope.outer) {
      const declaration = scope.names?.get(name)
      if (declaration !== undefined) return declaration
    }
  }
  function visibleNames(node: AnyNode) {
    const names = new Set<string>()
    for (let scope: Scope | undefined = context.get(node)!.frame; scope; scope = scope.outer)
      if (scope.names) for (const name of scope.names.keys()) names.add(name)
    return [...names]
  }
  function ref(node: AnyNode): string | undefined {
    if (node.type === 'Identifier') {
      const id = bindingAt(node, node.name)
      if (id) return key(id)
    } else if (node.type === 'MemberExpression') {
      const owner = ref(node.object), key = property(node.property, node.computed)
      if (owner && key) return owner + '/' + JSON.stringify(key)
    }
  }
  const script = (node: AnyNode) => context.get(node)!.script
  const source = (node: AnyNode) => script(node).code.slice(node.start, node.end)
  const key = (node: AnyNode) => script(node).offset + ':' + node.start
  const parent = (node: AnyNode) => context.get(node)?.parent
  function enclosing(node: AnyNode) {
    let current = parent(node)
    while (current && !isFunction(current) && current.type !== 'Program') current = parent(current)
    return current
  }
  return { nodes, ref, script, source, key, parent, enclosing, bindingAt, visibleNames }
}

/** A circular deck wraps relative moves. An explicit in-range page number
 * still maps to itself when the divisor is the same table the cursor reads. */
export function writesPagePosition(ast: Syntax, write: Extract<AnyNode, { type: 'AssignmentExpression' }>, arg: AnyNode) {
  const { ref, nodes } = ast
  const parameter = ref(arg), position = ref(write.left), value = write.right
  if (!parameter) return false
  if (ref(value) === parameter) return true
  if (!position || value.type !== 'BinaryExpression' || value.operator !== '%' ||
    value.right.type !== 'MemberExpression' || property(value.right.property, value.right.computed) !== 'length') return false
  const table = ref(value.right.object), modulus = ref(value.right)
  if (!table || !modulus || !nodes.some(node => node.type === 'MemberExpression' && node.computed &&
    ref(node.object) === table && ref(node.property) === position)) return false
  const input = value.left
  return ref(input) === parameter || input.type === 'BinaryExpression' && input.operator === '+' &&
    (ref(input.left) === parameter && ref(input.right) === modulus || ref(input.right) === parameter && ref(input.left) === modulus)
}

/** Preview may call only a plain script's own numeric page setter. Require the
 * same global declaration, cursor assignment and relative step at a call site. */
export function previewSetter(ast: Syntax, cursor: string) {
  const { nodes, ref, enclosing, script, parent } = ast
  const setters = new Set<string>()
  for (const n of nodes) {
    if (n.type !== 'AssignmentExpression' || n.operator !== '=' || ref(n.left) !== cursor) continue
    const fn = enclosing(n)
    if (fn?.type !== 'FunctionDeclaration' || !fn.id || fn.params.length !== 1
      || parent(fn)?.type !== 'Program' || script(fn).module || script(fn).attribute
      || !writesPagePosition(ast, n, fn.params[0])) continue
    const key = ref(fn.id)
    if (key && nodes.some(call => {
      if (call.type !== 'CallExpression' || ref(call.callee) !== key) return false
      const arg = call.arguments[0]
      return arg?.type === 'BinaryExpression' && (arg.operator === '+' || arg.operator === '-')
        && ref(arg.left) === cursor && number(arg.right) === 1
    })) setters.add(fn.id.name)
  }
  return setters.size === 1 ? [...setters][0] : undefined
}
export type Syntax = ReturnType<typeof syntax>
