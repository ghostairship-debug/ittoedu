import type { ExecutionToolRecord, ExperienceFlowDecision } from '../../../shared/workbench/execution'
import type { ObservationResult } from '../../../shared/workbench/toolPorts'
import { isViewObservationTool } from '../../../shared/workbench/viewObservation'

export interface CreationExperienceObservation {
  sourceId: string
  identity: ObservationResult['identity']
  navigation?: ObservationResult['navigation']
  actionReceipt?: ObservationResult['actionReceipt']
}

/** Read original tool receipts only; model notes cannot supply implementation
 * or use evidence. Keep the source and version so stale evidence stays visible. */
export function creationExperienceObservations(tools: readonly (ExecutionToolRecord & { sourceRunId?: string })[], runId: string): CreationExperienceObservation[] {
  return tools.flatMap(tool => {
    if (tool.state !== 'returned' || tool.result?.kind !== 'read'
      || !isViewObservationTool(tool.call.name)) return []
    const data = tool.result.data as Partial<ObservationResult> | null
    if (!data || !['live', 'isolated-published'].includes(data.source ?? '') || !data.identity
      || typeof data.identity.documentId !== 'string' || typeof data.identity.epoch !== 'string'
      || !Number.isSafeInteger(data.identity.revision) || typeof data.identity.locationId !== 'string') return []
    return [{ sourceId: `run:${tool.sourceRunId ?? runId}:tool:${encodeURIComponent(tool.callId)}`,
      identity: structuredClone(data.identity),
      ...(data.navigation?.source === 'live-formal-bindings' ? { navigation: structuredClone(data.navigation) } : {}),
      ...(data.actionReceipt ? { actionReceipt: structuredClone(data.actionReceipt) } : {}) }]
  })
}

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
 * Current identity stays with currentDocuments. Original observation versions
 * only distinguish recorded evidence from the current draft; no gate is added.
 */
export function creationExperienceFlowFacts(
  documents: readonly { documentId: string; kind: string; glx?: boolean; epoch?: string; revision?: number }[],
  created: readonly { documentId: string; sourceId: string }[],
  decisions: readonly ExperienceFlowDecision[] | undefined,
  currentIds: ReadonlyMap<string, string> = new Map(),
  observations: readonly CreationExperienceObservation[] = [],
) {
  const currentId = (id: string) => currentIds.get(id) ?? id
  const sources = new Map(created.map(item => [currentId(item.documentId), item.sourceId]))
  const choices = new Map((decisions ?? []).map(item => [currentId(item.documentId), item]))
  return documents.flatMap(document => {
    const source = sources.get(document.documentId), choice = choices.get(document.documentId)
    if (!document.glx || !source && !choice) return []
    const relevant = observations.filter(item => currentId(item.identity.documentId) === document.documentId)
    const observation = relevant.at(-1), action = relevant.filter(item => item.actionReceipt).at(-1)
    const evidence = (item: CreationExperienceObservation) => ({ sourceId: item.sourceId,
      identity: item.identity, atCurrentRevision: item.identity.documentId === document.documentId
        && item.identity.epoch === document.epoch && item.identity.revision === document.revision })
    return [{ documentId: document.documentId, ...(source ? { creationSource: source } : {}),
      decision: choice ? { mode: choice.mode, summary: choice.summary,
        ...(choice.sourceRefs ? { sourceRefs: choice.sourceRefs } : {}) } : null,
      ...(observation ? { observation: { ...evidence(observation), ...(observation.navigation ? { navigation: {
        formalBindingCount: observation.navigation.formalBindings.length,
        formalActionTypes: [...new Set(observation.navigation.formalBindings.map(binding => binding.type))],
        hostFallback: observation.navigation.hostFallback, journeyEvidence: observation.navigation.journeyEvidence,
      } } : {}) } } : {}),
      ...(action ? { action: { ...evidence(action), receipt: action.actionReceipt } } : {}),
    }]
  })
}
