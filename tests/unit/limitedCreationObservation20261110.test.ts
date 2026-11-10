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
