import { parseSourceSyntax, type SourceSyntaxNode } from '../../core/components/compilation/liveSourceReferences'
import { planDocumentSourceMerge, planSourceEditMerge, sequenceSourceEditRanges } from '../../shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../shared/html/programScriptMerge'

// Keep gaps and comments with the following statement, including a final
// trailing slice. Missing parse information leaves one whole-file choice.
function statements(source: string) {
  const body = parseSourceSyntax(source)?.body as SourceSyntaxNode[] | undefined
  if (!body) return [source]
  let start = 0
  const pieces = body.map(node => {
    const text = source.slice(start, node.end)
    start = node.end
    return text
  })
  if (start < source.length) pieces.push(source.slice(start))
  return pieces
}

export function planProgramMemberMerge(path: string, base: string, local: string, remote: string) {
  const plan = /\.[cm]?js$/i.test(path) ? planProgramScriptMerge(base, local, remote)
    : planDocumentSourceMerge(base, local, remote)
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) || !plan.conflicts.length
    || plan.conflicts.some(h => h.label) || plan.base !== base) return plan

  // A helper extraction can move the implementation out of the conflicting
  // function and change a second caller. Treat the returned refactor as one
  // choice, keeping independent local declarations outside its range.
  const before = statements(base)
  const offsets = [0]
  for (const part of before) offsets.push(offsets[offsets.length - 1]! + part.length)
  const edits = (source: string, together: boolean) => {
    const after = statements(source)
    const ranges = sequenceSourceEditRanges(before, after)
    if (together && ranges.length > 1) {
      const first = ranges[0]!, last = ranges[ranges.length - 1]!
      ranges.splice(0, ranges.length, { ...first, to: last.to, nextTo: last.nextTo })
    }
    return ranges.map(r => ({ from: offsets[r.from]!, to: offsets[r.to]!, text: after.slice(r.nextFrom, r.nextTo).join('') }))
  }
  const result = planSourceEditMerge(base, edits(local, false), edits(remote, true), true)
  for (const h of result.conflicts) h.label = path + ' · 完整语句范围（含其间的改动）'
  return result
}
