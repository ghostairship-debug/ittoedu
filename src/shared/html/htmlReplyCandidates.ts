import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlSourceToken } from './htmlSourceScanner'

type Candidate = { source: string; title: string }

function isHtml(source: string) {
  let markup = false
  for (const token of scanHtmlSource(source).tokens) {
    if (token.kind === 'text' && source.slice(token.span.start, token.span.end).trim()) return markup
    if (token.kind !== 'start-tag') continue
    markup = true
    if (!['html', 'head', 'body', 'title', 'meta'].includes(token.name!)
      || token.attributes?.some(item => item.name === 'style' || item.name === 'onload')) return true
  }
  return false
}

/** Only for an explicit HTML output slot, never infer a write from a chat message. */
export function pageSource(reply: string): string {
  if (isHtml(reply)) return reply
  const pages: string[] = []
  for (const [, , language, body] of reply.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n([\s\S]*?)^ {0,3}\1[ \t]*\r?$/gm)) {
    if (/^(?:html?)?$/i.test(language.trim()) && isHtml(body)) pages.push(body.replace(/\r?\n$/, ''))
  }
  if (pages.length !== 1) throw new Error(pages.length ? '回复包含多个网页，请指定要采用的网页。' : '回复中没有可采用的 HTML 网页。')
  return pages[0]!
}

/** Cheap hint for a truncated chat bubble. A prefix cannot establish that the page is complete. */
export function mayContainHtmlReply(text: string): boolean {
  return /<!doctype\s+html\b|<(?:html|head|title|meta|body|style|script|main|div|article|section|header|h[1-6]|p|form|button|canvas|iframe|table|svg)\b|^ {0,3}(?:`{3,}|~{3,})[ \t]*html?\b/im.test(text)
}

// This subtitle only distinguishes unnamed tabs. Never use it as a file name.
export function htmlDraftSubtitle(title: string, fallback = '') {
  if (/[\\/]/.test(title)) return fallback
  const chars = Array.from(title)
  return chars.length > 32 ? chars.slice(0, 20).join('') + '…' + chars.slice(-10).join('') : title
}

export function htmlPageTitle(text: string, tokens: readonly HtmlSourceToken[] = scanHtmlSource(text).tokens): string {
  for (const pattern of [/^title$/, /^h[1-6]$/]) {
    const start = tokens.findIndex(token => token.kind === 'start-tag' && pattern.test(token.name!))
    if (start < 0) continue
    let title = ''
    for (let i = start + 1; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.kind === 'end-tag' && token.name === tokens[start].name) break
      if (token.kind === 'text' || token.rawKind === 'rcdata') title += text.slice(token.span.start, token.span.end)
    }
    title = decodeHtmlEntities(title).replace(/\s+/g, ' ').trim()
    if (title) return title
  }
  return ''
}

function collect(text: string, standalone: boolean, out: Candidate[]) {
  if (!text.includes('<')) return
  // A quoted opening tag in introductory prose must not swallow the following page.
  // Mask only the '<' for scanning and keep all offsets in the unmodified reply.
  const { tokens } = scanHtmlSource(text.replace(/`<(?=\/?[a-z][\w-]*>`)/gi, '` '))
  const { elements, roots } = indexHtmlElements(text, tokens)
  // A complete element is one unit. Prose can delimit documents, but never becomes a page itself.
  const units: { name: string; first: number; last: number }[] = []
  let root = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], first = i
    if (token.kind === 'comment') continue
    if (token.kind === 'start-tag') {
      const element = elements[roots[root++]]
      while (i + 1 < tokens.length && tokens[i + 1].span.start < element.full.end) i++
      const closed = element.endTag || element.selfClosing || element.voidElement
      units.push({ name: closed ? element.name : '', first, last: i })
      continue
    }
    const raw = text.slice(token.span.start, token.span.end)
    if (!raw.trim()) continue
    units.push({ name: /^<!doctype\s+html\b/i.test(raw) ? '!doctype' : '', first, last: i })
  }

  for (let i = 0; i < units.length; i++) {
    const start = units[i]
    if (!start.name) continue
    const explicit = start.name === 'html' || start.name === '!doctype' || start.name === 'body'
    if (!explicit && (!standalone || i !== 0)) continue
    if (start.name === '!doctype' && units[i + 1]?.name === 'html') i++
    while (units[i + 1]?.name && !['html', '!doctype'].includes(units[i + 1].name)) {
      if (['html', 'body'].includes(units[i].name) && !['script', 'style', 'link'].includes(units[i + 1].name)) break
      i++
    }
    const whole = start === units[0] && i === units.length - 1
    if (!whole && !explicit) continue

    const part = tokens.slice(start.first, units[i].last + 1)
    const tags = part.filter(token => token.kind === 'start-tag')
    if (!tags.some(tag => !['head', 'meta', 'title', 'style', 'link'].includes(tag.name!))) continue
    if (tags.length === 1 && start.name !== '!doctype') continue
    if (!explicit && (!mayContainHtmlReply(text) || tags.some(tag => /^[A-Z][a-z]/.test(tag.rawName!)))) continue
    if (tags.some(tag => tag.attributes?.some(attr => attr.name === 'classname' || attr.rawName.startsWith('{')
      || (attr.quote === '' && attr.decodedValue?.startsWith('{'))))) continue
    if (part.some(token => token.kind === 'text' && /^\s*\{[^}]*\}\s*$/.test(text.slice(token.span.start, token.span.end)))) continue
    const from = part[0].span.start, to = part[part.length - 1].span.end
    if (!whole && /(?:['"`=(]|\breturn)\s*$/.test(text.slice(0, from))) continue
    const source = whole ? text : text.slice(from, to)
    out.push({ source, title: htmlPageTitle(text, part) || `网页 ${out.length + 1}` })
  }
}

export function* replyCodeBlocks(text: string) {
  let fence = '', body = 0, language = '', start = 0
  // Slice instead of re-rendering Markdown so the original CRLFs, indentation and scripts survive.
  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm)) {
    if (!fence) {
      start = line.index
      fence = line[1]
      language = line[2].trim()
    } else {
      if (!line[1].startsWith(fence) || line[2].trim()) continue
      yield { start, language, source: text.slice(body, line.index).replace(/\r?\n$/, ''), end: line.index + line[0].length }
      fence = ''
    }
    body = line.index + line[0].length
  }
  return fence ? start : text.length
}

/** Suggestions only. Explicit creation and import do not require a recognizable page envelope. */
export function htmlReplyCandidates(text: string): Candidate[] {
  const out: Candidate[] = []
  let body = 0
  const blocks = replyCodeBlocks(text)
  for (;;) {
    const block = blocks.next()
    if (block.done) {
      collect(text.slice(body, block.value), body === 0 && block.value === text.length, out)
      break
    }
    const { start, language, source, end } = block.value
    collect(text.slice(body, start), false, out)
    if (/^(?:html?(?:\s|$)|$)/i.test(language)) collect(source, true, out)
    body = end
  }
  return out
}

export function exampleHeading(introduction: string) {
  return /(?:示例(?:代码)?|例如|举例|\b(?:example|sample code))(?:如下)?[：:。.！!]?$/i.test(introduction.trimEnd())
}

/** Extract one unambiguous runnable body. The caller owns the destination.
 * Explicit opening can still select any of the original candidates. */
export function primaryHtmlReply(text: string, destination: 'new' | 'replace' = 'new'): string | undefined {
  if (!mayContainHtmlReply(text)) return
  const pages = htmlReplyCandidates(text)
  if (pages.length !== 1) return
  const { source } = pages[0]
  // The candidate parser already separates alternatives from commentary,
  // including fenced usage notes, diagrams and unrelated code blocks.
  const introduction = text.slice(0, text.indexOf(source)).trimEnd().replace(/(?:^|\n) {0,3}(?:`{3,}|~{3,})[^\n]*$/, '').trimEnd()
  // A label on this sample, not an arbitrary mention in the instructions.
  if (exampleHeading(introduction)) return
  const tags = scanHtmlSource(source).tokens.filter(token => token.kind === 'start-tag')
  const page = tags.some(tag => ['html', 'body'].includes(tag.name!)) || /^\s*<!doctype\s+html\b/i.test(source)
  // A runnable snippet can start a new draft. A partial answer does not
  // establish that the author returned the rest of an existing document.
  if (destination === 'replace' && !page) return
  const program = tags.some(tag => tag.name === 'script' || tag.attributes?.some(attribute => /^on\w+/.test(attribute.name)))
  const styled = tags.some(tag => tag.name === 'style' || tag.name === 'link' && tag.attributes?.some(a => a.decodedValue === 'stylesheet'))
  const content = tags.some(tag => !['head', 'title', 'meta', 'link', 'style', 'script'].includes(tag.name!))
  if (content && (page || program || styled)) return source
}
