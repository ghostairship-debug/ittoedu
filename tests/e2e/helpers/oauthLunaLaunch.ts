import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export type LunaAcceptanceEffort = 'none' | 'low' | 'medium' | 'high'
export type LunaAcceptanceConcurrency = number | 'owner'

/** Keep the original encrypted credential owner; only nonsecret role choices are isolated. */
export function oauthLunaLaunch(root: string, directory: string, profile: string, effort: LunaAcceptanceEffort, nativeConcurrency: LunaAcceptanceConcurrency = 1) {
  const owner = process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE?.trim()
  if (!owner) throw new Error('Set GUOLING_GPT_OAUTH_OWNER_PROFILE to the existing authorized GPT OAuth profile. No API/provider fallback is allowed.')
  if (resolve(owner).toLowerCase() === resolve(profile).toLowerCase()) throw new Error('Acceptance documents must use an isolated profile')
  if (!existsSync(join(owner, 'workbench-v2/settings/execution-settings-v1.json'))) throw new Error('The existing OAuth owner settings are unavailable')
  mkdirSync(directory, { recursive: true })
  const bootstrap = mkdtempSync(join(directory, 'oauth-bootstrap-')), evidence = join(bootstrap, 'evidence.json')
  const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string }
  writeFileSync(join(bootstrap, 'package.json'), JSON.stringify({ name: source.name, version: source.version, main: join(root, 'tests/e2e/helpers/oauthLunaMain.cjs') }))
  const config = join(bootstrap, 'config.json')
  writeFileSync(config, JSON.stringify({ root, owner: resolve(owner), profile: resolve(profile), evidence, effort, nativeConcurrency }))
  return { args: [bootstrap, `--user-data-dir=${resolve(owner)}`, `--luna-config=${config}`], evidence }
}
