import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// This file and the boundary rule are loaded from a baseline selected by the
// independent integrator. Candidate selectors/package scripts are not authority.
export const fixedBehaviorTests = [
  'tests/unit/g20DocumentSession.test.ts',
  'tests/integration/g20MarkdownRepeatedSelection.test.ts',
  'tests/integration/stage1/1jGlxTransactions.test.ts',
] as const

// Ordinary suites are selected by the product job and can move with the product.
// Only the independent runner and its three fixed suites require review.
const protectedInputs = [
  ...fixedBehaviorTests,
  '.github/workflows/check-contracts.yml', 'scripts/check-core-experience-validation.ts',
  'scripts/check-g20-import-boundaries.ts', 'vitest.config.ts', 'tests/setup.ts',
]
// Dependency changes invalidate reuse, but are not changes to an acceptance rule.
const policyPaths = [...protectedInputs, 'package.json', 'package-lock.json']
const slash = (path: string) => path.replaceAll('\\', '/')
const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')

export interface ValidationPlan {
  status: 'selected' | 'not-applicable'
  reason: string
  tests: string[]
  importBoundaries: boolean
}

export function selectValidation(changed: readonly string[]): ValidationPlan {
  const code = changed.some(path => /^(?:src\/|tests\/|scripts\/|resources\/|artifacts\/|vendor\/|\.github\/workflows\/)|^(?:package(?:-lock)?\.json|(?:tsconfig.*\.json)|(?:vite.*\.ts)|playwright\.config\.ts)$/.test(path)
    || /^electron-builder\.yml$|^docs\/creative-production\/works\/blue-descent\/(?:src|media)\//.test(path))
  if (!code) return { status: 'not-applicable', reason: 'No executable, test, generated-resource or validation input changed', tests: [], importBoundaries: false }
  return { status: 'selected', reason: 'Fixed core behaviors', tests: [...fixedBehaviorTests].sort(), importBoundaries: true }
}

export interface CandidateIdentity {
  checkout: string
  content: string
  policy: string
}
interface VitestReport {
  success?: boolean
  testResults?: { name: string; assertionResults?: { status: string; fullName?: string; title?: string }[] }[]
}
export interface ExecutionReport {
  identity: CandidateIdentity
  exitCode: number | null
  vitest?: VitestReport
  boundary?: { files: number; edges: number; violations: unknown[] }
  evidence?: Record<string, ReturnType<typeof manifest> & { reusable?: boolean; reason?: string }>
  reused?: { sourceReport: string; tests: string[]; origin: CandidateIdentity }
}

/** The caller supplies the current candidate identity, never the report itself. */
export function verifyExecution(plan: ValidationPlan, identity: CandidateIdentity, report?: ExecutionReport): string[] {
  if (plan.status === 'not-applicable') return []
  if (!report) return ['missing execution report']
  const errors: string[] = []
  for (const key of ['checkout', 'content', 'policy'] as const)
    if (identity[key] !== report.identity[key]) errors.push(`wrong ${key} identity`)
  if (report.exitCode !== 0) errors.push('selected test process failed or did not finish')
  if (!report.vitest || report.vitest.success !== true) errors.push('missing or failed Vitest JSON report')
  for (const test of plan.tests) {
    const suites = report.vitest?.testResults?.filter(suite => slash(suite.name).endsWith(`/${test}`) || slash(suite.name) === test) ?? []
    const assertions = suites.flatMap(suite => suite.assertionResults ?? [])
    if (!assertions.length) errors.push(`zero execution or missing suite: ${test}`)
    for (const assertion of assertions) if (assertion.status !== 'passed')
      errors.push(`not executed/passed: ${test}: ${assertion.fullName ?? assertion.title ?? '<unnamed>'} (${assertion.status})`)
  }
  if (plan.importBoundaries && (!report.boundary || report.boundary.files <= 0 || report.boundary.edges <= 0 || report.boundary.violations.length))
    errors.push('missing, empty or failed trusted import-boundary report')
  return errors
}

function filesUnder(root: string, path: string): string[] {
  const absolute = join(root, path)
  if (!existsSync(absolute)) return []
  if (statSync(absolute).isFile()) return [path]
  return readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const child = slash(join(path, entry.name))
    return entry.isDirectory() ? filesUnder(root, child) : entry.isFile() ? [child] : []
  })
}

function manifest(root: string, paths: readonly string[]) {
  const entries = [...new Set(paths)].sort().map(path => ({ path,
    digest: existsSync(join(root, path)) ? digest(readFileSync(join(root, path))) : 'missing' }))
  // Identity only: this digest cannot establish behavior correctness.
  return { entries, digest: digest(JSON.stringify(entries)) }
}

/** Source baseline is the integrator's already-verified snapshot, not Git HEAD. */
export function changesFromBaseline(baseline: string, candidate: string): string[] {
  const empty: ValidationPlan = { status: 'not-applicable', reason: '', tests: [], importBoundaries: false }
  const before = new Map(candidateManifest(baseline, empty).entries.map(entry => [entry.path, entry.digest]))
  const after = new Map(candidateManifest(candidate, empty).entries.map(entry => [entry.path, entry.digest]))
  return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).sort()
}

function samePath(left: string, right: string) {
  return relative(realpathSync(left), realpathSync(right)) === ''
}

export function requireSourceBaseline(baseline: string, candidate: string): void {
  if (samePath(baseline, candidate))
    throw new Error('baseline-root must be the integrator-selected already-verified snapshot, not the actual candidate directory')
}

function trustedConfig(trusted: string, candidate: string, output: string, tests?: readonly string[]): string {
  const config = join(output, tests ? 'vitest.run.config.mts' : 'vitest.discover.config.mts')
  writeFileSync(config, `import base from ${JSON.stringify(slash(join(trusted, 'vitest.config.ts')))};\nexport default {...base, root: ${JSON.stringify(candidate)}, resolve: {...base.resolve, alias: {...base.resolve?.alias, '@': ${JSON.stringify(join(candidate, 'src'))}}}, test: {...base.test${tests ? `, include: ${JSON.stringify(tests)}` : ''}}};\n`)
  return config
}

/** Resolve inputs of selected suites only. The product job owns ordinary related tests. */
export async function discoverValidation(trusted: string, candidate: string, output: string, changed: readonly string[]) {
  const plan = selectValidation(changed)
  const dependencies: Record<string, string[]> = {}
  if (plan.status === 'not-applicable') return { plan, dependencies }
  const { createVitest } = await import(pathToFileURL(join(trusted, 'node_modules/vitest/dist/node.js')).href) as typeof import('vitest/node')
  const ctx = await createVitest('test', { config: trustedConfig(trusted, candidate, output, plan.tests), root: candidate, watch: false })
  try {
    const specs = await ctx.globTestSpecifications(plan.tests)
    for (const spec of specs) {
      const visited = new Set<string>()
      const visit = async (path: string): Promise<void> => {
        if (visited.has(path)) return
        visited.add(path)
        const transformed = spec.project.vite.environments.ssr.moduleGraph.getModuleById(path)?.transformResult
          ?? await spec.project.vite.environments.ssr.transformRequest(path)
        for (const dep of [...transformed?.deps ?? [], ...transformed?.dynamicDeps ?? []]) {
          const absolute = dep.startsWith('/@fs/') ? dep.slice(process.platform === 'win32' ? 5 : 4) : join(candidate, dep)
          if (!absolute.includes('node_modules') && existsSync(absolute)) await visit(absolute)
        }
      }
      await visit(spec.moduleId)
      dependencies[slash(relative(candidate, spec.moduleId))] = [...visited].map(path => slash(relative(candidate, path))).sort()
    }
    return { plan, dependencies }
  } finally { await ctx.close() }
}

/** Bind each suite to its dependency/fixture/config boundary, not the whole candidate. */
const releaseInputs = ['docs/creative-production/works/blue-descent/src', 'docs/creative-production/works/blue-descent/media']
const completeReplayInputs: Readonly<Record<string, readonly string[]>> = {
  'tests/unit/g20DocumentSession.test.ts': [],
  'tests/integration/g20MarkdownRepeatedSelection.test.ts': [], // In-memory fixture, no external file input.
  'tests/unit/glxReleaseFixture.test.ts': releaseInputs,
  'tests/unit/scopedValidationWorkflow.test.ts': ['.github/workflows/check-contracts.yml'],
}

export function suiteEvidence(candidate: string, dependencies: Record<string, string[]>) {
  return Object.fromEntries(Object.entries(dependencies).map(([test, inputs]) => {
    const paths = new Set([...inputs, ...policyPaths,
      ...readdirSync(candidate).filter(path => /^(?:tsconfig.*\.json|vite.*\.ts)$/.test(path))])
    const environment = new Set<string>()
    for (const input of inputs) {
      const text = readFileSync(join(candidate, input), 'utf8')
      for (const match of text.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[['"]([^'"]+)['"]\])/g)) environment.add(match[1] ?? match[2]!)
    }
    const complete = Object.hasOwn(completeReplayInputs, test)
    for (const path of completeReplayInputs[test] ?? []) {
      if (!existsSync(join(candidate, path))) paths.add(path)
      else filesUnder(candidate, path).forEach(file => paths.add(file))
    }
    const result = manifest(candidate, [...paths])
    const entries = [...result.entries,
      { path: 'runtime:node-platform', digest: digest(`${process.version}/${process.platform}/${process.arch}`) },
      ...[...environment].sort().map(name => ({ path: `env:${name}`, digest: digest(process.env[name] ?? '<unset>') }))]
    return [test, { entries, digest: digest(JSON.stringify(entries)), reusable: complete,
      reason: complete ? 'Explicit reviewed input boundary plus static dependencies/config/runtime' : 'Reuse unavailable: dynamic filesystem/input boundary has not been confirmed complete; execute normally' }]
  }))
}

export function reusableTests(plan: ValidationPlan, evidence: NonNullable<ExecutionReport['evidence']>, report?: ExecutionReport): string[] {
  if (!report?.evidence) return []
  return plan.tests.filter(test => evidence[test]?.reusable === true && report.evidence![test]?.reusable === true
    && report.evidence![test]?.digest === evidence[test]!.digest
    && verifyExecution({ ...plan, tests: [test], importBoundaries: false }, report.identity, report).length === 0)
}

export function candidateManifest(root: string, plan: ValidationPlan) {
  return manifest(root, [...filesUnder(root, 'src'), ...filesUnder(root, 'resources'),
    ...filesUnder(root, 'artifacts'), ...filesUnder(root, 'scripts'), ...filesUnder(root, 'vendor'),
    ...filesUnder(root, 'tests'), ...releaseInputs.flatMap(directory => filesUnder(root, directory)),
    'electron-builder.yml', ...plan.tests, ...policyPaths,
    ...readdirSync(root).filter(path => /^(?:tsconfig.*\.json|vite.*\.ts)$/.test(path))])
}

export function changedValidationInputs(trusted: string, candidate: string): string[] {
  return protectedInputs.filter(path => !existsSync(join(trusted, path)) || !existsSync(join(candidate, path))
    || !readFileSync(join(trusted, path)).equals(readFileSync(join(candidate, path))))
}

function git(root: string, args: string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || `git ${args[0]} failed`)
  return args.includes('-z') ? result.stdout : result.stdout.trim()
}

export function runSelectedTests(trusted: string, candidate: string, output: string,
  plan: ValidationPlan, identity: CandidateIdentity, boundary: ExecutionReport['boundary']): ExecutionReport {
  const vitestPath = join(output, 'vitest.json')
  rmSync(vitestPath, { force: true })
  // Use the trusted config, but bind its root and @ alias to the tested candidate.
  const config = trustedConfig(trusted, candidate, output, plan.tests)
  const run = spawnSync(process.execPath, [join(trusted, 'node_modules/vitest/vitest.mjs'), 'run', ...plan.tests,
    '--config', config, '--reporter=json', `--outputFile=${vitestPath}`], { cwd: candidate, stdio: 'inherit' })
  return { identity, exitCode: run.status, boundary,
    ...(existsSync(vitestPath) ? { vitest: JSON.parse(readFileSync(vitestPath, 'utf8')) } : {}) }
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name: string) => args[args.indexOf(name) + 1]
  for (const name of ['--trusted-root', '--candidate-root', '--base-sha', '--candidate-sha', '--output'])
    if (!args.includes(name) || !option(name)) throw new Error(`required: ${name}`)
  const trusted = resolve(option('--trusted-root')!)
  const candidate = resolve(option('--candidate-root')!)
  const output = resolve(option('--output')!)
  const baseline = args.includes('--baseline-root') ? resolve(option('--baseline-root')!) : undefined
  if (!baseline && process.env.GITHUB_ACTIONS !== 'true')
    throw new Error('local validation requires --baseline-root selected from the already-verified source snapshot')
  if (baseline) requireSourceBaseline(baseline, candidate)
  if (samePath(trusted, candidate))
    throw new Error('trusted policy must be a separate independently selected baseline copy')
  if (!samePath(__filename, join(trusted, 'scripts/check-core-experience-validation.ts')))
    throw new Error('execute the checker from the independently selected trusted root')
  const checkout = git(candidate, ['rev-parse', 'HEAD'])
  if (checkout !== option('--candidate-sha')) throw new Error('candidate checkout differs from expected integration checkout')
  // Compare base to actual checkout (PR merge candidate when Actions checks it out),
  // and include local tracked/untracked edits. SHA alone is not a worktree identity.
  const changed = new Set(baseline ? changesFromBaseline(baseline, candidate)
    : git(candidate, ['diff', '--name-only', '-z', option('--base-sha')!, 'HEAD']).split('\0').filter(Boolean))
  if (!baseline) {
    git(candidate, ['diff', '--name-only', '-z', 'HEAD']).split('\0').filter(Boolean).forEach(path => changed.add(path))
    git(candidate, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean).forEach(path => changed.add(path))
  }
  mkdirSync(output, { recursive: true })
  const discovery = await discoverValidation(trusted, candidate, output, [...changed].map(slash))
  const plan = discovery.plan
  const policy = manifest(trusted, [...policyPaths, ...plan.tests])
  const content = candidateManifest(candidate, plan)
  const identity: CandidateIdentity = { checkout, content: content.digest, policy: policy.digest }
  const reviewRequired = plan.status === 'selected' ? changedValidationInputs(trusted, candidate) : []
  const summary = { identity, base: option('--base-sha'), baselineRoot: baseline,
    baselineIdentity: baseline ? candidateManifest(baseline, { ...plan, tests: [] }).digest : option('--base-sha'),
    trustedRoot: trusted, candidateRoot: candidate,
    changed: [...changed].sort(), plan, reviewRequired, inputs: content.entries, policyInputs: policy.entries,
    dependencies: discovery.dependencies, reusedTests: [] as string[],
    reuseUnavailable: [] as { test: string; reason: string }[],
    status: plan.status === 'not-applicable' ? 'not-applicable' : 'unverified', errors: [] as string[] }
  const summaryPath = join(output, 'validation.json')
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2))
  if (plan.status === 'not-applicable') { process.stdout.write('NI08: not-applicable (trusted scope)\n'); return }
  // A changed rule/assertion is a review decision. It is never accepted because
  // the candidate's own replacement returns exit 0. Install the approved version
  // in the trusted source, then rerun this same checker; no candidate approval flag.
  if (reviewRequired.length) {
    summary.errors.push(`independent approval of validation inputs required: ${reviewRequired.join(', ')}`)
  } else {
    const evidence = suiteEvidence(candidate, discovery.dependencies)
    summary.reuseUnavailable = Object.entries(evidence).filter(([, input]) => !input.reusable)
      .map(([test, input]) => ({ test, reason: input.reason }))
    const previousPath = args.includes('--reuse-report') ? resolve(option('--reuse-report')!) : undefined
    const previous: ExecutionReport | undefined = previousPath ? JSON.parse(readFileSync(previousPath, 'utf8')) : undefined
    const reused = reusableTests(plan, evidence, previous)
    const boundaryModule = await import(pathToFileURL(join(trusted, 'scripts/check-g20-import-boundaries.ts')).href)
    const boundary = boundaryModule.scanImportBoundaries(candidate) as ExecutionReport['boundary']
    const pending = plan.tests.filter(test => !reused.includes(test))
    const execution: ExecutionReport = pending.length
      ? runSelectedTests(trusted, candidate, output, { ...plan, tests: pending }, identity, boundary)
      : { identity, boundary, exitCode: 0, vitest: { success: true, testResults: [] } }
    execution.evidence = evidence
    if (previous && reused.length && execution.vitest?.testResults) {
      execution.vitest!.testResults!.push(...previous.vitest!.testResults!.filter(suite =>
        reused.some(test => slash(suite.name).endsWith(`/${test}`) || slash(suite.name) === test)))
      execution.reused = { sourceReport: previousPath!, tests: reused, origin: previous.identity }
      summary.reusedTests = reused
    }
    writeFileSync(join(output, 'execution.json'), JSON.stringify(execution, null, 2))
    summary.errors.push(...verifyExecution(plan, identity, execution))
    if (candidateManifest(candidate, plan).digest !== identity.content) summary.errors.push('candidate inputs changed during validation')
    if (manifest(trusted, [...policyPaths, ...plan.tests]).digest !== identity.policy) summary.errors.push('trusted policy inputs changed during validation')
    summary.status = summary.errors.length ? 'failed' : 'passed'
  }
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2))
  process.stdout.write(`NI08: ${summary.status}; checkout=${checkout}; content=${identity.content}; report=${summaryPath}\n`)
  summary.errors.forEach(error => process.stderr.write(`${error}\n`))
  if (summary.status !== 'passed') process.exitCode = 1
}

if (process.argv[1] && existsSync(process.argv[1]) && samePath(process.argv[1], __filename)) {
  main().catch(error => { process.stderr.write(`NI08 unverified: ${String(error)}\n`); process.exitCode = 1 })
}
