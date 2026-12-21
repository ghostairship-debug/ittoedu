/** Private Studio files. Neither caller paths nor unbounded media buffers
 * cross the desktop bridge. */
export const studioChunkBytes = 1024 * 1024
export const studioGeneratedName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:svg|vtt|png|jpg|webp|avif|mp3|wav|ogg|m4a|mp4|webm|ogv|json)$/

export type StudioFileRequest = { workspaceId: string; name: string } & (
  | { type: 'read'; offset: number }
  | { type: 'size' | 'remove' }
  | { type: 'write'; upload: string; offset: number; bytes: Uint8Array; final: boolean }
  | { type: 'abort'; upload: string }
)
export type StudioFilesAPI = (request: StudioFileRequest) => Promise<{ size: number; bytes?: Uint8Array } | undefined>
