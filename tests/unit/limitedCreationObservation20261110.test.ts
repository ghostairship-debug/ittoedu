// @vitest-environment node
import { expect, it } from 'vitest'
import { limitedCreationAccounting } from '../e2e/helpers/limitedCreationObservation20261110'

it('accounts original run requests and readonly Jobs once, without inventing missing usage or unlock clocks', () => {
  const original = { requestId: 'original', state: 'completed', usage: { inputTokens: 100, cachedInputTokens: 70, outputTokens: 10 },
    timing: { provider: { fetchStartedAt: 11, terminalEventAt: 20 } } }
  const report = limitedCreationAccounting({ rootRunId: 'root', runs: [
    { runId: 'root', input: { nativeConcurrencyLimit: 3 }, requests: [{ requestId: 'unknown', state: 'failed' }], tools: [] },
    { runId: 'child', input: { nativeConcurrencyLimit: 3 }, requests: [original], tools: [] },
  ], jobs: [
    { runId: 'root', jobId: 'producer', childRunId: 'child', executionKind: 'native', nativeIntent: { role: 'producer' },
      usage: { inputTokens: 100, cachedInputTokens: 70, outputTokens: 10 }, terminal: true, status: 'ready' },
    { runId: 'root', jobId: 'review', executionKind: 'readonly', requestId: 'review-request', terminal: true, status: 'ready',
      usage: { inputTokens: 50, cachedInputTokens: 10, outputTokens: 5, totalTokens: 55 } },
    { runId: 'root', jobId: 'same-id', executionKind: 'readonly', requestId: 'original', terminal: true, status: 'ready', usage: original.usage },
  ], documentHeads: [
    { documentId: 'page', epoch: 'old', humanEditingBlocked: true, observedAt: 21 },
    { documentId: 'page', epoch: 'new', humanEditingBlocked: false, observedAt: 22 },
    { documentId: 'page', epoch: 'old', humanEditingBlocked: false, observedAt: 23 },
  ] })
  expect(report.requests).toHaveLength(3)
  expect(report.readonlyJobs.requests).toBe(1)
  expect(report.stages.production.requests).toBe(1)
  expect(report.tree.usage.inputTokens).toEqual({ knownSubtotal: 150, knownRequests: 2, totalRequests: 3, complete: false })
  expect(report.tree.uncachedInputTokens).toMatchObject({ knownSubtotal: 70, knownRequests: 2, totalRequests: 3, complete: false })
  expect(report.stages.coordinator.usage.inputTokens).toMatchObject({ knownSubtotal: null, complete: false })
  expect(report.providerIntervals.find(value => value.requestId === 'review-request')).toMatchObject({ startedAt: null, finishedAt: null })
  expect(report.unlocks).toMatchObject([{ documentId: 'page', epoch: 'old', lastObservedLockedAt: 21, observedUnlockedAt: 23 }])
})

it('measures only observed provider overlap and keeps tool refusals distinct from unknown outcomes', () => {
  const request = (requestId: string, fetchStartedAt: number, terminalEventAt: number) => ({
    requestId, state: 'completed', actualModel: 'fixture', timing: { provider: { fetchStartedAt, terminalEventAt } },
  })
  const report = limitedCreationAccounting({ rootRunId: 'parent', runs: [
    { runId: 'parent', input: {}, requests: [
      { ...request('main', 10, 30), payload: { serializedBytes: 50 } },
      { requestId: 'pending', state: 'sending', kind: 'context-summary' },
    ], tools: [
      { call: { name: 'file.patch' }, result: { kind: 'read', data: { commit: 'not_committed' } } },
      { call: { name: 'text.format' }, result: { kind: 'document-operation', result: { status: 'conflict' } } },
      { call: { name: 'project.edit' }, result: { kind: 'read', data: { commit: 'unknown' } } },
    ] },
    { runId: 'a', input: {}, requests: [request('first', 12, 25)], tools: [] },
    { runId: 'b', input: {}, requests: [request('second', 20, 32)], tools: [] },
  ] })
  expect(report.providerActivity).toEqual({ timedRequests: 3, missingClockRequests: 1, complete: false,
    observedRoundtripSumMs: 45, observedBusyUnionMs: 22, observedParentChildOverlapMs: 18 })
  expect(report.requestPurposes).toEqual({ conversation: 3, 'context-summary': 1 })
  expect(report.requestStates).toEqual({ completed: 3, sending: 1 })
  expect(report.actualModels).toEqual({ fixture: 3 })
  expect(report.inputBytes).toEqual({ knownSubtotal: 50, knownRequests: 1, totalRequests: 4, complete: false })
  expect(report.toolOutcomes).toEqual({ tools: 3, errors: 0, notCommitted: 1, rejectedOperations: 1, unknown: 1 })
})

it('does not report zero duration or zero input bytes when the only request lacks usable counters', () => {
  const report = limitedCreationAccounting({ rootRunId: 'run', runs: [{
    runId: 'run', input: {}, requests: [{ requestId: 'failed', state: 'failed',
      timing: { provider: { fetchStartedAt: 42, terminalEventAt: 41 } } }], tools: [],
  }] })
  expect(report.providerActivity).toMatchObject({ timedRequests: 0, missingClockRequests: 1, complete: false,
    observedBusyUnionMs: null, observedParentChildOverlapMs: null })
  expect(report.inputBytes).toMatchObject({ knownSubtotal: null, complete: false })
})
