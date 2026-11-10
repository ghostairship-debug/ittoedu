import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'

// No build, dependency installation, alternate provider, automatic retry or
// answer repair. Each explicit mode can consume at most one launch slot.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const [mode, ...args] = process.argv.slice(2)
const modes = ['direct', 'parallel', 'adaptive']
if (mode !== 'prepare' && !modes.includes(mode)) throw new Error('Choose prepare, direct, parallel or adaptive')
const options = new Map()
let allowModel = false
for (let index = 0; index < args.length; index++) {
  const name = args[index]
  if (name === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--runtime', '--output', '--timeout-ms'].includes(name)
    || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid option: ' + name)
  options.set(name, args[++index])
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = (file, value, exclusive = false) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n',
  { encoding: 'utf8', ...(exclusive ? { flag: 'wx' } : {}) })
const base = path.resolve(root, options.get('--output') || 'output/workflow-integration-20261110/general')
const runtimeRoot = path.resolve(root, options.get('--runtime') || '.')
const timeoutMs = Number(options.get('--timeout-ms') || 900000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000) throw new Error('Timeout must be 1000..900000 milliseconds')
const harness = ['tests/e2e/workflowGeneral20261110.spec.ts', 'scripts/experiments/workflow-general-20261110.mjs',
  'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs',
  'tests/e2e/helpers/oauthAcceptanceConfig.cjs', 'tests/e2e/helpers/actualOfficeModel.ts', 'playwright.config.ts']
const digest = (base, names) => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(base, name))) }))
const walk = (base, relative = '') => fs.readdirSync(path.join(base, relative), { withFileTypes: true }).flatMap(entry => {
  const next = path.join(relative, entry.name)
  return entry.isDirectory() ? walk(base, next) : entry.isFile() ? [next.replaceAll('\\', '/')] : []
}).sort()
const environment = { ...process.env }
for (const name of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
  'GUOLING_OFFICE_OFFLINE_ACCEPTANCE', 'GUOLING_WORKFLOW_REAL_API', 'GUOLING_WORKFLOW_GENERAL_REAL_API']) delete environment[name]
fs.mkdirSync(base, { recursive: true })
const playwrightArgs = ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/workflowGeneral20261110.spec.ts',
  '--grep', 'Workflow general 20261110: ' + (mode === 'prepare' ? 'contract' : mode), '--workers=1', '--retries=0']
const limits = { model: 'gpt-6-luna', effort: 'high', compressionModel: 'gpt-6-luna', compressionEffort: 'low',
  nativeConcurrency: 2, maximumRootSubmissions: 3, modes, rootsPerMode: 1, modelTimeoutMs: timeoutMs,
  observerPollMs: 500, automaticRootResubmission: false, providerRetries: 'Existing product behavior; every actual request remains in accounting',
  monetaryEstimate: null, monetaryBoundary: 'No price or fixed token amount is inferred. Input/cached/output/reasoning/total provider counters and missing fields are reported separately.' }
if (mode === 'prepare') {
  const directory = fs.mkdtempSync(path.join(base, 'prepare-'))
  const before = digest(root, harness)
  json(path.join(directory, 'preflight.json'), { preparedAt: new Date().toISOString(), directory, limits,
    realModelAllowed: false, rootsSubmitted: 0, harness: before,
    business: 'Two independent CSV branches: latest-version order net revenue and latest-version stock/reorder aggregation. Exact JSON schemas, negative-value and obsolete-record counterexamples. Identical source bytes and quality rules in every mode.',
    modeBoundary: { direct: 'Single parent; workflow/delegate forbidden and asserted absent',
      parallel: 'Declared schema2 fixture supplied to real product Engine; worker/save/read-only checker per branch',
      adaptive: 'Product model authors workflow action=start definition schema2 from natural-language business requirements' },
    isolation: 'Existing OAuth launch helper, separate profile, owner role settings unchanged, actual conversation/compression snapshots frozen in Main; credentials are never copied to evidence.',
    oracleBoundary: 'Expected business JSON is calculated only in observer memory. Nothing writes answers or repairs. Fixture check code computes from sources and returns assertion flags only.',
    launchGate: 'Do not launch until root confirms final runtime build ready. The wrapper enforces one launch slot per mode and freezes built/source/harness identities across the comparison.',
    commands: modes.map(value => 'node scripts/experiments/workflow-general-20261110.mjs ' + value
      + ' --allow-model --owner "<EXISTING_OAUTH_OWNER_PROFILE>" --runtime . --output output/workflow-integration-20261110/general') }, true)
  const result = spawnSync(process.execPath, [...playwrightArgs, '--output=' + path.join(directory, 'playwright')],
    { cwd: root, env: environment, stdio: 'inherit', windowsHide: true })
  const after = digest(root, harness)
  json(path.join(directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result.status,
    signal: result.signal, error: result.error?.message, rootsSubmitted: 0,
    harnessUnchanged: JSON.stringify(before) === JSON.stringify(after) }, true)
  console.log(JSON.stringify({ mode, directory, rootsSubmitted: 0, exitCode: result.status }))
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} else {
  if (!allowModel) throw new Error('This calls the real product model. Pass --allow-model only after final build readiness is confirmed.')
  const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
  if (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json')))
    throw new Error('Provide the existing authorized OAuth owner with --owner')
  const required = ['package.json', 'dist-renderer/index.html', 'dist-electron/main/index.js',
    'dist-electron/main/build-info.json', 'dist-electron/main/workbench/execution/LangGraphWorkflowHost.js',
    'dist-electron/main/workbench/execution/RunStoreCheckpointSaver.js',
    'dist-electron/main/workbench/delegation/NativeTaskRunner.js']
  for (const file of required) if (!fs.existsSync(path.join(runtimeRoot, file))) throw new Error('Build the final product first: ' + file)
  const buildInfo = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'dist-electron/main/build-info.json'), 'utf8'))
  if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('A real frozen build identity is required')
  if (JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'node_modules/@langchain/langgraph/package.json'), 'utf8')).version !== '1.7.2')
    throw new Error('This acceptance is pinned to @langchain/langgraph 1.7.2')
  const runtimeFiles = ['package.json', ...walk(path.join(runtimeRoot, 'dist-electron')).map(file => 'dist-electron/' + file),
    ...walk(path.join(runtimeRoot, 'dist-renderer')).map(file => 'dist-renderer/' + file)]
  const sourceFiles = walk(path.join(root, 'src')).map(file => 'src/' + file)
  const identity = { runtimeRoot, buildInfo, runtime: digest(runtimeRoot, runtimeFiles), source: digest(root, sourceFiles),
    harness: digest(root, harness), packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))) }
  const freezeFile = path.join(base, 'frozen-comparison.json')
  if (fs.existsSync(freezeFile)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(freezeFile, 'utf8'))) !== JSON.stringify(identity))
      throw new Error('Runtime/source/harness changed since this comparison was frozen. Preserve earlier evidence; do not silently begin another comparison.')
  } else json(freezeFile, identity, true)
  const attempts = path.join(base, 'attempts'); fs.mkdirSync(attempts, { recursive: true })
  const attemptFile = path.join(attempts, mode + '.json')
  if (fs.existsSync(attemptFile)) throw new Error('This mode already consumed its one launch slot; no automatic or hidden re-submission is permitted')
  const directory = fs.mkdtempSync(path.join(base, mode + '-'))
  const launch = { mode, directory, startedAt: new Date().toISOString(), limits, buildId: buildInfo.buildId,
    runtimeRoot, ownerProfile: path.resolve(owner), rootSubmissionBudget: 1,
    boundary: 'One controlled product-chain launch. Runtime and source/harness digests are frozen across all three modes. No UI natural-routing or monetary-price claim.' }
  json(attemptFile, launch, true); json(path.join(directory, 'launch.json'), launch, true)
  Object.assign(environment, { GUOLING_GPT_OAUTH_OWNER_PROFILE: path.resolve(owner),
    GUOLING_WORKFLOW_GENERAL_REAL_API: '1', GUOLING_WORKFLOW_GENERAL_MODE: mode,
    GUOLING_WORKFLOW_GENERAL_RUNTIME_ROOT: runtimeRoot, GUOLING_WORKFLOW_GENERAL_BUILD_ID: buildInfo.buildId,
    GUOLING_WORKFLOW_GENERAL_BASE: base, GUOLING_WORKFLOW_GENERAL_CASE_DIR: directory,
    GUOLING_WORKFLOW_GENERAL_TIMEOUT_MS: String(timeoutMs) })
  console.log(JSON.stringify({ mode, directory, buildId: buildInfo.buildId, model: limits.model, effort: limits.effort }))
  const result = spawnSync(process.execPath, [...playwrightArgs, '--output=' + path.join(directory, 'playwright')],
    { cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
  const after = { runtimeRoot, buildInfo, runtime: digest(runtimeRoot, runtimeFiles), source: digest(root, sourceFiles),
    harness: digest(root, harness), packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))) }
  const stable = JSON.stringify(identity) === JSON.stringify(after)
  json(path.join(directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result.status,
    signal: result.signal, error: result.error?.message, frozenRuntimeSourceHarnessUnchanged: stable,
    attemptsRetained: true, noRootResubmission: true }, true)
  if (result.error) throw result.error
  if (!stable) throw new Error('Runtime/source/harness changed during this case. Evidence is retained but this is not a frozen comparison.')
  process.exitCode = result.status ?? 1
}

