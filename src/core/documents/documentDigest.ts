import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

// Host and browser must agree byte-for-byte on existing receipts. Avoid
// materializing another UTF-8 copy in JS when Node can hash the input itself.
const nativeHash = typeof process === 'undefined' ? undefined : process.getBuiltinModule?.('node:crypto')?.hash
function digest(value: Uint8Array | string): string {
  if (nativeHash) return nativeHash('sha256', value, 'hex')
  return bytesToHex(sha256(typeof value === 'string' ? new TextEncoder().encode(value) : value))
}

/** Tagged encoding keeps bytes distinct from user objects and ignores key order. */
function encode(value: unknown, compactBytes = false): unknown {
  if (value === null) return ['null']
  if (Object.prototype.toString.call(value) === '[object Uint8Array]') {
    const bytes = value as Uint8Array
    return compactBytes ? ['bytes', bytes.byteLength, digest(bytes)] : ['bytes', Array.from(bytes)]
  }
  if (Array.isArray(value)) return ['array', value.map(item => encode(item, compactBytes))]
  if (typeof value === 'object') {
    return ['object', Object.keys(value).sort().map(key => [key, encode((value as Record<string, unknown>)[key], compactBytes)])]
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('文档操作包含无效数字')
  if (['string', 'number', 'boolean', 'undefined'].includes(typeof value)) return [typeof value, value]
  throw new TypeError('文档操作只能包含可序列化的数据')
}

export function documentDigest(value: unknown): string {
  return digest(JSON.stringify(encode(value)))
}

/** Versioned Session request identity; resource views hash in place without numeric JSON copies. */
export function documentOperationDigest(value: unknown): string {
  return `op-v2:${digest(JSON.stringify(encode(value, true)))}`
}
