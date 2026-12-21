/** Existing no-model startup probe shared with experimentOwnerBootstrap. */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { createElectronCredentialEncryption } from '../../src/main/workbench/providers/providerCredentials'

const json = (value: unknown) => JSON.stringify(value, (_key, item) => item instanceof Uint8Array ? [...item] : item, 2)
const write = (filename: string, value: unknown) => fs.writeFile(filename, json(value))
function credentialFailure(error: unknown, phase: string) {
  const value = error && typeof error === 'object' ? error as any : {}
  const name = ['Error', 'TypeError', 'RangeError', 'ExecutionSettingsError', 'ChatGPTOAuthError', 'AbortError', 'DOMException'].includes(value.name) ? value.name : 'OtherError'
  const code = typeof value.code === 'string' && /^(?:credential-|oauth-|secure-storage-|encryption-|invalid-oauth-|stale-)[a-z0-9-]{1,70}$/.test(value.code) ? value.code : null
  const status = value.httpStatus ?? value.status
  const message = typeof value.message === 'string' ? value.message : ''
  const machineError = /safeStorage.*temporarily unavailable/i.test(message) ? 'safe-storage-temporarily-unavailable'
    : /decrypt.*ciphertext|ciphertext.*decrypt/i.test(message) ? 'safe-storage-decrypt-failed'
    : /safeStorage.*before.*ready/i.test(message) ? 'safe-storage-not-ready'
    : /Expected.*buffer/i.test(message) ? 'safe-storage-input-type'
    : typeof value.cause?.code === 'string' && /^E[A-Z0-9_]{1,50}$/.test(value.cause.code) ? value.cause.code : null
  return { name, code, phase, httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null, machineError }
}
export async function noteCredentialFailure(out: string, error: unknown, phase: string) {
  await fs.appendFile(path.join(out, 'credential-diagnostics.jsonl'), JSON.stringify(credentialFailure(error, phase)) + '\n')
}
async function observedEncryption(out: string) {
  const encryption = await createElectronCredentialEncryption()
  return { isEncryptionAvailable: () => encryption.isEncryptionAvailable(),
    encryptString: async (plaintext: string) => { try { return await encryption.encryptString(plaintext) }
      catch (error) { await noteCredentialFailure(out, error, 'safe-storage-encrypt'); throw error } },
    decryptString: async (ciphertext: Uint8Array) => { try { return await encryption.decryptString(ciphertext) }
      catch (error) { await noteCredentialFailure(out, error, 'safe-storage-decrypt'); throw error } } }
}

/** Zero-model, zero-network probe of the existing credential owner; no cipher/key/token is exported or copied. */
export async function probeDirectoryConsumerCredentials(config: { out: string; originalProfile: string; domainProfile?: string; domainSessionData?: string; requireOriginalStartupContext?: boolean }) {
  await app.whenReady()
  const startupUserDataSwitch = app.commandLine.getSwitchValue('user-data-dir')
  const facts: any = { status: 'started', modelProviderEntries: 0, actualNetworkRequests: 0,
    profile: app.getPath('userData'), credentialOwnerProfile: config.originalProfile, credentialCopied: false,
    sessionDataAtProbe: app.getPath('sessionData'), startupUserDataSwitch,
    originalStartupContextRequired: !!config.requireOriginalStartupContext,
    startupUserDataMatched: !!startupUserDataSwitch && path.resolve(startupUserDataSwitch) === path.resolve(config.originalProfile),
    localStateCopied: false, tokenValidityProbed: false }
  try {
    if (config.requireOriginalStartupContext) {
      assert(facts.startupUserDataMatched, 'Original crypto context requires the original --user-data-dir at process launch')
      assert.equal(path.resolve(facts.profile), path.resolve(config.originalProfile), 'Original userData path differs at decrypt')
      assert.equal(path.resolve(facts.sessionDataAtProbe), path.resolve(config.originalProfile), 'Original sessionData path differs at decrypt')
    }
    const encryption = await observedEncryption(config.out)
    facts.secureStorageAvailable = await encryption.isEncryptionAvailable()
    const store = new ExecutionSettingsStore({ directory: path.join(config.originalProfile, 'workbench-v2/settings'), encryption })
    const before = (await store.read()).profile, selected = await store.snapshot('conversation')
    assert.equal(selected.connection.auth.kind, 'oauth')
    // The store decrypts in memory. Only a presence bit escapes this lexical scope.
    facts.credentialReadable = await store.readOAuthCredential(selected.connection.auth.credentialRef).then(entry => !!entry.credential)
    if (facts.credentialReadable && config.domainProfile) {
      // Explicit test bootstrap: crypto was initialized in its owner context. Domain services are not installed yet.
      app.setPath('userData', config.domainProfile)
      if (config.domainSessionData) app.setPath('sessionData', config.domainSessionData)
      const independentStore = new ExecutionSettingsStore({ directory: path.join(config.originalProfile, 'workbench-v2/settings'),
        encryption: await observedEncryption(config.out) })
      facts.domainProfile = app.getPath('userData')
      facts.domainSessionData = app.getPath('sessionData')
      facts.credentialReadableAfterDomainSwitch = await independentStore.readOAuthCredential(selected.connection.auth.credentialRef).then(entry => !!entry.credential)
      assert(facts.credentialReadableAfterDomainSwitch, 'Credential owner unavailable after domain path switch')
    }
    assert.deepEqual((await store.read()).profile, before)
    facts.status = facts.credentialReadable ? 'decryption-readable-token-validity-unprobed' : 'credential-unavailable'
    facts.profileRolesUnchanged = true
  } catch (error) {
    await noteCredentialFailure(config.out, error, 'credential-store-read')
    facts.status = 'credential-read-failed'; facts.failure = credentialFailure(error, 'credential-store-read')
  }
  await write(path.join(config.out, 'credential-preflight.json'), facts)
  return facts
}
