import { z } from 'zod'
import { executionFileReferenceSchema, type ExecutionFileContext } from './fileContext'

/** A conversation preference; permission and task scope remain independent. */
export const executionAdvancementModeSchema = z.enum(['automatic', 'stepwise'])
export type ExecutionAdvancementMode = z.infer<typeof executionAdvancementModeSchema>

/** Lightweight version reference to a user-locked session default workflow. */
export const conversationDefaultWorkflowSchema = z.strictObject({
  id: z.string().min(1).max(256),
  revision: z.number().int().positive(),
  name: z.string().max(120).optional(),
})
export type ConversationDefaultWorkflow = z.infer<typeof conversationDefaultWorkflowSchema>

/**
 * Durable space and conversation metadata.  Document contents, provider settings,
 * execution facts and run checkpoints deliberately have separate owners.
 */
export const CONVERSATION_STORE_SCHEMA_VERSION = 1 as const

export interface WorkspaceRecord {
  workspaceId: string
  /** Mutable location binding; it is never used as the workspace identity. */
  rootPath: string
  managed: boolean
  authorization: 'user-selected' | 'managed'
  revision: number
  createdAt: number
  updatedAt: number
}

export type ConversationMessageRole = 'user' | 'assistant' | 'system' | 'tool'

export interface ConversationMessage {
  messageId: string
  role: ConversationMessageRole
  text: string
  createdAt: number
  attachmentIds: string[]
  runId?: string
}

/** A frozen, explicit document/selection reference. Paths and live renderer state are not stored here. */
export interface FrozenConversationContextRef {
  contextRefId: string
  documentId: string
  revision: number
  epoch: string
  selectionId?: string
  /** Read-only context; never an implied grant to write the selected objects. */
  selection?: import('./tools').ToolTarget[]
  htmlFocus?: import('./executionDesktop').HtmlFocus
  officeOnly?: import('./executionDesktop').ExecutionDocumentReference['officeOnly']
  glxSelection?: import('./executionDesktop').ExecutionDocumentReference['glxSelection']
  canvasPoint?: import('./executionDesktop').ExecutionDocumentReference['canvasPoint']
  writeScope?: import('./tools').ToolTarget[]
  /** Draft reference identity and pin choice; neither changes authority. */
  referenceId?: string
  pinned?: boolean
  /** Main's location for a recoverable source pin. It never grants access or opens a file on its own. */
  pinnedPath?: string
  displayLabel?: string
}

/** Run checkpoints remain owned by ExecutionRunStore; this is only the conversation index. */
export interface ConversationRunIndex {
  builtinRunIds: string[]
  externalRunIds: string[]
  /** Revocable bridge grants, never provider credentials or external private thread IDs. */
  externalPortIds: string[]
}

/**
 * Optional place a conversation belongs to inside its workspace (Owner 2026-09-24). It only groups the session
 * list: it grants nothing and follows in-app rename/move. It is advisory metadata, so changing it never bumps
 * the conversation revision that guards drafts and messages.
 */
export interface ConversationHome {
  kind: 'folder' | 'file'
  /** Workspace-relative, `/`-separated, never empty (the workspace itself is "no home"). */
  path: string
  /** Set by Main only when the owned file moved into another space; conversation ownership stays put. */
  workspaceId?: string
  /** The folder or file was removed; the conversation is kept and labelled. */
  missing?: true
}

/**
 * M15: the conversation behind one element's AI card. It is not listed with the space's sessions and is cleared
 * when its document closes or the application starts. Unsubmitted input is retained as an ordinary conversation draft.
 */
export interface ConversationElementScope {
  kind: 'element'
  documentId: string
  /** What the card edits, as the teacher sees it ("标题文字"). */
  label: string
}
export function validConversationElement(value: unknown): value is ConversationElementScope {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return Object.keys(item).every(key => key === 'kind' || key === 'documentId' || key === 'label')
    && item.kind === 'element' && typeof item.documentId === 'string' && item.documentId.length > 0
    && typeof item.label === 'string' && item.label.length > 0
}

// Only the chosen references travel with the draft. Open tabs, permissions
// and other live execution context are captured afresh at send time.
export const draftTargetSchema = z.strictObject({
  held: z.enum(['draft', 'withdrawn']).optional(),
  files: z.array(executionFileReferenceSchema),
})
export type DraftTarget = z.infer<typeof draftTargetSchema>
export function originalMessageTarget(context?: ExecutionFileContext): DraftTarget {
  // Embedded Office context is prepared from the GLX reference. It must
  // not turn into a separate ordinary file when the user edits the draft.
  return { held: 'withdrawn', files: context?.references.filter(ref => ref.path !== context.officeCard?.path) ?? [] }
}

export interface ConversationRecord {
  conversationId: string
  workspaceId: string
  title: string
  messages: ConversationMessage[]
  attachmentIds: string[]
  runIndex: ConversationRunIndex
  inputDraft: string
  draftTarget?: DraftTarget
  inputAttachments: import('./attachments').InputAttachmentReference[]
  frozenContextRefs: FrozenConversationContextRef[]
  advancementMode?: ExecutionAdvancementMode
  defaultWorkflow?: ConversationDefaultWorkflow
  home?: ConversationHome
  /** Set only for an element's AI card (M15). */
  element?: ConversationElementScope
  revision: number
  createdAt: number
  updatedAt: number
}

const HOME_PATH_LIMIT = 32767
/** A safe workspace-relative home path: no root, drive, backslash, empty, `.` or `..` segment. */
export function validHomePath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= HOME_PATH_LIMIT && !path.includes('\\') && !path.startsWith('/')
    && !/^[a-zA-Z]:/.test(path) && path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..')
}
export function validConversationHome(home: unknown): home is ConversationHome {
  if (!home || typeof home !== 'object') return false
  const value = home as Record<string, unknown>
  return Object.keys(value).every(key => key === 'kind' || key === 'path' || key === 'workspaceId' || key === 'missing')
    && (value.kind === 'folder' || value.kind === 'file') && validHomePath(value.path)
    && (value.workspaceId === undefined || typeof value.workspaceId === 'string' && value.workspaceId.length > 0)
    && (value.missing === undefined || value.missing === true)
}
/** Whether a conversation's home lies in this explorer scope: a folder includes everything below it; a file only itself. */
export function homeInScope(scope: Pick<ConversationHome, 'kind' | 'path'> & { workspaceId?: string }, home: ConversationHome | undefined): boolean {
  if (!home || home.workspaceId && home.workspaceId !== scope.workspaceId) return false
  const a = home.path.toLocaleLowerCase(), b = scope.path.toLocaleLowerCase()
  return scope.kind === 'file' ? home.kind === 'file' && a === b : a === b || a.startsWith(`${b}/`)
}
/** The home after `from` moved to `to` (a rename or move), or null when the home is not affected. */
export function rebaseHome(home: ConversationHome, from: string, to: string): ConversationHome | null {
  const lower = home.path.toLocaleLowerCase(), prefix = from.toLocaleLowerCase()
  if (lower !== prefix && !lower.startsWith(`${prefix}/`)) return null
  return { ...home, path: to + home.path.slice(from.length) }
}
/** Display name of a home: its last path segment. */
export function homeName(home: Pick<ConversationHome, 'path'>): string { return home.path.split('/').at(-1) ?? home.path }

export interface ConversationStoreState {
  schemaVersion: typeof CONVERSATION_STORE_SCHEMA_VERSION
  workspaces: Record<string, WorkspaceRecord>
  conversations: Record<string, ConversationRecord>
}

export interface ConversationPatch {
  /** Homes change through `setConversationHome` / relocation, never through a revisioned patch. */
  title?: string
  messages?: ConversationMessage[]
  attachmentIds?: string[]
  runIndex?: ConversationRunIndex
  inputDraft?: string
  draftTarget?: DraftTarget
  inputAttachments?: import('./attachments').InputAttachmentReference[]
  frozenContextRefs?: FrozenConversationContextRef[]
}

export interface ReleasedConversationReferences {
  attachmentIds: string[]
  contextRefIds: string[]
  builtinRunIds: string[]
  externalRunIds: string[]
  externalPortIds: string[]
}

export interface ConversationDeletionPorts {
  stopBuiltinRuns(input: { workspaceId: string; conversationId: string; runIds: readonly string[] }): Promise<void>
  revokeExternalPorts(input: { workspaceId: string; conversationId: string; portIds: readonly string[] }): Promise<void>
  /** Durable release intent must precede deletion so a crash can resume resource cleanup. */
  prepareResourceRelease?(input: { workspaceId: string; conversationId: string; runIds: readonly string[] }): Promise<void>
}
