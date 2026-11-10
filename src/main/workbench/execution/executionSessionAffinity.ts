import type { ExecutionRunRecord } from '../../../shared/workbench/execution'

/** Only Main-owned identity crosses this lookup; no task text, messages or grants. */
export type ExecutionAffinityIdentity = Pick<ExecutionRunRecord, 'runId' | 'delegatedBy' | 'taskContinuedFrom'> & {
  conversationId: string
}

export function executionAffinityIdentity(record: ExecutionRunRecord): ExecutionAffinityIdentity {
  return { runId: record.runId, conversationId: record.input.conversationId,
    ...(record.delegatedBy ? { delegatedBy: { ...record.delegatedBy } } : {}),
    ...(record.taskContinuedFrom ? { taskContinuedFrom: record.taskContinuedFrom } : {}) }
}

/** A routing hint for an admitted execution tree, never authority or response history.
 * A broken optional lineage keeps the run's own scope instead of guessing a root. */
export async function executionAffinityConversation(identity: ExecutionAffinityIdentity,
  read: (runId: string) => Promise<ExecutionAffinityIdentity | null>): Promise<string> {
  const fallback = identity.conversationId, seen = new Set<string>()
  let current = identity
  try {
    for (;;) {
      if (!current.runId || !current.conversationId || seen.has(current.runId)) return fallback
      seen.add(current.runId)
      const delegation = current.delegatedBy
      if (delegation && (!delegation.runId || !delegation.jobId)) return fallback
      const parentId = delegation?.runId ?? current.taskContinuedFrom
      if (!parentId) return current.conversationId
      const parent = await read(parentId)
      if (!parent || parent.runId !== parentId
        || !delegation && parent.conversationId !== current.conversationId) return fallback
      current = parent
    }
  } catch {
    // Missing/unreadable archive metadata must not prevent a model request.
    return fallback
  }
}
