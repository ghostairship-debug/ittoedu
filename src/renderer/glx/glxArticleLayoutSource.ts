import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { patchCompositionInlineStyle } from '../../shared/composition/inlineStyle'

type Span = { from: number; to: number }
type Element = HtmlSourceNode & { address: NonNullable<HtmlSourceNode['address']> }
type Placement = 'inline' | 'left' | 'right' | 'paper' | 'viewport' | 'sticky'
export type ArticleMedia = {
  kind: 'img' | 'video' | 'audio' | 'iframe'
  src: string; caption: string; alt: string; track: string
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
function readFigure(figure: Element) {
  const standalone = mediaTag.test(figure.name)
  const media = standalone ? [figure] : figure.children.filter(child => mediaTag.test(child.name) && child.address)
  if (media.length !== 1 || !standalone && !figure.contentSpan) return []
  const item = media[0] as Element
  const tracks = item.children.filter(addressable).filter(n => n.name === 'track' && ['captions', 'subtitles'].includes(n.attributes.kind))
  const caption = figure.children.find(child => child.name === 'figcaption')
  const position = style(figure, 'position'), side = style(figure, 'float')
  const kind = item.name as ArticleMedia['kind']
  const data: ArticleMedia = {
    kind, src: item.attributes.src ?? '', caption: text(caption), alt: item.attributes[kind === 'img' ? 'alt' : 'title'] ?? '',
    track: tracks[0]?.attributes.src ?? '', width: percent(style(figure, 'width'), 65),
    placement: position === 'fixed' ? 'viewport' : position === 'absolute' ? 'paper' : position === 'sticky' ? 'sticky'
      : side === 'left' || side === 'right' ? side : 'inline',
    x: percent(style(figure, 'left'), 0), y: percent(style(figure, 'top'), 0), behind: Number(style(figure, 'z-index')) < 0,
  }
  return [{ figure, item, tracks, caption, data, standalone, richCaption: !!caption?.children.some(child => child.kind !== 'text') }]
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
  const flow = root ? flattenHtmlSourceNodes([root]) : nodes
  const headings = flow.filter(addressable).filter(n => /^h[1-6]$/.test(n.name) && text(n).trim())
    .map(n => ({ from: n.address.from, level: Number(n.name[1]), title: text(n).trim() }))
  // An ordinary standalone image can acquire a caption without replacing its
  // attributes or handlers. A figure is not valid inside a paragraph/link.
  const figures = flow.filter(addressable).filter(n => n.name === 'figure' ||
    mediaTag.test(n.name) && /^(article|body|main|section|div|aside)$/.test(parents.get(n)?.name ?? '') &&
    !style(n, 'position') && !style(n, 'float')).flatMap(readFigure)
  const columns = parent && (style(parent, 'column-count') ?? style(parent, 'columns'))
  return { source, from, to, root, parent, headings, figures, columns, selectable }
}
export type ArticleLayout = ReturnType<typeof articleLayout>

export function articleParagraphs(layout: ArticleLayout, patch: Record<string, string>) {
  const { parent, source, from, to } = layout
  if (!layout.selectable || !parent) throw new Error('请重新选择要调整的段落。')
  const rows = parent.children.filter(addressable).filter(row => row.address.from >= from && row.address.to <= to &&
    /^(p|h[1-6]|li|blockquote)$/.test(row.name))
  if (!rows.length) throw new Error('请选择正文段落、标题或列表项。')
  return edit(source, ...rows.map(row => ({ type: 'style' as const, target: row.address, patch })))
}

function selection(layout: ArticleLayout) {
  if (!layout.selectable || !layout.parent) throw new Error('请重新选择同一区域内的连续段落。')
  if (/^(ul|ol|table|tbody|tr|dl|thead|tfoot)$/.test(layout.parent.name))
    throw new Error('请先选择完整的列表或表格，或用其前后的正文定位。')
}

export function articleColumns(layout: ArticleLayout, count: 1 | 2 | 3) {
  selection(layout)
  const { source, parent, from, to, columns } = layout
  const style = { columns: count === 1 ? null : '17em ' + count, 'column-gap': count === 1 ? null : '2em' }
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
  const anchored = placement === 'paper' || placement === 'viewport'
  return {
    'box-sizing': 'border-box', 'break-inside': 'avoid', width: width + '%', 'max-width': '100%',
    float: wrap ? placement : null,
    margin: wrap ? placement === 'left' ? '0 1em .75em 0' : '0 0 .75em 1em' : anchored ? '0' : '1em auto',
    position: anchored ? placement === 'paper' ? 'absolute' : 'fixed' : placement === 'sticky' ? 'sticky' : null,
    left: anchored ? Math.min(100 - width, x) + '%' : null,
    top: anchored ? y + '%' : placement === 'sticky' ? '1em' : null,
    'z-index': anchored ? behind ? '-1' : '2' : null,
  }
}

const responsive = '@media(max-width:38em){figure.reading-media{position:static!important;float:none!important;width:100%!important;margin:1em auto!important}}'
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
      : '<' + data.kind + src + ' controls preload="metadata" title="' + description + '" style="display:block;width:100%">' +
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
  if (!source.includes(responsive)) {
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    const head = nodes.find(n => n.name === 'head'), body = nodes.find(n => n.name === 'body')
    const at = head?.contentSpan?.to ?? body?.address?.from ?? body?.children.find(addressable)?.address.from
    if (at !== undefined) source = insert(source, at, '<style>' + responsive + '</style>')
  }
  return source
}

export function applyArticleMedia(layout: ArticleLayout, data: ArticleMedia, current?: ArticleFigure): string {
  const { source, from, to } = layout
  if (!current) {
    selection(layout)
    const placed = data.placement === 'left' || data.placement === 'right' ? from : to
    return articleStyles(layout, insert(source, placed, newFigure(data)), data)
  }
  const { figure, item, data: previous, tracks, caption: oldCaption } = current
  if (previous.kind !== data.kind || !layout.figures.includes(current)) throw new Error('请重新选择要调整的媒体。')
  if (current.standalone && (data.caption || data.placement !== previous.placement)) {
    const resized = edit(source, { type: 'style', target: item.address, patch: { 'max-width': '100%', width: '100%' } })
    const raw = resized.slice(item.address.from, item.address.to + resized.length - source.length)
    const wrapped = wrapFigure(data, raw)
    const updated = articleLayout(replace(source, item.address, wrapped), item.address.from, item.address.from + wrapped.length)
    const adopted = updated.figures.find(f => f.figure.address.from === item.address.from)
    if (!adopted || adopted.standalone) throw new Error('请在源码中调整这处嵌入内容。')
    return articleStyles(updated, applyArticleMedia(updated, data, adopted), data)
  }
  const commands: HtmlSourceEditLeafCommand[] = []
  const changes: Array<Span & { value: string }> = []
  const attrs: Record<string, string | null> = {}
  if (previous.src !== data.src) {
    attrs.src = data.src
    if (data.kind === 'img') attrs.srcset = null
    if (data.kind === 'iframe') attrs.srcdoc = null
  }
  if (data.alt !== previous.alt) attrs[data.kind === 'img' ? 'alt' : 'title'] = data.alt
  if (Object.keys(attrs).length) commands.push({ type: 'attributes', target: item.address, patch: attrs })
  const adjustLayout = data.width !== previous.width || data.placement !== previous.placement || data.x !== previous.x ||
      data.y !== previous.y || data.behind !== previous.behind
  if (adjustLayout) {
    const onlyWidth = data.placement === previous.placement && data.x === previous.x && data.y === previous.y && data.behind === previous.behind
    commands.push({ type: 'style', target: figure.address,
      patch: onlyWidth ? { width: data.width + '%', 'max-width': '100%' } : figureStyle(data) })
    if (!current.standalone && !figure.attributes.class?.split(/\s+/).includes('reading-media'))
      commands.push({ type: 'attributes', target: figure.address, patch: { class: [figure.attributes.class, 'reading-media'].filter(Boolean).join(' ') } })
  }
  if (data.caption !== previous.caption) {
    if (current.richCaption) throw new Error('题注含有链接或排版，请直接在原文中改字。')
    const end = figure.contentSpan!.to
    if (oldCaption?.contentSpan && data.caption) changes.push({ ...oldCaption.contentSpan, value: escapeHtmlText(data.caption) })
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
  return adjustLayout && !current.standalone ? articleStyles(layout, next, data) : next
}
