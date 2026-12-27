import { cssLanguage } from '@codemirror/lang-css'
import { cssImportReferences, cssUrlReferences } from '../../shared/composition/projectReferences'
import { sourceImports, type SourceSyntaxNode } from '../../shared/html/modules/sourceSyntax'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { decodeHtmlEntities, parseHtmlStartTag, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { programDataDeclarations } from '../../shared/html/programDataRows'
import { previewSetter, property, scripts, syntax } from '../../shared/html/programRouteSyntax'
import { analyzeRouteSyntax } from '../../shared/html/programRoutes'
import { sectionRoutes } from '../../shared/html/programSectionRoutes'
import type { InnerPageTarget } from './glxInnerPages'
import { glxBehaviorOutlets } from '../../shared/html/glxBehaviorOutlets'
import { sourcePageAction } from '../../shared/html/glxPageTargets'
import { scanPageText } from '../../shared/runtimeText/scanPageText'
import { textDestinations, type TextContext } from '../../shared/html/v2/glxTextWriter'
import type { DefaultTreeAdapterTypes as Html } from 'parse5'

export type StyleKind = 'color' | 'font' | 'size'
export type SearchKind = StyleKind | 'file' | 'page' | 'text' | 'data' | 'program' | 'change' | 'issue' | 'source' | 'usage' | 'manual'
export type SearchField = {
  innerPage?: InnerPageTarget
  kind: SearchKind; label: string; value: string; from?: number; to?: number
  edit?: 'text' | 'html' | StyleKind
  placeholder?: boolean; precedingText?: string
  quote?: '' | '"' | "'"; hidden?: boolean; theme?: boolean; cell?: string; sheet?: string
  issue?: 'error' | 'unverified'
}
type Add = (field: SearchField) => void
const colorLiteral = /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^;{}]*\))$/i
const colorProperty = /^(?:(?:background|border(?:-(?:top|bottom|left|right))?|outline|text-decoration)-)?color$|^(?:fill|stroke|background)$/i

/** A replacement belongs to one declaration's value. Keep selectors, comments,
 * rule boundaries, priorities and all other declarations in the original file. */
function styleFields(css: string, offset: number, add: Add, inline?: { label: string; quote: SearchField['quote'] }) {
  if (inline) { css = 'a{' + css + '}'; offset -= 2 }
  cssLanguage.parser.parse(css).iterate({
    enter(cursor) {
      if (cursor.name !== 'Declaration') return
      const node = cursor.node, key = node.firstChild, colon = node.getChild(':')
      if (!key || !colon || !node.lastChild) return false
      const start = colon.nextSibling, end = node.lastChild.name === 'Important' ? node.lastChild.prevSibling : node.lastChild
      if (!start || !end || start.from >= end.to) return false
      const property = css.slice(key.from, key.to), value = css.slice(start.from, end.to)
      if (value.includes('/*')) return false
      const variable = property.startsWith('--')
      const kind = /^font-family$/i.test(property) ? 'font'
        : /^font-size$/i.test(property) ? 'size'
        : variable || /^background$/i.test(property) ? colorLiteral.test(value) && 'color'
        : colorProperty.test(property) && 'color'
      if (!kind) return false
      const block = node.parent, selector = block?.parent && css.slice(block.parent.from, block.from).trim()
      const label = inline?.label || selector || '样式'
      add({ kind, label: label + ' · ' + property, value, from: offset + start.from, to: offset + end.to,
        edit: kind, quote: inline?.quote, theme: variable || !inline })
      return false
    },
  })
}

function programFields(source: string, path: string, html: boolean, add: Add, fields: SearchField[], ends: Map<number, number>) {
  const kind = html ? 'html' : 'module'
  const { inputs, opaque, labels } = scripts(source, kind, undefined, 'interactive')
  for (const span of opaque) add({ ...span, kind: 'issue', issue: 'unverified',
    label: '程序未解析', value: '未识别这段程序，打开源码检查语法或在原环境运行。' })
  const script = inputs.find(input => !input.attribute)
  if (script) add({ kind: 'issue', issue: 'unverified', label: '程序运行路径待试走',
    value: '脚本已解析。请在试运行中检查必经分支的点击、触摸与失败重试。', from: script.offset, to: script.offset })
  const ast = syntax(inputs)
  const program = analyzeRouteSyntax(ast, labels)
  const sections = !program && html ? sectionRoutes(source, ast)?.routes : undefined
  const routes = program ?? sections
  const direct = html && (program?.previewBinding || program?.cursor && previewSetter(ast, program.cursor) || sections?.previewFunction)
  // A list outside the renderer can still supply its rows. Only offer a
  // destination if the same lexical binding is iterated by a single view.
  const owner = new Map<string,number>()
  if (direct && program) {
    const views = new Map(program.pages.map((page,index) => [page.node,index]))
    for (const node of ast.nodes) {
      if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression'
        || !['map','forEach'].includes(property(node.callee.property,node.callee.computed) ?? '')) continue
      const binding = ast.ref(node.callee.object)
      if (!binding) continue
      let scope = ast.enclosing(node)
      while (scope && !views.has(scope)) scope = ast.enclosing(scope)
      if (!scope) continue
      const index = views.get(scope)!
      owner.set(binding, owner.has(binding) && owner.get(binding) !== index ? -1 : index)
    }
  }
  const ranges = new Set<number>()
  for (const { model, values, binding } of programDataDeclarations(ast)) {
    const index = owner.get(binding) ?? -1
    model.rows.forEach((row, i) => {
      for (const field of row.fields) {
        const span = values[i].get(field.key)
        if (!span || ranges.has(span.start)) continue
        ranges.add(span.start)
        add({ kind: field.reading ? 'data' : 'program', label: [model.name, row.title, field.key, field.source].filter(Boolean).join(' · '),
          value: String(field.value), from: span.start, to: span.end, ...(index >= 0 && { innerPage:{ index } }) })
      }
    })
  }
  // Branch-only strings and template segments are navigation aids. Replacing
  // apparent prose in an arbitrary script could also change a key or condition.
  for (const entry of scanPageText([{ path, kind: html ? 'html' : 'js', text: source }]).entries) {
    for (const loc of entry.occurrences) {
      if (loc.context.startsWith('js-') && !ranges.has(loc.start - 1))
        add({ kind: 'program', label: '程序文字', value: entry.text, from: loc.start, to: loc.end })
    }
  }
  for (const row of routes?.fixed ?? [])
    add({ kind: 'program', label: '程序跳转', value: row.label + ' → ' + (row.title ?? row.target) })
  const pages = (routes?.pages ?? []).map((row, index) => {
    const node = program?.pages[index].node
    const script = node && ast.script(node)
    const from = node && script ? script.offset + node.start : Number(row.id.slice(1))
    const to = node && script ? script.offset + node.end : ends.get(from)
    return to !== undefined && !script?.attribute ? { from, to, index } : undefined
  }).filter(span => span !== undefined).sort((a, b) => a.from - b.from)
  // Match by source membership, not displayed text. Two records with the
  // same caption can open different scenes.
  const titles = new Set<number>()
  if (pages.length) for (const field of fields) {
    if (field.from === undefined || field.to === undefined || field.kind === 'issue') continue
    let lo = 0, hi = pages.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (pages[mid].from <= field.from) lo = mid + 1
      else hi = mid
    }
    const page = pages[lo - 1]
    if (!page || field.to > page.to) continue
    if (direct && !(field.innerPage && 'disclosure' in field.innerPage)) field.innerPage = { index: page.index }
    if (field.value.trim() === routes?.pages[page.index].title) titles.add(page.index)
  }
  // Synthesized labels have no source span. The whole section would swallow
  // unrelated raw-source matches in the combined search.
  routes?.pages.forEach((row, index) => {
    if (!titles.has(index)) add({ kind: 'program', label: '程序页面', value: row.title,
      ...(direct && { innerPage: { index } }) })
  })
}

/** CSS is parsed after HTML entity decoding. Project each declaration back
 * through the attribute's entity boundaries before editing the source. */
function inlineFields(raw: string, decoded: string, offset: number, quote: SearchField['quote'], label: string, add: Add) {
  const boundaries = [{ end: 0, extra: 0 }]
  const mapped = raw.replace(/&(?:#(?:x[\da-f]+|\d+)|[a-z][\da-z]*);/gi, (entity, index) => {
    const text = decodeHtmlEntities(entity)
    const extra = boundaries.at(-1)!.extra + entity.length - text.length
    boundaries.push({ end: index + entity.length - extra, extra })
    return text
  })
  if (mapped !== decoded) return
  const original = (at: number) => at + boundaries.findLast(item => item.end <= at)!.extra
  styleFields(decoded, 0, field => {
    const from = original(field.from!), to = original(field.to!)
    if (decodeHtmlEntities(raw.slice(from, to)) === field.value) add({ ...field, from: offset + from, to: offset + to })
  }, { label, quote })
}

export function searchSource(path: string, source: string, links: Set<string>, refsOnly = false, files?: TextContext['files']) {
  const fields: SearchField[] = [], refs: { ref: string; hidden: boolean; from?: number; to?: number; module?: boolean }[] = []
  const ends = new Map<number, number>()
  const headings: { from: number; end: number; target?: InnerPageTarget }[] = []
  let headingIndex = 0, areaIndex = 0, disclosureIndex = 0
  const actions: { target: string; from: number; to: number }[] = []
  const add = (field: SearchField) => fields.push(field)
  const reference = (raw: string | undefined, hidden = false, from?: number, to?: number, module?: boolean) => {
    const ref = raw?.trim()
    if (ref && !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(ref)) refs.push({ ref, hidden, from, to, module })
  }
  function moduleLinks(code: string, start: number) {
    if (!/\b(?:import|export|require|URL)\b/.test(code)) return
    const link = (node: SourceSyntaxNode) => {
      const ref = String(node.value)
      if (/^(?:\.{1,2})?\//.test(ref)) reference(ref, false, start + node.start + 1, start + node.end - 1, true)
    }
    sourceImports(code, undefined, link, undefined, link)
  }
  function sheet(css: string, offset: number) {
    const imports = /@import\b/i.test(css) ? cssImportReferences(css) : []
    for (const item of imports) reference(item.reference, false, offset + item.start, offset + item.end)
    if (/url\(/i.test(css)) for (const item of cssUrlReferences(css)) {
      if (!imports.some(imp => item.start >= imp.start && item.end <= imp.end))
        reference(item.reference, false, offset + item.start, offset + item.end)
    }
    if (!refsOnly) styleFields(css, offset, add)
  }
  let outlets: string[] = []
  let overwritten: ReturnType<typeof textDestinations> | undefined
  function content(node: Html.ChildNode): string {
    return 'tagName' in node ? node.childNodes.map(content).join('') : node.nodeName === '#text' ? (node as Html.TextNode).value : ''
  }
  function visit(node: Html.ChildNode, parent: string, hidden: boolean, bound: boolean, end = source.length) {
    const loc = node.sourceCodeLocation
    if (node.nodeName === '#text' && loc) {
      if (refsOnly) return
      const value = (node as Html.TextNode).value
      if (!value.trim()) return
      const raw = source.slice(loc.startOffset, loc.endOffset)
      const placeholder = overwritten?.(loc.startOffset, loc.endOffset)
      const editable = !bound && !placeholder && decodeHtmlEntities(raw.replace(/\r\n?/g, '\n')) === value
      add({ kind: bound ? 'data' : 'text', label: parent, value, from: loc.startOffset, to: loc.endOffset,
        hidden, placeholder, edit: editable ? 'html' : undefined })
      return
    }
    if (!('tagName' in node)) return
    const name = node.tagName, attrs = Object.fromEntries(node.attrs.map(a => [a.name, a.value]))
    const label = attrs.id ? name + '#' + attrs.id : name
    if (!refsOnly && loc && (attrs.onclick || attrs['data-jump'])) {
      const action = sourcePageAction({ kind: 'element', name, key: label, attributes: attrs, children: [] })
      if (action) actions.push({ target: action.target, from: loc.startOffset, to: loc.endOffset })
    }
    const disclosure = name === 'dialog' || name === 'details' ? disclosureIndex++ : undefined
    const firstChild = fields.length
    hidden ||= 'hidden' in attrs || attrs['aria-hidden'] === 'true' || (name === 'dialog' && !('open' in attrs)) ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style ?? '')
    if (!refsOnly && loc) {
      ends.set(loc.startOffset, loc.endOffset)
      if (/^(?:section|article|main|aside|dialog)$/.test(name)) end = loc.endOffset
      if ('aria-label' in attrs && (name === 'section' || name === 'article' || attrs.role === 'region')) {
        end = loc.endOffset
        const title = attrs['aria-label'].trim().replace(/\s+/g, ' ')
        const target = { index: areaIndex++, heading: { id: attrs.id ?? '', name, title, area: true } }
        headings.push({ from: loc.startOffset, end, target: hidden || !title ? undefined : target })
      }
      if (/^h[1-6]$/.test(name)) {
        const title = content(node).trim().replace(/\s+/g, ' ')
        const target = { index: headingIndex++, heading: { id: attrs.id ?? '', name, title } }
        headings.push({ from: loc.startOffset, end, target: hidden || !title ? undefined : target })
      }
    }
    if (['link', 'img', 'script', 'source', 'video', 'audio', 'iframe', 'style'].includes(name)) {
      const attribute = name === 'link' ? 'href' : 'src'
      const span = node.sourceCodeLocation?.attrs?.[attribute]
      reference(attrs[attribute], hidden, span?.startOffset, span?.endOffset)
    }
    if (name === 'script' && !attrs.src && node.sourceCodeLocation?.startTag && node.sourceCodeLocation.endTag) {
      const start = node.sourceCodeLocation.startTag.endOffset
      moduleLinks(source.slice(start, node.sourceCodeLocation.endTag.startOffset), start)
    }
    if (name === 'style') {
      const start = node.sourceCodeLocation?.startTag?.endOffset, end = node.sourceCodeLocation?.endTag?.startOffset
      if (start !== undefined && end !== undefined && (!attrs.type || attrs.type === 'text/css'))
        sheet(source.slice(start, end), start)
      return
    }
    if (/^(?:script|title|textarea|iframe|noscript|noembed|xmp|plaintext|template)$/.test(name)) return
    if (!refsOnly && loc && (attrs.style || attrs.alt || attrs.placeholder || attrs.title || attrs['aria-label'])) {
      const tag = parseHtmlStartTag(source, loc.startOffset)
      for (const attr of tag?.attributes ?? []) {
        const pos = attr.valueSpan
        if (!pos || !attr.decodedValue) continue
        if (attr.name === 'style' && attrs.style === attr.decodedValue)
          inlineFields(source.slice(pos.start, pos.end), attrs.style, pos.start, attr.quote, label, field => add({ ...field, hidden }))
        if (['alt', 'title', 'placeholder', 'aria-label'].includes(attr.name))
          add({ kind: 'text', label: label + ' · ' + attr.name, value: attr.decodedValue, hidden, from: pos.start, to: pos.end })
      }
    }
    let previous: Html.ChildNode | undefined
    for (const child of node.childNodes) {
      const start = fields.length
      visit(child, label, hidden, bound || !!attrs.id && links.has(attrs.id), end)
      // Keep the label beside a short inline value in the preview only. It is
      // neither part of the match nor part of the source range to replace.
      if (previous?.nodeName === '#text' && 'tagName' in child && child.childNodes.length === 1 &&
          child.childNodes[0].nodeName === '#text' && fields[start]?.kind === 'text' && fields[start].edit === 'html') {
        const text = (previous as Html.TextNode).value.trim()
        if (text) fields[start].precedingText = (text.length > 30 ? '…' : '') + text.slice(-30)
      }
      previous = child
    }
    if (disclosure !== undefined && !('open' in attrs) && (name === 'dialog' || name === 'details')) {
      for (let i = firstChild; i < fields.length; i++) {
        const field = fields[i]
        if (field.innerPage || field.kind !== 'text' || !field.value.trim() || field.placeholder) continue
        if (field.label.includes(' · ') || name === 'details' && /^summary(?:#|$)/.test(field.label)) continue
        field.hidden = true
        field.innerPage = { index: disclosure, disclosure: { name, id: attrs.id ?? '', text: field.value.trim().slice(0, 160) } }
      }
    }
  }
  try {
    const html = /\.html?$/i.test(path)
    if (html || /\.vue$/i.test(path)) {
      if (html && !refsOnly) overwritten = textDestinations(source, files && { path, files })
      if (!refsOnly || /(?:\bsrc|\bhref)\s*=|@import\b/i.test(source))
        for (const node of parseHtmlSourceDocument(source).childNodes) visit(node, '', false, false)
      if (refsOnly || !html) return { fields, refs, outlets, actions }
      for (const d of scanHtmlSource(source).diagnostics) add({ kind: 'issue', label: d.message,
        value: '检查此处的结束标记，确认后续内容能正常显示。', issue: 'error', from: d.span.start, to: d.span.end })
      outlets = glxBehaviorOutlets(source)
    } else if (/\.css$/i.test(path)) sheet(source, 0)
    else if (/\.[cm]?[jt]sx?$/i.test(path)) moduleLinks(source, 0)
    else if (!refsOnly && /\.(?:txt|md|markdown)$/i.test(path)) {
      for (const line of source.matchAll(/[^\r\n]+/g))
        add({ kind: 'text', label: '原文', value: line[0], from: line.index, to: line.index! + line[0].length,
          edit: /\.txt$/i.test(path) ? 'text' : undefined })
    }
    if (!refsOnly && html && headings.length) {
      let i = -1
      for (const field of fields) {
        if (field.hidden || field.from === undefined || field.kind !== 'text') continue
        while (i + 1 < headings.length && headings[i + 1].from <= field.from) i++
        if (i >= 0 && field.from < headings[i].end && headings[i].target) field.innerPage = headings[i].target
      }
    }
    if (!refsOnly && (html && /<script\b/i.test(source) || /\.[cm]?js$/i.test(path)))
      programFields(source, path, html, add, fields, ends)
  } catch {
    add({ kind: 'issue', issue: 'unverified', label: '局部未解析', value: '打开原件查看，已识别的其余位置仍可用。' })
  }
  return { fields, refs, outlets, actions }
}

export function encodeValue(field: SearchField, value: string) {
  if (field.edit === 'html') return escapeHtmlText(value)
  if (field.edit === 'text') return value
  const property = field.edit === 'color' ? 'color' : field.edit === 'font' ? 'font-family' : 'font-size'
  value = value.trim()
  if (property === 'font-size' && /^\d+(\.\d+)?$/.test(value)) value += 'px'
  const style = document.createElement('span').style
  style.setProperty(property, value)
  if (!value || !style.getPropertyValue(property) || /[;<>{}]|\/\*/.test(value))
    throw new Error('请填写有效的' + ({ color: '颜色，如 #147766', font: '字体，如 微软雅黑', size: '字号，如 16px' })[field.edit!] + '。')
  return field.quote === undefined ? value : escapeHtmlAttribute(value, field.quote)
}
