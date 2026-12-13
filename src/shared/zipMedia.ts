import { deflateSync } from 'fflate'

// Silent audio and simple recordings can still compress well. Only skip
// DEFLATE when all three samples would save less than 2% of their size.
export function shouldStoreMedia(bytes: Uint8Array): boolean {
  if (bytes.length < 256 * 1024) return false
  const size = 16 * 1024
  for (const position of [0.15, 0.5, 0.85]) {
    const start = Math.floor(bytes.length * position)
    if (deflateSync(bytes.subarray(start, start + size), { level: 1 }).length < size * 0.98) return false
  }
  return true
}
