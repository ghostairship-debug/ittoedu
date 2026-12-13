import { bytesToBase64 } from '../../../shared/base64'

/** Works in browser and headless producers without Node or renderer imports. */
export function componentAssetDataUrl(bytes: Uint8Array, mimeType = 'application/octet-stream'): string {
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`
}
