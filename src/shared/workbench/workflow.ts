import type { ModelToolCall } from './tools'
import type { TaskCapabilitySelection } from './taskCapabilities'
import type { AcpWorkerExecutor } from './acp'

export type WorkflowJsonValue = null | boolean | number | string | WorkflowJsonValue[] | { [key: string]: WorkflowJsonValue }

/** Data selection only: paths never evaluate JavaScript or traverse prototypes. */
export interface WorkflowCondition { node: string; path?: string[]; equals: WorkflowJsonValue }
export interface WorkflowOutputReference { $ref: { node: string; path?: string[] } }
/** Named sealed output selection; callers never guess receipt array indices. */
export interface WorkflowArtifactReference { $artifact: { node: string; name?: string } }
export interface WorkflowProductContract { file: string; format?: 'json' | 'text'; requiredKeys?: string[]; portableHtml?: true }

interface WorkflowNodeBase {
  id: string
  label?: string
  needs?: string[]
  /** Only these dependencies supply context. Scheduling always waits for all needs. */
  inputNeeds?: string[]
  when?: WorkflowCondition
  /** V2 candidate for a delivery target, not a publication receipt. */
  reviewFor?: string
  /** Accepted by the host on revision, pointing to the candidate actually consumed. */
  continuesFrom?: string
}
export type WorkflowAuthor = NonNullable<import('./studioPlan').StudioNode['author']> & {
  instruction: string; to: string; save: boolean
}
export type WorkflowLibraryRef = { id: string; revision: number }
export const workflowHostKinds = ['main-session', 'author', 'local-explore', 'open-agent', 'acp-session', 'deliver'] as const
export type WorkflowNode = WorkflowNodeBase & (
  | { kind: 'host'; hostKind: 'author'; payload: WorkflowAuthor }
  | { kind: 'host'; hostKind: 'deliver'; payload: { author: string } | { result: WorkflowOutputReference } }
  | { kind: 'host'; hostKind: Exclude<typeof workflowHostKinds[number], 'author' | 'deliver'>; payload?: WorkflowJsonValue }
  | { kind: 'tool'; call: ModelToolCall }
  | ({ kind: 'worker'; task: string; shared?: string; inputs?: WorkflowJsonValue;
      /** A native text candidate can be generated directly when all inputs fit the handoff. */
      singlePass?: true;
      materialHandoff?: import('./studioMaterials').MaterialHandoff;
      /** An explicit external executor retains its own session; omission uses the native child runner. */
      executor?: AcpWorkerExecutor;
      product?: WorkflowProductContract;
      /** Existing delegate.agent options, without goal; defaults to text delivery. */
      delegation?: WorkflowJsonValue } & TaskCapabilitySelection)
)
/** A reusable plan, not a permission grant or an alternative task record. */
export interface WorkflowDefinition { schemaVersion: 2; name: string; nodes: WorkflowNode[]; libraryRef?: WorkflowLibraryRef }

/** Both the plan and the canvas publish the exact named artifact of this worker. */
export function workflowSaveNode(id: string, label: string, product: WorkflowProductContract): WorkflowNode {
  return { id: id + ':save', label: label + ' · 保存', kind: 'tool', needs: [id],
    call: { name: 'file.save', input: { source: { $artifact: { node: id, name: product.file } }, destination: product.file } } }
}

export interface WorkflowNodeState {
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  /** Increments only for an explicitly new attempt; absent means the initial attempt. */
  attempt?: number
  /** Tool receipts remain in ExecutionRunRecord.tools. */
  callId?: string
  /** Final job/artifact receipt; the original launch identity remains in callId. */
  resultCallId?: string
  resultRunId?: string
  jobId?: string
  childRunId?: string
  runId?: string
  startedAt?: number
  finishedAt?: number
  /** An explicit, small stage result. Full tool responses are never copied here. */
  output?: unknown
  error?: string
  failureKind?: 'business' | 'protocol' | 'permission' | 'unknown'
  reason?: string
}

/** ThinExecutionEngine is the sole writer; RunStore persists this within the existing run. */
export interface WorkflowState {
  definition: WorkflowDefinition
  revision: number
  status: 'running' | 'paused' | 'completed' | 'exited'
  nodes: Record<string, WorkflowNodeState>
  activeNodeId?: never
  /** Host-accepted failed-check replacements. Original node states and receipts remain intact.
   * This relation carries no result or permission; terminal facts stay in nodes/tools. */
  replacements?: Record<string, string>
  /** LangGraph owns only orchestration checkpoints within the existing RunStore. */
  runtime?: { kind: 'langgraph'; ownerRunId: string; threadId: string }
  /** Cursor into the owning run's accepted user input, never another permission. */
  reviewedInput?: { runId: string; steeringCount: number }
}
