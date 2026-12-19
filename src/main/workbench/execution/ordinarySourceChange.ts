import { parse, type AnyNode } from 'acorn'
import { documentSourceReplacement, type SourceEdit } from '../../../shared/document/sourceMerge'
import { exampleHeading, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { scalar } from '../../../shared/html/programDataRows'
import { property, scripts, syntax } from '../../../shared/html/programRouteSyntax'
import { indexHtmlElements, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { PageSource } from '../../../shared/html/pageSources'

function namedDeclaration(node: AnyNode) {
  if (node.type === 'FunctionDeclaration' && node.id) return { name: node.id.name, expression: node }
  if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init)
    return { name: node.id.name, expression: node.init }
}

type PagePart = SourceEdit & { member?: PageSource; context?: Location[] }
export type PageEdit = PagePart & { parts?: PagePart[] }

// A declaration in an answer can show only the changed properties. Resolve
// those leaves on the manuscript, preserving its other fields and comments.
type Replacement = { original: AnyNode; incoming: AnyNode }
function declarationParts(original: AnyNode, incoming: AnyNode): Replacement[] | undefined {
  if (incoming.type === 'FunctionDeclaration' || incoming.type === 'ArrowFunctionExpression' || incoming.type === 'FunctionExpression')
    return original.type === incoming.type ? [{ original, incoming }] : undefined
  const next = scalar(incoming)
  if (next !== undefined) {
    const previous = scalar(original)
    if (typeof previous !== typeof next) return
    return previous === next ? [] : [{ original, incoming }]
  }
  function fields(node: AnyNode) {
    if (node.type !== 'ObjectExpression') return
    const values = new Map<string, AnyNode>()
    for (const entry of node.properties) {
      if (entry.type !== 'Property' || entry.kind !== 'init') return
      const key = property(entry.key, entry.computed)
      if (key == null || values.has(key)) return
      values.set(key, entry.value)
    }
    return values
  }
  const before = fields(original), after = fields(incoming)
  if (!before || !after?.size) return
  const changes: Replacement[] = []
  for (const [key, value] of after) {
    const old = before.get(key), edits = old && declarationParts(old, value)
    if (!edits) return
    changes.push(...edits)
  }
  return changes
}

function declarationChanges(source: string, code: string, files: PageSource[]): PageEdit[] | undefined {
  if (/<\/script[\s/>]/i.test(code)) return
  const body = parse(code, { ecmaVersion: 'latest', sourceType: 'module' }).body
  const related = new Map(files.filter(file => file.script).flatMap(file =>
    scripts(file.text, 'module').inputs.map(script => [script, file] as const)))
  const tree = syntax([...scripts(source).inputs.filter(input => !input.attribute), ...related.keys()])
  const changes: PageEdit[] = []
  for (const statement of body) {
    if (statement.type === 'EmptyStatement') continue
    const declaration = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
      ? statement.declaration : statement
    if (!declaration) return
    for (const item of declaration.type === 'VariableDeclaration' ? declaration.declarations : [declaration]) {
      const incoming = namedDeclaration(item)
      if (!incoming) return
      const matches = tree.nodes.flatMap(node => {
        const current = namedDeclaration(node)
        return current?.name === incoming.name ? [current.expression] : []
      })
      if (matches.length !== 1) return
      const parts = declarationParts(matches[0], incoming.expression)
      if (!parts) return
      for (const { original, incoming: part } of parts) {
        const script = tree.script(original)
        const member = related.get(script)
        const before = tree.source(original)
        const newline = /\r\n?|\n/.exec(before)?.[0] ?? /\r\n?|\n/.exec(member?.text ?? source)?.[0] ?? '\n'
        const text = code.slice(part.start, part.end).replace(/\n/g, newline)
        if (before === text) continue
        // Recheck in the actual lexical context, keeping export, the declarator,
        // sibling variables and surrounding comments in their original source.
        parse(script.code.slice(0, original.start) + text + script.code.slice(original.end),
          { ecmaVersion: 'latest', sourceType: script.module ? 'module' : 'script' })
        const context: Location[] = []
        for (let owner = tree.parent(original); owner; owner = tree.parent(owner)) {
          if (owner.type !== 'Property' && owner.type !== 'VariableDeclarator') continue
          context.push({ from: script.offset + owner.start, to: script.offset + owner.end })
          if (owner.type === 'VariableDeclarator') break
        }
        changes.push({ from: script.offset + original.start, to: script.offset + original.end, text, member, context })
      }
    }
  }
  if (changes.length) return changes
}

function unifiedChange(source: string, patch: string, filename: string): SourceEdit | undefined {
  const lines = patch.split('\n')
  let i = 0
  const git = lines[i].startsWith('diff --git ') ? lines[i++] : undefined
  if (git && /^index [\da-f]+\.\.[\da-f]+(?: \d+)?$/i.test(lines[i])) i++
  const oldPath = /^--- ([^\t]+)/.exec(lines[i++])?.[1]
  const newPath = /^\+\+\+ ([^\t]+)/.exec(lines[i++])?.[1]
  if (!oldPath || !newPath || (git && git !== 'diff --git ' + oldPath + ' ' + newPath)) return
  const page = filename.replace(/\\/g, '/')
  const path = oldPath === newPath ? oldPath : oldPath.startsWith('a/') && newPath === 'b/' + oldPath.slice(2)
    ? oldPath.slice(2) : undefined
  if (!path || !(page === path || page.endsWith('/' + path))) return

  // Keep untouched lines verbatim, including mixed endings. Hunk coordinates
  // refer to the sent revision, so no fuzzy search or offset guessing is needed.
  const base = source.match(/[^\r\n]*(?:\r\n?|\n|$)/g)!.slice(0, -1)
  const ending = /\r\n?|\n/.exec(source)?.[0] ?? '\n'
  const result: string[] = []
  let cursor = 0, unmarkedEof = false
  while (i < lines.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++])
    if (!header) return
    const removed = Number(header[2] ?? 1), added = Number(header[4] ?? 1)
    const from = Number(header[1]) - (removed ? 1 : 0), at = Number(header[3]) - (added ? 1 : 0)
    if (from < cursor || from + removed > base.length || at !== result.length + from - cursor) return
    while (cursor < from) result.push(base[cursor++])
    let newline = ending
    while (i < lines.length && !lines[i].startsWith('@@')) {
      const line = lines[i++], mark = line[0], content = line.slice(1)
      if (mark !== '+' && mark !== '-' && mark !== ' ') return
      const noEnding = lines[i] === '\\ No newline at end of file'
      if (noEnding) i++
      if (mark === '+') {
        result.push(content + (noEnding || (unmarkedEof && i === lines.length) ? '' : newline))
      } else {
        const original = base[cursor++]
        if (original === undefined || original.replace(/(?:\r\n?|\n)$/, '') !== content
          || (noEnding && original !== content)) return
        if (mark === ' ') result.push(original)
        else {
          unmarkedEof = !noEnding && original === content
          newline = original.slice(content.length) || ending
        }
      }
    }
    if (cursor !== from + removed || result.length !== at + added) return
  }
  while (cursor < base.length) result.push(base[cursor++])
  if (result.some((line, index) => index + 1 < result.length && !/[\r\n]$/.test(line))) return
  const next = result.join('')
  const delta = documentSourceReplacement(source, next)
  if (!delta || delta.from === delta.to) return delta
  // A unified diff replaces lines. Preserve the whole changed line when it
  // addresses an edited field, even if old and new text share a suffix.
  const start = delta.from ? source.lastIndexOf('\n', delta.from - 1) + 1 : 0
  const end = source.indexOf('\n', delta.to - 1)
  const to = end < 0 ? source.length : end + 1
  return { from: start, to, text: next.slice(start, to + next.length - source.length) }
}

type Location = Pick<SourceEdit, 'from' | 'to'>

/** An unchanged pair of literal source tags can delimit a text edit on
 * this revision. Never turn the attributes into a live selector or use
 * the current uniqueness of a CSS class to bind the element on redraw. */
function delimitedText(source: string, html: string) {
  const { tokens, diagnostics } = scanHtmlSource(html)
  const [open, body, close] = tokens
  if (diagnostics.length || tokens.length !== 3 || open.kind !== 'start-tag'
    || body.kind !== 'text' || close.kind !== 'end-tag') return
  const start = html.slice(0, open.span.end), end = html.slice(close.span.start)
  const original = scanHtmlSource(source).tokens
  let hit = -1
  for (const [i, token] of original.entries()) {
    if (token.kind !== 'start-tag' || token.name !== open.name) continue
    if (source.slice(token.span.start, token.span.end) !== start) {
      if (!open.attributes?.length) return
      continue
    }
    if (hit !== -1) return
    hit = i
  }
  if (hit < 0) return
  const before = original[hit + 1], after = original[hit + 2]
  if (before?.kind !== 'text' || after?.kind !== 'end-tag' || source.slice(after.span.start, after.span.end) !== end) return
  const from = before.span.start, to = before.span.end, text = html.slice(body.span.start, body.span.end)
  if (source.slice(from, to) !== text) return { from, to, text }
}

function elementChange(source: string, html: string, selection?: Location): SourceEdit | undefined {
  const { elements, roots } = indexHtmlElements(html)
  const part = elements[roots[0]]
  if (roots.length !== 1 || !part || part.full.start !== 0 || part.full.end !== html.length
    || !(part.endTag || part.voidElement) || ['html', 'head', 'body'].includes(part.name)) return
  if (!selection && !part.id) return delimitedText(source, html)
  const matches = indexHtmlElements(source).elements.filter(node => part.id ? node.id === part.id
    : selection && node.content.start === selection.from && node.content.end === selection.to)
  const current = matches[0]
  if (matches.length !== 1 || current.name !== part.name || !(current.endTag || current.voidElement)) return
  if (selection && (current.content.start !== selection.from || current.content.end !== selection.to)) return
  const { start: from, end: to } = current.full
  // A local element often describes only the new text and style. Keep the
  // original binding, event handlers and attributes the answer did not supply.
  const attrs = scanHtmlSource(html).tokens[0].attributes ?? []
  const previous = scanHtmlSource(source.slice(from, current.startTag.end)).tokens[0].attributes ?? []
  // Without a matching id it is the selection alone that identifies this
  // element. Do not transplant another element's bindings onto it. Inline
  // CSS is an edit to the selected element's presentation.
  if (selection && !part.id && attrs.some(a => a.name !== 'style'
    && !previous.some(p => p.name === a.name && p.decodedValue === a.decodedValue))) return
  const retained = previous.filter(attr => !attrs.some(a => a.name === attr.name))
  const key = 'data-cw-author-key'
  if (attrs.some(a => a.name === key && a.decodedValue !== previous.find(p => p.name === key)?.decodedValue)) return
  const insert = 1 + part.name.length
  const text = html.slice(0, insert)
    + retained.map(({ span, valueSpan, quote }) => ' ' + source.slice(from + span.start,
      from + (valueSpan ? valueSpan.end + quote.length : span.end))).join('')
    + html.slice(insert)
  if (source.slice(from, to) !== text) return { from, to, text }
}

/** Automatic context can be a reference for a different work. Require an
 * actual correspondence before merging a whole returned page into that tab.
 * A shared document shell or stylesheet alone does not identify the work. */
export function continuesPage(before: string, after: string) {
  const delta = documentSourceReplacement(before, after)
  if (!delta) return true
  const original = scanHtmlSource(before).tokens
  const proposed = scanHtmlSource(after).tokens
  const at = original.find(t => t.span.start <= delta.from && t.span.end >= delta.to)
  if (at && proposed.some(t => t.kind === at.kind && t.rawKind === at.rawKind && t.name === at.name
    && t.span.start === at.span.start && t.span.end === at.span.end + after.length - before.length)) return true
  // An unchanged footer or a reused label cannot identify the destination.
  // For changes spanning multiple nodes look for an actual edit to the same
  // uniquely addressed object, as for a local element answer.
  const objects = (html: string, tokens: typeof original) => {
    const identified = new Map<string, { name: string; full: { start: number; end: number } } | null>()
    for (const node of indexHtmlElements(html, tokens).elements) {
      if (node.id && !['html', 'body', 'head'].includes(node.name))
        identified.set(node.id, identified.has(node.id) ? null : node)
    }
    return identified
  }
  const candidates = objects(after, proposed)
  for (const [id, node] of objects(before, original)) {
    const next = candidates.get(id)
    if (node && next && next.name === node.name
      && before.slice(node.full.start, node.full.end) !== after.slice(next.full.start, next.full.end)) return true
  }
  return false
}

function diffChange(source: string, code: string, filename: string, files: PageSource[]): PageEdit | undefined {
  const path = /^--- ([^\t\n]+)/m.exec(code)?.[1]
  const member = files.find(file => file.path === path || 'a/' + file.path === path)
  if (!member) return unifiedChange(source, code, filename)
  const edit = unifiedChange(member.text, code, member.path)
  return edit && { ...edit, member }
}

/** Only text can surround the single returned element. Never take markup
 * out of a script, an inline quotation, another page or competing fragments. */
function replyElement(answer: string) {
  if (!answer.includes('<')) return
  const { tokens, diagnostics } = scanHtmlSource(answer)
  if (diagnostics.length) return
  const { elements, roots } = indexHtmlElements(answer, tokens)
  const root = elements[roots[0]]
  if (roots.length !== 1 || !root || !(root.endTag || root.voidElement)) return
  const { start, end } = root.full
  if (tokens.some(t => (t.span.end <= start || t.span.start >= end) && t.kind !== 'text')
    || /['"“‘=(]\s*$/.test(answer.slice(0, start))) return
  return { source: answer.slice(start, end), language: '', start, end }
}

export type ReplyFragment = { source: string; name: string }

/** Keep a file reference attached to its artifact, including an unfenced
 * element. Field, caption and source edits all consume these same parts. */
export function replyFragments(answer: string) {
  const blocks = [...replyCodeBlocks(answer)]
  if (!blocks.length) blocks.push(replyElement(answer) ?? { source: answer, language: '', start: 0, end: answer.length })
  const result: ReplyFragment[] = []
  let cursor = 0
  for (const block of blocks) {
    const intro = answer.slice(cursor, block.start).trim()
    const tail = block === blocks.at(-1) ? answer.slice(block.end).trim() : ''
    if (exampleHeading(intro)) return []
    let heading = intro.replace(/^#{1,6}\s+/, '')
      .replace(/[：:]$/, '').replace(/^[`*]+|[`*]+$/g, '').replace(/^\.\//, '')
    const file = /\.[a-z][\w-]*\b/i
    if (blocks.length === 1 && block.source.trimStart().startsWith('<')) {
      if (/[<>`~]/.test(heading + tail) || file.test(tail)) return []
      if (!file.test(heading)) heading = ''
    } else if (tail) return []
    const path = file.test(block.language) ? block.language.replace(/^\.\//, '') : ''
    if (heading && path && path !== heading) return []
    result.push({ source: block.source, name: heading || path })
    cursor = block.end
  }
  return result
}

/** Resolve each fragment on the sent revision. Never interpret competing
 * answers to the same range as a sequence of edits. */
export function ordinarySourceChanges(source: string, answer: string, filename: string, selection?: Location, files: PageSource[] = [],
  selectedCaption?: (fragment: ReplyFragment) => PageEdit | undefined | null) {
  const changes: PageEdit[] = []
  for (const block of replyFragments(answer)) {
    const { name } = block
    const member = name && files.find(file => file.path === name)
    if (name && !member && name !== filename) return
    const candidates = member ? [member] : name ? [] : files
    // A single space can be the final context line of a unified diff.
    const code = block.source.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    // A dynamic heading in one fragment still refers to the selected
    // record, even if another fragment changes an unrelated calculation.
    const caption = selectedCaption?.(block)
    if (caption === null) return
    if (caption) {
      if (name && name !== (caption.member?.path ?? filename)) return
      changes.push(caption)
    } else if (/^(?:diff --git |--- )/.test(code)) {
      for (const patch of code.split(/\n(?=diff --git )/)) {
        const change = diffChange(source, patch, filename, candidates)
        if (!change || name && (change.member?.path ?? filename) !== name) return
        changes.push(change)
      }
    } else if (code.trimStart().startsWith('<')) {
      if (member) return
      const change = elementChange(source, code.trim(), selection)
      if (!change) return
      changes.push(change)
    } else {
      try {
        const edits = declarationChanges(member ? '' : source, code, candidates)
        if (!edits) return
        changes.push(...edits)
      } catch { return }
    }
  }
  if (!changes.length) return
  const grouped = new Map<string, PageEdit[]>()
  for (const change of changes) {
    const path = change.member?.path ?? filename
    const parts = grouped.get(path) ?? []
    if (parts.some(other => other.from === change.from || other.from < change.to && change.from < other.to)) return
    parts.push(change)
    grouped.set(path, parts)
  }
  // Keep the exact spans for rebasing. A source asset also needs a complete
  // single-file replacement for its document transaction.
  return [...grouped.values()].map(parts => {
    parts.sort((a, b) => a.from - b.from)
    const first = parts[0]
    if (parts.length === 1) return first
    const before = first.member?.text ?? source
    let text = first.text, to = first.to
    for (const next of parts.slice(1)) {
      text += before.slice(to, next.from) + next.text
      to = next.to
    }
    return { from: first.from, member: first.member, to, text, parts }
  })
}
