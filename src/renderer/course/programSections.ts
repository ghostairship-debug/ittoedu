import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { readGlxTrialFigure } from '../documentFiles/html/glxTrialFigure'

/** Source spans are transient, valid only against the inspected HTML. */
export interface ProgramChapter {
  start: number
  end: number
  group: string
  index: number
  depth: number
}

export interface ProgramSection {
  id: string
  title: string
  kind: 'section' | 'trial'
  texts: string[]
  detail?: string
  stable?: boolean
  chapter?: ProgramChapter
  location: { elementId?: string; tag?: string; text?: string; index?: number }
}

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node
type Destination = Pick<ProgramSection, 'id' | 'location'>
const clean = (value: string) => value.replace(/\s+/g, ' ').trim()
const attr = (node: Element, key: string) => node.attrs.find(a => a.name === key)?.value
const ignored = (node: Element) => /^(head|script|style|template|noscript|nav|footer)$/.test(node.tagName)
  || attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true'
  || /(?:^|;)\s*display\s*:\s*none\b/i.test(attr(node, 'style') ?? '')

function* elements(node: DefaultTreeAdapterTypes.ParentNode): Generator<Element> {
  for (const child of node.childNodes) {
    if (!('tagName' in child)) continue
    yield child
    yield* elements(child)
  }
}

function content(node: Node): string {
  if ('value' in node) return node.value
  return 'tagName' in node && !ignored(node) ? node.childNodes.map(content).join('') : ''
}

function trialEntry(html: string, node: Element, target: Destination): ProgramSection | undefined {
  const source = node.tagName === 'iframe' ? attr(node, 'srcdoc') : html
  if (!source?.includes('data-trial-table')) return
  const trial = readGlxTrialFigure(source, '')
  if (!trial) return
  const table = [...elements(parse(source))].find(el => el.tagName === 'table' && attr(el, 'id') === trial.id)
  if (!table) return
  const rows = [...elements(table)].filter(el => el.tagName === 'tr' && !ignored(el))
    .map(row => row.childNodes.map(cell => clean(content(cell))).filter(Boolean).join(' '))
    .filter(Boolean).map(row => '原表 · ' + row)
  const detail = `${trial.source} · 输入 ${trial.input} · 原值 ${trial.original}`
    + (trial.value === trial.original ? '' : ` · 开场 ${trial.value}`)
  return {
    ...target, id: target.id || 'trial:' + trial.id, kind: 'trial', title: 'Excel 试算 · ' + trial.label, detail,
    texts: [trial.label, detail, attr(node, 'title') ?? '', ...rows].filter(Boolean),
  }
}

/** Derive navigation from this source revision only. Tag ordinals include hidden
 * and peripheral elements because the mounted document counts them too. */
export function programSections(html: string): ProgramSection[] {
  const doc = parse(html, { sourceCodeLocationInfo: /<(?:section|article)\b/i.test(html) })
  const counts = new Map<string, number>(), ordinal = new Map<Element, number>()
  const ids = new Map<string, Element | null>()
  let main: Element | undefined
  for (const node of elements(doc)) {
    const index = counts.get(node.tagName) ?? 0, id = attr(node, 'id')
    ordinal.set(node, index)
    counts.set(node.tagName, index + 1)
    if (id) ids.set(id, ids.has(id) ? null : node)
    if (node.tagName === 'main' || attr(node, 'role') === 'main') main ??= node
  }
  function destination(node: Element, text?: string): Destination {
    const tag = node.tagName, index = ordinal.get(node)!, id = attr(node, 'id')
    const elementId = id && ids.get(id) === node ? id : undefined
    return {
      id: elementId ? 'id:' + elementId : '',
      location: { tag, index, ...(elementId && { elementId }), ...(text && { text }) },
    }
  }

  const result: ProgramSection[] = []
  let current: ProgramSection | undefined, paragraph = ''
  function flush() {
    const text = clean(paragraph)
    if (text) current?.texts.push(text)
    paragraph = ''
  }
  function visit(node: Node, area?: { item: ProgramSection; hasHeading: boolean }) {
    if ('value' in node) { paragraph += node.value; return }
    if (!('tagName' in node) || ignored(node)) return
    const tag = node.tagName, role = attr(node, 'role')
    if (tag === 'iframe' || (tag === 'figure' && attr(node, 'data-trial-table'))) {
      const trial = trialEntry(html, node, destination(node))
      if (trial) result.push(trial)
      return
    }
    if (tag === 'section' || tag === 'article' || role === 'region') {
      flush()
      const previous = current
      const labelled = (attr(node, 'aria-labelledby') ?? '').split(/\s+/).map(id => ids.get(id))
        .map(el => el ? content(el) : '').join(' ')
      const title = clean(labelled) || clean(attr(node, 'aria-label') || attr(node, 'title') || attr(node, 'id') || '')
      current = { ...destination(node), title, kind: 'section', texts: [] }
      // A heading alone does not own subsequent paragraphs. Only a complete
      // section or article can take its children with it, including a nested
      // chapter. Never rearrange inline scripts or the stylesheet cascade.
      const span = node.sourceCodeLocation, parent = node.parentNode
      if (span?.endTag && parent && 'tagName' in parent && (tag === 'section' || tag === 'article')
        && !/<(?:script|style|link)\b/i.test(html.slice(span.startOffset, span.endOffset))) {
        const siblings = parent.childNodes.filter(child => 'tagName' in child)
        let depth = 1
        for (let ancestor: Element = parent; ancestor.tagName !== 'body' && ancestor.parentNode && 'tagName' in ancestor.parentNode; ancestor = ancestor.parentNode) depth++
        current.chapter = { start: span.startOffset, end: span.endOffset, index: siblings.indexOf(node), depth,
          group: tag + ':' + parent.tagName + ':' + ordinal.get(parent) }
      }
      result.push(current)
      const region = { item: current, hasHeading: false }
      for (const child of node.childNodes) visit(child, region)
      flush()
      current = previous
      return
    }
    if (/^h[1-6]$/.test(tag) || role === 'heading') {
      flush()
      const title = clean(content(node))
      if (!title) return
      const target = destination(node, title)
      // A named region and its first heading describe the same destination.
      if (area && !area.hasHeading) {
        area.hasHeading = true
        current = area.item
        if (!current.location.elementId || target.location.elementId) Object.assign(current, target)
        current.title = title
      } else {
        current = { ...target, title, kind: 'section', texts: [] }
        result.push(current)
      }
      current.texts.push(title)
      return
    }
    const block = /^(p|div|li|tr|br|blockquote|header|aside|main|button)$/.test(tag)
    if (block) flush()
    for (const child of node.childNodes) visit(child, area)
    if (block) flush()
  }
  for (const child of (main ?? doc).childNodes) visit(child)
  flush()
  // Bookmarks must survive an insertion before the destination. A repeated
  // unnamed heading or copied trial is addressable only in this revision.
  const items = result.filter(item => item.title)
  const occurrences = new Map<string, number>()
  for (const item of items) {
    item.id ||= 'heading:' + item.title
    occurrences.set(item.id, (occurrences.get(item.id) ?? 0) + 1)
  }
  for (const item of items) {
    if (occurrences.get(item.id) === 1) continue
    item.id = `position:${item.location.tag}:${item.location.index}`
    item.stable = false
  }
  const groups = new Map<string, number>()
  for (const item of items) if (item.chapter) groups.set(item.chapter.group, (groups.get(item.chapter.group) ?? 0) + 1)
  for (const item of items) if (item.chapter && groups.get(item.chapter.group) === 1) delete item.chapter
  return items
}
