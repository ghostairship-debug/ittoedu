import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'

// Two controlled new samples: explicit path requirement/high, then the exact
// same case/max. Higher effort is requested, not assumed to be provider-supported.
// This diagnoses the previous serial preset; it does not test worker isolation.
const base = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(base, '../..')
const [mode, ...args] = process.argv.slice(2)
if (!['prepare', 'creation', 'posterior'].includes(mode)) throw new Error('Choose prepare, creation or posterior')
const options = new Map()
let allowModel = false
for (let index = 0; index < args.length; index++) {
  const key = args[index]
  if (key === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--prior', '--plan', '--effort', '--timeout-ms'].includes(key)
    || !args[index + 1] || args[index + 1].startsWith('--') || options.has(key)) throw new Error('Invalid or repeated option: ' + key)
  options.set(key, args[++index])
}
const sha = value => createHash('sha256').update(value).digest('hex')
const previousPath = path.join(root, 'output/workflow-20261109/glx-case.json')
const previous = JSON.parse(fs.readFileSync(previousPath, 'utf8'))
if (sha(previous.prompt) !== 'b424b6dafa9b7080d52d494186d8158ced25bbd85e68f2ce222ceb57946204e6')
  throw new Error('The preserved original workflow prompt changed')
const explicitRequirement = '本次采用明确的作品内页面切换路径：用户在交付的离线HTML中，能从第1页进入第2页，完成方案与预算操作，再到第3页填写建议，并能返回前页或直接选择页面。请实际实现这种路径，控件或互动形式自行设计；不要把编辑器页签、直接指定后续页面的观察或宿主兜底当作作品内路径。交付前从第1页实际操作一遍，发现页面切换未接通就修正。'
const casePath = path.join(base, 'explicit-path-case.json')
const creationCase = { prompt: previous.prompt + '\n' + explicitRequirement,
  outputName: previous.outputName, htmlName: previous.htmlName, expectedRootCount: previous.expectedRootCount,
  provenance: { source: path.relative(root, previousPath), sourceCaseSha256: sha(fs.readFileSync(previousPath)),
    originalBusinessPromptSha256: previous.provenance.originalBusinessPromptSha256,
    originalWorkflowPromptSha256: sha(previous.prompt), appendedInstruction: explicitRequirement,
    fullPromptSha256: sha(previous.prompt + '\n' + explicitRequirement),
    comparison: 'Existing original/high -> explicit/high -> same explicit/max. No preset, runtime, or default role change.' } }
const spec = 'tests/e2e/creationNavigation20261109.spec.ts'
const runtimeFiles = ['package.json', 'dist-renderer/index.html', 'dist-electron/main/index.js',
  'dist-electron/main/build-info.json', 'dist-electron/main/workbench/execution/ExecutionEngine.js',
  'dist-electron/main/workbench/execution/workflowGraph.js', 'dist-electron/main/workbench/execution/workflowExecution.js',
  'dist-electron/core/tools/WorkflowTools.js', 'dist-electron/main/workbench/delegation/NativeTaskRunner.js',
  'dist-electron/main/workbench/delegation/DelegationJobService.js', 'dist-electron/main/workbench/delegation/nativeTaskRequirements.js',
  '.agents/skills/orchestrate-courseware/SKILL.md', '.agents/skills/orchestrate-workflow/SKILL.md']
const harnessFiles = [spec, path.relative(root, fileURLToPath(import.meta.url)), 'tests/e2e/helpers/oauthLunaLaunch.ts',
  'tests/e2e/helpers/oauthLunaMain.cjs', 'tests/e2e/helpers/oauthAcceptanceConfig.cjs', 'tests/e2e/helpers/actualOfficeModel.ts',
  'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/navigationPosteriorPlan.ts', 'package-lock.json']
const digest = names => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(root, name))) }))
const identity = () => ({ runtime: digest(runtimeFiles), harness: digest(harnessFiles), caseSha256: sha(fs.readFileSync(casePath)) })
const identityPath = path.join(base, 'comparison-identity.json')
const writeNew = (filename, value) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
if (mode === 'prepare') {
  if (allowModel || options.size) throw new Error('prepare accepts no launch options')
  if (!fs.existsSync(casePath)) writeNew(casePath, creationCase)
  else if (JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(creationCase)) throw new Error('Existing different case preserved')
  const snapshot = identity()
  if (!fs.existsSync(identityPath)) writeNew(identityPath, snapshot)
  else if (JSON.stringify(JSON.parse(fs.readFileSync(identityPath, 'utf8'))) !== JSON.stringify(snapshot)) throw new Error('Existing different identity preserved')
  console.log(JSON.stringify({ casePath, identityPath, modelCalls: 0, fullPromptSha256: creationCase.provenance.fullPromptSha256 }))
  process.exit(0)
}
if (mode === 'creation' && !allowModel) throw new Error('creation requires --allow-model')
if (mode === 'posterior' && allowModel) throw new Error('posterior is zero-model')
const effort = options.get('--effort')
if (!['high', 'xhigh', 'max'].includes(effort)) throw new Error('Explicit user-authorized comparison effort required; no automatic fallback')
if (!fs.existsSync(identityPath)) throw new Error('prepare the frozen comparison first')
const frozen = JSON.parse(fs.readFileSync(identityPath, 'utf8'))
if (JSON.stringify(frozen) !== JSON.stringify(identity())) throw new Error('Selected runtime/harness/case changed since preparation')
const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
if (mode === 'creation' && (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json')))) throw new Error('Existing authorized OAuth owner required')
const priorPath = options.get('--prior') && path.resolve(root, options.get('--prior'))
const planPath = options.get('--plan') && path.resolve(root, options.get('--plan'))
if (mode === 'creation' && (priorPath || planPath)) throw new Error('Fresh creation cannot reuse prior evidence')
if (mode === 'posterior' && (!priorPath || !planPath || !fs.existsSync(priorPath) || !fs.existsSync(planPath))) throw new Error('posterior requires retained evidence and an observed UI plan')
const prior = priorPath && JSON.parse(fs.readFileSync(priorPath, 'utf8'))
if (prior && prior.creationCase?.prompt !== creationCase.prompt) throw new Error('Prior prompt is not this exact explicit case')
const timeoutMs = Number(options.get('--timeout-ms') || 1800000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1800000) throw new Error('Invalid bounded timeout')
const buildInfo = JSON.parse(fs.readFileSync(path.join(root, 'dist-electron/main/build-info.json'), 'utf8'))
if (buildInfo.buildId !== '2026-11-09T15-33-17-325Z-603d542efb4a') throw new Error('This comparison requires the unchanged previous runtime')
const directory = fs.mkdtempSync(path.join(base, 'explicit-' + effort + '-' + mode + '-'))
const launch = { mode, model: mode === 'creation' ? 'gpt-6-luna' : null, effort: mode === 'creation' ? effort : null,
  startedAt: new Date().toISOString(), modelAllowed: mode === 'creation', modelTimeoutMs: timeoutMs,
  runtimeRoot: root, buildInfo, nativeConcurrency: 1, ...frozen, case: creationCase.provenance,
  prior: priorPath ? { path: priorPath, sha256: sha(fs.readFileSync(priorPath)), rootRunId: prior.rootRunId, originalStatus: prior.status } : null,
  plan: planPath ? { path: planPath, sha256: sha(fs.readFileSync(planPath)) } : null,
  identityBoundary: 'Selected files only, not an entire immutable runtime directory. Child and parent usage must both be counted; provider acceptance does not reveal internal compute.' }
writeNew(path.join(directory, 'launch.json'), launch)
const environment = { ...process.env }
for (const key of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
  'GUOLING_NAVIGATION_CASE', 'GUOLING_NAVIGATION_PRIOR', 'GUOLING_NAVIGATION_PLAN', 'GUOLING_NAVIGATION_REPAIR_PROMPT', 'GUOLING_OFFICE_OFFLINE_ACCEPTANCE']) delete environment[key]
Object.assign(environment, { GUOLING_NAVIGATION_MODE: mode, GUOLING_NAVIGATION_ALLOW_MODEL: mode === 'creation' ? '1' : '0',
  GUOLING_NAVIGATION_BUILT_ROOT: root, GUOLING_NAVIGATION_NATIVE_CONCURRENCY: '1', GUOLING_NAVIGATION_EXPECTED_BUILD_ID: buildInfo.buildId,
  GUOLING_NAVIGATION_MODEL_TIMEOUT_MS: String(timeoutMs), GUOLING_NAVIGATION_MODEL: 'gpt-6-luna', GUOLING_NAVIGATION_EFFORT: effort,
  GUOLING_NAVIGATION_OUTPUT_BASE: directory })
if (mode === 'creation') { environment.GUOLING_GPT_OAUTH_OWNER_PROFILE = path.resolve(owner); environment.GUOLING_NAVIGATION_CASE = casePath }
else { environment.GUOLING_NAVIGATION_PRIOR = priorPath; environment.GUOLING_NAVIGATION_PLAN = planPath }
console.log(JSON.stringify({ mode, effort, directory, modelAllowed: launch.modelAllowed, buildId: buildInfo.buildId }))
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', spec, '--workers=1', '--retries=0', '--output=' + path.join(directory, 'playwright')],
  { cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
const after = identity()
const planAfter = planPath ? sha(fs.readFileSync(planPath)) : null
const stable = JSON.stringify(after) === JSON.stringify(frozen) && planAfter === (launch.plan?.sha256 ?? null)
writeNew(path.join(directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result.status, signal: result.signal,
  error: result.error?.message, selectedRuntimeFilesAndHarnessUnchanged: stable, after, planAfter })
if (result.error) throw result.error
if (!stable) throw new Error('Comparison identity changed; preserve evidence without a frozen-comparison claim')
process.exitCode = result.status ?? 1
