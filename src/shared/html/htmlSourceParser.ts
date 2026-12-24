import { defaultTreeAdapter, parse, type Token, type TreeAdapter, type TreeAdapterTypeMap } from 'parse5'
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

/** A base64 resource in a script or stylesheet can cost parse5 a string
 * allocation per character. Shorten only long raw lines for tokenization.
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
  let copied = 0, removed = 0
  for (const { rawKind, span } of scanHtmlSource(source).tokens) {
    if ((rawKind !== 'script' && rawKind !== 'style') || span.end - span.start < minimum) continue
    const text = source.slice(span.start, span.end)
    // Script double-escaped states and unterminated raw elements need the
    // browser tokenizer to determine where markup resumes.
    if (span.end === source.length || rawKind === 'script' && text.includes('<!--')) continue
    const before = removed
    for (const line of text.matchAll(/[^\r\n]+/g)) {
      if (line[0].length < longRun) continue
      const from = span.start + line.index
      pieces.push(source.slice(copied, from), 'x')
      copied = from + line[0].length
      removed += line[0].length - 1
      cuts.push({ at: copied - removed, removed })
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
  return bodies.size ? original() : document
}
