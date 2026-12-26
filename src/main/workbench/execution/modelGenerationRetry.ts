import type { ModelFailure, ModelProvider } from '../../../shared/workbench/modelProvider'

export const GENERATION_RETRY_DELAYS_MS = [1000, 5000, 10_000, 30_000, 60_000] as const
export const MAX_GENERATION_ATTEMPTS = GENERATION_RETRY_DELAYS_MS.length + 1
export const MAX_AUTOMATIC_MODEL_WAIT_MS = 15_000
export type ModelRetryDecision = { kind: 'stop' } | { kind: 'retry'; delayMs: number } | { kind: 'wait'; delayMs: number }
/** Retry only requests known to be rejected or not sent. An unknown result may already have consumed resources. */
export function modelGenerationRetry(provider: Pick<ModelProvider, 'retrySafety'>, failure: ModelFailure, attempts: number): ModelRetryDecision {
  if (provider.retrySafety !== 'pure-generation' || failure.outcome === 'unknown' || attempts >= MAX_GENERATION_ATTEMPTS || attempts < 1) return { kind: 'stop' }
  const temporary = failure.kind === 'transport' || failure.kind === 'timeout'
    || failure.kind === 'rate-limit'
    || failure.kind === 'server' && (failure.httpStatus !== undefined && failure.httpStatus >= 500 && failure.httpStatus <= 599 || failure.code === 'provider-transient-sse')
    || failure.kind === 'protocol' && ['incomplete-stream', 'response-incomplete', 'chatgpt-stream-truncated'].includes(failure.code)
  if (!temporary) return { kind: 'stop' }
  const retryAfter = failure.retryAfterMs !== undefined && Number.isFinite(failure.retryAfterMs) ? Math.max(0, failure.retryAfterMs) : 0
  const delayMs = Math.max(GENERATION_RETRY_DELAYS_MS[attempts - 1]!, retryAfter)
  return { kind: delayMs > MAX_AUTOMATIC_MODEL_WAIT_MS ? 'wait' : 'retry', delayMs }
}
export async function waitForGenerationRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  let remaining = Math.max(0, delayMs)
  while (remaining > 0 && !signal.aborted) {
    const chunk = Math.min(remaining, 2_147_483_647)
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, chunk)
      signal.addEventListener('abort', finish, { once: true })
      if (signal.aborted) finish()
    })
    remaining -= chunk
  }
}
