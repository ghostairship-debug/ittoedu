import { inspectHtmlSource, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { inspectProgramDataRows } from '../../../shared/html/programDataRows'
import { mapDirectEdit } from '../../../shared/html/v2/directEditFacade'

/** Source hints only. Neither a literal nor a data row proves that the running
 * page displays it, or that a user has edited the corresponding instance. */
export function htmlEditEvidence(source: string) {
  const scope = { scope: 'source-sample', directEdit: 'untested' } as const
  try {
    const examples: { text: string; mapped: boolean; reason?: string }[] = []
    let total = 0
    function visit(parent: HtmlSourceNode) {
      if (parent.kind !== 'element' || ['head', 'template', 'noscript', 'iframe', 'textarea', 'canvas'].includes(parent.name)) return
      for (const child of parent.children) {
        if (child.kind !== 'text') { visit(child); continue }
        if (!child.value || !child.address) continue
        total++
        // The native mapper re-resolves each hit against the complete document.
        if (examples.length >= 3) continue
        const result = mapDirectEdit(source, { kind: 'text', hit: {
          tag: parent.name, id: parent.attributes.id, className: parent.attributes.class, rawText: child.value,
        } })
        const mapped = result.status === 'mapped' && result.start === child.address.from && result.end === child.address.to
        const text = child.value.trim().replace(/\s+/g, ' ').slice(0, 24)
        examples.push(mapped ? { text, mapped } : { text, mapped, reason: result.status === 'rejected' ? result.reason : 'different-source' })
      }
    }
    inspectHtmlSource(source).roots.forEach(visit)
    const mapped = examples.filter(item => item.mapped).length
    const dataRows = inspectProgramDataRows(source).reduce((sum, group) => sum + group.rows.length, 0)
    return { ...scope, text: { total, sampled: examples.length, mapped, unresolved: examples.length - mapped }, dataRows, examples }
  } catch {
    return { ...scope, status: 'unavailable' as const }
  }
}
