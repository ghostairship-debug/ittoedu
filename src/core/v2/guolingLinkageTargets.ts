import { parse as parseProgram, parseExpressionAt, type AnyNode, type Identifier, type MemberExpression } from 'acorn'
import { is as matches } from 'css-select'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'
import { LinkageConflictError } from '../office/linkage/model'
import { cellName, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { shiftEmbeddedWorkbookRef, type WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { directCell, type ProjectData } from './guolingProject'
import { cssImportReferences } from '../../shared/composition/projectReferences'
import { textRecordDeclarations } from '../../shared/html/programDataRows'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { styleRules } from '../../shared/html/htmlSourceStructure'
import { isFunction, property, scripts, string, syntax, type Syntax } from '../../shared/html/programRouteSyntax'
import { documentWrites, textReplacement } from '../../shared/html/v2/documentWrites'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { pathKey } from './projectPaths'

type From = ProjectData['bindings']['links'][number]['from']

/** Read direct OOXML names only. A formula, 3D reference or a multi-cell
 * area without an explicit zero-based offset cannot identify a scalar. */
function nameIndex(bytes: Uint8Array) {
  const part = 'xl/workbook.xml'
  const xml = unzipSync(bytes, { filter: entry => entry.name === part })[part]
  if (!xml) throw new Error('找不到 Excel 名称定义。')
  const root = new DOMParser().parseFromString(strFromU8(xml), 'application/xml').documentElement
  const sheets = Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'sheet'), node => node.getAttribute('name'))
  const names = Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'definedName'))
  return ({ field, sheet }: From) => {
    const candidates = names.filter(node => node.getAttribute('name')?.toUpperCase() === field.toUpperCase())
    const local = candidates.filter(node => node.hasAttribute('localSheetId') && sheet && sheets[Number(node.getAttribute('localSheetId'))] === sheet)
    const valid = local.length ? local : candidates.filter(node => !node.hasAttribute('localSheetId'))
    const formula = valid.length === 1 ? valid[0].textContent ?? '' : ''
    const match = /^\s*=?\s*(?:'((?:[^'\[\]:]|'')+)'|([\p{L}\p{N}_.]+))!\s*([\w$]+(?:\s*:\s*[\w$]+)?)\s*$/u.exec(formula)
    if (!match) throw new LinkageConflictError('无法定位 Excel 具名区域 ' + field)
    return { sheet: match[1]?.replaceAll("''", "'") ?? match[2], area: parseXlsxSelectionRange(match[3].replace(/\s/g, '')) }
  }
}

function move(sheet: string, cell: string, edits: WorkbookReferenceChange) {
  const next = shiftEmbeddedWorkbookRef({ sheet, range: cell.toUpperCase() }, edits)
  if (!next) throw new LinkageConflictError('操作会删除在用的 ' + sheet + '!' + cell)
  return next
}

/** On a private revision, capture the old point for the neutral planner,
 * and track the new editable addresses (including open data and trials). */
export function trackWorkbookReferences(bindings: ProjectData['bindings'], path: string,
  before: Uint8Array, after: Uint8Array, edits: WorkbookReferenceChange) {
  const references = new Map<string, { assetId: string; sheet: string; cell: string }>()
  let oldNames: ReturnType<typeof nameIndex> | undefined, newNames: typeof oldNames
  for (const { id, from } of bindings.links) {
    if (from.path !== path) continue
    const point = directCell(from.field)
    if (point) {
      if (!from.sheet || from.offset) throw new Error('单元格来源需要工作表名称，偏移只适用于具名区域。')
      const cell = cellName(point)
      references.set(id, { assetId: path, sheet: from.sheet, cell })
      const next = move(from.sheet, cell, edits)
      from.field = next.range
      from.sheet = next.sheet
      continue
    }
    const { area, sheet } = (oldNames ??= nameIndex(before))(from)
    const { first, last } = area
    if (!from.offset && (first.row !== last.row || first.column !== last.column))
      throw new Error('请指定具名区域 ' + from.field + ' 中的单元格偏移。')
    const at = { row: first.row + (from.offset?.row ?? 0), column: first.column + (from.offset?.column ?? 0) }
    if (!rangeContains(area, at)) throw new Error('单元格超出具名区域 ' + from.field)
    const cell = cellName(at)
    references.set(id, { assetId: path, sheet, cell })
    const next = move(sheet, cell, edits)
    if (from.sheet) from.sheet = move(from.sheet, '', edits).sheet
    const updated = (newNames ??= nameIndex(after))(from)
    const moved = position(next.range)!
    if (updated.sheet !== next.sheet || !rangeContains(updated.area, moved))
      throw new LinkageConflictError('单元格已脱离具名区域 ' + from.field)
    if (from.offset) from.offset = { row: moved.row - updated.area.first.row, column: moved.column - updated.area.first.column }
  }
  for (const item of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
    if (item.path !== path || 'frozen' in item && item.frozen) continue
    // Authored HTML keeps using the address it originally read. Track the
    // associated physical cell separately through each structural edit.
    const aliases: Record<string, string> = {}
    const shift = (cell: string) => {
      const current = move(item.sheet, cell, edits).range
      const original = item.aliases?.[cell] ?? cell
      if (current !== original) aliases[current] = original
      return current
    }
    if ('cells' in item) item.cells = item.cells.map(shift)
    else {
      item.input = shift(item.input)
      item.outputs = item.outputs.map(shift)
    }
    if (Object.keys(aliases).length) item.aliases = aliases
    else delete item.aliases
    const next = move(item.sheet, '', edits).sheet
    if (next !== item.sheet) item.sheetAlias ??= item.sheet
    item.sheet = next
  }
  return references
}

type TextSpan = { start: number; end: number; current: string | number; encode(value: string | number): string }
type ReadingSpan = TextSpan & { key: string }

/** Address JSON rows by their own keys. Keep top-level field names readable
 * by existing projects. Reject collisions instead of falling back to order. */
export function recordReadings(path: string, source: string): ReadingSpan[] {
  const found = new Map<string, ReadingSpan | null>()
  function add(span: ReadingSpan) {
    found.set(span.key, found.has(span.key) ? null : span)
  }
  if (/\.json$/i.test(path)) {
    JSON.parse(source.replace(/^\uFEFF/, ''))
    const keyOf = (name: string) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) ? '.' + name : '[' + JSON.stringify(name) + ']'
    const entries = (node: AnyNode) => node.type === 'ObjectExpression' ? node.properties.flatMap(item =>
      item.type === 'Property' && item.key.type === 'Literal' ? [{ name: String(item.key.value), value: item.value }] : []) : []
    function visit(node: AnyNode, prefix: string, identity?: string) {
      if (node.type === 'ArrayExpression') {
        const rows = node.elements
        for (const name of ['id', 'key', 'slug', 'code']) {
          const ids = rows.map(row => {
            if (!row) return
            const hits = entries(row).filter(entry => entry.name === name)
            const key = hits.length === 1 && hits[0].value
            if (key && key.type === 'Literal' && (typeof key.value === 'number' || typeof key.value === 'string'))
              return JSON.stringify(key.value)
          })
          if (ids.includes(undefined) || new Set(ids).size !== rows.length) continue
          rows.forEach((row, i) => visit(row!, prefix + '[' + name + '=' + ids[i] + ']', name))
          break
        }
        return
      }
      const pairs = entries(node)
      const names = new Set<string>(), duplicates = new Set<string>()
      for (const { name } of pairs) names.has(name) ? duplicates.add(name) : names.add(name)
      for (const { name, value } of pairs) {
        if (identity === name || duplicates.has(name)) continue
        const nested = prefix + keyOf(name)
        if (value.type === 'ObjectExpression' || value.type === 'ArrayExpression') visit(value, nested)
        else {
          const { start, end } = value
          const current = JSON.parse(source.slice(start, end))
          if (typeof current === 'string' || typeof current === 'number')
            add({ key: prefix === '$' ? name : nested, current, start, end, encode: value => JSON.stringify(value) })
        }
      }
    }
    visit(parseExpressionAt(source, 0, { ecmaVersion: 'latest' }), '$')
  } else if (/\.(?:html?|[cm]?js)$/i.test(path)) {
    const kind = /\.html?$/i.test(path) ? 'html' : 'module'
    const ast = syntax(scripts(source, kind).inputs)
    for (const record of textRecordDeclarations(ast)) {
      for (const [name, { span, value }] of record.fields) {
        if (span.subtract || span.term) continue
        add({ key: '记录 · ' + record.id + ' · ' + name, ...span, current: value,
          encode: next => JSON.stringify(next).replace(/</g, '\\u003c') })
      }
    }
  }
  return [...found.values()].filter((span): span is ReadingSpan => !!span)
}

type Element = DOM['element']
const svgNamespace = 'http://www.w3.org/2000/svg'

function localAsset(files: ProjectData['files']) {
  const paths = new Map(Object.keys(files).map(key => [pathKey(key), key]))
  return (owner: string, url: string) => {
    const relative = localReference(owner, url)
    return relative && paths.get(pathKey(relative))
  }
}

function hides(declarations: string) {
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*[+-]?(?:0+(?:\.0+)?|\.0+)%?)\s*(?:!\s*important\s*)?(?:;|$)/i
    .test(declarations.replace(/\/\*[\s\S]*?\*\//g, ''))
}

// A cascade layer changes precedence. Only the following supports/media
// clauses can make the import conditional.
function importConditions(conditions: string) {
  const text = conditions.replace(/\/\*[\s\S]*?\*\//g, ' ').trim()
  const layer = /^layer(?:\(([^()]*)\)|(?=\s|$))/i.exec(text)
  if (!layer) return text
  if (layer[1] !== undefined) {
    const name = layer[1].trim().replace(/\\(?:[\da-f]{1,6}\s?|[^\r\n\f])/gi, '_')
    if (!name.split('.').every(id => /^(?:--|-?[a-z_\u0080-\uffff])[\w\u0080-\uffff-]*$/i.test(id))) return text
  }
  return text.slice(layer[0].length).trim()
}

function appliesToScreen(media?: string) {
  if (!media) return true
  if (/^supports\(/i.test(media)) return false
  return media.split(',').some(query => {
    // Only a bare media type can be decided without evaluating features.
    const match = /^(?:(only|not)\s+)?([a-z][\w-]*)$/.exec(query.trim().toLowerCase())
    if (!match) return false
    const [, modifier, type] = match
    const screen = type === 'all' || type === 'screen'
    return modifier === 'not' ? !screen : screen
  })
}

/** Only loaded sheets can hide this page's targets. Match selectors against
 * the same tree that supplies the text span, including its HTML ancestors. */
function hidingSelectors(sheets: Element[], path: string, source: string, files: ProjectData['files']) {
  const selectors = new Set<string>()
  const visited = new Set<string>()
  const activeRule = (rule: string) => /^@layer\b/i.test(rule) ||
    /^@media\s/i.test(rule) && appliesToScreen(rule.slice('@media'.length))
  let resolve: ReturnType<typeof localAsset> | undefined, owner: string | undefined
  function load(href: string, parent?: string) {
    const base = parent ?? (owner ??= htmlOwner(path, scanHtmlSource(source).tokens))
    const asset = (resolve ??= localAsset(files))(base, href)
    if (!asset || visited.has(asset)) return
    visited.add(asset)
    const css = files[asset]
    if (typeof css === 'string') collect(css, asset)
  }
  function collect(css: string, parent?: string) {
    if (/@import/i.test(css)) for (const { reference, conditions } of cssImportReferences(css)) {
      if (appliesToScreen(importConditions(conditions))) load(reference, parent)
    }
    for (const { declarations, selector, context } of styleRules(css)) {
      if (context.every(activeRule) && hides(declarations))
        selectors.add(selector)
    }
  }
  for (const sheet of sheets) {
    const { type, rel, href, media, disabled } = sheet.attribs
    if (disabled !== undefined || type && !/^text\/css$/i.test(type) || !appliesToScreen(media)) continue
    if (sheet.name === 'style') collect(sheet.children.map(n => adapter.isTextNode(n) ? n.data : '').join(''))
    else if (href && rel?.toLowerCase().split(/\s+/).includes('stylesheet')) load(href)
  }
  return selectors
}

function hidden(node: Element, selectors: Set<string>) {
  if (node.attributes.some(({ name, value }) => name === 'hidden' || (name === 'style' ? hides(value)
    : /^(display|visibility|opacity)$/.test(name) && hides(name + ':' + value)))) return true
  for (const selector of selectors) {
    try { if (matches(node, selector)) return true }
    catch { /* Unsupported selectors do not establish a static match. */ }
  }
  return false
}

/** Locate only a unique direct text node or JSON primitive. Do not
 * serialize a whole DOM or rewrite unrelated numbers in the JSON. */
export function textTarget(path: string, field: string, source: string, badge?: string,
  files: ProjectData['files'] = {}): TextSpan & { kind: 'record' | 'text' } {
  const conflict = () => new LinkageConflictError('无法唯一定位数据字段 ' + path + ' · ' + field)
  if (!badge && (/\.(?:json|[cm]?js)$/i.test(path) || /\.html?$/i.test(path) && field.startsWith('记录 · '))) {
    const hit = recordReadings(path, source).find(entry => entry.key === field)
    if (!hit) throw conflict()
    return { ...hit, kind: 'record' }
  }
  const svg = /\.svg$/i.test(path)
  if (!svg && !/\.html?$/i.test(path)) throw new Error('不支持的联动目标 ' + path)
  const hits: Element[] = [], groups: Element[] = [], sheets: Element[] = []
  function visit(node: DOM['parentNode']) {
    if (adapter.isElementNode(node)) {
      const { id } = node.attribs
      if (id === field) hits.push(node)
      if (badge && id === badge) groups.push(node)
      if (node.name === 'style' || node.name === 'link') sheets.push(node)
    }
    for (const child of node.children) if (adapter.isElementNode(child)) visit(child)
  }
  visit(parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true }))
  const selectors = hidingSelectors(sheets, path, source, files)
  function visibleRoot(node: Element, exclude?: Element) {
    let root: Element | undefined
    for (let current: Element | null = node; current; ) {
      if (current === exclude || hidden(current, selectors) || current.namespace === svgNamespace &&
          /^(defs|symbol|clipPath|mask|pattern|marker|foreignObject|metadata|title|desc)$/.test(current.name)) return
      if (!root && current.name === 'svg' && current.namespace === svgNamespace) root = current
      current = current.parent && adapter.isElementNode(current.parent) ? current.parent : null
    }
    return node.namespace === svgNamespace ? root : node
  }
  const element = hits[0]
  const root = element && visibleRoot(element, badge ? groups[0] : undefined)
  if (badge) {
    const group = groups[0]
    if (!root || element.namespace !== svgNamespace || element.name !== 'text' ||
        groups.length !== 1 || group.namespace !== svgNamespace || group.name !== 'g' || root !== visibleRoot(group))
      throw new LinkageConflictError('海报需要同一内联 SVG 中独立的日期 text 和徽章 g：' + field + ' · ' + badge)
  }
  const child = element?.children[0], location = child?.sourceCodeLocation
  if (!root || hits.length !== 1 || element.children.length !== 1 || !location || !adapter.isTextNode(child) ||
      svg && element.namespace !== svgNamespace ||
      element.namespace === svgNamespace && !/^(text|tspan)$/.test(element.name) ||
      /^(?:script|style|iframe|noscript|noembed|xmp|plaintext)$/i.test(element.name)) throw conflict()
  return { kind: 'text', start: location.startOffset, end: location.endOffset, current: child.data,
    encode: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }
}

export function decodeTextDataUrl(url: string) {
  const comma = url.indexOf(',')
  if (comma < 0) throw new Error('无法读取内嵌资源。')
  const body = decodeURIComponent(url.slice(comma + 1).replace(/%(?![\da-f]{2})/gi, '%25'))
  if (!/;base64\s*$/i.test(url.slice(0, comma))) return body
  return new TextDecoder().decode(Uint8Array.from(atob(body), char => char.charCodeAt(0)))
}

/** Capture each read before later writes can change its meaning. Only
 * immutable bindings survive a change of straight-line execution path. */
export function simpleAliases(ast: Syntax) {
  type Value = MemberExpression['object']
  type Vars = Map<string, Identifier>
  const constants = new Map<AnyNode, Value>()
  const outer: Map<AnyNode, Value>[] = []
  let current = new Map<AnyNode, Value>()
  const mutable = new Map<AnyNode, Identifier>()
  const reads = new Map<AnyNode, Value>()
  const resolve = (node: Value) => reads.get(node) ?? node
  function binding(node: Identifier, vars: Vars) {
    const id = ast.bindingAt(node, node.name)
    // syntax() registers declarations in their block. A var also belongs to
    // the enclosing function, unless a closer lexical binding shadows it.
    const local = vars.get(node.name)
    if (local && (!id || ast.enclosing(id) !== ast.enclosing(node))) return local
    if (id && ast.script(id) === ast.script(node)) return mutable.get(id) ?? id
  }
  let at = 0
  function visit(node: AnyNode, vars: Vars) {
    const fn = isFunction(node)
    if (fn) {
      vars = new Map()
      outer.push(current)
      current = new Map()
    }
    const split = fn || node.type === 'IfStatement' || node.type === 'SwitchStatement' ||
      node.type === 'ConditionalExpression' || node.type === 'LogicalExpression' || node.type === 'TryStatement' ||
      node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement' ||
      node.type === 'WhileStatement' || node.type === 'DoWhileStatement' || node.type === 'WithStatement'
    if (split || node.type === 'Program') current.clear()
    // syntax() lists subtrees in preorder. Finish the RHS before recording
    // its write, and isolate each arm of a branch from its siblings and exit.
    while (at < ast.nodes.length && ast.parent(ast.nodes[at]) === node) {
      visit(ast.nodes[at++], vars)
      if (split) current.clear()
    }
    if (fn) current = outer.pop()!
    if (node.type === 'Identifier') {
      const id = binding(node, vars)
      if (!id) return
      const value = current.get(id) ?? constants.get(id)
      if (value) reads.set(node, value)
    } else if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      const declaration = ast.parent(node)
      if (declaration?.type !== 'VariableDeclaration') return
      if (declaration.kind === 'const' && node.init) constants.set(node.id, resolve(node.init))
      if (declaration.kind === 'let' || declaration.kind === 'var') {
        const id = declaration.kind === 'var' ? vars.get(node.id.name) ?? node.id : node.id
        if (declaration.kind === 'var') vars.set(node.id.name, id)
        mutable.set(node.id, id)
        if (node.init) current.set(id, resolve(node.init))
      }
    } else if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const target = node.type === 'AssignmentExpression' ? node.left : node.argument
      if (target.type === 'MemberExpression') return
      if (target.type !== 'Identifier') return current.clear()
      const id = binding(target, vars)
      if (!id) return
      // A closure may write this binding, but its new value is local to that path.
      for (const aliases of outer) aliases.delete(id)
      if (mutable.has(id) && node.type === 'AssignmentExpression' && node.operator === '=') current.set(id, resolve(node.right))
      else {
        current.delete(id)
        constants.delete(id)
      }
    } else if (node.type === 'ReturnStatement' || node.type === 'ThrowStatement' ||
      node.type === 'BreakStatement' || node.type === 'ContinueStatement') {
      current.clear()
    }
  }
  while (at < ast.nodes.length) visit(ast.nodes[at++], new Map())
  return resolve
}

/** Only inspect this document's scripts. Template contents belong to a separate fragment. */
function pageScripts(files: ProjectData['files'], path: string, html: string) {
  const document = parse(html, { sourceCodeLocationInfo: true })
  const { inputs, tokens } = scripts(html, 'html', undefined, document)
  const active = new Set<number>()
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node && node.sourceCodeLocation?.startTag) {
      const { startOffset, endOffset } = node.sourceCodeLocation.startTag
      active.add(startOffset)
      if (node.tagName === 'script') active.add(endOffset)
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(document)
  const loaded = inputs.filter(input => active.has(input.elementOffset ?? input.offset))
  const tags = tokens.filter(token => token.kind === 'start-tag' && active.has(token.span.start))
  const owner = htmlOwner(path, tags)
  const resolve = localAsset(files)
  const visited = new Set<string>()
  const bases = new Map(loaded.map(input => [input, owner]))
  function load(parent: string, src: string, module: boolean) {
    const asset = resolve(parent, src)
    if (module && asset) {
      if (visited.has(asset)) return
      visited.add(asset)
    }
    try {
      const source = /^data:/i.test(src) ? decodeTextDataUrl(src) : asset && files[asset]
      if (!source) return
      const code = typeof source === 'string' ? source : new TextDecoder().decode(source)
      // Give external modules distinct lexical keys outside the HTML offsets.
      const input = { code, module, offset: -1 - loaded.length, documentSource: html,
        root: parseProgram(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script' }) }
      loaded.push(input)
      if (asset) bases.set(input, asset)
    } catch { /* As with inline scripts, only a parsed assignment identifies a writer. */ }
  }
  for (const tag of tags) {
    if (tag.name !== 'script') continue
    const attr = (key: string) => tag.attributes?.find(a => a.name === key)?.decodedValue?.trim()
    const src = attr('src'), type = attr('type')?.toLowerCase()
    if (!src || type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) continue
    load(owner, src, type === 'module')
  }
  // The queue grows as static imports are discovered. Each file is visited once.
  for (const input of loaded) {
    const base = bases.get(input)
    if (!base || !input.module || input.root.type !== 'Program') continue
    for (const statement of input.root.body) {
      if (statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration' &&
          statement.type !== 'ExportAllDeclaration') continue
      const src = string(statement.source)
      if (src) load(base, src, true)
    }
  }
  return loaded
}

/** Use the same DOM and selector resolution as overwrittenText for all loaded scripts.
 * textTarget proves a single text child, so child writes apply to this exact ID only. */
export function controlledTextOverwritten(files: ProjectData['files'], path: string, field: string, start: number): boolean {
  const html = files[path]
  if (typeof html !== 'string') return false
  const inputs = pageScripts(files, path, html)
  if (!inputs.length) return false
  const ast = syntax(inputs)
  const resolve = simpleAliases(ast)
  const exact = new Set<AnyNode>()
  const nodes = ast.nodes.map((node): AnyNode => {
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const { callee } = node
      const object = resolve(callee.object)
      const method = property(callee.property, callee.computed)
      if (method === 'insertAdjacentHTML' || method === 'insertAdjacentText') {
        const position = node.arguments[0]
        if (!position || position.type === 'SpreadElement' ||
            !/^(afterbegin|beforeend)$/i.test(string(resolve(position)) ?? '')) return node
        // Both insert inside the receiver. Only its own reading changes, not a descendant's.
        const write: AnyNode = { ...node, callee: { ...callee, object, computed: false,
          property: { type: 'Identifier', name: 'insertAdjacentHTML', start: callee.property.start, end: callee.property.end } } }
        exact.add(write)
        return write
      }
      return object === callee.object ? node : { ...node, callee: { ...callee, object } }
    }
    if (node.type !== 'AssignmentExpression' || node.left.type !== 'MemberExpression') return node
    const left = node.left, prop = property(left.property, left.computed)
    const receiver = resolve(left.object)
    const direct = () => receiver === left.object ? node : { ...node, left: { ...left, object: receiver } }
    if (prop !== 'nodeValue' && prop !== 'textContent' && prop !== 'data') return direct()
    let object = receiver
    if (receiver.type === 'MemberExpression') {
      const key = property(receiver.property, receiver.computed)
      const parent = resolve(receiver.object)
      if (key === 'firstChild' || key === 'lastChild') object = parent
      else if (receiver.computed && (key === '0' || receiver.property.type === 'Literal' && receiver.property.value === 0)
          && parent.type === 'MemberExpression' && property(parent.property, parent.computed) === 'childNodes')
        object = resolve(parent.object)
    }
    if (object === receiver && prop !== 'nodeValue') return direct()
    const write: AnyNode = { ...node, left: { ...left, object, computed: false,
      property: { type: 'Identifier', name: 'textContent', start: left.property.start, end: left.property.end } } }
    exact.add(write)
    return write
  })
  return documentWrites(html, { ...ast, nodes }, true)?.assignments.some(write =>
    write.target.start <= start && start < write.target.end &&
    (exact.has(write.node) ? write.target.part.id === field : textReplacement(write))) ?? false
}
