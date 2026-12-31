import { z } from 'zod'
import type { ModelConnectionSnapshot } from './modelProvider'

export const kokoroRoles = ['女1', '男1', '女2', '男2', '女3', '男3', '女4', '男4'] as const
export const kokoroSpeed = { min: 0.5, max: 2 } as const
export const localSpeechLanguages = ['zh-CN', 'en-US', 'en-GB'] as const
/** Installed engines are resolved by the desktop only. A profile never supplies an executable or path. */
export const localSpeechSelectionSchema = z.discriminatedUnion('engine', [
  z.object({ engine: z.literal('windows'), voice: z.string().trim().min(1).max(200).optional() }).strict(),
  z.object({ engine: z.literal('kokoro'), role: z.enum(kokoroRoles),
    speed: z.number().min(kokoroSpeed.min).max(kokoroSpeed.max) }).strict(),
])
export type LocalSpeechSelection = z.infer<typeof localSpeechSelectionSchema>
export const localSpeechPreviewSchema = z.object({
  selection: localSpeechSelectionSchema, language: z.enum(localSpeechLanguages),
}).strict()
export type LocalSpeechPreview = z.infer<typeof localSpeechPreviewSchema>
export interface LocalSpeechInventory {
  defaultEngine: LocalSpeechSelection['engine']
  windows: { voices: readonly { name: string; culture: string }[]; reason?: string }
  kokoro: { reason?: string }
}

export const kokoroInstallationActionSchema = z.enum(['status', 'start', 'cancel'])
export type KokoroInstallationAction = z.infer<typeof kokoroInstallationActionSchema>
export interface KokoroInstallation {
  status: 'available' | 'downloading' | 'installing' | 'ready' | 'cancelled' | 'failed' | 'unsupported'
  totalBytes: number
  receivedBytes: number
  reason?: string
}

export interface LocalSpeechSettingsAPI {
  setCodexSoundDefault?(enabled: boolean): Promise<void>
  localSpeechVoices?(): Promise<LocalSpeechInventory>
  kokoroInstallation?(action: KokoroInstallationAction): Promise<KokoroInstallation>
  previewLocalSpeech?(input: LocalSpeechPreview): Promise<{ voice: string; wavBase64: string }>
}

/** Explicit speech settings; a conversation or image role does not enable this route. */
export const speechGenerationSelectionSchema = z.object({
  connectionId: z.string().trim().min(1).max(512),
  model: z.string().trim().min(1).max(512),
  voice: z.string().trim().min(1).max(200),
  format: z.enum(['mp3', 'wav']),
  /** Explicitly declared by the configured compatible API; absent means unsupported. */
  supportsInstructions: z.boolean().optional(),
  supportsSpeed: z.boolean().optional(),
}).strict()
export type SpeechGenerationSelection = z.infer<typeof speechGenerationSelectionSchema>
/** Host-owned snapshot stored with the accepted task; contains no credential bytes. */
export interface SpeechSelectionSnapshot {
  codexSound?: boolean
  local?: LocalSpeechSelection
  selection?: SpeechGenerationSelection
  connection?: ModelConnectionSnapshot
  unavailableReason?: string
}
