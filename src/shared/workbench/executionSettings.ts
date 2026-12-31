import type { ModelConnectionSnapshot, ModelJsonObject, ModelSelection } from './modelProvider'
import { effectiveModelProtocol } from './modelRouting'
import type { BodyStreamingRecord } from './bodyStreaming'
import type { ModelCapabilityRecord } from './modelCapabilities'
import type { LocalSpeechSelection, SpeechGenerationSelection } from './speechSettings'

export const executionRoles = ['conversation', 'vision', 'imageGenerate', 'imageEdit', 'compression'] as const
/** Conversation covers dialogue and planning; the other model roles remain independent. */
export type ExecutionRole = typeof executionRoles[number]
export const DEFAULT_NATIVE_CONCURRENCY_LIMIT = 10
export const MAX_NATIVE_CONCURRENCY_LIMIT = 32
export interface ExecutionRoleSelection {
  connectionId: string
  model: string
  parameters?: ModelJsonObject
  /** Re-resolve this OAuth role when the account's model catalog refreshes. */
  followOAuthDefault?: true
  /** Reference model used to describe an unfamiliar alias; the actual request keeps model. */
  capabilityModel?: string
}
/** A favorite names the actual route as well as the model; it never changes the selected role. */
export interface ExecutionModelFavorite {
  connectionId: string
  model: string
}
export interface ExecutionProfile {
  revision: number
  updatedAt: string
  search?: import('./searchSettings').SearchSettings
  /** An explicit remote speech route; ordinary text/image roles never enable it. */
  speech?: SpeechGenerationSelection | null
  localSpeech?: LocalSpeechSelection | null
  /** Frozen when a new root task starts; its descendants share this capacity. */
  nativeConcurrencyLimit?: number
  roles: Record<Exclude<ExecutionRole, 'compression'>, ExecutionRoleSelection | null> & { compression?: ExecutionRoleSelection | null }
}
export type ExecutionConnectionConfiguration = Omit<ModelConnectionSnapshot, 'id' | 'revision' | 'auth'> & {
  authKind: ModelConnectionSnapshot['auth']['kind']
}
/** API key is accepted only by this write operation and is never returned by settings reads. */
export interface SaveExecutionConnection {
  id?: string
  expectedRevision?: number
  connection: ExecutionConnectionConfiguration
  apiKey?: string
}
export interface ExecutionConnectionView {
  connection: ModelConnectionSnapshot
  /** Display only in local account settings. Never part of a model selection or identity. */
  accountEmail?: string
  hasCredential: boolean
  revoked: boolean
}
export interface ExecutionSettingsView {
  /** Device preference for new tasks, independent of the API key profile. */
  codexSound?: boolean
  /** Main-owned preview for the two submission routes. Rechecked against the frozen selection. */
  audioInput?: { conversation: boolean; withImages: boolean }
  modelFavorites?: ExecutionModelFavorite[]
  bodyStreamingObservations?: BodyStreamingRecord[]
  capabilityRecords?: ModelCapabilityRecord[]
  connections: ExecutionConnectionView[]
  profile: ExecutionProfile
  secureStorageAvailable: boolean
}
export function settingsAcceptAudio(settings: ExecutionSettingsView, explicitImages: boolean): boolean {
  return settings.audioInput?.[explicitImages ? 'withImages' : 'conversation'] === true
}
export function supportsWavInput(selection: ModelSelection): boolean {
  return selection.audioInput === true && effectiveModelProtocol(selection) === 'openai-chat'
}
export interface SaveExecutionProfile {
  expectedRevision?: number
  roles: ExecutionProfile['roles']
  search?: import('./searchSettings').SearchSettings
  /** Omission preserves the saved route; null explicitly disables the remote speech API. */
  speech?: SpeechGenerationSelection | null
  localSpeech?: LocalSpeechSelection | null
  nativeConcurrencyLimit?: number
}
export interface ExecutionSelectionSnapshot extends ModelSelection {
  role: ExecutionRole
  profileRevision: number
  profileUpdatedAt: string
  nativeConcurrencyLimit?: number
}
/** Settings discovery only; IDs and known parameters contain no credential material. */
export interface AvailableDelegationModel extends ExecutionRoleSelection {
  provider: string
  protocol: ModelConnectionSnapshot['protocol']
  reasoning?: import('./modelReasoning').ResolvedModelReasoning
}
