import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'

// One explicit case, one real product submission, no build/model fallback.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const [caseName, ...args] = process.argv.slice(2)
if (!['office', 'analysis'].includes(caseName)) throw new Error('Choose office or analysis')
const options = new Map()
let allowModel = false
for (let index = 0; index < args.length; index++) {
  const name = args[index]
  if (name === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--runtime', '--output', '--timeout-ms'].includes(name) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid option: ' + name)
  options.set(name, args[++index])
}
if (!allowModel) throw new Error('This command calls the real product model. Pass --allow-model only after this case is authorized.')
const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
if (!owner) throw new Error('Provide --owner pointing to the existing authorized GPT OAuth profile')
if (!fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json'))) throw new Error('Existing OAuth owner settings are unavailable')
const runtimeRoot = path.resolve(root, options.get('--runtime') || '.')
const buildInfoPath = path.join(runtimeRoot, 'dist-electron/main/build-info.json')
const files = ['package.json', 'dist-renderer/index.html', 'dist-electron/main/index.js',
  'dist-electron/main/workbench/execution/ExecutionEngine.js', 'dist-electron/main/workbench/execution/workflowGraph.js',
  'dist-electron/core/tools/WorkflowTools.js', 'dist-electron/shared/workbench/workflow.js']
for (const name of files) if (!fs.existsSync(path.join(runtimeRoot, name))) throw new Error('Build the current workflow product first: ' + name)
const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'))
if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('A real built runtime identity is required')
const timeoutMs = Number(options.get('--timeout-ms') || 900000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000) throw new Error('Invalid timeout')
const base = path.resolve(root, options.get('--output') || 'output/workflow-product-20261109')
fs.mkdirSync(base, { recursive: true })
const directory = fs.mkdtempSync(path.join(base, caseName + '-launch-'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = (base, names) => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(base, name))) }))
const harness = ['tests/e2e/workflowProduct20261109.spec.ts', 'tests/e2e/helpers/g20M20Harness.ts',
  'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs', 'tests/e2e/helpers/oauthAcceptanceConfig.cjs',
  'tests/e2e/helpers/actualOfficeModel.ts', 'tests/e2e/helpers/xlsxPreservation.ts']
const launch = { caseName, startedAt: new Date().toISOString(), runtimeRoot, buildInfo,
  model: 'gpt-6-luna', effort: 'high', nativeConcurrency: 1, runtime: digest(runtimeRoot, files),
  harness: digest(root, harness), packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))),
  modelTimeoutMs: timeoutMs, outputDirectory: directory,
  identityBoundary: 'Selected runtime modules, renderer entry, harness files and dependency lock. This is not a whole-directory immutable snapshot.' }
fs.writeFileSync(path.join(directory, 'launch.json'), JSON.stringify(launch, null, 2) + '\n', { flag: 'wx' })
const environment = { ...process.env }
for (const name of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE', 'GUOLING_OFFICE_OFFLINE_ACCEPTANCE']) delete environment[name]
Object.assign(environment, { GUOLING_GPT_OAUTH_OWNER_PROFILE: path.resolve(owner), GUOLING_WORKFLOW_REAL_API: '1',
  GUOLING_WORKFLOW_CASE: caseName, GUOLING_WORKFLOW_RUNTIME_ROOT: runtimeRoot,
  GUOLING_WORKFLOW_EXPECTED_BUILD_ID: buildInfo.buildId, GUOLING_WORKFLOW_OUTPUT_BASE: directory,
  GUOLING_WORKFLOW_MODEL_TIMEOUT_MS: String(timeoutMs) })
console.log(JSON.stringify({ caseName, model: launch.model, effort: launch.effort, buildId: buildInfo.buildId, directory }))
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',
  'tests/e2e/workflowProduct20261109.spec.ts', '--grep', 'Workflow product 20261109: ' + caseName,
  '--workers=1', '--retries=0', '--output=' + path.join(directory, 'playwright')],
{ cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
const runtimeAfter = digest(runtimeRoot, files), harnessAfter = digest(root, harness)
const packageLockAfter = sha(fs.readFileSync(path.join(root, 'package-lock.json')))
const stable = JSON.stringify(runtimeAfter) === JSON.stringify(launch.runtime) && JSON.stringify(harnessAfter) === JSON.stringify(launch.harness)
  && packageLockAfter === launch.packageLockSha256
fs.writeFileSync(path.join(directory, 'finished.json'), JSON.stringify({ endedAt: new Date().toISOString(),
  exitCode: result.status, signal: result.signal, error: result.error?.message, selectedRuntimeFilesAndHarnessUnchanged: stable,
  runtimeAfter, harnessAfter, packageLockAfter }, null, 2) + '\n', { flag: 'wx' })
if (result.error) throw result.error
if (!stable) throw new Error('Runtime or harness changed during this observed case; keep the evidence but do not claim a frozen comparison')
process.exitCode = result.status ?? 1
