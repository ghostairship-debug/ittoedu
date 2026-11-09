import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parse } from '@babel/parser'

// The existing GLX product harness owns creation, save/cold reopen and posterior
// operations. This launcher only supplies an exact business case and run identity.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const spec = 'tests/e2e/creationNavigation20261109.spec.ts'
const base = path.join(root, 'output/workflow-20261109')
const casePath = path.join(base, 'glx-case.json')
const [mode, ...args] = process.argv.slice(2)
if (!['prepare', 'creation', 'posterior'].includes(mode)) throw new Error('Choose prepare, creation or posterior')
const options = new Map()
let allowModel = false
for (let index = 0; index < args.length; index++) {
  const name = args[index]
  if (name === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--prior', '--plan', '--timeout-ms'].includes(name)
    || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid option: ' + name)
  options.set(name, args[++index])
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// Parse literal syntax without importing or evaluating a Playwright test module.
const source = fs.readFileSync(path.join(root, spec), 'utf8')
const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
function literalText(node) {
  if (node?.type === 'StringLiteral') return node.value
  if (node?.type === 'BinaryExpression' && node.operator === '+') return literalText(node.left) + literalText(node.right)
  throw new Error('The source business brief is no longer a literal string expression; do not evaluate arbitrary code to extract it')
}
function constant(name, exported = false) {
  for (const statement of ast.program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : exported ? undefined : statement
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const value of declaration.declarations) if (value.id.type === 'Identifier' && value.id.name === name) return literalText(value.init)
  }
  throw new Error('Missing source constant: ' + name)
}
const original = constant('navigationCreationBusinessBrief', true)
const addition = '请使用 workflow 的 create 预设组织本次任务，并允许根据实际情况调整工作流。'
const creationCase = { prompt: original + '\n' + addition,
  outputName: constant('outputName'), htmlName: constant('htmlName'), expectedRootCount: 3,
  provenance: { source: spec, exportedConstant: 'navigationCreationBusinessBrief', extraction: 'AST string literals and concatenation only; source module was not executed',
    sourceFileSha256: sha(source), originalBusinessPromptSha256: sha(original), originalCharacters: original.length,
    appendedInstruction: addition, fullPromptSha256: sha(original + '\n' + addition) } }

if (mode === 'prepare') {
  if (allowModel || options.size) throw new Error('prepare only writes the exact case; no launch options are accepted')
  fs.mkdirSync(base, { recursive: true })
  if (fs.existsSync(casePath)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(creationCase))
      throw new Error('A different glx-case.json already exists; it was preserved')
  } else fs.writeFileSync(casePath, JSON.stringify(creationCase, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ prepared: casePath, originalBusinessPromptSha256: sha(original), fullPromptSha256: sha(creationCase.prompt), modelCalls: 0 }))
  process.exit(0)
}

if (mode === 'creation' && !allowModel) throw new Error('creation requires the explicit --allow-model flag')
if (mode === 'posterior' && allowModel) throw new Error('posterior is zero-model and cannot accept --allow-model')
if (!fs.existsSync(casePath)) throw new Error('Run this launcher with prepare to create the exact case first')
if (JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(creationCase))
  throw new Error('The retained case differs from its exact source brief or one added workflow instruction')
const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
if (mode === 'creation' && (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json'))))
  throw new Error('Provide --owner for the existing authorized GPT OAuth profile; no credential/provider fallback is available')
const priorPath = options.get('--prior') && path.resolve(root, options.get('--prior'))
const planPath = options.get('--plan') && path.resolve(root, options.get('--plan'))
if (mode === 'creation' && (priorPath || planPath)) throw new Error('Fresh creation cannot reuse a prior or observed posterior plan')
if (mode === 'posterior' && (!priorPath || !planPath || !fs.existsSync(priorPath) || !fs.existsSync(planPath)))
  throw new Error('posterior requires --prior with the exact retained evidence and --plan with the observed UI plan')
const prior = priorPath ? JSON.parse(fs.readFileSync(priorPath, 'utf8')) : undefined
if (prior && prior.creationCase?.prompt !== creationCase.prompt) throw new Error('The posterior source is not this exact workflow creation case')
const timeoutMs = Number(options.get('--timeout-ms') || 1800000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000) throw new Error('Invalid model timeout')
const runtimeRoot = root
const buildInfo = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'dist-electron/main/build-info.json'), 'utf8'))
if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('Build the current Workflow source before launching')
const runtimeFiles = ['package.json', 'dist-renderer/index.html', 'dist-electron/main/index.js',
  'dist-electron/main/workbench/execution/ExecutionEngine.js', 'dist-electron/main/workbench/execution/workflowGraph.js',
  'dist-electron/main/workbench/execution/workflowExecution.js', 'dist-electron/core/tools/WorkflowTools.js',
  'dist-electron/main/workbench/delegation/NativeTaskRunner.js', 'dist-electron/main/workbench/delegation/DelegationJobService.js',
  'dist-electron/main/workbench/delegation/nativeTaskRequirements.js', '.agents/skills/orchestrate-courseware/SKILL.md']
const harnessFiles = [spec, 'scripts/experiments/workflow-creation-20261109.mjs', 'tests/e2e/helpers/oauthLunaLaunch.ts',
  'tests/e2e/helpers/oauthLunaMain.cjs', 'tests/e2e/helpers/oauthAcceptanceConfig.cjs', 'tests/e2e/helpers/actualOfficeModel.ts',
  'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/navigationPosteriorPlan.ts']
const digest = names => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(root, name))) }))
fs.mkdirSync(base, { recursive: true })
const directory = fs.mkdtempSync(path.join(base, 'glx-' + mode + '-launch-'))
const launch = { mode, startedAt: new Date().toISOString(), runtimeRoot, buildInfo,
  model: mode === 'creation' ? 'gpt-6-luna' : null, effort: mode === 'creation' ? 'high' : null,
  nativeConcurrency: 1, modelAllowed: mode === 'creation', modelTimeoutMs: mode === 'creation' ? timeoutMs : null,
  runtime: digest(runtimeFiles), harness: digest(harnessFiles), packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))),
  case: { path: casePath, sha256: sha(fs.readFileSync(casePath)), ...creationCase.provenance },
  prior: priorPath ? { path: priorPath, sha256: sha(fs.readFileSync(priorPath)), rootRunId: prior.rootRunId,
    originalStatus: prior.status, originalRuntime: prior.runtime } : null,
  plan: planPath ? { path: planPath, sha256: sha(fs.readFileSync(planPath)) } : null,
  outputDirectory: directory,
  identityBoundary: 'Selected runtime modules, main Skill, renderer entry, harness, case and dependency lock. This is not a whole-directory immutable snapshot.',
  accountingBoundary: 'The reused harness phases contain updatedAt. Derive final model costs from original run.end events and retain full parent/child requests, tools and usage instead.' }
fs.writeFileSync(path.join(directory, 'launch.json'), JSON.stringify(launch, null, 2) + '\n', { flag: 'wx' })
const environment = { ...process.env }
for (const key of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
  'GUOLING_NAVIGATION_CASE', 'GUOLING_NAVIGATION_PRIOR', 'GUOLING_NAVIGATION_PLAN', 'GUOLING_NAVIGATION_REPAIR_PROMPT',
  'GUOLING_OFFICE_OFFLINE_ACCEPTANCE']) delete environment[key]
Object.assign(environment, { GUOLING_NAVIGATION_MODE: mode, GUOLING_NAVIGATION_ALLOW_MODEL: mode === 'creation' ? '1' : '0',
  GUOLING_NAVIGATION_BUILT_ROOT: runtimeRoot, GUOLING_NAVIGATION_NATIVE_CONCURRENCY: '1',
  GUOLING_NAVIGATION_EXPECTED_BUILD_ID: buildInfo.buildId, GUOLING_NAVIGATION_MODEL_TIMEOUT_MS: String(timeoutMs),
  GUOLING_NAVIGATION_MODEL: 'gpt-6-luna', GUOLING_NAVIGATION_EFFORT: 'high', GUOLING_NAVIGATION_OUTPUT_BASE: directory })
if (mode === 'creation') {
  environment.GUOLING_GPT_OAUTH_OWNER_PROFILE = path.resolve(owner)
  environment.GUOLING_NAVIGATION_CASE = casePath
} else {
  environment.GUOLING_NAVIGATION_PRIOR = priorPath
  environment.GUOLING_NAVIGATION_PLAN = planPath
}
console.log(JSON.stringify({ mode, modelAllowed: launch.modelAllowed, buildId: buildInfo.buildId, directory, originalBusinessPromptSha256: sha(original) }))
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', spec,
  '--workers=1', '--retries=0', '--output=' + path.join(directory, 'playwright')],
{ cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
const runtimeAfter = digest(runtimeFiles), harnessAfter = digest(harnessFiles)
const packageLockAfter = sha(fs.readFileSync(path.join(root, 'package-lock.json'))), caseAfter = sha(fs.readFileSync(casePath))
const planAfter = planPath ? sha(fs.readFileSync(planPath)) : null
const stable = JSON.stringify(runtimeAfter) === JSON.stringify(launch.runtime) && JSON.stringify(harnessAfter) === JSON.stringify(launch.harness)
  && packageLockAfter === launch.packageLockSha256 && caseAfter === launch.case.sha256 && planAfter === (launch.plan?.sha256 ?? null)
fs.writeFileSync(path.join(directory, 'finished.json'), JSON.stringify({ endedAt: new Date().toISOString(), exitCode: result.status,
  signal: result.signal, error: result.error?.message, selectedRuntimeFilesAndHarnessUnchanged: stable,
  runtimeAfter, harnessAfter, packageLockAfter, caseAfter, planAfter }, null, 2) + '\n', { flag: 'wx' })
if (result.error) throw result.error
if (!stable) throw new Error('Selected runtime or acceptance inputs changed; preserve the run but do not claim a frozen comparison')
process.exitCode = result.status ?? 1
