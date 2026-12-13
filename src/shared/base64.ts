const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Use direct byte conversion when available. Keep older offline players
 * and headless exporters independent of Node's Buffer. */
export function bytesToBase64(bytes: Uint8Array): string {
  const view = bytes as Uint8Array & { toBase64?(): string }
  if (view.toBase64) return view.toBase64()
  if (typeof globalThis.btoa === 'function') {
    const chunks: string[] = []
    // Encoding whole triples keeps padding out of the middle of the result.
    const size = 24_576
    for (let offset = 0; offset < bytes.length; offset += size) {
      chunks.push(globalThis.btoa(String.fromCharCode(...bytes.subarray(offset, offset + size))))
    }
    return chunks.join('')
  }
  let encoded = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const value = (bytes[index]! << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0)
    encoded += alphabet[(value >>> 18) & 63]! + alphabet[(value >>> 12) & 63]!
      + (index + 1 < bytes.length ? alphabet[(value >>> 6) & 63]! : '=')
      + (index + 2 < bytes.length ? alphabet[value & 63]! : '=')
  }
  return encoded
}

export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const array = Uint8Array as Uint8ArrayConstructor & { fromBase64?(value: string): Uint8Array<ArrayBuffer> }
  if (array.fromBase64) return array.fromBase64(encoded)
  const binary = globalThis.atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
