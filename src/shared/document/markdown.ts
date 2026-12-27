import { retainMarkdownIdentities, type MarkdownProjection } from './markdownIdentity'
import { Marked, Lexer, type Token, type Tokens, type TokensList, type TokenizerExtension } from 'marked'
import { decodeHTMLStrict } from 'entities'
import { documentInlineSchema, documentBlockSchema, documentContentSchema, documentTextSlots, documentTextStyleSchema, documentMathStyleSchema, normalizeDocumentText, walkDocument, type DocumentBlock, type DocumentContent, type FlowInline, type FlowTextContent } from './content'
import { describeDocumentMath, DocumentMathError, parseDocumentMath } from './math'
import { documentObjectSchema, emptyDocumentResources, resourcesForBlock, validateDocumentResources, type DocumentResources } from './resources'
import type { DocumentDiagnostic } from './ports'
import { projectMarkdownList, mapMarkdownBlock, type MarkdownSourceMap } from './markdownSourceMap'

export interface MarkdownDocument { content: DocumentContent; resources: DocumentResources }
export interface MarkdownOptions {
  /** Receiver allocates identity; the parser never fixes duplicate explicit IDs. */
  previous?: MarkdownProjection
  createId: (kind: 'block' | 'item' | 'row' | 'column' | 'formula' | 'asset') => string
  target?: 'flow' | 'file'
  /** Retain usable blocks and show a local unsupported fragment as its original source. */
  recoverUnsupportedBlocks?: boolean
  /** Prefer ordinary Markdown marks when editing a lightweight text view. */
  preferStandardFormatting?: boolean
  resolveImage?: (href: string) => { assetId: string; source: DocumentResources['assets'][number]['source'] }
}
export type MarkdownParseResult =
  | { status: 'valid'; document: MarkdownDocument; source: string; sourceMap: MarkdownSourceMap; diagnostics: DocumentDiagnostic[] }
  | { status: 'invalid'; source: string; diagnostics: DocumentDiagnostic[] }
class SourceError extends Error { constructor(message: string, readonly fragment: string, readonly absoluteOffset?: number) { super(message) } }
function error(message: string, fragment: string): never { throw new SourceError(message, fragment) }

/** Attribute strings use JSON scalars, with a deliberately closed field set. */
function attributes(source: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  let remaining = source
  while (remaining.trim()) {
    const match = /^\s*cw:([A-Za-z][A-Za-z0-9]*)=("(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|true|false|null)(?=\s|$)/.exec(remaining)
    if (!match) error('属性须使用 cw:字段=JSON值', source)
    if (Object.hasOwn(result, match[1]!)) error('属性重复', source)
    result[match[1]!] = JSON.parse(match[2]!)
    remaining = remaining.slice(match[0].length)
  }
  return result
}
function attributeTail(src: string): { attrs: Record<string, unknown>; length: number } {
  if (!src.startsWith('{cw:')) return { attrs: {}, length: 0 }
  let quote = false
  for (let i = 1; i < src.length; i++) {
    if (src[i] === '\\' && quote) { i++; continue }
    if (src[i] === '"') quote = !quote
    if (src[i] === '}' && !quote) return { attrs: attributes(src.slice(1, i)), length: i + 1 }
  }
  return error('属性未闭合', src)
}
function commentJson(raw: string, kind: string): Record<string, unknown> {
  const match = new RegExp(`^<!--cw:${kind}\\s+([\\s\\S]*?)-->$`).exec(raw.trim())
  if (!match) return error('无效身份标记', raw)
  let value: unknown
  try { value = JSON.parse(match[1]!) } catch (cause) { return error(cause instanceof Error ? cause.message : '标记 JSON 无效', raw) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return error('标记需要 JSON 对象', raw)
  return value as Record<string, unknown>
}
const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/[\\`*_[\]{}<>!$|~#.+\-]/g, '\\$&').replace(/\n/g, '  \n')
const attrsText = (attrs: Record<string, unknown>): string => Object.keys(attrs).length ? `{${Object.entries(attrs).map(([k, v]) => `cw:${k}=${JSON.stringify(v)}`).join(' ')}}` : ''
const metadata = (kind: string, attrs: object): string => `<!--cw:${kind} ${JSON.stringify(attrs).replace(/-->/g, '--\\u003e')}-->`
const fence = (body: string, language: string): string => {
  const n = Math.max(3, ...Array.from(body.matchAll(/`+/g), m => m[0].length + 1))
  return `${'`'.repeat(n)}${language}\n${body}\n${'`'.repeat(n)}`
}

// A generated description and editor identity can be reconstructed from
// the source. Preserve a manually authored description or formatting.
function plainMath(value: { latex: string; accessibleText: string; style?: unknown }, display: boolean) {
  return !value.style && value.accessibleText === describeDocumentMath(parseDocumentMath(value.latex, undefined, display))
}

export function serializeMarkdownInline(content: FlowTextContent, preferStandardFormatting = false): string {
  const inlines = preferStandardFormatting ? normalizeDocumentText(content).inlines : content.inlines
  return inlines.map(atom => {
    let value: string
    if (atom.type === 'component') value = metadata('inline', atom)
    else if (atom.type === 'math') value = `$${atom.latex}$` + (preferStandardFormatting && plainMath(atom, false)
      ? '' : attrsText({ formulaId: atom.formulaId, accessibleText: atom.accessibleText, ...atom.style }))
    else {
      value = escapeText(atom.text)
      if (atom.code) {
        const n = Math.max(1, ...Array.from(atom.text.matchAll(/`+/g), m => m[0].length + 1))
        const pad = atom.text.startsWith('`') || atom.text.endsWith('`') || /^ .* $/s.test(atom.text) ? ' ' : ''
        value = `${'`'.repeat(n)}${pad}${atom.text}${pad}${'`'.repeat(n)}`
      }
      if (atom.style && Object.keys(atom.style).length) {
        const { bold, italic, strike, ...rest } = atom.style
        if (preferStandardFormatting && !Object.keys(rest).length && bold !== false && italic !== false && strike !== false) {
          value = value.replace(/^\s+|\s+$/g, space => Array.from(space, character => `&#${character.charCodeAt(0)};`).join(''))
          const marks = bold && italic ? '***' : bold ? '**' : italic ? '*' : ''
          if (marks) value = marks + value + marks
          if (strike) value = '~~' + value + '~~'
        } else value = `[${value}]` + attrsText({ ...atom.style })
      }
    }
    if (atom.link) value = `[${value}](<${atom.link.href.replace(/&/g, '&amp;')}>${atom.link.title !== undefined ? ` ${JSON.stringify(atom.link.title.replace(/&/g, '&amp;'))}` : ''})`
    if (atom.rangeIds?.length && atom.type !== 'component') value = `[${value}]` + attrsText({ rangeIds: JSON.stringify(atom.rangeIds) })
    return value
  }).join('')
}

export function serializeDocumentMarkdown(document: MarkdownDocument, target: 'flow' | 'file' = 'flow', preferStandardFormatting = false): string {
  documentContentSchema.parse(document.content)
  validateDocumentResources(document.content.blocks, document.resources, target)
  const inline = (content: FlowTextContent) => serializeMarkdownInline(content, preferStandardFormatting)
  const blockHeader = (meta: { id: string }) => preferStandardFormatting && Object.keys(meta).every(key => key === 'id' || key === 'level') ? '' : metadata('block', meta) + '\n'
  const object = (block: DocumentBlock) => fence(JSON.stringify({ kind: 'flow-block', block, resources: resourcesForBlock(block, document.resources) }, null, 2), 'cw-object-v1')
  return document.content.blocks.map(block => {
    // Multiline code atoms/URLs have no lossless ordinary inline representation.
    const simpleSlots = documentTextSlots(block).map(s => s.content)
    if(simpleSlots.some(content=>content.inlines.some(inline=>inline.type==='math' && (/^\s|\s$|\n/.test(inline.latex)))))return object(block)
    if(block.type==='heading' && block.content.inlines.some(inline=>inline.type==='text' && inline.text.includes('\n')))return object(block)
    if (simpleSlots.some(c => {
      const first = c.inlines[0]; const last = c.inlines.at(-1)
      return first?.type === 'text' && /^\s/.test(first.text) || last?.type === 'text' && /\s$/.test(last.text)
    })) return object(block)
    if (simpleSlots.some(c => c.inlines.some(i => i.type === 'text' && i.code && (/[\n\[\]]/.test(i.text) || /^\s*$/.test(i.text)) || i.link && (/[<>\\\n]/.test(i.link.href) || /[\\\n]/.test(i.link.title ?? ''))))) return object(block)
    switch (block.type) {
      case 'paragraph': case 'heading': case 'quote': {
        if (block.type === 'quote' && block.citation) return object(block)
        if (!block.content.inlines.length) return object(block)
        const { content, type, ...meta } = block
        return `${blockHeader(meta)}${type === 'heading' ? '#'.repeat(block.level) + ' ' : type === 'quote' ? '> ' : ''}${inline(content).replace(/\n/g, type === 'quote' ? '\n> ' : '\n')}`
      }
      case 'list':
        if (block.items.some(i => inline(i.content).includes('\n') || !i.content.inlines.length)) return object(block)
        return `${blockHeader({ id: block.id })}${block.items.map((item, index) => `${block.ordered ? `${(block.start ?? 1) + index}.` : '-'} ${preferStandardFormatting ? '' : metadata('item', { id: item.id })}${inline(item.content)}`).join('\n')}`
      case 'table': {
        if (block.merges !== undefined || block.caption || block.headerEnabled === false || block.columns.some(c => /[|\n]/.test(inline(c.header) + c.id)) || block.rows.some(r => /[|\n]/.test(r.id) || Object.values(r.cells).some(c => /[|\n]/.test(inline(c))))) return object(block)
        const markers = { left: ':---', center: ':---:', right: '---:' }
        const separators = block.columns.map(c => c.textAlign ? markers[c.textAlign] : '---')
        const headers = block.columns.map(c => `${inline(c.header)}${preferStandardFormatting ? '' : ' ' + metadata('column', { id: c.id })}`)
        return `${blockHeader({ id: block.id })}| ${headers.join(' | ')} |\n| ${separators.join(' | ')} |\n${block.rows.map(r => `| ${block.columns.map((c, i) => `${!preferStandardFormatting && i === 0 ? metadata('row', { id: r.id }) : ''}${inline(r.cells[c.id]!)}`).join(' | ')} |`).join('\n')}`
      }
      case 'formula': {
        const { type: _type, latex, ...meta } = block
        const header = preferStandardFormatting && plainMath(block, true) ? '' : metadata('block', meta) + '\n'
        return header + `$$\n${latex}\n$$`
      }
      case 'code': return block.language === 'cw-object-v1' ? object(block) : `${metadata('block', { id: block.id })}\n${fence(block.code, block.language ?? '')}`
      case 'divider': return `${metadata('block', { id: block.id })}\n---`
      default: return object(block)
    }
  }).join('\n\n') + '\n'
}

/** Uses the same pinned Marked lexer as Tiptap Markdown, with product-owned
 * mapping. No ProseMirror JSON is saved; metadata never goes through HTML DOM.
 */
export function parseDocumentMarkdown(source: string, options: MarkdownOptions): MarkdownParseResult {
  const originalSource = source
  source = source.replace(/\r\n?/g, '\n')
  let location = 0
  try {
    const resources = emptyDocumentResources()
    const diagnostics: DocumentDiagnostic[] = []
    const recoverOpaque = new Set<string>()
    const extensions: TokenizerExtension[] = [
      { name: 'cwInline', level: 'inline', start: src => src.indexOf('<!--cw:inline '), tokenizer(src) {
        if (!src.startsWith('<!--cw:inline ')) return
        const end = src.indexOf('-->'), lineEnd = src.indexOf('\n')
        const raw = src.slice(0, end < 0 ? lineEnd < 0 ? src.length : lineEnd : end + 3)
        try {
          if (end < 0) return error('行内组件标记未闭合', raw)
          return { type: 'cwInline', raw, inline: documentInlineSchema.parse(commentJson(raw, 'inline')) }
        } catch (cause) {
          if (!options.recoverUnsupportedBlocks) return error(cause instanceof Error ? cause.message : String(cause), raw)
          return { type: 'cwInvalid', raw, message: cause instanceof Error ? cause.message : String(cause) }
        }
      } },
      {
        name: 'cwMeta', level: 'block', start: src => src.indexOf('<!--cw:block'),
        tokenizer(src) {
          if (!src.startsWith('<!--cw:block')) return
          const end = src.indexOf('-->')
          if (end < 0) {
            if (!options.recoverUnsupportedBlocks) return error('块标记未闭合', src)
            const lineEnd = src.indexOf('\n')
            return { type: 'cwInvalid', raw: lineEnd < 0 ? src : src.slice(0, lineEnd + 1), message: '块标记未闭合，源文已保留' }
          }
          const raw = src.slice(0, end + 3)
          try { return { type: 'cwMeta', raw, attrs: commentJson(raw, 'block') } }
          catch (cause) {
            if (!options.recoverUnsupportedBlocks) throw cause
            return { type: 'cwInvalid', raw, message: cause instanceof Error ? cause.message : String(cause) }
          }
        },
      },
      {
        name: 'cwFormula', level: 'block', start: src => { const m = /(?:^|\n)\$\$(?:[^\n]+?\$\$)?[ \t]*(?:\n|$)/.exec(src); return m ? m.index + (src[m.index] === '\n' ? 1 : 0) : undefined },
        tokenizer(src) {
          const single = /^\$\$([^\n]+?)\$\$[ \t]*(?:\n|$)/.exec(src)
          if (single) return { type: 'cwFormula', raw: single[0], latex: single[1] }
          if (!/^\$\$[ \t]*\n/.test(src)) return
          const match = /^\$\$[ \t]*\n([\s\S]*?)\n\$\$[ \t]*(?:\n|$)/.exec(src)
          if (!match) {
            if (!options.recoverUnsupportedBlocks) return error('独立公式未闭合', src)
            const end = src.indexOf('\n\n')
            return { type: 'cwInvalid', raw: end < 0 ? src : src.slice(0, end), message: '独立公式未闭合，源文已保留' }
          }
          return { type: 'cwFormula', raw: match[0], latex: match[1] }
        },
      },
      {
        name: 'cwMath', level: 'inline', start: src => src.indexOf('$'),
        tokenizer(src) {
          if (!src.startsWith('$')) return
          // A dollar without a paired math delimiter is ordinary prose, including prices.
          // A closing delimiter cannot touch a following digit ("$5 and $10").
          if (/^\$\s/.test(src)) return
          let end = 1
          for (; end < src.length; end++) { if (src[end] === '\\') end++; else if (src[end] === '$' || src[end] === '\n') break }
          if (src[end] !== '$') {
            if (/^\$\d/.test(src) || src.length === 1) return
            if (options.recoverUnsupportedBlocks) return { type: 'cwInvalid', raw: src.slice(0, end), message: '行内公式未闭合，源文已保留' }
            return error('行内公式未闭合', src)
          }
          if (/\s/.test(src[end - 1]!) || /\d/.test(src[end + 1] ?? '')) return
          let tail: ReturnType<typeof attributeTail>
          try { tail = attributeTail(src.slice(end + 1)) }
          catch (cause) {
            if (!options.recoverUnsupportedBlocks) throw cause
            const lineEnd = src.indexOf('\n')
            return { type: 'cwInvalid', raw: lineEnd < 0 ? src : src.slice(0, lineEnd), message: cause instanceof Error ? cause.message : String(cause) }
          }
          return { type: 'cwMath', raw: src.slice(0, end + 1 + tail.length), latex: src.slice(1, end), attrs: tail.attrs }
        },
      },
      {
        name: 'cwStyle', level: 'inline', start: src => src.indexOf('['),
        tokenizer(src) {
          if (!src.startsWith('[')) return
          let depth = 1
          for (let i = 1; i < src.length; i++) {
            if (src[i] === '\\') { i++; continue }
            if (src[i] === '[') depth++
            if (src[i] === ']') {
              depth--
              if (!depth) {
                let tail: ReturnType<typeof attributeTail>
                try { tail = attributeTail(src.slice(i + 1)) }
                catch (cause) {
                  if (!options.recoverUnsupportedBlocks) throw cause
                  const lineEnd = src.indexOf('\n')
                  return { type: 'cwInvalid', raw: lineEnd < 0 ? src : src.slice(0, lineEnd), message: cause instanceof Error ? cause.message : String(cause) }
                }
                if (!tail.length) return
                return { type: 'cwStyle', raw: src.slice(0, i + 1 + tail.length), text: src.slice(1, i), attrs: tail.attrs }
              }
            }
          }
        },
      },
    ]
    const lexer = new Marked({ gfm: true, extensions })
    const mathDescription = (latex: string, display = false): string => {
      try { return describeDocumentMath(parseDocumentMath(latex, undefined, display)) } catch (e) {
        if (e instanceof DocumentMathError) {
          const start = source.indexOf(latex, location)
          throw new SourceError(e.message, latex, start >= 0 ? start + e.offset : location)
        }
        throw e
      }
    }
    let links: TokensList['links'] = {}
    const lexInline = (src: string): Token[] => {
      const inlineLexer = new Lexer(lexer.defaults)
      inlineLexer.tokens.links = links
      return inlineLexer.inlineTokens(src)
    }
    const inlines = (tokens: Token[], style: Record<string, unknown> = {}, link?: { href: string; title?: string }): FlowInline[] => tokens.flatMap((token): FlowInline[] => {
      const t = token as Tokens.Generic
      switch (token.type) {
        case 'text': case 'escape': {
          if (t.tokens) return inlines(t.tokens as Token[], style, link)
          if (token.type === 'text' && (t.text as string).includes('{cw:')) return error('样式扩展没有合法的正文或公式目标', token.raw)
          return [{ type: 'text', text: decodeHTMLStrict((t.text as string).replace(/\n/g, ' ')), ...(Object.keys(style).length ? { style: documentTextStyleSchema.parse(style) } : {}), ...(link ? { link } : {}) }]
        }
        case 'br': return [{ type: 'text', text: '\n', ...(Object.keys(style).length ? { style: documentTextStyleSchema.parse(style) } : {}), ...(link ? { link } : {}) }]
        case 'strong': case 'em': case 'del': return inlines(t.tokens as Token[], { ...style, [token.type === 'strong' ? 'bold' : token.type === 'em' ? 'italic' : 'strike']: true }, link)
        case 'codespan': return [{ type: 'text', text: t.text as string, code: true, ...(Object.keys(style).length ? { style: documentTextStyleSchema.parse(style) } : {}), ...(link ? { link } : {}) }]
        case 'link':
          if (link) return error('禁止嵌套链接', token.raw)
          return inlines(t.tokens as Token[], style, { href: decodeHTMLStrict(t.href as string), ...(t.title !== null && t.title !== undefined ? { title: decodeHTMLStrict(t.title as string) } : {}) })
        case 'cwInline': return [documentInlineSchema.parse(t.inline)]
        case 'cwStyle': {
          const { rangeIds, ...attributes } = t.attrs as Record<string, unknown>
          const atoms = inlines(lexInline(t.text as string), { ...style, ...documentTextStyleSchema.parse(attributes) }, link)
          if (rangeIds !== undefined) {
            const ids = JSON.parse(String(rangeIds)) as string[]
            if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id)) return error('范围身份无效', token.raw)
            atoms.forEach(atom => { atom.rangeIds = [...new Set([...(atom.rangeIds ?? []), ...ids])] })
          }
          return atoms
        }
        case 'cwMath': {
          const { formulaId, accessibleText, ...mathStyle } = t.attrs as Record<string, unknown>
          // Text-only marks cannot be silently discarded around a formula.
          const resolvedStyle = documentMathStyleSchema.parse({...(style.fontSize!==undefined ? {fontSize:style.fontSize}:{}),...(style.color!==undefined ? {color:style.color}:{}),...mathStyle})
          const latex = t.latex as string
          const description = mathDescription(latex)
          return [{ type: 'math', formulaId: formulaId === undefined ? options.createId('formula') : formulaId as string, latex, accessibleText: accessibleText === undefined ? description : accessibleText as string, ...(Object.keys(resolvedStyle).length ? { style: resolvedStyle } : {}), ...(link ? { link } : {}) }]
        }
        case 'cwInvalid': return error(t.message as string, token.raw)
        default: return error(`不支持或位置不正确的行内内容：${token.type}`, token.raw)
      }
    })
    const text = (src: string) => normalizeDocumentText({ inlines: inlines(lexInline(src)) })
    const mergeResources = (extra: DocumentResources) => {
      for (const a of extra.assets) {
        const prior = resources.assets.find(p => p.assetId === a.assetId)
        if (prior && JSON.stringify(prior.source) !== JSON.stringify(a.source)) error('同一素材的来源冲突', a.assetId)
        if (!prior) resources.assets.push(a)
      }
      for (const c of extra.components) {
        const prior = resources.components.find(p => p.packageId === c.packageId && p.version === c.version)
        if (prior && JSON.stringify(prior.source) !== JSON.stringify(c.source)) error('同一组件包的来源冲突', c.packageId)
        if (!prior) resources.components.push(c)
      }
    }
    const idMarker = (src: string, kind: 'item' | 'row' | 'column'): { id: string; source: string } => {
      const re = new RegExp(`<!--cw:${kind}\\s+[\\s\\S]*?-->`)
      const match = re.exec(src)
      if (!match) return { id: options.createId(kind), source: src }
      const attrs = commentJson(match[0], kind)
      if (Object.keys(attrs).length !== 1 || typeof attrs.id !== 'string') return error('身份标记只接受 id', match[0])
      return { id: attrs.id, source: src.slice(0, match.index) + src.slice(match.index + match[0].length) }
    }
    const blocks: DocumentBlock[] = []
    const identities = new Set<string>()
    const sourceMap: MarkdownSourceMap = { blocks: [] }
    let pending: Record<string, unknown> | undefined
    let pendingStart: number | undefined
    let cursor = 0
    const tokens = lexer.lexer(source)
    links = tokens.links
    for (const token of tokens) {
      // Advance every consumed token, including metadata and whitespace. Searching
      // again can match a visible word inside the preceding identity marker.
      location = cursor
      if (source.slice(cursor, cursor + token.raw.length) !== token.raw) error('源文块位置无法对应，请检查格式', token.raw)
      cursor += token.raw.length
      const t = token as Tokens.Generic
      if (token.type === 'space' || token.type === 'def') continue
      const blockStart = pendingStart ?? location
      const resourceCounts = { assets: resources.assets.length, components: resources.components.length }
      try {
      if (token.type === 'cwMeta') {
        if (pending) error('一个块只能有一个元数据标记', token.raw)
        pending = t.attrs as Record<string, unknown>
        pendingStart = location
        continue
      }
      const meta = pending ?? {}; pending = undefined
      let value: unknown
      const common = { ...meta, id: meta.id === undefined ? options.createId('block') : meta.id }
      // Metadata can provide fields, but cannot override the semantic token type.
      if ('type' in meta) error('块元数据不能覆盖类型', token.raw)
      const bodyFields = ['content', 'items', 'columns', 'rows', 'code', 'language', 'latex', 'assetId', 'mediaKind', 'ordered']
      if (bodyFields.some(field => field in meta)) error('块标记不能包含由可见源文表达的正文字段', token.raw)
      switch (token.type) {
        case 'paragraph': case 'heading': case 'text': {
          const ts = t.tokens as Token[] | undefined
          if (ts?.length === 1 && ts[0]!.type === 'image') {
            const image = ts[0] as Tokens.Image
            const asset = options.resolveImage?.(image.href)
            if (!asset) error('图片尚未通过资源接入口准备', image.raw)
            mergeResources({ assets: [asset], components: [] })
            value = { ...common, type: 'media', assetId: asset.assetId, mediaKind: 'image', layout: 'content-width', altText: image.text, ...(image.title ? { caption: { inlines: [{ type: 'text', text: image.title }] } } : {}) }
          } else {
            value = { ...common, type: token.type === 'heading' ? 'heading' : 'paragraph', ...(token.type === 'heading' ? { level: t.depth } : {}), content: text(t.text as string) }
            if (token.type === 'heading' && meta.level !== undefined && meta.level !== t.depth) error('标题层级与源文不一致', token.raw)
          }
          break
        }
        case 'blockquote': {
          const child = (t.tokens as Token[]).filter(c => c.type !== 'space')
          if (child.length !== 1 || child[0]?.type !== 'paragraph') error('复杂引用需要 cw-object-v1 以保持块语义', token.raw)
          value = { ...common, type: 'quote', content: text((child[0] as Tokens.Paragraph).text) }; break
        }
        case 'list': {
          const list = token as Tokens.List
          const projected = options.target === 'file' ? projectMarkdownList(list) : null
          const items = (projected ?? list.items).map(item => {
            const info = idMarker(item.text, 'item')
            if (('task' in item && item.task) || lexer.lexer(info.source).some(c => !['paragraph', 'text', 'space'].includes(c.type))) error('此列表结构暂时不能可靠编辑，源文已保留', token.raw)
            return { id: info.id, content: text(info.source) }
          })
          value = { ...common, type: 'list', ordered: t.ordered,...(list.ordered && list.start!==1 ? {start:list.start}:{}), items }; break
        }
        case 'table': {
          const table = token as Tokens.Table
          const columns = table.header.map(c => {
            const info = idMarker(c.text, 'column')
            return { id: info.id, header: text(info.source.trimEnd()), ...(c.align && { textAlign: c.align }) }
          })
          const rows = table.rows.map(cells => {
            const info = idMarker(cells[0]!.text, 'row')
            return { id: info.id, cells: Object.fromEntries(cells.map((cell, i) => [columns[i]!.id, text(i === 0 ? info.source : cell.text)])) }
          })
          value = { ...common, type: 'table', columns, rows }; break
        }
        case 'cwFormula': {
          const latex = t.latex as string
          const description = mathDescription(latex, true)
          value = { ...common, type: 'formula', formulaId: meta.formulaId === undefined ? options.createId('formula') : meta.formulaId, accessibleText: meta.accessibleText === undefined ? description : meta.accessibleText, latex }; break
        }
        case 'code':
          if (/^ {0,3}(`{3,}|~{3,})/.test(token.raw)) {
            const opening = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)![1]!
            const closing = new RegExp(`\\n {0,3}${opening[0]}{${opening.length},}[ \\t]*(?:\\n)?$`)
            if (!closing.test(token.raw)) error('代码或对象围栏未闭合', token.raw)
          }
          if (t.lang === 'cw-object-v1') {
            if (Object.keys(meta).length) error('对象片段已包含完整身份，不接受额外块标记', token.raw)
            const object = documentObjectSchema.parse(JSON.parse(t.text as string))
            validateDocumentResources([object.block], object.resources, options.target)
            mergeResources(object.resources); value = object.block
          } else value = { ...common, type: 'code', code: t.text, ...(t.lang ? { language: t.lang } : {}) }
          break
        case 'hr': value = { ...common, type: 'divider' }; break
        case 'cwInvalid': error(t.message as string, token.raw)
        default: error(`未知源文块 ${token.type}，原文已保留`, token.raw)
      }
      const block = documentBlockSchema.parse(value)
      const mapped = { ...mapMarkdownBlock(token, block, location, lexInline), from: pendingStart ?? location }
      const blockIdentities = new Set<string>()
      const addIdentity = (id: string) => {
        if (identities.has(id) || blockIdentities.has(id)) error(`重复身份：${id}`, source.slice(blockStart, cursor))
        blockIdentities.add(id)
      }
      walkDocument([block], child => {
        addIdentity(child.id)
        if (child.type === 'formula') addIdentity(child.formulaId)
        if (child.type === 'list') child.items.forEach(item => addIdentity(item.id))
        if (child.type === 'table') { child.rows.forEach(row => addIdentity(row.id)); child.columns.forEach(column => addIdentity(column.id)) }
        for (const slot of documentTextSlots(child)) for (const atom of slot.content.inlines) if (atom.type === 'math') addIdentity(atom.formulaId)
      })
      blocks.push(block)
      sourceMap.blocks.push(mapped)
      blockIdentities.forEach(id => identities.add(id))
      pendingStart = undefined
      location += token.raw.length
      } catch (cause) {
        if (!options.recoverUnsupportedBlocks) throw cause
        resources.assets.length = resourceCounts.assets; resources.components.length = resourceCounts.components
        // A local unsupported fragment must not reparse the surrounding formal object fences as HTML.
        // Keep the fragment as source; known formal objects keep their original implementation.
        let prior: DocumentBlock | undefined
        if (options.target !== 'file' && token.type === 'code' && t.lang === 'cw-object-v1') {
          try {
            const id = (JSON.parse(t.text as string) as { block?: { id?: string } }).block?.id
            prior = options.previous?.document.content.blocks.find(block => block.id === id)
          } catch { /* The source fragment below remains available for repair. */ }
        }
        const block: DocumentBlock = prior ?? { id: options.createId('block'), type: 'code', language: 'markdown', code: source.slice(blockStart, cursor).replace(/\n+$/, '') }
        if (options.target !== 'file' && token.type === 'code' && t.lang === 'cw-object-v1' && !prior) recoverOpaque.add(block.id)
        if (prior && options.previous) mergeResources(resourcesForBlock(prior, options.previous.document.resources))
        blocks.push(block)
        sourceMap.blocks.push({ blockId: block.id, from: blockStart, to: cursor, keys: [], slots: [], rawSource: true })
        identities.add(block.id)
        const found = cause instanceof SourceError ? source.indexOf(cause.fragment, blockStart) : -1
        const start = cause instanceof SourceError && cause.absoluteOffset !== undefined ? cause.absoluteOffset
          : found >= blockStart && found < cursor ? found : blockStart
        const before = source.slice(0, start)
        diagnostics.push({ message: cause instanceof Error ? cause.message : String(cause), offset: start,
          endOffset: cause instanceof SourceError ? Math.min(cursor, start + Math.max(1, cause.fragment.length)) : cursor,
          line: before.split('\n').length, column: start - before.lastIndexOf('\n') })
        pending = undefined; pendingStart = undefined
      }
    }
    if (pending) {
      if (!options.recoverUnsupportedBlocks) error('块标记后缺少内容', '<!--cw:block')
      const start = pendingStart ?? location, before = source.slice(0, start)
      const block: DocumentBlock = { id: options.createId('block'), type: 'code', language: 'markdown', code: source.slice(start).replace(/\n+$/, '') }
      blocks.push(block)
      sourceMap.blocks.push({ blockId: block.id, from: start, to: source.length, keys: [], slots: [], rawSource: true })
      diagnostics.push({ message: '块标记后缺少内容，源文已保留', offset: start, endOffset: source.length,
        line: before.split('\n').length, column: start - before.lastIndexOf('\n') })
    }
    const content = documentContentSchema.parse({ blocks })
    validateDocumentResources(blocks, resources, options.target)
    // Source editors use the original UTF-16 indices, including CRLF pairs.
    const offsets: number[] = []; let originalOffset = 0
    for (let i = 0; i < source.length; i++) { offsets.push(originalOffset); if (originalSource[originalOffset] === '\r' && originalSource[originalOffset + 1] === '\n') originalOffset++; originalOffset++ }
    offsets.push(originalSource.length)
    for (const block of sourceMap.blocks) {
      block.from = offsets[block.from]!; block.to = offsets[block.to]!
      for (const slot of block.slots) { if (slot.from !== undefined) slot.from = offsets[slot.from]!; if (slot.to !== undefined) slot.to = offsets[slot.to]!; for (const unit of slot.units) { unit.from = offsets[unit.from]!; unit.to = offsets[unit.to]! } }
    }
    for (const issue of diagnostics) { issue.offset = offsets[issue.offset]!; issue.endOffset = offsets[issue.endOffset]! }
    const result = { status: 'valid' as const, source: originalSource, document: { content, resources }, sourceMap, diagnostics }
    if (options.previous) retainMarkdownIdentities(result, options.previous, recoverOpaque)
    return result
  } catch (e) {
    const found = e instanceof SourceError ? source.indexOf(e.fragment, Math.min(location, source.length)) : -1
    const normalizedOffset = Math.min(source.length, e instanceof SourceError && e.absoluteOffset !== undefined ? e.absoluteOffset : found >= 0 ? found : location)
    let offset = 0
    for (let n = 0; n < normalizedOffset; n++, offset++) if (originalSource[offset] === '\r' && originalSource[offset + 1] === '\n') offset++
    const before = source.slice(0, normalizedOffset)
    return { status: 'invalid', source: originalSource, diagnostics: [{ message: e instanceof Error ? e.message : '源文解析失败', offset, endOffset: Math.min(originalSource.length, offset + 1), line: before.split('\n').length, column: normalizedOffset - before.lastIndexOf('\n') }] }
  }
}
