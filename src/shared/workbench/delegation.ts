import type { ExecutionRunRecord } from './execution'
import type { ExecutionProjection } from './executionEvents'
import type { DelegationTarget, NativeDocumentGrant } from './toolPorts'
import type { ComponentFrame } from '../contracts/component-platform'
import type { AcpWorkerExecutor } from './acp'
import type { TaskCapabilitySelection } from './taskCapabilities'

/** External workers receive one local goal and frozen sources, without the parent's model history. */
export type AcpDelegationIntent = TaskCapabilitySelection & {
  goal: string
  executor: AcpWorkerExecutor
  sources?: string[]
  sourceVersion?: 'current' | 'disk'
  sharedBrief?: string
  role?: string
} & (
  | { delivery?: 'files'; outputs: string[] }
  | { delivery: 'text'; outputs?: never }
)

/** Directed identities are resolved by the job owner, never supplied in message text. */
export interface NativeDelegationMessage {
  senderRunId: string
  text: string
  replyJob?: string
  senderRole?: string
}

/** A compact projection of existing jobs, not another collaboration registry. */
export interface NativeCollaborationPeer {
  job: string
  role?: string
  status: string
}
/** Narrow host lineage read; excludes model history and image payloads. */
export interface NativeRunIdentity {
  runId: string
  delegatedBy?: ExecutionRunRecord['delegatedBy']
  maxConcurrentNative?: number
}

/** The host binds a frozen handoff to an accepted call, never current graph focus. */
export interface NativeWorkflowHandoffSelector {
  callId: string
  nodeId?: string
}

/** Original Job facts for every formal target, never a reusable writer grant.
 * Source-file manifests and model brief formatting do not own these identities. */
export interface NativeTaskTargetReceipt {
  version: 1
  document: Omit<NativeDocumentGrant, 'parentLease'>
  contexts: readonly Record<string, unknown>[]
}

/** A read projection of the existing job owner, without internal model accounting. */
export interface ExecutionDelegationChildView {
  parentRunId: string
  jobId: string
  childRunId?: string
  goal: string
  status: string
  terminal: boolean
  stopped: boolean
  target?: DelegationTarget
  frame?: ComponentFrame
  targetContext?: unknown
  role?: string
  reason?: string
  summary?: string
  artifacts: readonly { name: string; byteLength: number }[]
}
export interface ExecutionDelegationChildIdentity {
  workspaceId: string
  conversationId: string
  parentRunId: string
  jobId: string
}
export interface ExecutionDelegationChildDetail {
  view: ExecutionDelegationChildView
  run: ExecutionRunRecord | null
  projection: ExecutionProjection
}
