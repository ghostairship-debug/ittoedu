import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parse } from '@babel/parser'

// No build, dependency installation, alternate provider, automatic retry or
// answer repair. Each explicit mode can consume at most one launch slot.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const [mode, ...args] = process.argv.slice(2)
if (mode?.startsWith('glx-')) { runGlx(mode.slice(4), args); process.exit(process.exitCode ?? 0) }
const modes = ['direct', 'preset', 'adaptive']
if (mode !== 'prepare' && !modes.includes(mode)) throw new Error('Choose prepare, direct, preset or adaptive')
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
const base = path.resolve(root, options.get('--output') || 'output/workflow-intent-20261110/general')
const runtimeRoot = path.resolve(root, options.get('--runtime') || '.')
const timeoutMs = Number(options.get('--timeout-ms') || 900000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000) throw new Error('Timeout must be 1000..900000 milliseconds')
const harness = ['tests/e2e/workflowIntent20261110.spec.ts', 'scripts/experiments/workflow-intent-20261110.mjs',
  'tests/e2e/workflowGeneral20261110.spec.ts', '.agents/skills/orchestrate-workflow/SKILL.md', 'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs',
  'tests/e2e/helpers/oauthAcceptanceConfig.cjs', 'tests/e2e/helpers/actualOfficeModel.ts', 'playwright.config.ts']
const digest = (base, names) => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(base, name))) }))
const walk = (base, relative = '') => fs.readdirSync(path.join(base, relative), { withFileTypes: true }).flatMap(entry => {
  const next = path.join(relative, entry.name)
  return entry.isDirectory() ? walk(base, next) : entry.isFile() ? [next.replaceAll('\\', '/')] : []
}).sort()
const environment = { ...process.env }
for (const name of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
  'GUOLING_OFFICE_OFFLINE_ACCEPTANCE', 'GUOLING_WORKFLOW_REAL_API', 'GUOLING_WORKFLOW_INTENT_REAL_API']) delete environment[name]
fs.mkdirSync(base, { recursive: true })
const playwrightArgs = ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/workflowIntent20261110.spec.ts',
  '--grep', 'Workflow intent 20261110: ' + (mode === 'prepare' ? 'contract' : mode), '--workers=1', '--retries=0']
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
      preset: 'High-level plan declares business tasks/materials/output/check; official compileWorkflowPlan generates schema2 supplied to real Engine; no handwritten nodes or result references',
      adaptive: 'Product model authors workflow action=start plan from the same business requirements; source/delivery/dependency mechanics belong to product software' },
    isolation: 'Existing OAuth launch helper, separate profile, owner role settings unchanged, actual conversation/compression snapshots frozen in Main; credentials are never copied to evidence.',
    oracleBoundary: 'Expected business JSON is calculated only in observer memory. Nothing writes answers or repairs. Fixture check code computes from sources and returns assertion flags only.',
    launchGate: 'Do not launch until root confirms final runtime build ready. The wrapper enforces one launch slot per mode and freezes built/source/harness identities across the comparison.',
    commands: modes.map(value => 'node scripts/experiments/workflow-intent-20261110.mjs ' + value
      + ' --allow-model --owner "<EXISTING_OAUTH_OWNER_PROFILE>" --runtime . --output output/workflow-intent-20261110/general') }, true)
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
    'dist-electron/main/workbench/delegation/NativeTaskRunner.js', 'dist-electron/core/tools/WorkflowIntent.js', 'dist-electron/main/workbench/execution/workflowArtifacts.js']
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
    GUOLING_WORKFLOW_INTENT_REAL_API: '1', GUOLING_WORKFLOW_INTENT_MODE: mode,
    GUOLING_WORKFLOW_INTENT_RUNTIME_ROOT: runtimeRoot, GUOLING_WORKFLOW_INTENT_BUILD_ID: buildInfo.buildId,
    GUOLING_WORKFLOW_INTENT_BASE: base, GUOLING_WORKFLOW_INTENT_CASE_DIR: directory,
    GUOLING_WORKFLOW_INTENT_TIMEOUT_MS: String(timeoutMs) })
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



function runGlx(mode, args) {
  if (!['prepare', 'creation', 'posterior'].includes(mode)) throw new Error('Choose glx-prepare, glx-creation or glx-posterior')
  const options = new Map()
  let allowModel = false
  for (let index = 0; index < args.length; index++) {
    const name = args[index]
    if (name === '--allow-model') { allowModel = true; continue }
    if (!['--owner', '--runtime', '--output', '--prior', '--plan', '--timeout-ms'].includes(name)
      || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid GLX option: ' + name)
    options.set(name, args[++index])
  }
  const sha = value => createHash('sha256').update(value).digest('hex')
  const write = (filename, value) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  const spec = 'tests/e2e/creationNavigation20261109.spec.ts'
  const source = fs.readFileSync(path.join(root, spec), 'utf8')
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
  const literal = node => {
    if (node?.type === 'StringLiteral') return node.value
    if (node?.type === 'BinaryExpression' && node.operator === '+') return literal(node.left) + literal(node.right)
    throw new Error('Creation business input must remain literal; never evaluate the Playwright module')
  }
  const constant = name => {
    for (const statement of ast.program.body) {
      const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
      if (declaration?.type !== 'VariableDeclaration') continue
      for (const item of declaration.declarations)
        if (item.id.type === 'Identifier' && item.id.name === name) return literal(item.init)
    }
    throw new Error('Missing creation constant: ' + name)
  }
  const original = constant('navigationCreationBusinessBrief')
  const addition = '本轮使用新的 workflow action=start,preset="creation" 创作意图接口。你先决定三部分的真实作者使用路径以及共同视觉、数据和必要衔接约定，并在 design 声明这项决定；教学表达和推进形态由你选择。只先建立第1页和第2页的必要独立正式空页，取得原工程句柄和实际页路径；不要先替对应 worker 制作正文、图形或互动内容。pages 只声明两个独立制作任务：一位完整制作第1页“一场雨之后”，另一位完整制作第2页“方案比较”；每项 task 包含本页完整业务规则和必要共享设计，软件派生本页授权、冻结材料、派工、等待与机械回读，你不手写完整图、结果引用路径或传给子任务父句柄。两位 worker 必须各自真实生产最终保留的内容，不能只检查父已做好的页面，也不再委派。两分支完成后，你负责第3页“我的建议”以及必要整合，并通过作品实际作者控件验用三部分的入口、前进与返回；宿主因缺少路径补充的控件只记录为后备，不能代替这条作者路径的证据。逐项核验原业务要求，机械回读或图完成不替代预算、三方案和建议输入的真实操作及画面判断。保持当前 Luna High；不选择其他模型，不新增图片、网络素材或外部 Agent。'
  const base = path.resolve(root, options.get('--output') || 'output/workflow-intent-20261110/glx')
  const casePath = path.join(base, 'glx-case.json')
  const creationCase = { prompt: original + '\n' + addition, outputName: constant('outputName'), htmlName: constant('htmlName'),
    expectedRootCount: 3, provenance: { source: spec, sourceFileSha256: sha(source),
      originalBusinessPromptSha256: sha(original), appendedInstruction: addition, fullPromptSha256: sha(original + '\n' + addition),
      extraction: 'AST literal strings and concatenation only', minimumProductionWorkers: 2,
      productionRule: 'Distinct child document commit receipts must produce content retained in the final saved author candidate.',
      journeyRule: 'Actual authored controls visit all three parts and return; explicit observed posterior actions; no hidden navigation API.',
      qualityBoundary: 'No continuous GLX quality oracle. First-qualified time remains null until actual business, author-path, save/cold/export and independent visual evidence are all available.' } }
  fs.mkdirSync(base, { recursive: true })
  if (mode === 'prepare') {
    if (allowModel || [...options.keys()].some(key => key !== '--output')) throw new Error('glx-prepare only accepts --output and cannot launch a model')
    if (fs.existsSync(casePath)) {
      if (JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(creationCase))
        throw new Error('A different retained GLX case exists; it was preserved')
    } else write(casePath, creationCase)
    console.log(JSON.stringify({ mode: 'glx-prepare', casePath, rootsSubmitted: 0, originalBusinessPromptSha256: sha(original),
      fullPromptSha256: creationCase.provenance.fullPromptSha256, minimumProductionWorkers: 2 }))
    return
  }
  if (mode === 'creation' && !allowModel) throw new Error('glx-creation requires --allow-model after root confirms the frozen runtime')
  if (mode === 'posterior' && allowModel) throw new Error('glx-posterior is zero-model')
  if (!fs.existsSync(casePath) || JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(creationCase))
    throw new Error('Run glx-prepare first; the exact retained original business case cannot be replaced')
  const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
  if (mode === 'creation' && (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json'))))
    throw new Error('Provide the already authorized OAuth owner; no alternate credential or provider fallback')
  const priorPath = options.get('--prior') && path.resolve(root, options.get('--prior'))
  const planPath = options.get('--plan') && path.resolve(root, options.get('--plan'))
  if (mode === 'creation' && (priorPath || planPath)) throw new Error('Fresh creation cannot use a prior candidate or posterior plan')
  if (mode === 'posterior' && (!priorPath || !planPath || !fs.existsSync(priorPath) || !fs.existsSync(planPath)))
    throw new Error('glx-posterior needs the exact retained --prior evidence and an observed --plan')
  const prior = priorPath ? JSON.parse(fs.readFileSync(priorPath, 'utf8')) : undefined
  if (prior && prior.creationCase?.prompt !== creationCase.prompt) throw new Error('Posterior must observe this exact case')
  const runtimeRoot = path.resolve(root, options.get('--runtime') || '.')
  const buildInfo = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'dist-electron/main/build-info.json'), 'utf8'))
  if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('Build the final current source first')
  for (const file of ['dist-electron/core/tools/WorkflowIntent.js', 'dist-electron/core/tools/CreationWorkflowInput.js',
    'dist-electron/main/workbench/execution/workflowArtifacts.js']) if (!fs.existsSync(path.join(runtimeRoot, file)))
      throw new Error('Final intent runtime missing: ' + file)
  const walk = (directory, relative = '') => fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    const name = path.join(relative, entry.name)
    return entry.isDirectory() ? walk(directory, name) : entry.isFile() ? [name.replaceAll('\\', '/')] : []
  }).sort()
  const digest = (directory, files) => files.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(directory, name))) }))
  const runtimeFiles = ['package.json', ...walk(path.join(runtimeRoot, 'dist-electron')).map(name => 'dist-electron/' + name),
    ...walk(path.join(runtimeRoot, 'dist-renderer')).map(name => 'dist-renderer/' + name)]
  const sourceFiles = walk(path.join(root, 'src')).map(name => 'src/' + name)
  const harnessFiles = [spec, 'scripts/experiments/workflow-intent-20261110.mjs',
    'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs', 'tests/e2e/helpers/oauthAcceptanceConfig.cjs',
    'tests/e2e/helpers/actualOfficeModel.ts', 'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/navigationPosteriorPlan.ts',
    '.agents/skills/orchestrate-workflow/references/creation-method.md', '.agents/skills/orchestrate-workflow/SKILL.md', 'playwright.config.ts']
  const identity = () => ({ runtimeRoot, buildInfo, runtime: digest(runtimeRoot, runtimeFiles), source: digest(root, sourceFiles),
    harness: digest(root, harnessFiles), packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))),
    caseSha256: sha(fs.readFileSync(casePath)) })
  const before = identity(), frozen = path.join(base, 'frozen-experiment.json')
  if (fs.existsSync(frozen)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(frozen, 'utf8'))) !== JSON.stringify(before))
      throw new Error('GLX runtime/source/harness changed after the experiment was frozen; prior evidence preserved')
  } else write(frozen, before)
  const timeoutMs = Number(options.get('--timeout-ms') || 1800000)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1800000) throw new Error('GLX timeout must be 1000..1800000 ms')
  const directory = fs.mkdtempSync(path.join(base, 'glx-' + mode + '-'))
  const launch = { mode, directory, startedAt: new Date().toISOString(), runtimeRoot, buildInfo,
    model: mode === 'creation' ? 'gpt-6-luna' : null, effort: mode === 'creation' ? 'high' : null,
    modelAllowed: mode === 'creation', modelTimeoutMs: mode === 'creation' ? timeoutMs : null,
    nativeConcurrency: 2, maximumRootSubmissions: 1, automaticResubmission: false,
    minimumProductionWorkers: 2, firstQualifiedAt: null, qualityBoundary: creationCase.provenance.qualityBoundary,
    case: { path: casePath, sha256: sha(fs.readFileSync(casePath)), ...creationCase.provenance },
    prior: priorPath ? { path: priorPath, sha256: sha(fs.readFileSync(priorPath)), rootRunId: prior.rootRunId } : null,
    plan: planPath ? { path: planPath, sha256: sha(fs.readFileSync(planPath)) } : null,
    identityBoundary: 'Whole dist-electron/dist-renderer and src trees, harness, selected Skills and dependency lock are frozen.',
    accountingBoundary: 'All parent and child request usage, cache counters, errors and original run.end remain separate from quality.' }
  if (mode === 'creation') {
    const attempts = path.join(base, 'attempts'); fs.mkdirSync(attempts, { recursive: true })
    const slot = path.join(attempts, 'creation.json')
    if (fs.existsSync(slot)) throw new Error('The GLX single-root launch slot is already consumed; no automatic repair/resubmission')
    write(slot, launch)
  }
  write(path.join(directory, 'launch.json'), launch)
  const environment = { ...process.env }
  for (const key of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
    'GUOLING_NAVIGATION_CASE', 'GUOLING_NAVIGATION_PRIOR', 'GUOLING_NAVIGATION_PLAN', 'GUOLING_NAVIGATION_REPAIR_PROMPT',
    'GUOLING_OFFICE_OFFLINE_ACCEPTANCE', 'GUOLING_WORKFLOW_REAL_API', 'GUOLING_WORKFLOW_GENERAL_REAL_API', 'GUOLING_WORKFLOW_INTENT_REAL_API']) delete environment[key]
  Object.assign(environment, { GUOLING_NAVIGATION_MODE: mode, GUOLING_NAVIGATION_ALLOW_MODEL: mode === 'creation' ? '1' : '0',
    GUOLING_NAVIGATION_BUILT_ROOT: runtimeRoot, GUOLING_NAVIGATION_NATIVE_CONCURRENCY: '2',
    GUOLING_NAVIGATION_EXPECTED_BUILD_ID: buildInfo.buildId, GUOLING_NAVIGATION_MODEL_TIMEOUT_MS: String(timeoutMs),
    GUOLING_NAVIGATION_MODEL: 'gpt-6-luna', GUOLING_NAVIGATION_EFFORT: 'high', GUOLING_NAVIGATION_OUTPUT_BASE: directory })
  if (mode === 'creation') {
    environment.GUOLING_GPT_OAUTH_OWNER_PROFILE = path.resolve(owner); environment.GUOLING_NAVIGATION_CASE = casePath
  } else {
    environment.GUOLING_NAVIGATION_PRIOR = priorPath; environment.GUOLING_NAVIGATION_PLAN = planPath
  }
  console.log(JSON.stringify({ mode: 'glx-' + mode, directory, modelAllowed: launch.modelAllowed, buildId: buildInfo.buildId }))
  const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', spec, '--workers=1',
    '--retries=0', '--output=' + path.join(directory, 'playwright')], { cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
  const after = identity(), stable = JSON.stringify(after) === JSON.stringify(before)
  write(path.join(directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result.status,
    signal: result.signal, error: result.error?.message, wholeRuntimeSourceHarnessUnchanged: stable, attemptsRetained: true,
    priorUnchanged: priorPath ? sha(fs.readFileSync(priorPath)) === launch.prior.sha256 : null,
    planUnchanged: planPath ? sha(fs.readFileSync(planPath)) === launch.plan.sha256 : null })
  if (result.error) throw result.error
  if (!stable) throw new Error('GLX runtime/source/harness changed; evidence retained but freeze failed')
  process.exitCode = result.status ?? 1
}
