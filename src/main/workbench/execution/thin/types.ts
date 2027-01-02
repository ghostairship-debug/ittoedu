import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, ImageContent } from '@earendil-works/pi-ai'
import type { ModelAssistantMessage, ModelEvent, ModelProvider, ModelSelection, ModelUsage } from '../../../../shared/workbench/modelProvider'
import type { ImageModelSelection } from '../../../../shared/workbench/images'
import type { ToolResult } from '../../../../shared/workbench/tools'
import type { VideoOptions } from '../../../../shared/workbench/videoExport'
import type { DocumentHostService } from '../../DocumentHostService'
import type { DocumentDeliveryServicePort } from '../../../../shared/workbench/toolPorts'
import type { ImageProviderPort } from '../../images/ImageProviderPort'
import type { MediaCapabilityService } from '../../media/MediaCapabilityService'
import type { ExecutionRunStore } from '../ExecutionRunStore'
import type { BrainEventWriter } from '../executors/types'
import type { CodexAppServerExecutor } from '../executors/CodexAppServerExecutor'
import type { AuthorSessionStore } from './AuthorSessionStore'

export type GuolingAssistant = AssistantMessage & {
  guolingNativeResponses?: ModelAssistantMessage['nativeResponses']
  guolingNativeAnthropic?: ModelAssistantMessage['nativeAnthropic']
  guolingNativeChat?: ModelAssistantMessage
  guolingUsage?: ModelUsage
  guolingFailure?: Extract<ModelEvent, { type: 'response.failed' }>['failure']
}
export interface ModelChannel {
  provider: ModelProvider
  selection: ModelSelection
  onEvent?(event: ModelEvent): void
}
export type NodeName = import('../../../../shared/workbench/execution').ExecutionNodeRole
export interface DeliveryPlan {
  action?: 'create' | 'edit' | 'deliver'
  to: string
  offline?: string
  playback?: string
  mp4?: string
  save?: boolean
  video?: Partial<VideoOptions>
}
export type Produce = import('zod').infer<typeof import('./nodeSchemas').nodeSchemas.main_session.produce>
export type AuthorStep = { kind: 'draft' | 'submit' | 'repair' }
  | { kind: 'refine' | 'report'; observations: number }
export type VisualReview = import('zod').infer<typeof import('./nodeSchemas').nodeSchemas.main_session.review_visual>
export type Handoff = Produce | (DeliveryPlan & { action: 'deliver' }) | { action: 'open_task'; instruction: string }
  | (VisualReview & { action: 'visual_review' })
export type TargetKind = 'source' | 'html-offline' | 'web-package' | 'playback-html' | 'mp4'
export interface DeliveryOperation {
  source?: { path: string; digest: string }
  companion?: string
  runId: string
  operationId: string
  requestDigest: string
  destination: string
  kind: TargetKind
  revision: number
}
export interface TargetReceipt {
  reusedFrom?: string
  kind: TargetKind
  destination: string
  status: 'delivered' | 'failed' | 'skipped'
  revision?: number
  operationId?: string
  error?: string
  related?: boolean
  fact?: import('../../../../shared/workbench/toolPorts').SaveReceipt | import('../../../../shared/workbench/toolPorts').ExportReceipt
  failureCode?: import('../../../../shared/workbench/toolPorts').DeliveryFailureCode | 'missing-resource' | 'missing-source' | 'missing-duration'
  unknown?: boolean
}
export interface DeliveryResult {
  status: 'completed' | 'partial'
  targets: TargetReceipt[]
  missing: TargetKind[]
}
export interface SourceCommit {
  path: string
  documentId: string
  revision: number
  untitled?: boolean
  unchanged?: boolean
  audioTags?: string[]
  usableAt?: number
  savedVersion?: string
  operationId?: string
}
export interface NativeAuthor {
  tools: NonNullable<ThinHost['mainTools']>
  systemPrompt: string
  finish(): Promise<TargetReceipt & { commit?: SourceCommit }>
}
export type SpeechTiming = {
  speechSpans?: readonly (readonly [number, number])[]
  clippedAtEnd?: boolean
  collapsedTake?: boolean
}
export interface RecordedClip extends SpeechTiming {
  path: string
  durationSeconds: number
  role?: string
  voice?: string
  model?: string
  kind: 'speech' | 'music' | 'sfx'
  version: string
  requestDigest: string
}
export interface ThinHost {
  attachments?: import('./RunAttachments').RunAttachments
  nativeAuthor?(plan: Produce, kind: 'glx' | 'office'): Promise<NativeAuthor>
  /** Frozen, authorized project directory. The desktop owner retains per-file approvals. */
  workspaceRoot: string
  documents: DocumentHostService
  delivery: Pick<DocumentDeliveryServicePort, 'save' | 'export'> & Partial<Pick<DocumentDeliveryServicePort, 'lookup'>>
  authorize(path: string, access: 'read' | 'write', runId: string): Promise<void>
  authorizeImageReference?(file: string): Promise<void>
  samplePageFrames?: import('../hostObserveService').FrameSampler
  mainTools?: import('@earendil-works/pi-agent-core').AgentTool<object, unknown>[]
  projectReferences?(selection: ModelSelection, scope?: ThinHost['attachments'], interactive?: boolean): Promise<{
    userParts: ThinRun['userParts']; tools: NonNullable<ThinHost['mainTools']>
  }>
  lockedWorkflow?: import('../../../../shared/workbench/studioPlan').StudioPlan
  untitledDocument?: { documentId: string; suggestedName: string; epoch: string; revision: number }
  mediaTools?(runId: string): import('@earendil-works/pi-agent-core').AgentTool<object, unknown>[]
  missingToolError?(name: string): Extract<ToolResult, { kind: 'error' }> | undefined
  selectionOnly?: boolean
  readOnly?: boolean
  canObserve?: boolean
  authorCanObserve?: boolean
  priorImages?: Map<string, NonNullable<import('../../../../shared/workbench/execution').ExecutionToolRecord['readyImage']> & { runId: string }>
  saveImage?(image: NonNullable<import('../../../../shared/workbench/execution').ExecutionToolRecord['readyImage']>, bytes: Uint8Array): Promise<void>
  readImage?(runId: string, resourceId: string): Promise<Uint8Array>
  priorUnknownMedia?: Set<string>
  priorAudio?: Map<string, RecordedClip | (import('../../../../shared/workbench/execution').ReadyAudio & { runId: string })>
  onAudioReady?(clip: import('../../../../shared/workbench/execution').ReadyAudio): Promise<void>
  onCommit?(commit: SourceCommit): Promise<void>
  onUsableDraft?(at: number): Promise<void>
  priorDeliveries?: (DeliveryOperation & { fact?: TargetReceipt['fact'] })[]
  onDeliveryStart?(operation: DeliveryOperation): Promise<void>
  onDelivery?(target: TargetReceipt): Promise<void>
  imageFor?(operation: 'generate' | 'edit'): ThinHost['image']
  media?: Pick<MediaCapabilityService, 'start' | 'readResource'> & Partial<Pick<MediaCapabilityService, 'authorSpeechEngine'>> & {
    startSpeechBatch?: MediaCapabilityService['startSpeechBatch']
    authorSoundEngine?(runId: string): 'codex' | 'local'
    usesCodexSound?(runId: string): boolean
  }
  image?: { provider: ImageProviderPort; selection: ImageModelSelection }
}
export interface ThinRuntimeOptions {
  host: ThinHost
  store: ExecutionRunStore
  authors: AuthorSessionStore
  model: ModelChannel
  authorModel?: ModelChannel
  codex?: Pick<CodexAppServerExecutor, 'runTurn'>
  controlled?: ThinRun['controlled']
  allowOpenAgent?: boolean
  onBrainEvent?: BrainEventWriter
  journal?: Pick<import('./TurnJournal').TurnJournal, 'scope' | 'bindTool' | 'onTool'> & Partial<Pick<import('./TurnJournal').TurnJournal, 'beginMedia'>>
  onTool?(event: Extract<import('@earendil-works/pi-agent-core').AgentEvent,
    { type: 'tool_execution_start' | 'tool_execution_end' }>): Promise<void>
  onNode?(node: NodeName): void
}
export interface ThinRun {
  runId: string
  conversationId: string
  workKey?: string
  activeFile?: string
  instruction: string
  mainContext?: string
  /** Original ordered parts, including region labels, image data and provider-native audio. */
  userParts?: import('../../../../shared/workbench/modelProvider').ModelJsonObject[]
  context?: string
  controlled?: import('../../../../shared/workbench/execution').BrainExecutorConfig
  images?: ImageContent[]
  mainMessages?: AgentMessage[]
  direct?: Exclude<Handoff, { action: 'open_task' | 'visual_review' }>
  signal?: AbortSignal
  pauseBefore?: NodeName
  resume?: boolean
}
export interface ThinResult {
  unresolved?: string[]
  status: 'completed' | 'partial' | 'paused'
  repairRounds: number
  reply?: string
  delivery?: DeliveryResult
  pausedAt?: NodeName
}
