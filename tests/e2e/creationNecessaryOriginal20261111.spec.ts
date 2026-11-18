import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchM20, closeM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })

test('blocks original 24-page necessary failures and consumes the actual frozen P22 save failure with zero model calls', async () => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_CREATION_NECESSARY_ORIGINAL !== '1', 'Explicit fixed-input zero-model acceptance')
  test.setTimeout(600_000)
  const expectedBuildId = process.env.GUOLING_CREATION_NECESSARY_BUILD_ID
  expect(expectedBuildId, 'Require the reviewed current renderer and main build').toBeTruthy()
  const runtimeRoot = resolve('.'), base = resolve('output/creation-remediation-20261111/necessary-original')
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const helper = resolve('tests/e2e/helpers/creationNecessaryOriginal20261111.cjs')
  let app: ElectronApplication | undefined
  const oldOffline = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  try {
    ;({ app } = await launchM20({ directory, workspace, profile }, { visible: true, runtimeRoot }))
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getURL()),
      { timeout: 45_000 }).toContain('/index.html')
    await app.evaluate(async ({ app, BrowserWindow }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const harness = load(input.helper)
      ;(globalThis as any).__creationNecessaryOriginal = harness
      return harness.prepare({ ...input.options, rendererEntryUrl: BrowserWindow.getAllWindows()[0]!.webContents.getURL() })
    }, { helper, options: { directory, runtimeRoot, expectedBuildId } })
    const cases = await app.evaluate(async () => (globalThis as any).__creationNecessaryOriginal.necessaryCases())
    const richText = await app.evaluate(async () => (globalThis as any).__creationNecessaryOriginal.richTextCase())
    // Exercise the real action chain even if a necessary-condition regression remains.
    const interaction = await app.evaluate(async () => (globalThis as any).__creationNecessaryOriginal.interaction())
    expect(richText.visibleRequired.verdict).toBe('pass')
    expect(richText.clippedRequired.verdict).toBe('blocking')
    expect(richText.inlineBlockRequired.verdict).toBe('pass')
    for (const row of cases) {
      expect(row.originalProducerDeclaredReview).toBe(false)
      expect(row.coldRecovery).toBe(true)
      expect(row.necessary.assessments.every((item: any) => item.verdict === 'blocking')).toBe(true)
      expect(row.gate.data.verdict).toBe('blocking'); expect(row.gate.data.next).toBe('stop')
      expect(row.delivery).toMatchObject({ blocked: true, code: 'creation-delivery-blocked' })
    }
    expect(interaction.runtimeReadFromSealedJob).toBe(true)
    expect(interaction.observedFailure).toMatchObject({ securityError: true, successVisible: false })
    expect(interaction.gate.data).toMatchObject({ verdict: 'blocking', checked: ['interaction'], next: 'stop' })
    expect(interaction.gate.data.hostReview.childRunId).toBe(interaction.proof.childRunId)
    expect(interaction.missingActionsGate.data).toMatchObject({ verdict: 'unverified', next: 'stop' })
    expect(interaction.delivery).toMatchObject({ blocked: true, code: 'creation-delivery-blocked' })
    writeFileSync(join(base, 'latest.json'), JSON.stringify({ directory, status: 'passed', expectedBuildId, modelRequests: 0 }, null, 2))
  } catch (error) {
    writeFileSync(join(directory, 'failure.json'), JSON.stringify({ message: error instanceof Error ? error.message : String(error) }, null, 2))
    throw error
  } finally {
    if (app) {
      try { await app.evaluate(async () => (globalThis as any).__creationNecessaryOriginal?.finish()) }
      finally { await closeM20(app) }
    }
    if (oldOffline === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = oldOffline
  }
})
