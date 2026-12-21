import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'

export class GlxError extends Error {
  constructor(readonly code: 'invalid-container' | 'invalid-entry' | 'invalid-slot' | 'passphrase-required'
    | 'authentication-failed' | 'closed' | 'missing-entry', message: string) {
    super(message)
    this.name = 'GlxError'
  }
}

const NONCE = 12, TAG = 16
export const GLX_SEAL_OVERHEAD = NONCE + TAG

/** Each record, including a replacement at the same address, gets a fresh 96-bit nonce. */
export function sealGlx(dek: Uint8Array, aad: string, data: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE)
  const cipher = createCipheriv('aes-256-gcm', dek, nonce, { authTagLength: TAG })
  cipher.setAAD(Buffer.from(aad))
  return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()])
}

export function unsealGlx(dek: Uint8Array, aad: string, sealed: Uint8Array): Buffer {
  try {
    if (sealed.length < GLX_SEAL_OVERHEAD) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', dek, sealed.subarray(0, NONCE), { authTagLength: TAG })
    decipher.setAAD(Buffer.from(aad))
    decipher.setAuthTag(sealed.subarray(-TAG))
    const plain = decipher.update(sealed.subarray(NONCE, -TAG))
    decipher.final() // GCM has no padding. Never expose update() before checking the tag.
    return plain
  } catch {
    throw new GlxError('authentication-failed', 'GLX 身份验证失败，请检查口令或文件完整性')
  }
}

// Shared across installations by design. This slot allows offline collaboration
// and cannot protect against a user who has the client. Password files omit it.
const APP_KEK = Buffer.from('5ec140a5df70b86cc6477d3e66c19dff757269fdf5ef943f26837e8afb5c90b7', 'hex')
const SCRYPT = { kdf: 'scrypt', N: 131072, r: 8, p: 1 } as const
type Wrapping = { type: 'app-wrap' } | ({ type: 'passphrase'; salt: string } & typeof SCRYPT)
type ActiveSlot = Wrapping & { wrappedKey: string }
export type GlxKeySlot = ActiveSlot | { type: 'account-reserved' }
export interface GlxHeader {
  readonly version: 2
  readonly fileId: string
  readonly keySlots: readonly [Readonly<ActiveSlot>]
}

function derive(passphrase: string | undefined, salt: string): Promise<Buffer> {
  if (typeof passphrase !== 'string' || !passphrase.length) throw new GlxError('passphrase-required', '此 GLX 需要口令')
  return new Promise((resolve, reject) => {
    // Use only the fixed profile, never attacker-supplied scrypt work factors.
    scrypt(passphrase, Buffer.from(salt, 'hex'), 32, { ...SCRYPT, maxmem: 256 * 1024 * 1024 },
      (error, result) => error ? reject(error) : resolve(result))
  })
}

function slotAAD(fileId: string, slot: Wrapping): string {
  return JSON.stringify(['GLX', 2, 'key', fileId, slot.type, slot.type === 'passphrase' ? slot.salt : null])
}

function activeSlot(header: GlxHeader): ActiveSlot {
  const slot = header?.keySlots?.[0]
  if (header?.version !== 2 || typeof header.fileId !== 'string' || !/^[a-f0-9]{32}$/.test(header.fileId)
    || !Array.isArray(header.keySlots) || header.keySlots.length !== 1 || !slot
    || typeof slot.wrappedKey !== 'string' || !/^[a-f0-9]{120}$/.test(slot.wrappedKey)
    || (slot.type !== 'app-wrap' && !(slot.type === 'passphrase' && typeof slot.salt === 'string' && /^[a-f0-9]{32}$/.test(slot.salt)
      && slot.kdf === SCRYPT.kdf && slot.N === SCRYPT.N && slot.r === SCRYPT.r && slot.p === SCRYPT.p))) {
    throw new GlxError('invalid-slot', 'GLX 密钥槽缺失或不受支持')
  }
  return slot
}

/** Only the wrapped header can survive serialization. The main process retains
 * the KEK for Save As with the same password and a new independent file DEK. */
export class GlxKey {
  readonly #dek: Buffer
  readonly #kek: Buffer
  constructor(readonly header: GlxHeader, dek: Buffer, kek: Buffer) {
    activeSlot(header)
    Object.freeze(header.keySlots[0])
    Object.freeze(header.keySlots)
    Object.freeze(header)
    this.#dek = dek
    this.#kek = kek
  }
  get dek(): Buffer { return this.#dek }
  newFileKey(): GlxKey {
    const slot = this.header.keySlots[0]
    return wrap(slot.type === 'passphrase' ? { type: slot.type, ...SCRYPT, salt: slot.salt } : { type: slot.type }, this.#kek)
  }
}

function wrap(wrapping: Wrapping, kek: Buffer): GlxKey {
  const fileId = randomBytes(16).toString('hex'), dek = randomBytes(32)
  const wrappedKey = sealGlx(kek, slotAAD(fileId, wrapping), dek).toString('hex')
  return new GlxKey({ version: 2, fileId, keySlots: [{ ...wrapping, wrappedKey }] }, dek, kek)
}

export async function createGlxKey(passphrase?: string | GlxKey): Promise<GlxKey> {
  if (passphrase instanceof GlxKey) return passphrase.newFileKey()
  if (passphrase === undefined) return wrap({ type: 'app-wrap' }, APP_KEK)
  const salt = randomBytes(16).toString('hex')
  return wrap({ type: 'passphrase', ...SCRYPT, salt }, await derive(passphrase, salt))
}

function unwrap(header: GlxHeader, slot: ActiveSlot, kek: Buffer): GlxKey {
  const dek = unsealGlx(kek, slotAAD(header.fileId, slot), Buffer.from(slot.wrappedKey, 'hex'))
  return new GlxKey(header, dek, kek)
}

export function unlockGlxAppKey(header: GlxHeader): GlxKey {
  const slot = activeSlot(header)
  if (slot.type !== 'app-wrap') throw new GlxError('passphrase-required', '此 GLX 需要口令')
  return unwrap(header, slot, APP_KEK)
}

export async function unlockGlxKey(header: GlxHeader, passphrase?: string): Promise<GlxKey> {
  const slot = activeSlot(header)
  return unwrap(header, slot, slot.type === 'app-wrap' ? APP_KEK : await derive(passphrase, slot.salt))
}
