import type { ModelToolCall } from './tools'

export type WorkflowJsonValue = null | boolean | number | string | WorkflowJsonValue[] | { [key: string]: WorkflowJsonValue }

/** Data selection only: paths never evaluate JavaScript or traverse prototypes. */
export interface WorkflowCondition { node: string; path?: string[]; equals: WorkflowJsonValue }
export interface WorkflowOutputReference { $ref: { node: string; path?: string[] } }

interface WorkflowNodeBase {
  id: string
  needs?: string[]
  when?: WorkflowCondition
}
export type WorkflowNode = WorkflowNodeBase & (
  | { kind: 'agent'; task: string }
  | { kind: 'tool'; call: ModelToolCall }
)
/** A reusable plan, not a permission grant or an alternative task record. */
export interface WorkflowDefinition { schemaVersion: 1; name: string; nodes: WorkflowNode[] }

export interface WorkflowNodeState {
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  /** Increments only for an explicitly new attempt; absent means the initial attempt. */
  attempt?: number
  /** Tool receipts remain in ExecutionRunRecord.tools. */
  callId?: string
  runId?: string
  /** Agent output can reference the original model message rather than copying it. */
  messageIndex?: number
  startedMessageIndex?: number
  requestId?: string
  startedAt?: number
  finishedAt?: number
  /** An explicit, small stage result. Full tool responses are never copied here. */
  output?: unknown
  error?: string
  reason?: string
}

/** ExecutionEngine is the sole writer; RunStore persists this within the existing run. */
export interface WorkflowState {
  definition: WorkflowDefinition
  revision: number
  status: 'running' | 'paused' | 'completed'
  nodes: Record<string, WorkflowNodeState>
  activeNodeId?: string
  /** Cursor into the owning run's accepted user input, never another permission. */
  reviewedInput?: { runId: string; steeringCount: number }
}
