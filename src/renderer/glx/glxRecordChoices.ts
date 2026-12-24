import type { AnyNode } from 'acorn'
import type { ProjectData } from '../../core/v2/guolingProject'
import { referencedSources } from '../../shared/html/pageSources'
import { observedTextLocation } from '../../shared/html/observedText'
import { programDataDeclarations, type ProgramDataRows } from '../../shared/html/programDataRows'
import { analyzeRouteSyntax } from '../../shared/html/programRoutes'
import { property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'
import { editProgramStructure } from '../../shared/html/programStructure'
import { documentWrites } from '../../shared/html/v2/documentWrites'
import type { EditorHit } from './glxSourceEditing'

type Location = { path: string; from: number; to: number }
export type RecordChoice = Location & {
  name: string; group?: string; id: string; key: string; title: string; index: number
  value: string; context: string; identity: string; positional: boolean
}
type RecordView = { choices: RecordChoice[]; location?: Location }

// Use the same rows and literals as the program editor. A matching sentence
// narrows the list only. It is never an instruction to edit the first match.
export function recordChoices(path: string, files: ProjectData['files'], hit: EditorHit,
  previous: readonly RecordChoice[] = []): RecordView {
  const html = files[path], text = hit.text?.trim()
  if (typeof html !== 'string' || !text) return { choices: [] }
  const linked = referencedSources(html, path, name => typeof files[name] === 'string' ? files[name] : undefined)
  const sources = [{ path, text: html }, ...linked.files.filter(f => f.script && /\.[cm]?js$/i.test(f.path))]
  const steps = hit.path.slice(hit.path.findIndex(el => el.name === 'body') + 1)
  const keys = new Set<string>(), prior = new Set(previous.map(c => c.identity))
  const choices: RecordChoice[] = []
  let writer: Location | undefined, literal: Location | undefined, fragment: Location | undefined
  let longest = 0, allKeysKnown = true
  for (const file of sources) {
    const { inputs, labels } = scripts(file.text, file.path === path ? 'html' : 'module', html)
    if (!inputs.length) continue
    const ast = syntax(inputs)
    const locate = (node: AnyNode) => {
      const { offset } = ast.script(node)
      return { path: file.path, from: offset + node.start, to: offset + node.end }
    }
    for (const { target, node } of documentWrites(html, ast, true)?.assignments ?? []) {
      if (target.elementPath.length !== steps.length || target.part.tag !== steps.at(-1)?.name || target.part.id !== steps.at(-1)?.id ||
        !target.elementPath.every((n, i) => steps[i].index === n)) continue
      writer ??= locate(node)
      // A direct write only narrows candidates if every writer and branch
      // targeting this node identifies its field.
      if (node.type !== 'AssignmentExpression' || node.operator !== '=') { allKeysKnown = false; continue }
      const rhs = node.right
      for (const read of rhs.type === 'ConditionalExpression' ? [rhs.consequent, rhs.alternate] : [rhs]) {
        const key = read.type === 'MemberExpression' && property(read.property, read.computed)
        if (key) keys.add(key)
        else allKeysKnown = false
      }
    }
    // Generated messages may only have a template, not a data field. These
    // locations can open the source, never supply the range for a write.
    for (const node of ast.nodes) {
      if (string(node)?.trim() === text) literal ??= locate(node)
      if (node.type !== 'TemplateElement') continue
      const part = node.value.cooked?.trim()
      if (part && part.length > longest && text.includes(part)) {
        fragment = locate(node)
        longest = part.length
      }
    }
    const routes = analyzeRouteSyntax(ast, labels)
    const lists = programDataDeclarations(ast, routes?.name)
    function collect(name: string, row: ProgramDataRows['rows'][number], index: number,
      range: (key: string) => Location | undefined, group?: string, ambiguous = false) {
      for (const { key, value, source, reading } of row.fields) {
        if (typeof value !== 'string' || source || reading) continue
        const identity = JSON.stringify([file.path, name, group === undefined ? 'page' : 'list', ambiguous ? group : null, row.id, key])
        if (value.trim() !== text && !prior.has(identity)) continue
        const at = range(key)
        if (!at) continue
        const neighbors = row.fields.filter(f => typeof f.value === 'string' && f.value !== row.title &&
          f.value.length > 1 && !/^\s*[<#]/.test(f.value))
        const i = neighbors.findIndex(f => f.key === key)
        const context = neighbors.slice(Math.max(i - 1, 0), Math.max(i + 2, 2)).filter(f => f.key !== key)
          .map(f => f.key + ' · ' + String(f.value).slice(0, 54)).join('　')
        choices.push({ ...at, name, group, id: row.id, key, title: row.title, index, value, context,
          identity, positional: ambiguous || row.id.startsWith('@') })
      }
    }
    routes?.pages.forEach((row, i) => collect(routes.name, row, i, key => {
      const node = row.fields.find(f => f.key === key)?.node
      if (node && !ast.script(node).attribute) return locate(node)
    }))
    for (const { model, values } of lists) {
      const ambiguous = lists.some(other => other.model !== model && other.model.name === model.name)
      model.rows.forEach((row, i) => collect(model.name, row, i, key => {
        const span = values[i]?.get(key)
        if (span) return { path: file.path, from: span.start, to: span.end }
      }, model.key, ambiguous))
    }
  }
  // A user may explicitly edit the shared record instead of a single
  // instance. Do not offer other records that merely spell the same words.
  if (hit.observedText) {
    const location = observedTextLocation(html, hit.observedText, hit.text!)
    if (!location) return { choices: [] }
    const { from, to } = location
    return { choices: choices.filter(c => c.path === path && c.from === from && c.to === to),
      location: { path, from, to } }
  }
  const visible = allKeysKnown && keys.size ? choices.filter(choice => keys.has(choice.key)) : choices
  const role = hit.list?.key ?? hit.jsxSite?.key
  const keyed = role && visible.filter(c => c.id === role || hit.list && (
    c.id === hit.list.attribute + ':' + JSON.stringify(role) || c.id === hit.list.attribute + ':' + role))
  const filtered = keyed && keyed.length ? keyed : visible
  const location = filtered.length > 1 && writer ? writer : literal ?? (longest > 2 ? fragment : undefined) ?? writer
  return { choices: filtered, location }
}

// Group keys are offsets in one revision. Rebind by logical record for a
// named row, and always submit the newly resolved key and current source.
export function currentRecord(choices: readonly RecordChoice[], selected: RecordChoice) {
  const matches = choices.filter(choice => choice.identity === selected.identity)
  return matches.length === 1 ? matches[0] : undefined
}

export function editRecord(path: string, files: ProjectData['files'], hit: EditorHit, selected: RecordChoice,
  base: string, value: string) {
  const html = files[path], source = files[selected.path]
  if (typeof html !== 'string' || typeof source !== 'string' || (selected.positional && source !== base)) return
  const match = currentRecord(recordChoices(path, files, hit, [selected]).choices, selected)
  if (!match || match.value !== selected.value) return
  const { group, id, key } = match
  return editProgramStructure(source, { kind: 'field', id, key, value, ...(group === undefined ? {} : { group }) },
    match.path === path ? 'html' : 'module', html)
}
