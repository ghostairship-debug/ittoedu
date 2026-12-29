export type MediaInput = { name: string; mimeType: string; bytes: Uint8Array }
export interface MediaEvidence {
  instruction: string
  images?: MediaInput[]
  audio?: MediaInput
}

/** One send captures one selection. A response can only edit that same revision. */
export interface MediaEditContext {
  id: string
  version: string
  label: string
  capture(): Promise<MediaEvidence>
  apply(edit: unknown): Promise<void>
}
