import { parse, type AnyNode } from 'acorn'
import { documentSourceReplacement, type SourceEdit } from '../../../shared/document/sourceMerge'
import { replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { scripts, syntax } from '../../../shared/html/programRouteSyntax'
import { indexHtmlElements, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { PageSource } from '../../../shared/html/pageSources'

function namedFunction(node: AnyNode) {
  if (node.type === 'FunctionDeclaration' && node.id) return { name: node.id.name, expression: node }
  if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier'
    && (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression'))
    return { name: node.id.name, expression: node.init }
}

export type PageEdit = SourceEdit & { member?: PageSource; context?: Location[] }

function functionChanges(source: string, code: string, files: PageSource[]): PageEdit[] | undefined {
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
    const incoming = declaration.type === 'VariableDeclaration'
      ? declaration.declarations.length === 1 && namedFunction(declaration.declarations[0]) : namedFunction(declaration)
    if (!incoming) return
    const matches = tree.nodes.flatMap(node => {
      const fn = namedFunction(node)
      return fn?.name === incoming.name ? [fn.expression] : []
    })
    const original = matches[0]
    if (matches.length !== 1 || original.type !== incoming.expression.type) return
    const script = tree.script(original)
    const member = related.get(script)
    const before = tree.source(original)
    const newline = /\r\n?|\n/.exec(before)?.[0] ?? /\r\n?|\n/.exec(member?.text ?? source)?.[0] ?? '\n'
    const text = code.slice(incoming.expression.start, incoming.expression.end).replace(/\n/g, newline)
    if (before === text) continue
    // Recheck in the actual lexical context, keeping export, the declarator,
    // sibling variables and surrounding comments in their original source.
    parse(script.code.slice(0, original.start) + text + script.code.slice(original.end),
      { ecmaVersion: 'latest', sourceType: script.module ? 'module' : 'script' })
    changes.push({ from: script.offset + original.start, to: script.offset + original.end, text, member })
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

/** A local HTML answer may carry the ordinary DOM identity of its target.
 * Never use a class, neighbouring text or occurrence order to choose one. */
type Location = Pick<SourceEdit, 'from' | 'to'>
function elementChange(source: string, html: string, selection?: Location): SourceEdit | undefined {
  const { elements, roots } = indexHtmlElements(html)
  const part = elements[roots[0]]
  if (roots.length !== 1 || !part || part.full.start !== 0 || part.full.end !== html.length
    || !(part.endTag || part.voidElement) || ['html', 'head', 'body'].includes(part.name)) return
  const matches = indexHtmlElements(source).elements.filter(node => part.id ? node.id === part.id
    : selection && node.content.start === selection.from && node.content.end === selection.to)
  const current = matches[0]
  if (matches.length !== 1 || current.name !== part.name || !(current.endTag || current.voidElement)) return
  const { start: from, end: to } = current.full
  // A local element often describes only the new text and style. Keep the
  // original binding, event handlers and attributes the answer did not supply.
  const attrs = scanHtmlSource(html).tokens[0].attributes ?? []
  const previous = scanHtmlSource(source.slice(from, current.startTag.end)).tokens[0].attributes ?? []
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

/** Resolve each fragment on the sent revision. Never interpret competing
 * answers to the same range as a sequence of edits. */
export function ordinarySourceChanges(source: string, answer: string, filename: string, selection?: Location, files: PageSource[] = [],
  selectedCaption?: (fragment: string) => PageEdit | undefined | null) {
  const blocks = [...replyCodeBlocks(answer)]
  if (!blocks.length) blocks.push({ source: answer, language: '', start: 0, end: answer.length })
  const changes: PageEdit[] = []
  let cursor = 0
  for (const block of blocks) {
    const heading = answer.slice(cursor, block.start).trim().replace(/^#{1,6}\s+/, '')
      .replace(/[：:]$/, '').replace(/^[`*]+|[`*]+$/g, '').replace(/^\.\//, '')
    const path = /\.(?:html?|[cm]?js|css)$/i.test(block.language) ? block.language.replace(/^\.\//, '') : ''
    if (heading && path && path !== heading) return
    const name = heading || path
    const member = name && files.find(file => file.path === name)
    if (name && !member && name !== filename) return
    const candidates = member ? [member] : name ? [] : files
    // A single space can be the final context line of a unified diff.
    const code = block.source.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    // A dynamic heading in one fragment still refers to the selected
    // record, even if another fragment changes an unrelated calculation.
    const caption = selectedCaption?.(answer.slice(block.start, block.end))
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
        const edits = functionChanges(member ? '' : source, code, candidates)
        if (!edits) return
        changes.push(...edits)
      } catch { return }
    }
    cursor = block.end
  }
  if (answer.slice(cursor).trim()) return
  const grouped = new Map<string, PageEdit[]>()
  for (const change of changes) {
    const path = change.member?.path ?? filename
    const parts = grouped.get(path) ?? []
    if (parts.some(other => other.from === change.from || other.from < change.to && change.from < other.to)) return
    parts.push(change)
    grouped.set(path, parts)
  }
  // One change per file. Preserve every intervening character from the
  // manuscript even when two functions in that file were returned apart.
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
    return { from: first.from, member: first.member, to, text }
  })
}
