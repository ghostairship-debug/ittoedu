import type { ExecutionRunRecord } from './execution'
import type { ExecutionProjection } from './executionEvents'
import type { NativeDocumentGrant } from './toolPorts'
import type { AcpWorkerExecutor } from './acp'
import type { TaskCapabilitySelection } from './taskCapabilities'
import { z } from 'zod'
import { componentFrameSchema } from '../contracts/component-platform/schema'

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
export const delegationPublishedFileSchema = z.object({ name: z.string(), path: z.string(), operationId: z.string() }).strict()
export const executionDelegationChildViewSchema = z.object({
  parentRunId: z.string(), jobId: z.string(), childRunId: z.string().optional(), goal: z.string(),
  executionKind: z.enum(['readonly', 'acp']).optional(),
  status: z.string(), terminal: z.boolean(), stopped: z.boolean(), updatedAt: z.string().optional(),
  target: z.object({ project: z.string().optional(), path: z.string(), paths: z.array(z.string()).optional(),
    region: componentFrameSchema.optional() }).strict().optional(),
  frame: componentFrameSchema.optional(), role: z.string().optional(), reason: z.string().optional(),
  delivery: z.enum(['text', 'files', 'document']).optional(),
  documentDelivery: z.object({ documentId: z.string(), status: z.enum(['committed', 'no-change']) }).strict().optional(),
  resumedFrom: z.object({ runId: z.string(), jobId: z.string(), childRunId: z.string() }).strict().optional(),
  published: z.array(delegationPublishedFileSchema).optional(),
  artifacts: z.array(z.object({ name: z.string(), byteLength: z.number().int().nonnegative() }).strict()).readonly(),
}).strict()
export type ExecutionDelegationChildView = z.infer<typeof executionDelegationChildViewSchema>
export interface ExecutionDelegationChildIdentity {
  workspaceId: string
  conversationId: string
  parentRunId: string
  jobId: string
}
export interface ExecutionDelegationChildDetail {
  view: ExecutionDelegationChildView
  run: Pick<ExecutionRunRecord, 'status' | 'steering'> | null
  projection: ExecutionProjection
}
