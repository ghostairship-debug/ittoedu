import type { HtmlAuthoringRecords } from './htmlAuthoringRecords'
import { createHtmlSourceLocator } from './htmlSourceLocator'
import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { scanHtmlSource, decodeHtmlEntities, indexHtmlElements } from './htmlSourceScanner'
import { scripts, string, syntax } from './programRouteSyntax'
import { writeProgramValue } from './programDataRows'
import { documentWrites } from './v2/documentWrites'

/** The explicit bulk action covers source text, captions and direct program
 * text assignments. Never turn an equal comparison, ID or data key into copy. */
export function replacePageCopy(data: { html: string; modules?: Record<string, string> },
  records: HtmlAuthoringRecords, original: string, value: string) {
  const { html } = data
  const normalized = original.replace(/\s+/g, ' ').trim()
  const matches = (text: string) => !!normalized && text.replace(/\s+/g, ' ').trim() === normalized
  const changes: { from: number; to: number; text: string }[] = []
  const sources: { path: string[]; value: string }[] = []
  const locator = createHtmlSourceLocator(html)
  const owners = new Map<number, string[]>()
  const updated = { ...records }
  let rebased = false
  for (const [key, record] of Object.entries(records)) {
    if (record.kind !== 'text' || !matches(record.binding.baseline)) continue
    const start = locator.locateAuthorRecord(record, key)?.valueSpan?.start
    if (start !== undefined) owners.set(start, [...(owners.get(start) ?? []), key])
  }
  const { tokens } = scanHtmlSource(html)
  const templates = tokens.some(token => token.name === 'template')
    ? indexHtmlElements(html, tokens).elements.filter(element => element.name === 'template') : []
  for (const token of tokens) {
    if (templates.some(template => template.content.start <= token.span.start && token.span.end <= template.content.end)) continue
    if (token.kind === 'start-tag') {
      for (const attr of token.attributes ?? []) {
        if (!['alt', 'title', 'placeholder'].includes(attr.name) || !attr.valueSpan || !matches(attr.decodedValue ?? '')) continue
        changes.push({ from: attr.valueSpan.start, to: attr.valueSpan.end, text: escapeHtmlAttribute(value, attr.quote) })
      }
    }
    if (token.kind !== 'text') continue
    const { start, end } = token.span
    const raw = html.slice(start, end)
    if (!matches(decodeHtmlEntities(raw))) continue
    const keys = owners.get(start) ?? []
    // Independently edited and linked text remains under its own owner.
    if (keys.some(key => {
      const record = records[key]!
      return record.workbookField || record.workbookReading || record.binding.context || record.binding.textSlot ||
        record.overrides.text !== undefined && !matches(record.overrides.text)
    })) continue
    const from = start + raw.length - raw.trimStart().length, to = end - (raw.length - raw.trimEnd().length)
    changes.push({ from, to, text: escapeHtmlText(value) })
    for (const key of keys) {
      const record = records[key]!
      const { text: _, ...overrides } = record.overrides
      if (!Object.keys(overrides).length) delete updated[key]
      else updated[key] = { ...record, overrides, binding: { ...record.binding,
        baseline: html.slice(start, from) + value + html.slice(to, end) } }
      rebased = true
    }
  }
  const program = (source: string, module: boolean) => {
    const { inputs } = scripts(source, module ? 'module' : 'html', html)
    if (!inputs.length) return []
    const ast = syntax(inputs)
    return (documentWrites(html, ast)?.assignments ?? []).flatMap(({ node, prop }) => {
      if (node.type !== 'AssignmentExpression' || node.operator !== '=' || !['textContent', 'innerText'].includes(prop)) return []
      const script = ast.script(node), label = string(node.right)
      if (script.attribute || !label || !matches(label)) return []
      const start = script.offset + node.right.start, end = script.offset + node.right.end
      return [{ from: start, to: end, text: writeProgramValue(source.slice(start, end), { start: 0, end: end - start }, value) }]
    })
  }
  const edit = (path: string[], source: string, edits: typeof changes) => {
    if (!edits.length) return
    let next = source
    for (const edit of edits.sort((a, b) => b.from - a.from))
      next = next.slice(0, edit.from) + edit.text + next.slice(edit.to)
    if (next !== source) sources.push({ path, value: next })
  }
  edit(['html'], html, [...changes, ...program(html, false)])
  for (const [name, source] of Object.entries(data.modules ?? {}))
    edit(['modules', name], source, program(source, true))
  return { sources, records: rebased ? updated : undefined }
}
