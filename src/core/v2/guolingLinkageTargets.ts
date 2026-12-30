import { parseExpressionAt, type AnyNode } from 'acorn'
import { is, selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { LinkageConflictError } from '../office/linkage/model'
import type { ProjectData } from './guolingProject'
import { cssImportReferences } from '../../shared/composition/projectReferences'
import { textRecordDeclarations } from '../../shared/html/programDataRows'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { styleRules } from '../../shared/html/htmlSourceStructure'
import { property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { documentWrites, textReplacement } from '../../shared/html/v2/documentWrites'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { pathKey } from './projectPaths'
import { sharedPageSource } from './sharedPageSource'

type TextSpan = { start: number; end: number; current: string | number; encode(value: string | number): string }
type ReadingSpan = TextSpan & { key: string }

export const programReadingKey = (record: string, field: string) => '记录 · ' + record + ' · ' + field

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
        add({ key: programReadingKey(record.id, name), ...span, current: value,
          encode: next => JSON.stringify(next).replace(/</g, '\\u003c') })
      }
    }
  }
  return [...found.values()].filter((span): span is ReadingSpan => !!span)
}

type Element = DOM['element']
const svgNamespace = 'http://www.w3.org/2000/svg'

function page(path: string, source: string, files: ProjectData['files']) {
  const doc = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
  const select = (selector: string) => selectAll<DOM['node'], Element>(selector, doc)
  const paths = new Map(Object.keys(files).map(key => [pathKey(key), key]))
  const owner = /<base\b/i.test(source) ? htmlOwner(path, scanHtmlSource(source).tokens) : path
  const resolve = (url: string, parent = owner) => paths.get(pathKey(localReference(parent, url) ?? ''))
  return { select, resolve }
}

function hides(css: string, ignoreDisplay = false) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return !ignoreDisplay && /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i.test(clean) ||
    /(?:^|;)\s*(?:visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*[+-]?(?:0+(?:\.0+)?|\.0+)%?)\s*(?:!\s*important\s*)?(?:;|$)/i.test(clean)
}

export function screenMedia(query = '') {
  const items = query.trim().replace(/^@media\s*/i, '').split(',').map(item => item.trim())
  if (items.every(item => /^(?:(?:only\s+)?print\b|not\s+all$)/i.test(item))) return 'never'
  return !query.trim() || items.some(item => /^(?:only\s+)?(?:all|screen)$/i.test(item)) ? 'always' : 'conditional'
}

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
  const { select, resolve } = page(path, source, files), ids = select('[id]')
  const hits = ids.filter(n => n.attribs.id === field), groups = ids.filter(n => n.attribs.id === badge)
  const concealed = new Set<Element>(), undisplayed = new Set<Element>(), visited = new Set<string>()
  const hidingRules = new Set<string>()
  function load(url: string, parent?: string) {
    const file = resolve(url, parent)
    if (!file || visited.has(file) || typeof files[file] !== 'string') return
    visited.add(file)
    collect(files[file], file)
  }
  function collect(css: string, parent?: string) {
    for (const { reference, conditions } of cssImportReferences(css)) if (screenMedia(conditions) !== 'never') load(reference, parent)
    for (const { selector, declarations, context } of styleRules(css)) {
      if (!hides(declarations) || context.some(rule => screenMedia(rule) === 'never')) continue
      try {
        const matches = select(selector)
        const targets = hides(declarations, true) ? concealed : undisplayed
        for (const node of matches) targets.add(node)
        hidingRules.add(selector)
      }
      catch { /* Unsupported selectors do not establish a match. */ }
    }
  }
  for (const sheet of select(':is(style, link[rel~="stylesheet" i]):not([disabled])')) {
    const { media, type, href } = sheet.attribs
    if (screenMedia(media) === 'never' || type && !/^text\/css$/i.test(type)) continue
    if (sheet.name === 'style') collect(sheet.children.map(n => adapter.isTextNode(n) ? n.data : '').join(''))
    else if (href) load(href)
  }
  function visibleRoot(node: Element, exclude?: Element) {
    let root: Element | undefined, cover: Element | undefined
    const branch: Element[] = []
    const styledHidden = (el: Element) => concealed.has(el) || undisplayed.has(el)
    for (let el: DOM['node'] | null = node; el && adapter.isElementNode(el); el = el.parent) {
      const a = el.attribs
      if (el === exclude || ['display', 'visibility', 'opacity'].some(key => a[key] && hides(key + ':' + a[key])) ||
          el.namespace === svgNamespace && /^(defs|symbol|clipPath|mask|pattern|marker|foreignObject|metadata|title|desc)$/.test(el.name)) return
      branch.push(el)
      // Only the outermost hidden ancestor can be the inactive page.
      if (styledHidden(el) || a.hidden !== undefined || hides(a.style ?? '')) cover = el
      if (el.name === 'svg' && el.namespace === svgNamespace) root ??= el
    }
    if (cover || hidingRules.size) {
      const deck = !svg && !badge ? sharedPageSource(source) : undefined
      const scripted = deck?.kind === 'program'
      const key = (el: Element) => '@' + el.sourceCodeLocation?.startOffset
      const pages = new Map(deck?.pages.map(p => [p.id, p.inactive]))
      // The page itself may be visible while a rule hides its contents.
      const slide = scripted ? branch.find(el => pages.get(key(el))) : cover
      const inactive = slide && pages.get(key(slide))
      if (!slide || !inactive) return cover ? undefined : node.namespace === svgNamespace ? root : node
      // The static navigator only overrides the page's own display.
      for (const el of branch) {
        const page = el === slide
        if (!scripted && (page ? concealed.has(el) : styledHidden(el)) ||
            el.attribs.hidden !== undefined && !(page && inactive.hidden) ||
            hides(el.attribs.style ?? '', page && inactive.display)) return
      }
      if (hidingRules.size) {
        // Evaluate the whole turn, including selectors which depend on
        // the previous sibling. This parse tree belongs to this field only.
        const slides = scripted ? select('*').filter(el => pages.has(key(el))) : [slide]
        for (const item of slides) {
          const selected = item === slide, attrs = item.attribs
          if (inactive.hidden) {
            if (selected) delete attrs.hidden
            else attrs.hidden = ''
          }
          if (inactive.ariaHidden) attrs['aria-hidden'] = String(!selected)
          if (inactive.marker) {
            const names = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean))
            if (selected) names.add(inactive.marker)
            else names.delete(inactive.marker)
            attrs.class = [...names].join(' ')
          }
        }
        const targets = scripted ? branch : [slide]
        for (const rule of hidingRules) if (targets.some(el => is<DOM['node'], Element>(el, rule))) return
      }
    }
    return node.namespace === svgNamespace ? root : node
  }
  const [element] = hits, [group] = groups, root = element && visibleRoot(element, group)
  if (badge && (!root || element.namespace !== svgNamespace || element.name !== 'text' || groups.length !== 1 ||
      group.namespace !== svgNamespace || group.name !== 'g' || root !== visibleRoot(group)))
    throw new LinkageConflictError('海报需要同一内联 SVG 中独立的日期 text 和徽章 g：' + field + ' · ' + badge)
  const child = element?.children[0], location = child?.sourceCodeLocation
  if (!root || hits.length !== 1 || element.children.length !== 1 || !location || !adapter.isTextNode(child) ||
      (element.namespace === svgNamespace ? !/^(text|tspan)$/.test(element.name) : svg) ||
      /^(?:script|style|iframe|noscript|noembed|xmp|plaintext)$/i.test(element.name)) throw conflict()
  return { kind: 'text', start: location.startOffset, end: location.endOffset, current: child.data,
    encode: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }
}

/** Validate a direct workbook link against the same page and scripts
 * both when connecting it and when updating a previously saved link. */
export function linkedTextTarget(path: string, field: string, source: string, files: ProjectData['files']) {
  const current = files[path] === source ? files : { ...files, [path]: source }
  const hit = textTarget(path, field, source, undefined, current)
  if (hit.kind === 'text' && /\.html?$/i.test(path) && controlledTextOverwritten(current, path, field, hit.start))
    throw new LinkageConflictError('此处由网页程序更新，请在数据来源处联动。' + path + ' · ' + field)
  return hit
}

export function decodeTextDataUrl(url: string) {
  const comma = url.indexOf(',')
  if (comma < 0) throw new Error('无法读取内嵌资源。')
  const body = decodeURIComponent(url.slice(comma + 1).replace(/%(?![\da-f]{2})/gi, '%25'))
  if (!/;base64\s*$/i.test(url.slice(0, comma))) return body
  return new TextDecoder().decode(Uint8Array.from(atob(body), char => char.charCodeAt(0)))
}

/** Only scripts on this page and its direct package sources can veto a text edit. */
export function controlledTextOverwritten(files: ProjectData['files'], path: string, field: string, start: number): boolean {
  const html = files[path]
  if (typeof html !== 'string' || !/<script\b|\son[a-z]+\s*=/i.test(html)) return false
  const { select, resolve } = page(path, html, files), tags = select('script')
  const active = new Set(tags.map(tag => tag.sourceCodeLocation?.startTag?.endOffset))
  const loaded = scripts(html).inputs.filter(input => input.attribute || active.has(input.offset))
  for (const { attribs: { src, type } } of tags) {
    const file = src && resolve(src)
    if (!file || typeof files[file] !== 'string' || type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(type)) continue
    for (const script of scripts(files[file], 'module', html).inputs) loaded.push({ ...script, offset: -1 - loaded.length })
  }
  if (!loaded.length) return false
  const ast = syntax(loaded), exact = new Set<AnyNode>()
  // Normalize direct child writes and inner insertions on this private AST.
  for (const node of ast.nodes) {
    const left = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : null
    if (left?.type !== 'MemberExpression' || left.computed || left.property.type !== 'Identifier') continue
    const key = left.property.name, receiver = left.object
    if (node.type === 'CallExpression') {
      if (!/^insertAdjacent(HTML|Text)$/.test(key) || !/^(afterbegin|beforeend)$/i.test(string(node.arguments[0]) ?? '')) continue
      left.property.name = 'insertAdjacentHTML'
    } else {
      if (!/^(nodeValue|textContent|data)$/.test(key)) continue
      if (receiver.type === 'MemberExpression' && /^(firstChild|lastChild)$/.test(property(receiver.property, receiver.computed) ?? ''))
        left.object = receiver.object
      else if (receiver.type === 'MemberExpression' && receiver.computed && receiver.property.type === 'Literal' &&
          receiver.property.value === 0 && receiver.object.type === 'MemberExpression' &&
          property(receiver.object.property, receiver.object.computed) === 'childNodes') left.object = receiver.object.object
      else if (key !== 'nodeValue') continue
      left.property.name = 'textContent'
    }
    exact.add(node)
  }
  return documentWrites(html, ast, true)?.assignments.some(write =>
    write.target.start <= start && start < write.target.end &&
    (exact.has(write.node) ? write.target.part.id === field : textReplacement(write))) ?? false
}
