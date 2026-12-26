import type { DocumentOperation, DocumentOperationResult } from './document'
import type { DisclosedExecutionSettings } from './executionDesktop'
import type { ExecutionPermissionMode } from './executionPermission'
import type { ConversationHome } from './conversations'
import type { ComponentAuthorRecord } from '../html/preview/contracts'
import type { ModelSelection } from './modelProvider'
import type { SpeechSelectionSnapshot } from './speechSettings'

/** Host-only addresses. A model sees opaque handles, never these coordinates. */
export type ToolTarget =
  | { kind: 'document' }
  | { kind: 'markdown-range'; from: number; to: number }
  /** An existing text member of an untitled page, owned by the same revision. */
  | { kind: 'source-asset'; path: string }
  /** One visible selection may span disjoint source ranges. */
  | { kind: 'text-selection'; fragments: { target: TextFragmentTarget; separatorBefore?: string }[] }
  | { kind: 'html-author-field'; authorKey: string; field: 'text' | 'src'; record: ComponentAuthorRecord;
    source?: { from: number; to: number; quote?: '"' | "'" | '' } }
  /** GLX page, its block, or an independently addressed original image path. */
  | { kind: 'course-surface'; surfaceId: string; stateId?: string | null }
  | { kind: 'course-instance'; surfaceId: string; instanceId: string; stateId?: string | null }
  | { kind: 'course-asset'; assetId: string }

export type TextFragmentTarget = Extract<ToolTarget, { kind: 'markdown-range' }>

export interface ToolRunGrant {
  /** Active Office card inside the current GLX draft, independent of disk-backed Office tabs. */
  projectOfficeCard?: import('./fileContext').OfficeCardTarget
  /** Host-issued candidate preview authority, independent of formal document write grants. */
  frozenReview?: import('./toolPorts').FrozenReviewGrant
  /** Generation keeps the existing authoring session readable until this run tree settles. */
  holdHumanEditing?: boolean
  /** Main-only ordinary edit. Gateway checks the live program selection before allowing human edits. */
  coeditProgram?: boolean
  /** Main-only page delegation, resolved against the live parent authority. */
  delegatedDocument?: import('./toolPorts').NativeDocumentGrant
  /** A real user starts a new isolated files/text candidate after the old parent ended. */
  userInitiatedCandidate?: boolean
  /** Host-owned native task lineage; reuses the parent's frozen services. */
  delegatedBy?: { runId: string; jobId: string }
  runId: string
  actor: DocumentOperation['actor']
  documents: readonly { documentId: string; writable: readonly ToolTarget[]; selection?: readonly ToolTarget[];
    glxSelection?: { pageId: string; blockIds: readonly string[] } }[]
  disclosedSettings?: DisclosedExecutionSettings
  /** Host-frozen selection for native search; external MCP can omit it. */
  searchSelection?: ModelSelection
  /** The accepted task's speech route; missing historical configuration stays unavailable. */
  speechSelection?: SpeechSelectionSnapshot
  toolSelections?: import('./execution').FrozenToolSelections
  /** Main-frozen file scope for built-in task delivery tools; external MCP grants use their bound documents. */
  fileAccess?: { permission: ExecutionPermissionMode; workspaceRoot?: string; conversationHomeRoot?: string; conversationHome?: ConversationHome; boundPaths?: Record<string, string>;
    /** Main-owned current-run assembly root; never supplied by model tool arguments. */
    assemblyRoot?: string;
    /** Existing workspace inputs that the user asked to leave unchanged. */
    protectedInputs?: readonly string[];
    /** Verified same-task predecessors. Read authority only; existing files stay intact. */
    assemblyReadRoots?: readonly string[] }
  /** Explicit user result authorization, frozen by Main; methods and observations cannot extend it. */
  webAuthorization?: { origins: readonly string[]; actions: readonly ('submit' | 'upload' | 'download')[] }
  materialIds?: readonly string[]
  /** Frozen by the visible content action; omitted model targets resolve only here. */
  contentOutput?: { kind: 'content'; documentId: string; target: ToolTarget; htmlElement?: true }
}

/** Transport assigns callId outside the model arguments. */
export interface ModelToolCall { name: string; input: unknown }
export interface ToolDefinition {
  name: string
  description: string
  schema: Record<string, unknown>
  manual: { label: string; group: 'read' | 'edit'; targetKinds: readonly ToolTarget['kind'][] }
}
/** Non-blocking feedback about the committed result; it never changes the receipt status. */
export interface ToolAdvisory { step: number; code: 'native-text-shrink' | 'native-text-transparent-background' | 'native-text-low-contrast' | 'html-import-warning' | 'authoring-preserved' | 'insertion-overlap' | 'frame-geometry'; message: string; inputField?: string }
/** Host-owned image references; transports prepare these through the resource owner. */
export interface ToolResultImage {
  kind: 'image'
  source: 'preview' | 'observation' | 'mcp'
  resourceId: string
  mimeType: string
  byteLength?: number
  label?: string
  detail?: 'auto' | 'low' | 'high'
}
export interface PreparedToolImage {
  kind: 'image'
  /** Stable host-owned provenance used when settling diagnostics for this exact image. */
  source?: string
  bytes: Uint8Array
  mimeType: string
  label?: string
  detail?: 'auto' | 'low' | 'high'
}
export type ToolResult =
  | { kind: 'document-operation'; result: DocumentOperationResult; affected: readonly string[]; advisories?: readonly ToolAdvisory[];
      /** Current local field, read back at the committed revision. Earlier selections remain historical. */
      currentText?: { writableTarget: string } & ({ text: string } | { total: number })
      }
  | { kind: 'read'; data: unknown; nextCursor?: string; images?: readonly ToolResultImage[] }
  | { kind: 'error'; code: string; message: string; data?: unknown }

export interface ToolGateway {
  /** Host recovery query; this is not a model tool. */
  lookup(runId: string, callId: string, call: ModelToolCall): Promise<ToolResult | null>
  describe(names?: readonly string[]): Promise<readonly ToolDefinition[]>
  execute(runId: string, callId: string, call: ModelToolCall): Promise<ToolResult>
}
