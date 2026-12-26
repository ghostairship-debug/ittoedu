import type { ExecutionRunRecord } from './execution'

/** Values the desktop execution API returns for change review and user checkpoints. */
export type ChangeReviewAvailability = 'ready' | 'conflict' | 'no-before-snapshot' | 'unverified' | 'external' | 'unsupported'
export interface ChangeReviewEntry {
  entryId: string
  runId: string
  callId: string
  name: string
  path: string | null
  documentId?: string
  status: 'applied' | 'unchanged' | 'partial' | 'reported' | 'failed' | 'unknown'
  source: 'host-document' | 'host-file' | 'external'
  beforeVersion?: string
  afterVersion?: string
  availability: ChangeReviewAvailability
  reason?: string
  /** Human-readable bounded preview; complete before bytes remain only in the local review store. */
  preview?: { before: string; after: string; truncated: boolean; line?: number }
  previewUnavailable?: boolean
}

/** Keep short originals intact. For longer changes, include the same context around the first difference. */
export function textChangePreview(before: string, after: string): ChangeReviewEntry['preview'] {
  let at = 0, line = 1
  while (at < before.length && before[at] === after[at]) {
    if (before[at] === '\n' || before[at] === '\r' && before[at + 1] !== '\n') line++
    at++
  }
  if (at === before.length && at === after.length) return
  if (Math.max(before.length, after.length) <= 4000) return { before, after, line, truncated: false }
  let start = Math.max(0, at - 100)
  if (/[\udc00-\udfff]/.test(before[start] ?? '')) start--
  const excerpt = (text: string) => text.slice(start, at + 180).replace(/[\ud800-\udbff]$/, '')
  return { before: excerpt(before), after: excerpt(after), line, truncated: true }
}
export interface ChangeReviewPage {
  total: number
  entries: ChangeReviewEntry[]
  nextOffset?: number
  files: Array<{ path: string; entryIds: string[] }>
}
export type ChangeRollbackResult = { entryId: string; status: 'reverted' | 'conflict' | 'unavailable' | 'unknown'; message: string; documentId?: string; saved?: boolean }

export interface ContentVersionAtCheckpoint {
  documentId: string
  revision: number | null
}

export interface UserCheckpointIndex {
  conversationId: string
  conversationRevision: number
  runId: string
  runVersion: number
  runStatus: ExecutionRunRecord['status']
  recordedAt: number
  /** Observed by the current document owner, not inferred from old writable targets. */
  contentVersions: ContentVersionAtCheckpoint[]
}

export interface ForkDraft {
  title: string
  inputDraft: string
  /** Model-maintained plan is display-only until the user explicitly edits it into the new draft. */
  advisoryRemaining: string[]
  source: UserCheckpointIndex
  /** The caller must create a fresh conversation and use the normal send path. */
  requiresFreshAuthorization: true
  replaysPreviousCalls: false
}
