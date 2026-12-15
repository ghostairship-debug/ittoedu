import type { ExecutionRunRecord } from '../../../src/shared/workbench/execution'
import { limitedCreationAccounting } from './limitedCreationObservation20261110'

/** One run only. Each request holds its latest cumulative report, including any failed attempt. */
export function creationRunUsage(run: ExecutionRunRecord) {
  const { selection, compressionSelection, visionSelection } = run.input
  const distinct = new Map(run.requests.map(request => [request.requestId, request]))
  const requests = [...distinct.values()].map(request => {
    const selected = request.kind === 'visual-analysis' ? visionSelection
      : request.kind === 'context-summary' ? compressionSelection ?? selection : selection
    const usage = {
      inputTokens: request.usage?.inputTokens ?? request.inputTokens ?? null,
      cachedInputTokens: request.usage?.cachedInputTokens ?? null,
      cacheWriteInputTokens: request.usage?.cacheWriteInputTokens ?? null,
      outputTokens: request.usage?.outputTokens ?? request.outputTokens ?? null,
      reasoningTokens: request.usage?.reasoningTokens ?? null,
      totalTokens: request.usage?.totalTokens ?? null,
    }
    return {
      requestId: request.requestId, kind: request.kind ?? 'conversation', state: request.state,
      configuredModel: request.selection?.model ?? selected?.model ?? null,
      actualModel: request.actualModel ?? null,
      failure: request.failure ? { kind: request.failure.kind, outcome: request.failure.outcome } : null,
      usage: Object.values(usage).some(Number.isFinite) ? usage : null,
    }
  })
  // Reuse the existing per-counter coverage and subtotals without including job aggregates.
  const { tree } = limitedCreationAccounting({ rootRunId: run.runId, runs: [{ ...run, requests }] })
  return {
    runId: run.runId, status: run.status, configuredModel: selection.model,
    actualModels: [...new Set(requests.flatMap(request => request.actualModel ? [request.actualModel] : []))],
    requestCount: requests.length, failedRequests: requests.filter(request => request.state === 'failed').length,
    unfinishedRequests: requests.filter(request => request.state === 'sending').length,
    missingUsageRequests: tree.missingUsageRequests, usage: tree.usage, requests,
  }
}
