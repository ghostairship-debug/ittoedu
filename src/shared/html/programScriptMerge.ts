import { mergedDocumentSource, planDocumentSourceMerge, type DocumentSourceMerge } from '../document/sourceMerge'
import { programDataDeclarations } from './programDataRows'
import { scripts, syntax } from './programRouteSyntax'

type Group = ReturnType<typeof programDataDeclarations>[number]
function rows(text: string, group: Group) {
  const { nodes, offset, model } = group
  const start = nodes[0].start + offset, end = nodes[nodes.length - 1].end + offset
  const fields = new Map<string, { from: number; to: number; text: string; label: string }>()
  const ids = new Set<string>()
  for (const [i, row] of model.rows.entries()) {
    // A syntax offset identifies a row in one revision only.
    if (row.id.startsWith('@') || ids.has(row.id)) return { start, end, text: text.slice(start, end) }
    ids.add(row.id)
    for (const field of row.fields) {
      if (field.source) continue
      const span = group.values[i].get(field.key)!
      fields.set(JSON.stringify([row.id, field.key]), {
        label: [model.name, row.id, field.key].join(' · '),
        from: span.start - start, to: span.end - start, text: text.slice(span.start, span.end),
      })
    }
  }
  return { start, end, text: text.slice(start, end), fields }
}
type Rows = ReturnType<typeof rows>

function conflict(base: string, local: string, remote: string): DocumentSourceMerge {
  return { base, edits: [], conflicts: [{ id: 'whole', from: 0, to: base.length, base, local, remote,
    contextBefore: '', contextAfter: '', resolution: null }] }
}

// The incoming declaration owns row order and formatting. Only replay local
// literal edits whose keys and entire local change are accounted for.
function mergeRows(base: Rows, local: Rows, remote: Rows) {
  if (base.text === local.text || base.text === remote.text || local.text === remote.text)
    return planDocumentSourceMerge(base.text, local.text, remote.text)
  const unresolved = () => conflict(base.text, local.text, remote.text)
  if (!base.fields || !local.fields || !remote.fields) return unresolved()
  const replay: DocumentSourceMerge = { base: base.text, edits: [], conflicts: [] }
  const plan: DocumentSourceMerge = { base: remote.text, edits: [], conflicts: [] }
  for (const [key, field] of base.fields) {
    const mine = local.fields.get(key)
    if (!mine || mine.text === field.text) continue
    replay.edits.push({ ...field, text: mine.text })
    const theirs = remote.fields.get(key)
    if (!theirs) return unresolved()
    if (theirs.text === field.text) plan.edits.push({ ...theirs, text: mine.text })
    else if (theirs.text !== mine.text) {
      const { from, to } = theirs
      plan.conflicts.push({ id: '', label: theirs.label, from, to, base: field.text, local: mine.text, remote: theirs.text,
        contextBefore: remote.text.slice(Math.max(0, from - 40), from),
        contextAfter: remote.text.slice(to, to + 40), resolution: null })
    }
  }
  return mergedDocumentSource(replay) === local.text ? plan : unresolved()
}

export function planProgramScriptMerge(base: string, local: string, remote: string, kind: 'html' | 'module' = 'module') {
  const plain = () => planDocumentSourceMerge(base, local, remote)
  if (base === local || base === remote || local === remote) return plain()
  const declarations = (text: string) => programDataDeclarations(syntax(scripts(text, kind).inputs), undefined, true)
  const groups = declarations(base)
  if (!groups.length) return plain()
  const mine = declarations(local), theirs = declarations(remote)
  const plan: DocumentSourceMerge = { base: '', edits: [], conflicts: [] }
  function append(part: DocumentSourceMerge) {
    const offset = plan.base.length
    plan.base += part.base
    for (const edit of part.edits) plan.edits.push({ ...edit, from: offset + edit.from, to: offset + edit.to })
    for (const hunk of part.conflicts) plan.conflicts.push({ ...hunk, id: 'conflict-' + (offset + hunk.from),
      from: offset + hunk.from, to: offset + hunk.to })
  }
  // Keep ordinary source merging on both sides of each matched declaration.
  let b = 0, l = 0, r = 0
  for (const group of groups) {
    const matches = (item: Group) => item.model.name === group.model.name
    const left = mine.filter(matches), right = theirs.filter(matches)
    const original = rows(base, group)
    if (original.start < b) continue
    // Identical declarations in different scopes cannot prove which copy
    // changed. A surviving sibling must never stand in for the edited one.
    if (left.length !== 1 || right.length !== 1 || groups.filter(matches).length !== 1)
      return conflict(base, local, remote)
    const a = rows(local, left[0]), c = rows(remote, right[0])
    if (a.start < l || c.start < r) return conflict(base, local, remote)
    append(planDocumentSourceMerge(base.slice(b, original.start), local.slice(l, a.start), remote.slice(r, c.start)))
    append(mergeRows(original, a, c))
    b = original.end; l = a.end; r = c.end
  }
  append(planDocumentSourceMerge(base.slice(b), local.slice(l), remote.slice(r)))
  return plan
}
