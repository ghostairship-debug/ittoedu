// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { candidateManifest, changedValidationInputs, fixedBehaviorTests, runSelectedTests, selectValidation, verifyExecution,
  changesFromBaseline, discoverValidation, requireSourceBaseline, reusableTests, suiteEvidence,
  type CandidateIdentity, type ExecutionReport } from '../../scripts/check-core-experience-validation'

const identity: CandidateIdentity = { checkout: 'actual-merge-checkout', content: 'uncommitted-combination', policy: 'independent-baseline' }
const plan = selectValidation(['src/core/documents/DocumentSession.ts'])
const passed = (): ExecutionReport => ({ identity: { ...identity }, exitCode: 0,
  boundary: { files: 10, edges: 20, violations: [] },
  vitest: { success: true, testResults: plan.tests.map(name => ({ name: `/candidate/${name}`,
    assertionResults: [{ fullName: 'protected behavior', status: 'passed' }] })) } })
const temporary: string[] = []
afterEach(() => { temporary.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })) })

describe('NI08 trusted obligations and execution evidence', () => {
  it('keeps the small fixed behavior set and separates trusted pure-document N/A', () => {
    expect(plan.tests).toEqual([
      'tests/integration/g20MarkdownRepeatedSelection.test.ts',
      'tests/integration/stage1/1jGlxTransactions.test.ts',
      'tests/unit/g20DocumentSession.test.ts',
    ])
    const docs = selectValidation(['docs/development-plan/CURRENT_STATUS.md', 'README.md'])
    expect(docs).toMatchObject({ status: 'not-applicable', tests: [], importBoundaries: false })
    expect(verifyExecution(docs, identity)).toEqual([])
    expect(selectValidation(['src/unknownDynamicRegistry.ts']).status).toBe('selected')
  })

  it('does not freeze ordinary test paths when features or their tests move', () => {
    for (const source of ['src/main/ipc.ts', 'src/renderer/glx/GlxWorkspace.tsx', 'src/shared/workbench/glxDesktop.ts',
      'scripts/prepare-source-launch.mjs', 'docs/creative-production/works/blue-descent/media/movie.mp4', 'electron-builder.yml']) {
      expect(selectValidation([source, 'tests/unit/renamed.test.ts']).tests).toEqual(plan.tests)
    }
  })

  it('accepts completed selected checks and permits reuse only for the same content, checkout and policy', () => {
    expect(verifyExecution(plan, identity, passed())).toEqual([])
    for (const key of ['checkout', 'content', 'policy'] as const) {
      const report = passed()
      report.identity[key] = 'other'
      expect(verifyExecution(plan, identity, report)).toContain(`wrong ${key} identity`)
    }
  })

  it('rejects exit-zero without a report, removed suites and zero matches', () => {
    expect(verifyExecution(plan, identity)).toContain('missing execution report')
    const missing = passed()
    delete missing.vitest
    expect(verifyExecution(plan, identity, missing)).toContain('missing or failed Vitest JSON report')
    const removed = passed()
    removed.vitest!.testResults!.pop()
    expect(verifyExecution(plan, identity, removed).some(error => error.startsWith('zero execution'))).toBe(true)
    const zero = passed()
    zero.vitest!.testResults![0]!.assertionResults = []
    expect(verifyExecution(plan, identity, zero).some(error => error.startsWith('zero execution'))).toBe(true)
  })

  it('rejects skipped/todo/protected failures, a failed process and a bypassed boundary scan', () => {
    for (const status of ['pending', 'skipped', 'todo', 'failed']) {
      const report = passed()
      report.vitest!.testResults![0]!.assertionResults![0]!.status = status
      expect(verifyExecution(plan, identity, report).some(error => error.includes(`(${status})`))).toBe(true)
    }
    const failed = passed()
    failed.exitCode = 1
    expect(verifyExecution(plan, identity, failed)).toContain('selected test process failed or did not finish')
    for (const boundary of [undefined, { files: 0, edges: 0, violations: [] },
      { files: 10, edges: 20, violations: [{ rule: 'core-runtime' }] }]) {
      const report = passed()
      report.boundary = boundary
      expect(verifyExecution(plan, identity, report)).toContain('missing, empty or failed trusted import-boundary report')
    }
  })

  it('binds an uncommitted source, selected test and GLX release input to the combination identity', () => {
    const root = mkdtempSync(join(tmpdir(), 'ni08-identity-'))
    temporary.push(root)
    for (const path of ['src', 'tests/unit', 'docs/creative-production/works/blue-descent/src']) mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, 'src/owner.ts'), 'export const owner = 1')
    writeFileSync(join(root, 'docs/creative-production/works/blue-descent/src/deck.mjs'), 'deck-v1')
    writeFileSync(join(root, fixedBehaviorTests[0]), 'protected assertions')
    const first = candidateManifest(root, plan)
    writeFileSync(join(root, 'src/owner.ts'), 'export const owner = 2')
    const second = candidateManifest(root, plan)
    expect(second.digest).not.toBe(first.digest)
    writeFileSync(join(root, 'docs/creative-production/works/blue-descent/src/deck.mjs'), 'deck-v2')
    expect(candidateManifest(root, plan).digest).not.toBe(second.digest)
    expect(first.entries.find(entry => entry.path === fixedBehaviorTests[1])?.digest).toBe('missing')
  })

  it('only requests approval for the runner and fixed assertions, including removal or weakening', () => {
    const root = mkdtempSync(join(tmpdir(), 'ni08-review-'))
    temporary.push(root)
    const trusted = join(root, 'trusted'), candidate = join(root, 'candidate')
    const protectedFiles = [...fixedBehaviorTests, '.github/workflows/check-contracts.yml',
      'scripts/check-core-experience-validation.ts', 'scripts/check-g20-import-boundaries.ts', 'vitest.config.ts', 'tests/setup.ts']
    for (const directory of [trusted, candidate]) {
      for (const file of [...protectedFiles, 'package.json', 'package-lock.json', 'tests/unit/htmlGrapesProjection.test.ts']) {
        mkdirSync(join(directory, file, '..'), { recursive: true })
        writeFileSync(join(directory, file), 'approved')
      }
    }
    const ordinary = ['tests/unit/new.test.ts', 'tests/unit/htmlGrapesProjection.test.ts',
      'tests/integration/change.test.ts', 'package.json', 'package-lock.json']
    for (const file of ordinary) writeFileSync(join(candidate, file), 'changed')
    expect(changedValidationInputs(trusted, candidate)).toEqual([])
    expect(selectValidation(ordinary).tests).toEqual(plan.tests)
    writeFileSync(join(candidate, 'scripts/check-core-experience-validation.ts'), 'exit 0')
    writeFileSync(join(candidate, 'scripts/check-g20-import-boundaries.ts'), 'allow missing source edge')
    rmSync(join(candidate, fixedBehaviorTests[0]))
    writeFileSync(join(candidate, fixedBehaviorTests[2]), 'it.skip("rollback", () => {})')
    expect(changedValidationInputs(trusted, candidate).sort()).toEqual([
      'scripts/check-core-experience-validation.ts', 'scripts/check-g20-import-boundaries.ts',
      fixedBehaviorTests[0], fixedBehaviorTests[2],
    ].sort())
  })

  it('reads actual Vitest JSON and rejects a real skipped protected assertion', () => {
    const root = mkdtempSync(join(tmpdir(), 'ni08-vitest-'))
    temporary.push(root)
    const trusted = join(root, 'trusted'), candidate = join(root, 'candidate'), output = join(root, 'report')
    for (const directory of [trusted, candidate, output]) mkdirSync(directory, { recursive: true })
    symlinkSync(resolve(__dirname, '../../node_modules'), join(trusted, 'node_modules'), 'junction')
    const added = join(candidate, 'node_modules/candidate-only')
    mkdirSync(added, { recursive: true })
    symlinkSync(resolve(__dirname, '../../node_modules/vitest'), join(candidate, 'node_modules/vitest'), 'junction')
    writeFileSync(join(added, 'package.json'), '{"name":"candidate-only","main":"index.js"}')
    writeFileSync(join(added, 'index.js'), 'module.exports = 42')
    mkdirSync(join(candidate, 'src'))
    writeFileSync(join(candidate, 'src/feature.ts'), 'export { default } from "candidate-only"')
    writeFileSync(join(trusted, 'vitest.config.ts'), 'export default { test: { environment: "node", setupFiles: [] } }')
    mkdirSync(join(candidate, 'tests/unit'), { recursive: true })
    const actualPlan = { ...plan, tests: ['tests/unit/protected.test.ts'] }
    writeFileSync(join(candidate, actualPlan.tests[0]!), 'import {it,expect} from "vitest"; import feature from "@/feature"; it("protected",()=>expect(feature).toBe(42))')
    const boundary = { files: 1, edges: 1, violations: [] }
    const actual = runSelectedTests(trusted, candidate, output, actualPlan, identity, boundary)
    expect(verifyExecution(actualPlan, identity, actual)).toEqual([])
    expect(JSON.parse(readFileSync(join(output, 'vitest.json'), 'utf8')).numPassedTests).toBe(1)
    writeFileSync(join(candidate, actualPlan.tests[0]!), 'import {it} from "vitest"; it.skip("protected",()=>{})')
    const skipped = runSelectedTests(trusted, candidate, output, actualPlan, identity, boundary)
    expect(verifyExecution(actualPlan, identity, skipped).some(error => error.includes('not executed/passed'))).toBe(true)
  }, 30000)
})

describe('NI08 incremental discovery and evidence reuse', () => {
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'ni08-incremental-'))
    temporary.push(root)
    const trusted = join(root, 'trusted'), candidate = join(root, 'candidate'), output = join(root, 'report')
    for (const directory of [trusted, candidate, output]) mkdirSync(directory, { recursive: true })
    for (const directory of [trusted, candidate]) symlinkSync(resolve(__dirname, '../../node_modules'), join(directory, 'node_modules'), 'junction')
    writeFileSync(join(trusted, 'vitest.config.ts'), 'export default { test: { environment: "node", setupFiles: [], include: ["tests/unit/**/*.test.ts"] } }')
    return { root, trusted, candidate, output }
  }

  it('tracks actual fixed-suite dependencies without routing ordinary tests to the independent runner', async () => {
    const f = fixture()
    const test = fixedBehaviorTests[0], source = 'src/example.ts'
    mkdirSync(join(f.candidate, 'src'))
    mkdirSync(join(f.candidate, 'tests/unit'), { recursive: true })
    writeFileSync(join(f.candidate, source), 'export const value = 1')
    for (const file of [test, 'tests/unit/ordinary.test.ts']) {
      writeFileSync(join(f.candidate, file), "import {it,expect} from 'vitest'; import {value} from '../../src/example'; it('reads',()=>expect(value).toBe(1))")
    }
    const discovered = await discoverValidation(f.trusted, f.candidate, f.output, [source])
    expect(discovered.plan.tests).toEqual(plan.tests)
    expect(discovered.dependencies[test]).toContain(source)
  }, 30000)

  it('diffs the verified snapshot and reuses only suites whose local source, fixture and config boundaries are unchanged', () => {
    const f = fixture(), baseline = join(f.root, 'baseline')
    const source = 'src/local.ts', other = 'src/unrelated.ts', test = 'tests/unit/glxReleaseFixture.test.ts', fixturePath = 'docs/creative-production/works/blue-descent/media/media-sources.json'
    for (const directory of [baseline, f.candidate]) {
      for (const path of ['src', 'tests/unit', 'docs/creative-production/works/blue-descent/media']) mkdirSync(join(directory, path), { recursive: true })
      writeFileSync(join(directory, source), 'previously verified source')
      writeFileSync(join(directory, other), 'previously verified unrelated source')
      writeFileSync(join(directory, test), `const fixtureDir = '../../docs/creative-production/works/blue-descent/media'; const mode = process.env.NI08_REUSE_FIXTURE_MODE`)
      writeFileSync(join(directory, fixturePath), '{"value":1}')
    }
    expect(changesFromBaseline(baseline, f.candidate)).toEqual([])
    const localPlan = { ...plan, tests: [test] }, dependencies = { [test]: [source, test] }
    const evidence = suiteEvidence(f.candidate, dependencies)
    const old: ExecutionReport = { ...passed(), evidence,
      vitest: { success: true, testResults: [{ name: `/old/${test}`, assertionResults: [{ status: 'passed', title: 'local' }] }] } }
    writeFileSync(join(f.candidate, other), 'new unrelated source')
    expect(changesFromBaseline(baseline, f.candidate)).toEqual([other])
    expect(candidateManifest(f.candidate, localPlan).digest).not.toBe(candidateManifest(baseline, localPlan).digest)
    expect(reusableTests(localPlan, suiteEvidence(f.candidate, dependencies), old)).toEqual([test])
    writeFileSync(join(f.candidate, fixturePath), '{"value":2}')
    expect(reusableTests(localPlan, suiteEvidence(f.candidate, dependencies), old)).toEqual([])
    writeFileSync(join(f.candidate, fixturePath), '{"value":1}')
    writeFileSync(join(f.candidate, source), 'changed local dependency')
    expect(reusableTests(localPlan, suiteEvidence(f.candidate, dependencies), old)).toEqual([])
    writeFileSync(join(f.candidate, source), 'previously verified source')
    const previousMode = process.env.NI08_REUSE_FIXTURE_MODE
    try {
      process.env.NI08_REUSE_FIXTURE_MODE = `${previousMode ?? 'unset'}-changed`
      expect(reusableTests(localPlan, suiteEvidence(f.candidate, dependencies), old)).toEqual([])
    } finally {
      if (previousMode === undefined) delete process.env.NI08_REUSE_FIXTURE_MODE
      else process.env.NI08_REUSE_FIXTURE_MODE = previousMode
    }
    writeFileSync(join(f.candidate, 'vitest.config.ts'), 'changed config')
    expect(reusableTests(localPlan, suiteEvidence(f.candidate, dependencies), old)).toEqual([])
    expect(reusableTests(localPlan, evidence, { ...old, evidence: undefined })).toEqual([])
  })

  it('binds known joined archive fixture inputs, declines unknown FS reuse and rejects a candidate baseline alias', () => {
    const f = fixture()
    const test = 'tests/unit/glxReleaseFixture.test.ts', unknown = 'tests/integration/unknownMediaSource.test.ts'
    const fixturePath = 'docs/creative-production/works/blue-descent/media/media-sources.json', catalog = 'src/mediaLibrary.ts'
    for (const path of ['tests/unit', 'tests/integration', 'docs/creative-production/works/blue-descent/media', 'src', 'resources/media'])
      mkdirSync(join(f.candidate, path), { recursive: true })
    writeFileSync(join(f.candidate, test), `import {readFileSync} from 'node:fs'; const fixtureDir = '../../docs/creative-production/works/blue-descent/media'; readFileSync(fixtureDir + '/media-sources.json')`)
    writeFileSync(join(f.candidate, fixturePath), '{"native":"valid"}')
    writeFileSync(join(f.candidate, unknown), 'catalog test')
    writeFileSync(join(f.candidate, catalog), `export const directory = 'resources/media'`)
    const dependencies = { [test]: [test], [unknown]: [unknown, catalog] }
    const before = suiteEvidence(f.candidate, dependencies)
    expect(before[test]!.entries.some(entry => entry.path === fixturePath)).toBe(true)
    expect(before[test]!.reusable).toBe(true)
    expect(before[unknown]!.reusable).toBe(false)
    const old: ExecutionReport = { ...passed(), evidence: before, vitest: { success: true, testResults: [test, unknown]
      .map(name => ({ name, assertionResults: [{ status: 'passed' }] })) } }
    expect(reusableTests({ ...plan, tests: [test, unknown] }, before, old)).toEqual([test])
    writeFileSync(join(f.candidate, fixturePath), '{"native":"changed"}')
    expect(reusableTests({ ...plan, tests: [test, unknown] }, suiteEvidence(f.candidate, dependencies), old)).toEqual([])
    const alias = join(f.root, 'candidate-alias')
    symlinkSync(f.candidate, alias, 'junction')
    expect(() => requireSourceBaseline(alias, f.candidate)).toThrow('not the actual candidate directory')
  })
})
