import type { ExperienceFlowDecision } from '../../../shared/workbench/execution'

/** Advisory choices stay in WorkingNote. Later choices for the same document win. */
export function mergeExperienceFlowDecisions(...sources: Array<readonly ExperienceFlowDecision[] | undefined>): ExperienceFlowDecision[] | undefined {
  const decisions = new Map<string, ExperienceFlowDecision>()
  for (const source of sources) for (const decision of source ?? []) decisions.set(decision.documentId, decision)
  return decisions.size ? [...decisions.values()] : undefined
}

/** Reuse proved save identities when a formal work is reopened in a new Session. */
export function rebindExperienceFlowDecisions(decisions: readonly ExperienceFlowDecision[] | undefined,
  currentIds: ReadonlyMap<string, string> = new Map()): ExperienceFlowDecision[] | undefined {
  return mergeExperienceFlowDecisions(decisions?.map(decision => ({ ...decision,
    documentId: currentIds.get(decision.documentId) ?? decision.documentId })))
}

/** Project actual creation receipts and the existing note; never infer a work's
 * interaction mode from its title, page count, navigation coverage or model prose.
 * Handles and revisions already have currentDocuments as their owner. Leaving
 * them out here avoids a new planning reminder after every unrelated edit/read.
 */
export function creationExperienceFlowFacts(
  documents: readonly { documentId: string; kind: string }[],
  created: readonly { documentId: string; sourceId: string }[],
  decisions: readonly ExperienceFlowDecision[] | undefined,
  currentIds: ReadonlyMap<string, string> = new Map(),
) {
  const currentId = (id: string) => currentIds.get(id) ?? id
  const sources = new Map(created.map(item => [currentId(item.documentId), item.sourceId]))
  const choices = new Map((decisions ?? []).map(item => [currentId(item.documentId), item]))
  return documents.flatMap(document => {
    const source = sources.get(document.documentId), choice = choices.get(document.documentId)
    if (document.kind !== 'course-v10' || !source && !choice) return []
    return [{ documentId: document.documentId, ...(source ? { creationSource: source } : {}),
      decision: choice ? { mode: choice.mode, summary: choice.summary,
        ...(choice.sourceRefs ? { sourceRefs: choice.sourceRefs } : {}) } : null }]
  })
}
