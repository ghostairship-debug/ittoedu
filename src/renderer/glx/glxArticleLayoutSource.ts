import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { patchCompositionInlineStyle } from '../../shared/composition/inlineStyle'

type Span = { from: number; to: number }
type Element = HtmlSourceNode & { address: NonNullable<HtmlSourceNode['address']> }
type Placement = 'inline' | 'wide' | 'full' | 'left' | 'right' | 'both' | 'paragraph' | 'paper' | 'viewport' | 'sticky'
export type ArticleMedia = {
  kind: 'img' | 'video' | 'audio' | 'iframe'
  src: string; caption: string; alt: string; track: string
  captionParts?: string[]
  title?: string
  width: number; placement: Placement; x: number; y: number; behind: boolean
}

const text = (node?: HtmlSourceNode) => node ? flattenHtmlSourceNodes([node]).map(item => item.value ?? '').join('') : ''
const attr = (value: string) => escapeHtmlAttribute(value, '"')
const addressable = (node: HtmlSourceNode): node is Element => !!node.address
const replace = (source: string, range: Span, next: string) => source.slice(0, range.from) + next + source.slice(range.to)
const insert = (source: string, offset: number, next: string) => replace(source, { from: offset, to: offset }, next)
const style = (node: HtmlSourceNode, property: string) => node.attributes.style?.split(';')
  .map(value => value.trim()).findLast(value => value.split(':')[0].trim().toLowerCase() === property)?.split(':')[1]?.trim()
const percent = (value: string | undefined, fallback: number) =>
  value && /^\d+(?:\.\d+)?%$/.test(value) ? parseFloat(value) : fallback

function edit(source: string, ...commands: HtmlSourceEditLeafCommand[]) {
  if (!commands.length) return source
  const result = applyHtmlSourceEdit(source, { type: 'batch', commands })
  if (!result.ok) throw new Error(result.message)
  return result.source
}

export function articleRef(owner: string, file: string) {
  const base = owner.split('/').slice(0, -1), parts = file.split('/')
  while (base.length && base[0] === parts[0]) { base.shift(); parts.shift() }
  return '../'.repeat(base.length) + parts.map(encodeURIComponent).join('/')
}

export function articleKind(path: string): ArticleMedia['kind'] | undefined {
  if (/\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/i.test(path)) return 'img'
  if (/\.(?:mp4|webm)$/i.test(path)) return 'video'
  if (/\.(?:mp3|wav|ogg|m4a)$/i.test(path)) return 'audio'
  if (/\.html?$/i.test(path)) return 'iframe'
}

const mediaTag = /^(img|video|audio|iframe)$/
function readFigure(figure: Element, parent?: HtmlSourceNode) {
  const standalone = mediaTag.test(figure.name)
  const media = standalone ? [figure] : figure.children.filter(child => mediaTag.test(child.name) && child.address)
  if (media.length !== 1 || !standalone && !figure.contentSpan) return []
  const item = media[0] as Element
  const tracks = item.children.filter(addressable).filter(n => n.name === 'track' && ['captions', 'subtitles'].includes(n.attributes.kind))
  const caption = figure.children.find(child => child.name === 'figcaption')
  const richCaption = !!caption?.children.some(child => child.kind !== 'text')
  const runs = richCaption ? flattenHtmlSourceNodes(caption!.children).filter(addressable).filter(n => n.kind === 'text') : []
  const position = style(figure, 'position'), side = style(figure, 'float')
  const anchor = parent?.name === 'div' && parent.attributes.class === 'reading-anchor' && parent.address && parent.contentSpan
    ? { address: parent.address, content: parent.contentSpan } : undefined
  const span = style(figure, '--reading-span')
  const kind = item.name as ArticleMedia['kind']
  const data: ArticleMedia = {
    kind, src: item.attributes.src ?? '', caption: text(caption),
    ...(runs.length && { captionParts: runs.map(n => n.value!) }),
    alt: item.attributes[kind === 'img' ? 'alt' : kind === 'iframe' ? 'title' : 'aria-label'] ?? '',
    ...((kind === 'video' || kind === 'audio') && { title: item.attributes.title ?? '' }),
    track: tracks[0]?.attributes.src ?? '', width: percent(style(figure, 'width'), 65),
    placement: anchor && style(figure, '--flow-bilateral') === '1' ? 'both'
      : span === 'wide' || span === 'full' ? span
      : position === 'fixed' ? 'viewport' : position === 'absolute' ? anchor ? 'paragraph' : 'paper' : position === 'sticky' ? 'sticky'
      : side === 'left' || side === 'right' ? side : 'inline',
    x: percent(style(figure, 'left'), 0), y: percent(style(figure, 'top'), 0), behind: Number(style(figure, 'z-index')) < 0,
  }
  return [{ figure, item, tracks, caption, data, standalone, anchor, richCaption, runs }]
}
export type ArticleFigure = ReturnType<typeof readFigure>[number]

/** Only select siblings in the original HTML. No DOM roundtrip or text matching. */
export function articleLayout(source: string, from: number, to: number) {
  const tree = inspectHtmlSource(source)
  const nodes = flattenHtmlSourceNodes(tree.roots)
  const parents = new Map<HtmlSourceNode, HtmlSourceNode>()
  for (const node of nodes) for (const child of node.children) parents.set(child, node)
  const first = nodes.find(n => n.address?.from === from)
  const parent = first && parents.get(first)
  const selectable = !!parent && parent.children.some(n => n.address?.to === to) && to > from
  const ancestors: HtmlSourceNode[] = []
  for (let n = parent; n; n = parents.get(n)) ancestors.push(n)
  const root = ancestors.find(n => /^(article|main)$/.test(n.name)) ?? ancestors.find(n => n.name === 'body')
  // Place a spanning figure outside a narrow column group or grid. Expanding
  // the media inside a side column would run it off the edge of the page.
  const sectionEnd = root && ancestors[ancestors.indexOf(root) - 1]?.address?.to
  const flow = root ? flattenHtmlSourceNodes([root]) : nodes
  const headings = flow.filter(addressable).filter(n => /^h[1-6]$/.test(n.name) && text(n).trim())
    .map(n => ({ from: n.address.from, level: Number(n.name[1]), title: text(n).trim() }))
  // An ordinary standalone image can acquire a caption without replacing its
  // attributes or handlers. A figure is not valid inside a paragraph/link.
  const figures = flow.filter(addressable).filter(n => n.name === 'figure' ||
    mediaTag.test(n.name) && /^(article|body|main|section|div|aside)$/.test(parents.get(n)?.name ?? '') &&
    !style(n, 'position') && !style(n, 'float')).flatMap(n => readFigure(n, parents.get(n)))
  const columns = parent && (style(parent, 'column-count') ?? style(parent, 'columns'))
  const writingMode = first && style(first, 'writing-mode')
  const paragraphKind: ParagraphKind = parent?.name === 'ul' || parent?.name === 'ol' ? parent.name :
    first && /^(h[1-6]|blockquote)$/.test(first.name) ? first.name as ParagraphKind : 'p'
  return { source, from, to, root, sectionEnd, parent, headings, figures, columns, selectable, writingMode, paragraphKind }
}
export type ArticleLayout = ReturnType<typeof articleLayout>

function paragraphRows(layout: ArticleLayout) {
  const { parent, source, from, to } = layout
  if (!layout.selectable || !parent) throw new Error('请重新选择要调整的段落。')
  const rows = parent.children.filter(addressable).filter(row => row.address.from >= from && row.address.to <= to)
  if (!rows.length || rows.some(row => !/^(p|h[1-6]|li|blockquote)$/.test(row.name)))
    throw new Error('请选择正文段落、标题或列表项。')
  return { parent, source, rows }
}

export function articleParagraphs(layout: ArticleLayout, patch: Record<string, string>) {
  const { source, rows } = paragraphRows(layout)
  return edit(source, ...rows.map(row => ({ type: 'style' as const, target: row.address, patch })))
}

export type ParagraphKind = 'p' | 'blockquote' | 'ul' | 'ol' | 'table' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'

/** Change only the enclosing tags. Inline links, notes, math and gaps belong to the original paragraphs. */
export function articleStructure(layout: ArticleLayout, kind: ParagraphKind) {
  const { source, parent, rows } = paragraphRows(layout)
  const list = kind === 'ul' || kind === 'ol'
  const inList = parent.name === 'ul' || parent.name === 'ol'
  if (inList && kind === parent.name) return source
  const tag = list ? 'li' : kind === 'table' ? 'td' : kind
  let at = layout.from, body = ''
  for (const row of rows) {
    if (tag !== 'li' && tag !== 'td' && tag !== 'blockquote' &&
        row.children.some(n => /^(p|h[1-6]|div|ul|ol|table|blockquote|figure|section|article)$/.test(n.name)))
      throw new Error('该项含有嵌套段落，请单独选择内部段落。')
    const { from, to } = row.address
    const raw = source.slice(from, row.contentSpan?.to ?? to)
    const renamed = raw.replace(/^<[^\s/>]+/, '<' + tag) + '</' + tag + '>'
    body += source.slice(at, from) + (kind === 'table' ? '<tr style="border:1px solid currentColor">' + renamed + '</tr>' : renamed)
    at = to
  }
  if (kind === 'table') body = '<table style="border-collapse:collapse;width:100%"><tbody>' + body + '</tbody></table>'
  const result = list ? '<' + kind + '>' + body + '</' + kind + '>' : body
  if (!inList) return replace(source, layout, result)
  // Keep unselected items in their own lists. A split must not duplicate an author's id.
  if (!parent.address || !parent.contentSpan) throw new Error('请先补全列表结束标签。')
  const items = parent.children.filter(addressable).filter(n => n.name === 'li')
  const before = items.some(n => n.address.to <= layout.from)
  const suffix = items.findIndex(n => n.address.from >= layout.to)
  const after = suffix >= 0
  const open = source.slice(parent.address.from, parent.contentSpan.from)
  const close = source.slice(parent.contentSpan.to, parent.address.to)
  const left = source.slice(parent.contentSpan.from, layout.from)
  const right = source.slice(layout.to, parent.contentSpan.to)
  if (!before && !after) {
    const outer = list ? kind : 'div'
    if (!list && !Object.keys(parent.attributes).length) return replace(source, parent.address, left + result + right)
    return replace(source, parent.address, open.replace(/^<[^\s/>]+/, '<' + outer) + left + body + right + '</' + outer + '>')
  }
  const listOpen = (index: number, continuation: boolean) => {
    const patch: Record<string, string | null> = {}
    if (continuation && parent.attributes.id) patch.id = null
    if (parent.name === 'ol') {
      const reverse = Object.hasOwn(parent.attributes, 'reversed')
      let ordinal = parseInt(parent.attributes.start, 10)
      if (!Number.isFinite(ordinal)) ordinal = reverse ? items.length : 1
      for (const item of items.slice(0, index)) {
        const explicit = parseInt(item.attributes.value, 10)
        ordinal = (Number.isFinite(explicit) ? explicit : ordinal) + (reverse ? -1 : 1)
      }
      if (index || reverse) patch.start = String(ordinal)
    }
    if (!Object.keys(patch).length) return open
    const target = { kind: 'element' as const, from: 0, to: open.length + close.length }
    return edit(open + close, { type: 'attributes', target, patch }).slice(0, -close.length)
  }
  return replace(source, parent.address, (before ? listOpen(0, false) + left + close : left) + result +
    (after ? listOpen(suffix, before) + right + close : right))
}

function selection(layout: ArticleLayout) {
  if (!layout.selectable || !layout.parent) throw new Error('请重新选择同一区域内的连续段落。')
  if (/^(ul|ol|table|tbody|tr|dl|thead|tfoot)$/.test(layout.parent.name))
    throw new Error('请先选择完整的列表或表格，或用其前后的正文定位。')
}

export function articleColumns(layout: ArticleLayout, count: 1 | 2 | 3) {
  selection(layout)
  const { source, parent, from, to, columns } = layout
  const style = { columns: count === 1 ? null : '14em ' + count, 'column-gap': count === 1 ? null : '2em' }
  if (columns && parent?.address) {
    const patch = { ...style, 'column-width': null, 'column-count': null }
    if (count === 1 && parent.name === 'div' && parent.contentSpan && Object.keys(parent.attributes).length === 1 &&
        !patchCompositionInlineStyle(parent.attributes.style, patch).trim())
      return replace(source, parent.address, source.slice(parent.contentSpan.from, parent.contentSpan.to))
    return edit(source, { type: 'style', target: parent.address, patch })
  }
  if (count === 1) return source
  return replace(source, layout, '<div style="' + patchCompositionInlineStyle('', style) + '">' + source.slice(from, to) + '</div>')
}

export function articleWidth(layout: ArticleLayout, width: '36rem' | '48rem' | '72rem' | 'none') {
  const { source, root } = layout
  if (!root) throw new Error('请先选择正文段落。')
  const patch = { 'max-width': width, 'margin-inline': 'auto', 'box-sizing': 'border-box', width: '100%' }
  if (root.address) return edit(source, { type: 'style', target: root.address, patch })
  // A source fragment has an implicit body. Expose that existing body without
  // serializing or nesting the author's text, scripts and controls.
  const children = root.children.filter(addressable)
  if (!children.length) throw new Error('请先选择正文段落。')
  const start = children[0].address.from, end = children.at(-1)!.address.to
  return insert(insert(source, end, '</body>'), start, '<body style="' + patchCompositionInlineStyle('', patch) + '">')
}

function figureStyle(data: ArticleMedia) {
  const { width, placement, behind, x, y } = data
  const wrap = placement === 'left' || placement === 'right'
  const anchored = placement === 'paper' || placement === 'viewport' || placement === 'paragraph'
  const span = placement === 'wide' ? 'min(72rem, 100vw - 2rem)' : placement === 'full' ? '100vw' : null
  return {
    'box-sizing': 'border-box', 'break-inside': 'avoid', width: width + '%',
    'max-width': span ?? '100%', 'min-width': span, 'column-span': span ? 'all' : null,
    '--reading-span': span ? placement : null, '--flow-bilateral': placement === 'both' ? '1' : null,
    float: wrap ? placement : null,
    margin: span ? '1em calc((100% - ' + span + ') / 2)' : placement === 'both' ? '0 auto' :
      wrap ? placement === 'left' ? '0 1em .75em 0' : '0 0 .75em 1em' : anchored ? '0' : '1em auto',
    position: anchored ? placement === 'viewport' ? 'fixed' : 'absolute' : placement === 'sticky' ? 'sticky' : null,
    left: anchored ? Math.min(100 - width, x) + '%' : null,
    top: anchored ? y + '%' : placement === 'sticky' ? '1em' : null,
    'z-index': anchored ? behind ? '-1' : '2' : null,
  }
}

const responsive = '@media(max-width:38em){figure.reading-media{position:static!important;float:none!important;width:100%!important;margin:1em auto!important}}'
const narrowSpan = '@media(max-width:38em){figure.reading-media[style*="--reading-span"]{min-width:0!important;max-width:100%!important}}'
function track(src: string) {
  return src ? '<track kind="captions" srclang="zh" label="中文字幕" src="' + attr(src) + '" default>' : ''
}
function caption(value: string) {
  return value ? '<figcaption>' + escapeHtmlText(value) + '</figcaption>' : ''
}
function wrapFigure(data: ArticleMedia, media: string) {
  return '<figure class="reading-media" style="' + patchCompositionInlineStyle('', figureStyle(data)) + '">' +
    media + caption(data.caption) + '</figure>'
}
function newFigure(data: ArticleMedia) {
  if (!data.src) throw new Error('请选择要放入的原件。')
  const src = ' src="' + attr(data.src) + '"', description = attr(data.alt)
  const media = data.kind === 'img'
    ? '<img' + src + ' alt="' + description + '" style="display:block;width:100%;height:auto">'
    : data.kind === 'iframe'
      ? '<iframe' + src + ' title="' + description + '" style="display:block;width:100%;aspect-ratio:16/9;border:0"></iframe>'
      : '<' + data.kind + src + ' controls preload="metadata"' + (description ? ' aria-label="' + description + '"' : '') +
        (data.title ? ' title="' + attr(data.title) + '"' : '') + ' style="display:block;width:100%">' +
        track(data.track) + '</' + data.kind + '>'
  return wrapFigure(data, media)
}

function articleStyles({ root }: ArticleLayout, source: string, data: ArticleMedia) {
  if (root?.address && (data.placement === 'paper' || data.placement === 'viewport' && data.behind)) {
    const updated = flattenHtmlSourceNodes(inspectHtmlSource(source).roots).find(n => n.address?.from === root.address?.from)
    if (!updated?.address) throw new Error('请重新选择正文区域。')
    const patch = {
      ...(data.placement === 'paper' && (!style(root, 'position') || style(root, 'position') === 'static') && { position: 'relative' }),
      ...(data.behind && { isolation: 'isolate' }),
    }
    if (Object.keys(patch).length) source = edit(source, { type: 'style', target: updated.address, patch })
  }
  const css = (source.includes(responsive) ? '' : responsive) +
    (source.includes('--reading-span') && !source.includes(narrowSpan) ? narrowSpan : '')
  if (css) {
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    const head = nodes.find(n => n.name === 'head'), body = nodes.find(n => n.name === 'body')
    const at = head?.contentSpan?.to ?? body?.address?.from ?? body?.children.find(addressable)?.address.from
    if (at !== undefined) source = insert(source, at, '<style>' + css + '</style>')
  }
  return source
}

// The actual paragraph and figure travel together. No secondary copy of the
// text, remembered screen coordinates or external lookup by paragraph name.
const anchorOpen = '<div class="reading-anchor" style="position: relative; isolation: isolate;">'
const follows = (p: Placement) => p === 'both' || p === 'paragraph'
function place(layout: ArticleLayout, raw: string, placement: Placement, current?: ArticleFigure, move = false) {
  const { source, from, to } = layout
  const anchor = current?.anchor
  const before = placement === 'left' || placement === 'right'
  const across = placement === 'wide' || placement === 'full'
  const wrap = (text: string) => follows(placement) ? anchorOpen + raw + text + '</div>' :
    before ? raw + text : text + raw
  if (!current && across) return insert(source, layout.sectionEnd ?? to, raw)
  if (!current) return replace(source, layout, wrap(source.slice(from, to)))
  const figure = current.figure.address
  const wasAcross = current.data.placement === 'wide' || current.data.placement === 'full'
  const wasBefore = current.data.placement === 'left' || current.data.placement === 'right'
  const relocate = move || across !== wasAcross || before && current.data.placement === 'inline' || wasBefore && placement === 'inline'
  if (!relocate && follows(placement) === !!anchor) return replace(source, figure, raw)
  // Only unwrap the neutral container we made. Keep any author additions.
  const unwrap = anchor && source.slice(anchor.address.from, anchor.content.from) === anchorOpen &&
    source.slice(anchor.content.to, anchor.address.to) === '</div>' &&
    !source.slice(anchor.content.from, figure.from).trim() &&
    !source.slice(figure.to, anchor.content.to).includes('<figure')
  const old = unwrap ? anchor.address : figure
  const rest = unwrap ? source.slice(anchor.content.from, figure.from) + source.slice(figure.to, anchor.content.to) : ''
  if (across) {
    const at = layout.sectionEnd ?? to
    return old.to <= at ? replace(insert(source, at, raw), old, rest) : insert(replace(source, old, rest), at, raw)
  }
  if (anchor && !follows(placement) && !move) return replace(source, old, wrap(rest))
  selection(layout)
  if (old.from < to && from < old.to) {
    if (anchor && from >= anchor.content.from && to <= anchor.content.to) return replace(source, figure, raw)
    throw new Error('请在图片外选择要跟随的正文段落。')
  }
  const selected = wrap(source.slice(from, to))
  return old.from < from ? replace(replace(source, layout, selected), old, rest) :
    replace(replace(source, old, rest), layout, selected)
}

export function applyArticleMedia(layout: ArticleLayout, data: ArticleMedia, current?: ArticleFigure, move = false): string {
  const { source } = layout
  if (!current) {
    selection(layout)
    return articleStyles(layout, place(layout, newFigure(data), data.placement), data)
  }
  const { figure, item, data: previous, tracks, caption: oldCaption } = current
  if (previous.kind !== data.kind || !layout.figures.includes(current)) throw new Error('请重新选择要调整的媒体。')
  const wrap = current.standalone && (!!data.caption || data.placement !== previous.placement)
  const commands: HtmlSourceEditLeafCommand[] = []
  const changes: Array<Span & { value: string }> = []
  const attrs: Record<string, string | null> = {}
  if (previous.src !== data.src) {
    attrs.src = data.src
    if (data.kind === 'img') attrs.srcset = null
    if (data.kind === 'iframe') attrs.srcdoc = null
  }
  if (data.alt !== previous.alt) {
    if (data.kind === 'img') attrs.alt = data.alt
    else attrs[data.kind === 'iframe' ? 'title' : 'aria-label'] = data.alt || null
  }
  if (data.title !== previous.title) attrs.title = data.title || null
  if (Object.keys(attrs).length) commands.push({ type: 'attributes', target: item.address, patch: attrs })
  const adjustLayout = data.width !== previous.width || data.placement !== previous.placement || data.x !== previous.x ||
      data.y !== previous.y || data.behind !== previous.behind
  if (wrap) {
    commands.push({ type: 'style', target: item.address, patch: { 'max-width': '100%', width: '100%' } })
  } else if (adjustLayout) {
    const onlyWidth = data.placement === previous.placement && data.x === previous.x && data.y === previous.y && data.behind === previous.behind
    commands.push({ type: 'style', target: figure.address,
      patch: onlyWidth ? { width: data.width + '%', 'max-width': '100%' } : figureStyle(data) })
    if (!current.standalone && !figure.attributes.class?.split(/\s+/).includes('reading-media'))
      commands.push({ type: 'attributes', target: figure.address, patch: { class: [figure.attributes.class, 'reading-media'].filter(Boolean).join(' ') } })
  }
  if (data.captionParts) {
    current.runs.forEach((run, i) => {
      const value = data.captionParts![i]
      if (value !== run.value) changes.push({ ...run.address, value: escapeHtmlText(value) })
    })
  } else if (!wrap && data.caption !== previous.caption) {
    const end = figure.contentSpan!.to
    if (current.richCaption && oldCaption?.contentSpan) {
      const at = oldCaption.contentSpan.to
      changes.push({ from: at, to: at, value: escapeHtmlText(data.caption) })
    } else if (oldCaption?.contentSpan && data.caption) changes.push({ ...oldCaption.contentSpan, value: escapeHtmlText(data.caption) })
    else changes.push({ ...oldCaption?.address ?? { from: end, to: end }, value: caption(data.caption) })
  }
  if (data.track !== previous.track) {
    if (tracks.length > 1 || !item.contentSpan) throw new Error('请在源码中调整多条字幕。')
    const end = item.contentSpan.to
    if (tracks[0] && data.track) commands.push({ type: 'attributes', target: tracks[0].address, patch: { src: data.track } })
    else changes.push({ ...tracks[0]?.address ?? { from: end, to: end }, value: track(data.track) })
  }
  // Apply child edits first, then re-resolve the enclosing opening tags by
  // their unchanged start offsets. Nested markup and authored scripts survive.
  let next = source
  for (const change of changes.sort((a, b) => b.from - a.from)) next = replace(next, change, change.value)
  if (changes.length && commands.length) {
    const updated = flattenHtmlSourceNodes(inspectHtmlSource(next).roots)
    for (const command of commands) {
      const at = changes.reduce((offset, change) => offset + (change.to <= command.target.from
        ? change.value.length - (change.to - change.from) : 0), command.target.from)
      const node = updated.find(n => n.address?.from === at)
      if (!node?.address) throw new Error('请重新定位此处媒体。')
      command.target = node.address
    }
  }
  next = edit(next, ...commands)
  if (!wrap && !adjustLayout && !move) return next
  if (!wrap && current.standalone) return next
  const raw = next.slice(figure.address.from, figure.address.to + next.length - source.length)
  return articleStyles(layout, place(layout, wrap ? wrapFigure(data, raw) : raw, data.placement, current, move), data)
}
