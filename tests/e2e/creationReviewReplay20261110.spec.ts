import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchM20, closeM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })

test('independently rechecks the original sealed candidate once without resuming production', async () => {
  test.skip(process.env.GUOLING_CREATION_REVIEW_REPLAY !== '1', 'Opt in only after reviewing the one-request repair-validation plan')
  test.setTimeout(180_000)
  expect(process.platform).toBe('win32')
  const sourceDirectory = process.env.GUOLING_CREATION_REVIEW_SOURCE?.trim()
  const expectedBuildId = process.env.GUOLING_CREATION_REVIEW_BUILD_ID?.trim()
  expect(sourceDirectory, 'Choose the original completed sample directory').toBeTruthy()
  expect(expectedBuildId, 'Require an explicitly stamped current runtime').toBeTruthy()
  expect(process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE, 'Use the existing authorized OAuth owner').toBeTruthy()
  const runtimeRoot = resolve(process.env.GUOLING_CREATION_REVIEW_RUNTIME_ROOT?.trim() || '.')
  const reference = JSON.parse(readFileSync(resolve('tests/fixtures/creationReviewOriginalCandidate20261110.json'), 'utf8'))
  const base = resolve('output/creation-review-replay-20261110'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'review-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const helper = resolve('tests/e2e/helpers/creationReviewReplay20261110.cjs')
  let app: ElectronApplication | undefined
  try {
    ;({ app } = await launchM20({ directory, workspace, profile }, { visible: true, runtimeRoot,
      oauthModel: 'gpt-6-luna', oauthEffort: 'high', oauthNativeConcurrency: 'owner' }))
    const prepared = await app.evaluate(async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const harness = load(input.helper)
      ;(globalThis as any).__creationReviewReplay = harness
      return harness.prepare(input.options)
    }, { helper, options: { directory, sourceDirectory: resolve(sourceDirectory!), runtimeRoot, expectedBuildId,
      candidateId: reference.candidate.id, expectedRecordSha256: reference.provenance.recordSha256 } })
    expect(prepared.requestCount).toBe(0); expect(prepared.fetchCount).toBe(0)
    expect(prepared.filesVerified).toBe(152); expect(prepared.sourceCount).toBe(78); expect(prepared.imageCount).toBe(2)
    // Claim the durable single paid-attempt slot only after every source/runtime
    // preflight has passed. A second process cannot silently submit again.
    writeFileSync(join(base, 'attempt.json'), JSON.stringify({ claimedAt: Date.now(), directory,
      buildId: prepared.build.buildId, candidateId: prepared.sourceCandidateId,
      sourceRecordSha256: prepared.originalRecordSha256, sourceDirectory: resolve(sourceDirectory!),
      job: prepared.newJob, purpose: 'independent-contract-fix-validation', originalWorkflowResumed: false }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
    await app.evaluate(async () => (globalThis as any).__creationReviewReplay.start())
    let result: any
    await expect.poll(async () => {
      result = await app!.evaluate(async () => (globalThis as any).__creationReviewReplay.poll())
      return result.terminal
    }, { timeout: 120_000, intervals: [1000] }).toBe(true)
    expect(result.facts.requestCount).toBe(1); expect(result.facts.fetchCount).toBe(1)
    expect(result.facts.originalEvidenceUnchanged).toBe(true)
    expect(result.facts.originalWorkflowResumed).toBe(false); expect(result.facts.productionRequests).toBe(0)
    // Completion describes this independent probe. Its actual verdict may still
    // be blocking/unverified and is never copied into the original workflow.
    expect(result.status).toBe('ready')
    expect(result.facts.job.candidateComplete).toBe(true)
    const report = JSON.parse(result.facts.job.summary)
    expect(report.candidateId).toBe(reference.candidate.id)
    expect(Array.isArray(report.assessments)).toBe(true)
    expect(result.facts.reviewGate.data.assessments.map((entry: { check: string }) => entry.check).sort()).toEqual(['content', 'visual'])
    expect(result.facts.reviewGate.data.uncovered).toEqual(['interaction'])
  } catch (error) {
    writeFileSync(join(directory, 'failure.json'), JSON.stringify({ status: 'failed', originalWorkflowResumed: false,
      t1Measurement: false, error: error instanceof Error ? { name: error.name, message: error.message } : String(error) }, null, 2) + '\n')
    throw error
  } finally {
    if (app) {
      try { await app.evaluate(async () => { await (globalThis as any).__creationReviewReplay?.cancel() }) }
      finally { await closeM20(app) }
    }
  }
})
