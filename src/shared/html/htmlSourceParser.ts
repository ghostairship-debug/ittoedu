import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes, type Token, type TreeAdapter, type TreeAdapterTypeMap } from 'parse5'
import { scanHtmlSource } from './htmlSourceScanner'

// Release long per-character tokenizer chains. parse5 delivers whitespace
// separately, even in scripts. Cloning every word can mean tens of thousands
// of structured serializations just to read one ordinary program.
const longRun = 1024
const flatten = (text: string) => text.length < longRun ? text : structuredClone(text)
export const htmlSourceTreeAdapter: typeof defaultTreeAdapter = {
  ...defaultTreeAdapter,
  insertText(parent, text) { defaultTreeAdapter.insertText(parent, flatten(text)) },
  insertTextBefore(parent, text, reference) { defaultTreeAdapter.insertTextBefore(parent, flatten(text), reference) },
}

export function parseHtmlSourceDocument(source: string) {
  return parseHtmlSourceWithAdapter(source, htmlSourceTreeAdapter)
}

/** The first HTML base with href applies to the whole document. Template
 * contents have a separate fragment and do not participate in this search. */
export function htmlBaseHref(document: DefaultTreeAdapterTypes.Document): string | undefined {
  function visit(node: DefaultTreeAdapterTypes.Node): string | undefined {
    if ('tagName' in node && node.tagName === 'base' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const href = node.attrs.find(attr => attr.name === 'href')
      if (href) return href.value
    }
    if ('childNodes' in node) for (const child of node.childNodes) {
      const value = visit(child)
      if (value !== undefined) return value
    }
  }
  return visit(document)
}

// A selection projects the same source into several panels. A frame update
// then compares it with the next version. Share those two read-only trees
// without pinning either document or its embedded assets after the operation.
// Call parseHtmlSourceDocument directly when a caller needs its own tree.
type Read = { source: string; document: ReturnType<typeof parseHtmlSourceDocument> }
const recent: WeakRef<Read>[] = []
export function readHtmlSourceDocument(source: string) {
  for (const ref of recent) {
    const hit = ref.deref()
    if (hit?.source === source) return hit.document
  }
  const document = parseHtmlSourceDocument(source)
  recent.unshift(new WeakRef({ source, document }))
  if (recent.length > 2) recent.pop()
  return document
}

/** Embedded resources can cost parse5 a string allocation per character.
 * Shorten long raw lines and unescaped media data URLs for tokenization.
 * Return the real text and original UTF-16 locations to both DOM adapters. */
export function parseHtmlSourceWithAdapter<T extends TreeAdapterTypeMap>(source: string, treeAdapter: TreeAdapter<T>): T['document'] {
  // TextDriver retains the UTF-8 BOM for lossless save. A browser consumes
  // it before parsing. A space at the same offset keeps parse5 in the
  // initial insertion mode and preserves every address in the source.
  if (source.charCodeAt(0) === 0xfeff) source = ' ' + source.slice(1)
  const original = () => parse(source, { sourceCodeLocationInfo: true, treeAdapter })
  const minimum = 128 * 1024
  if (source.length < minimum) return original()
  const pieces: string[] = []
  const cuts: { at: number; removed: number }[] = []
  const bodies = new Map<number, { end: number; tag: string; text: string }>()
  const media = new Map<number, { tag: string; name: string; value: string }>()
  let copied = 0, removed = 0
  function shorten(from: number, end: number) {
    pieces.push(source.slice(copied, from), 'x')
    copied = end
    removed += end - from - 1
    cuts.push({ at: end - removed, removed })
  }
  for (const { rawKind, span, name, attributes } of scanHtmlSource(source).tokens) {
    if (attributes && span.end - span.start >= minimum &&
        (name === 'img' || name === 'audio' || name === 'video' || name === 'source')) {
      for (const attr of attributes) {
        const value = attr.valueSpan
        if (!attr.quote || !value || value.end - value.start < minimum ||
            (attr.name !== 'src' && attr.name !== 'poster')) continue
        const text = source.slice(value.start, value.end)
        // Only HTML decoding matters here. The browser still receives the
        // original attribute and decides whether the media itself is valid.
        if (!/^data:(?:image|audio|video)\/[a-z0-9.+-]+;base64,/i.test(text) ||
            text.includes('&') || text.includes('\0') || text.includes('\r') || text.includes('\n')) continue
        media.set(attr.span.start - removed, { tag: name, name: attr.name, value: text })
        shorten(value.start, value.end)
      }
    }
    if ((rawKind !== 'script' && rawKind !== 'style') || span.end - span.start < minimum) continue
    const text = source.slice(span.start, span.end)
    // Script double-escaped states and unterminated raw elements need the
    // browser tokenizer to determine where markup resumes.
    if (span.end === source.length || rawKind === 'script' && text.includes('<!--')) continue
    const before = removed
    for (const line of text.matchAll(/[^\r\n]+/g)) {
      if (line[0].length < longRun) continue
      const from = span.start + line.index
      shorten(from, from + line[0].length)
    }
    if (removed > before) bodies.set(span.start - before, { end: span.end - removed, tag: rawKind, text })
  }
  if (!removed) return original()
  pieces.push(source.slice(copied))
  const nodes = new Set<T['node']>()
  const document = parse<T>(pieces.join(''), { sourceCodeLocationInfo: true, treeAdapter: {
    ...treeAdapter,
    setNodeSourceCodeLocation(node, location) {
      treeAdapter.setNodeSourceCodeLocation(node, location)
      if (location) nodes.add(node)
    },
  } })
  const shift = (offset: number) => {
    let lo = 0, hi = cuts.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cuts[mid].at <= offset) lo = mid + 1
      else hi = mid
    }
    return lo ? cuts[lo - 1].removed : 0
  }
  const restored = new Set<Token.Location>()
  function expand(loc: Token.ElementLocation | undefined) {
    // parse5 can share attribute locations between the element and its tag.
    if (!loc || restored.has(loc)) return
    restored.add(loc)
    const start = shift(loc.startOffset), end = shift(loc.endOffset)
    loc.startCol += start - shift(loc.startOffset - loc.startCol + 1)
    loc.endCol += end - shift(loc.endOffset - loc.endCol + 1)
    loc.startOffset += start
    loc.endOffset += end
    expand(loc.startTag)
    expand(loc.endTag)
    if (loc.attrs) for (const attr of Object.values(loc.attrs)) expand(attr)
  }
  for (const node of nodes) {
    const loc = treeAdapter.getNodeSourceCodeLocation(node)
    if (!loc) continue
    if (media.size && loc.attrs && treeAdapter.isElementNode(node)) {
      for (const attr of treeAdapter.getAttrList(node)) {
        const at = loc.attrs[attr.name]?.startOffset
        const saved = media.get(at)
        if (!saved) continue
        if (treeAdapter.getTagName(node) !== saved.tag || attr.name !== saved.name || attr.value !== 'x' ||
            treeAdapter.getNamespaceURI(node) !== 'http://www.w3.org/1999/xhtml') return original()
        // parse5 stores the attribute list directly. htmlparser2 returns a
        // projection of its dictionary. Both need the original text.
        if (node && typeof node === 'object' && 'attribs' in node && node.attribs && typeof node.attribs === 'object') {
          (node.attribs as Record<string, string>)[attr.name] = saved.value
        } else attr.value = saved.value
        if (treeAdapter.getAttrList(node).find(a => a.name === attr.name)?.value !== saved.value) return original()
        media.delete(at)
      }
    }
    const body = bodies.get(loc.startOffset)
    if (body && treeAdapter.isTextNode(node)) {
      const parent = treeAdapter.getParentNode(node)
      if (!parent || !treeAdapter.isElementNode(parent) || treeAdapter.getTagName(parent) !== body.tag ||
          treeAdapter.getNamespaceURI(parent) !== 'http://www.w3.org/1999/xhtml' ||
          loc.endOffset !== body.end || !node || typeof node !== 'object') return original()
      const value = body.text.replace(/\r\n?/g, '\n').replace(/\0/g, '\ufffd')
      if ('value' in node) node.value = value
      else if ('data' in node) node.data = value
      else return original()
      bodies.delete(loc.startOffset)
    }
    expand(loc)
    treeAdapter.setNodeSourceCodeLocation(node, loc)
  }
  // A foreign-content, comment or malformed-tag context can disagree with
  // the scanner. Never return a shortened document in that case.
  return bodies.size || media.size ? original() : document
}
