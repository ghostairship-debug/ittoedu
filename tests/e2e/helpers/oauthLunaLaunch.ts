import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export type LunaAcceptanceEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type LunaAcceptanceConcurrency = number | 'owner'
export type OAuthAcceptanceModel = 'gpt-6-luna' | 'gpt-6.1-sol' | 'gpt-6.2-sol'
export type OAuthAcceptanceEffort = LunaAcceptanceEffort
export type OAuthAcceptanceSelection = { model: OAuthAcceptanceModel; effort: OAuthAcceptanceEffort }
export type OAuthAcceptanceLaunchOptions = { model?: OAuthAcceptanceModel; runtimeRoot?: string }

export const { resolveOAuthAcceptanceSelection, resolveOAuthAcceptanceConcurrency,
  assertIsolatedAcceptanceProfile, acceptanceRequestModel, matchesAcceptanceModel } = require('./oauthAcceptanceConfig.cjs') as {
  resolveOAuthAcceptanceSelection(model: unknown, effort: unknown): OAuthAcceptanceSelection
  resolveOAuthAcceptanceConcurrency(value?: unknown): LunaAcceptanceConcurrency
  assertIsolatedAcceptanceProfile(owner: string, profile: string): void
  acceptanceRequestModel(kind: unknown, model: OAuthAcceptanceModel): OAuthAcceptanceModel
  matchesAcceptanceModel(actual: unknown, expected: OAuthAcceptanceModel): boolean
}

/** Keep the original encrypted credential owner; only nonsecret role choices are isolated. */
export function oauthLunaLaunch(root: string, directory: string, profile: string, effort: OAuthAcceptanceEffort,
  nativeConcurrency: LunaAcceptanceConcurrency = 1, options: OAuthAcceptanceLaunchOptions = {}) {
  const selection = resolveOAuthAcceptanceSelection(options.model, effort)
  resolveOAuthAcceptanceConcurrency(nativeConcurrency)
  const owner = process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE?.trim()
  if (!owner) throw new Error('Set GUOLING_GPT_OAUTH_OWNER_PROFILE to the existing authorized GPT OAuth profile. No API/provider fallback is allowed.')
  assertIsolatedAcceptanceProfile(owner, profile)
  if (!existsSync(join(owner, 'workbench-v2/settings/execution-settings-v1.json'))) throw new Error('The existing OAuth owner settings are unavailable')
  const runtimeRoot = resolve(options.runtimeRoot ?? root)
  mkdirSync(directory, { recursive: true })
  const bootstrap = mkdtempSync(join(directory, 'oauth-bootstrap-')), evidence = join(bootstrap, 'evidence.json')
  const source = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8')) as { name: string; version: string }
  // The harness stays in the source checkout while all application modules and
  // resources are loaded from the selected (optionally frozen) runtime root.
  writeFileSync(join(bootstrap, 'package.json'), JSON.stringify({ name: source.name, version: source.version, main: join(root, 'tests/e2e/helpers/oauthLunaMain.cjs') }))
  const config = join(bootstrap, 'config.json')
  writeFileSync(config, JSON.stringify({ root: runtimeRoot, harnessRoot: resolve(root), owner: resolve(owner), profile: resolve(profile), evidence, ...selection, nativeConcurrency }))
  return { args: [bootstrap, `--user-data-dir=${resolve(owner)}`, `--luna-config=${config}`], evidence }
}
