import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parse } from '@babel/parser'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const script = 'scripts/experiments/creation-remediation-20261111.mjs'
const spec = 'tests/e2e/creationNavigation20261109.spec.ts'
const [mode, ...args] = process.argv.slice(2), names = ['small', '24pages']
if (!['prepare', 'collect', 'posterior', 'execute-retained', ...names].includes(mode))
  throw new Error('Choose prepare, small, 24pages, posterior or collect')
const options = new Map(); let allowModel = false
for (let index = 0; index < args.length; index++) {
  const option = args[index]
  if (option === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--runtime', '--output', '--timeout-ms', '--prior', '--plan', '--launch'].includes(option)
    || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid option: ' + option)
  options.set(option, args[++index])
}
if (!names.includes(mode) && allowModel) throw new Error(mode + ' cannot accept a model opt-in')
const base = path.resolve(root, options.get('--output') || 'output/creation-remediation-20261111/real-creation')
const runtime = path.resolve(root, options.get('--runtime') || '.')
const sha = value => createHash('sha256').update(value).digest('hex')
const write = (file, value, exclusive = true) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: exclusive ? 'wx' : 'w' })
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const walk = (folder, relative = '') => fs.readdirSync(path.join(folder, relative), { withFileTypes: true }).flatMap(entry => {
  const name = path.join(relative, entry.name)
  return entry.isDirectory() ? walk(folder, name) : entry.isFile() ? [name.replaceAll('\\', '/')] : []
}).sort()
const source = fs.readFileSync(path.join(root, spec), 'utf8')
const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
const literal = node => node?.type === 'StringLiteral' ? node.value
  : node?.type === 'BinaryExpression' && node.operator === '+' ? literal(node.left) + literal(node.right)
  : (() => { throw new Error('Business source must remain a literal string; no test-module evaluation') })()
const constant = name => {
  for (const statement of ast.program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const item of declaration.declarations) if (item.id.type === 'Identifier' && item.id.name === name) return literal(item.init)
  }
  throw new Error('Missing business literal ' + name)
}
const original = constant('navigationCreationBusinessBrief')
const smallTitle = '一场雨的校园选择', smallFile = '一场雨的校园选择-整改3页.glx', smallHtml = '一场雨的校园选择-整改3页.html'
const smallBusiness = original.replaceAll('《雨水去哪儿》', '《' + smallTitle + '》')
  .replaceAll('雨水去哪儿.glx', smallFile).replaceAll('雨水去哪儿.html', smallHtml)
const largeTitle = '从一场雨到海绵校园：证据与选择', largeFile = '一场雨的校园证据-整改24页.glx'
const largeBusiness = '请制作完整24页中文课件《' + largeTitle + '》，用于初中科学课堂的桌面投屏。内容围绕一场雨、径流与下渗、水循环、地面材料、校园用水与排水、海绵设施及其适用条件、证据与方案权衡、一个校园改造建议展开。请自主设计合理的24页教学推进和每页标题，每页有完整且适龄的正文、明确教学要点或课堂问题，不能只放目录、空标题、重复占位语或等待后续填充。必要处用原生可编辑形状、箭头、标注和图表说明过程与比较；保留标题和主要正文为原生可编辑对象，互动程序保留完整可编辑源码。采用清楚一致的16:9设计，1280×720内可读、可操作，正文不要溢出或过小。\n'
  + '保持单位和因果准确：沿用虚构教学情境100平方米地面降雨10毫米、总降水1000升，硬地900升径流；草地成本6000元、径流200升，透水砖成本9000元、径流400升，硬地改造成本0元。所有这些数字明确标注为虚构教学样例，不能当成真实工程测算。说明草地不能代替所有通行路面，透水砖适合步行但有成本与维护条件，没有普遍最优方案。\n'
  + '只需少量真正有教学价值的功能：保留“保留硬地”“改成草地”“铺透水砖”三方案比较、默认8000元的可编辑预算输入，以及“我的建议”课堂记录输入。选择或修改预算后，准确显示当前方案、成本、径流、相对硬地减少量、预算内或超预算反馈；不能自动换掉超预算选择，也不能偷偷改变预算。无需每页编程或强制互动。课堂建议可真实输入并在当前运行内保留。\n'
  + '本轮交付完整可编辑GLX，保存为“' + largeFile + '”；不额外导出HTML、PDF或PPTX，不新增图片、不联网取材、不调用本机外部Agent或本服务之外的模型。\n'
const quality = count => '完整交付' + count + '页适合初中科学投屏的成品，每页有真实标题、完整正文、明确教学要点或课堂问题，不留空页、重复占位或待填充内容。各页主标题与主要正文均为独立原生可编辑对象，必要图形、箭头、标注和图表保留原生编辑能力；少量互动保留完整可编辑源码。16:9、1280×720版式清楚一致，标题、正文、数字、操作区字号和对比度可读、空间层级明确，文字和控件不得越界、遮挡或被裁切，不能为适配而异常缩小。\n'
  + '科学和数字质量：100平方米×10毫米=1000升总降水；现状硬地径流900升，改造成本0元；草地径流200升、成本6000元，相对硬地减少700升；透水砖径流400升、成本9000元，相对硬地减少500升。明确“虚构教学样例”，不能当真实工程测算。说明径流与下渗、水循环及地面材料的关系；草地不能替代所有通行路面，透水砖有步行用途、成本与维护条件，没有普遍最优方案。\n'
  + '功能质量：三方案选择、默认8000元的预算输入、当前成本/径流/减少量/预算反馈真实联动；超预算仍保留所选方案，不偷偷改选项或预算。课堂“我的建议”可输入并在当前运行内保留。必要的进入、前进、后退、目录/返回方式应从实际入口可用，有一个明确承担整课职责的作者导航实现，避免靠偶然焦点、编辑器缩略图或隐藏宿主后备控件完成课堂路径；导航执行者与合法写域明确，若用全局层由具备全局写权的父任务先落实共享准备，页级单元只承担其合法页范围。页面导航保持当前运行的学生选择、预算和建议。\n'
  + (count === 3 ? '三页分别完成“一场雨之后”“方案比较”“我的建议”的既定教学内容。\n'
    : '24页覆盖一场雨、径流与下渗、水循环、地面材料、校园用水与排水、海绵设施适用条件、证据与方案权衡，以及完整校园改造建议，教学推进合理且内容不重复。\n')
  + '本合同是整课共同底线。每个候选按其真实授权范围及依赖核对相应内容，整课覆盖与同版保存由原交付门负责；生产者完成声明不充当独立判断，也不把机械通过写成整课质量通过。'
const common = criteria => '本次使用正式 workflow action=start,preset="creation" 创作接口，自主依据内容耦合、真实依赖和工作量决定 units 及每单元页数，不固定工作者数，不把末页预留给父任务。先作整体使用路径与共同设计决定，在 design 说明各项职责的 executor 和合法写域。建立所需正式页并观察真实页路径；若采用全局层或共享内容，由具备全局写权的父任务在共享准备阶段先落实，再启动页组生产。也可由各 producer 在其合法页面范围实现完整作者导航，具体设计由你决定。页级 worker 只制作其真实授权范围的正文、图形和功能，不能把全局写责任交给没有该权限的 worker；任务之间按明确责任与必要共同约定协作。\n'
  + '以下完整必要质量合同进入 creation.requirements.criteria，保持其完整含义和全文；requirements.checks 为 ["content","visual"]，maxRepairs=1。再按真实功能/导航分工，为相关单元加 review.checks=["interaction"] 和具体实际动作条件；不要为没有动作的每页强行增加交互检查，也不要另开全作品终稿循环。可以根据实际页路径添加可证明的 native-text、visible-text、author-navigation conditions。生产者不能用省略 review、降为 draft 或“暂未实现”绕过这些必要条件。只读 checker 使用软件冻结的同版候选与实际证据；仅阻断缺陷允许最多一轮局部返修，无证据、无进展或仍不过就如实结束，保留原成果。\n'
  + '【完整必要质量合同开始】\n' + criteria + '\n【完整必要质量合同结束】\n'
  + '根任务保留当前指定模型与 high；子任务可按实际需要选择当前已授权同一 GPT OAuth 连接的 gpt-6-luna 或 gpt-6.1-sol 及合法 effort，按各自冻结选择执行。不得换服务或使用本机外部 Agent，不另开根任务、根级修复提示或自动重跑。并发上限是现有冻结容量，不是固定拆分数或最优结论。完成必要检查、正式保存和交接，明确尚未解决问题。'
const acceptance = (name, title) => ({
  policy: name === 'small' ? 'remediation-small' : 'remediation-24pages',
  root: { model: name === 'small' ? 'gpt-6-luna' : 'gpt-6.1-sol', effort: 'high' },
  planning: { required: true, title, ...(name === 'small' ? { filename: '一场雨的校园选择-创作策划.md' } : {}), minCharacters: 300 },
  quality: { criteria: quality(name === 'small' ? 3 : 24), checks: ['content', 'visual'], maxRepairs: 1, requireInteractionReview: true },
  authoring: { allRootsNativeText: true, minNativeObjectsPerRoot: 2, minBodyCharacters: 20,
    ...(name === 'small' ? { expectedTitleTexts: ['一场雨之后', '方案比较', '我的建议'] } : {}) },
  posterior: { representativeRootIndices: name === 'small' ? [0, 1, 2] : [0, 11, 23], maxRequiredRoots: name === 'small' ? 3 : 6,
    requiredEvidence: ['navigation', 'over-budget-retains-selection', 'budget-change-retains-selection', 'suggestion-input'] },
})
const definitions = {
  small: { prompt: '/workflow\n' + smallBusiness + '\n请形成并维护实际“一场雨的校园选择-创作策划.md”文件，写明目标、三页推进、共同设计、原生编辑边界、功能/全局导航责任、分工与必要验收，完成后与实际作品保持一致。\n' + common(quality(3)),
    outputName: smallFile, htmlName: smallHtml, expectedRootCount: 3, acceptance: acceptance('small', smallTitle),
    provenance: { businessSource: spec, businessSourceSha256: sha(source), businessLiteralSha256: sha(original),
      titleAndFilesRenamed: true, oldBusinessRequirementsPreserved: true } },
  '24pages': { prompt: '/workflow\n' + largeBusiness + '\n' + common(quality(24)), outputName: largeFile,
    htmlName: '未请求导出-整改24页.html', requireHtml: false, expectedRootCount: 24, acceptance: acceptance('24pages', largeTitle),
    provenance: { businessSource: 'scripts/experiments/limited-creation-20261110.mjs',
      businessSourceSha256: sha(fs.readFileSync(path.join(root, 'scripts/experiments/limited-creation-20261110.mjs'))),
      boundary: 'Prior 24-page teaching requirements retained; new title/file, explicit useful functions, necessary quality contract. No mechanical-only draft or whole-tree Luna constraint. Default planning behavior is observed without a prompt request to create a Markdown plan.' } },
}
for (const value of Object.values(definitions)) value.provenance.promptSha256 = sha(value.prompt)
fs.mkdirSync(base, { recursive: true })

const harnessFiles = [script, spec, 'tests/e2e/helpers/creationRemediationPolicy20261111.ts',
  'tests/e2e/helpers/creationRemediationAuthoring20261111.ts', 'tests/e2e/helpers/navigationPosteriorPlan.ts',
  'tests/e2e/helpers/limitedCreationObservation20261110.ts', 'tests/e2e/helpers/g20M20Harness.ts',
  'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs', 'tests/e2e/helpers/oauthAcceptanceConfig.cjs',
  'tests/e2e/helpers/actualOfficeModel.ts', 'scripts/execution-checkpoint.mjs', 'playwright.config.ts']
function identity(runtimeRoot) {
  const required = ['package.json', 'dist-renderer/index.html', 'dist-player/player.iife.js', 'dist-electron/main/index.js',
    'dist-electron/main/build-info.json', 'dist-electron/main/workbench/execution/creationWorkflow.js']
  for (const file of required) if (!fs.existsSync(path.join(runtimeRoot, file))) throw new Error('Final built product is missing: ' + file)
  const buildInfo = read(path.join(runtimeRoot, 'dist-electron/main/build-info.json'))
  if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('A real current build identity is required')
  const digest = (folder, files) => files.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(folder, name))) }))
  return { runtime: runtimeRoot, buildInfo,
    runtimeFiles: digest(runtimeRoot, ['package.json', ...['dist-electron', 'dist-renderer', 'dist-player'].flatMap(folder => walk(path.join(runtimeRoot, folder)).map(name => folder + '/' + name))]),
    sourceFiles: digest(root, walk(path.join(root, 'src')).map(name => 'src/' + name)),
    skills: digest(root, walk(path.join(root, '.agents/skills')).map(name => '.agents/skills/' + name)),
    harness: digest(root, harnessFiles), packageLock: sha(fs.readFileSync(path.join(root, 'package-lock.json'))) }
}
function environment(launch) {
  const env = { ...process.env }
  for (const key of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
    'GUOLING_NAVIGATION_PRIOR', 'GUOLING_NAVIGATION_PLAN', 'GUOLING_NAVIGATION_REPAIR_PROMPT', 'GUOLING_NAVIGATION_ALLOW_MODEL',
    'GUOLING_OFFICE_OFFLINE_ACCEPTANCE', 'GUOLING_WORKFLOW_REAL_API', 'GUOLING_WORKFLOW_GENERAL_REAL_API', 'GUOLING_WORKFLOW_INTENT_REAL_API']) delete env[key]
  Object.assign(env, { GUOLING_NAVIGATION_MODE: launch.mode, GUOLING_NAVIGATION_BUILT_ROOT: launch.runtime,
    GUOLING_NAVIGATION_EXPECTED_BUILD_ID: launch.buildId, GUOLING_NAVIGATION_OUTPUT_BASE: launch.directory,
    GUOLING_NAVIGATION_MODEL: launch.model, GUOLING_NAVIGATION_EFFORT: 'high', GUOLING_NAVIGATION_NATIVE_CONCURRENCY: 'owner',
    GUOLING_NAVIGATION_MODEL_TIMEOUT_MS: String(launch.timeoutMs), GUOLING_LIMITED_CREATION_OBSERVER: '1',
    GUOLING_LIMITED_CREATION_CASE: launch.policy })
  if (launch.mode === 'creation') Object.assign(env, { GUOLING_GPT_OAUTH_OWNER_PROFILE: launch.owner,
    GUOLING_NAVIGATION_ALLOW_MODEL: '1', GUOLING_NAVIGATION_CASE: launch.casePath })
  else Object.assign(env, { GUOLING_NAVIGATION_PRIOR: launch.priorPath, GUOLING_NAVIGATION_PLAN: launch.planPath, GUOLING_OFFICE_OFFLINE_ACCEPTANCE: '1' })
  return env
}
function checkpoint(launch, file) {
  const checkpointSpec = path.join(launch.directory, 'checkpoint-spec.json')
  write(checkpointSpec, { taskId: 'creation-remediation-' + launch.case + '-' + launch.mode,
    label: 'Retained ' + launch.policy + ' ' + launch.mode, timeoutMs: launch.mode === 'creation' ? launch.timeoutMs + 900000 : 600000,
    command: [process.execPath, script, 'execute-retained', '--launch', file, '--output', base],
    nextAction: 'Collect original retained evidence; never replay the root task automatically.' })
  const result = spawnSync(process.execPath, ['scripts/execution-checkpoint.mjs', 'run', checkpointSpec],
    { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Checkpoint admission failed; launch slot retained, no automatic retry')
}
function collect() {
  const samples = walk(base).filter(name => /(?:^|\/)evidence\.json$/.test(name)).map(name => ({ file: path.join(base, name), value: read(path.join(base, name)) }))
    .filter(({ value }) => value.creationCase?.acceptance?.policy?.startsWith('remediation-')).map(({ file, value }) => {
      const summary = value.limitedObservation?.summary ?? value.originalSave?.records?.observedSource?.replace('limited-original-records.json', 'limited-accounting.json')
      const accounting = summary && fs.existsSync(summary) ? read(summary) : null
      return { evidence: file, mode: value.mode, policy: value.creationCase.acceptance.policy, status: value.status,
        rootRunId: value.rootRunId ?? value.remediationModelPolicy?.rootRunId ?? null, submittedPrompts: value.submittedPrompts,
        failure: value.failure ?? null, originalRecords: value.limitedObservation?.originals ?? value.originalSave?.records?.path ?? null,
        accounting: accounting && { tree: accounting.tree, readonlyJobs: accounting.readonlyJobs, stages: accounting.stages,
          nodeIntervals: accounting.nodeIntervals, jobIntervals: accounting.jobIntervals, providerIntervals: accounting.providerIntervals,
          saves: accounting.saves, unlocks: accounting.unlocks, nativeConcurrency: accounting.nativeConcurrency, failures: accounting.failures },
        planning: value.remediationPlanning ?? value.coldPlanning ?? null, modelPolicy: value.remediationModelPolicy ?? null,
        necessaryQuality: value.remediationQuality ?? null, authoring: value.remediationAuthoring ?? null,
        saved: value.saved ?? null, cold: value.cold ?? null, entry: value.posteriorEntry ?? value.entry ?? null, path: value.path ?? null,
        finalDiskIntegrity: value.finalDiskIntegrity ?? null, humanQualityAcceptance: 'pending independent screenshot/content review',
        firstQualifiedAt: null }
    })
  write(path.join(base, 'collection.json'), { collectedAt: new Date().toISOString(), samples,
    boundary: 'Complete original root/native/readonly request tree; missing usage remains unknown. No fabricated prices, best-concurrency claims or whole-work quality inference.' }, false)
  console.log(JSON.stringify({ mode: 'collect', samples: samples.length, collection: path.join(base, 'collection.json') }))
}
if (mode === 'prepare') {
  for (const name of names) {
    const file = path.join(base, name + '-case.json')
    if (fs.existsSync(file)) { if (JSON.stringify(read(file)) !== JSON.stringify(definitions[name])) throw new Error('Retained case differs; no overwrite: ' + name) }
    else write(file, definitions[name])
  }
  write(path.join(base, 'preflight.json'), { preparedAt: new Date().toISOString(), rootsSubmitted: 0, realModelAllowed: false,
    policies: names.map(name => ({ name, ...definitions[name].acceptance, promptSha256: definitions[name].provenance.promptSha256,
      maximumRootSubmissions: 1, automaticRootRetry: false, allowedChildModels: ['gpt-6-luna', 'gpt-6.1-sol'],
      connection: 'same existing authorized GPT OAuth', nativeConcurrency: 'existing frozen product capacity, not fixed unit count' })),
    gate: 'Only root explicitly launches after the final E/C checks and current integrated build. One retained root at a time. Product/source/harness remain frozen between samples.',
    commands: names.map(name => 'node ' + script + ' ' + name + ' --allow-model --owner "<EXISTING_OAUTH_OWNER_PROFILE>" --runtime .'),
    posterior: 'node ' + script + ' posterior --prior "<ORIGINAL_EVIDENCE_JSON>" --plan "<OBSERVED_UI_PLAN_JSON>" --runtime .',
    observation: 'All pages: native title/body and actual layout screenshots. Small: bounded three-page path. 24 pages: representative roots 0,11,23 plus actual comparison/recommendation locations, at most six required roots; no full per-page interaction.',
  }, false)
  console.log(JSON.stringify({ mode, base, rootsSubmitted: 0, cases: names.map(name => ({ name, model: definitions[name].acceptance.root, pages: definitions[name].expectedRootCount })) }))
} else if (mode === 'collect') collect()
else if (mode === 'execute-retained') {
  const file = options.get('--launch')
  if (!file) throw new Error('Internal execution requires the exact retained launch')
  const launch = read(path.resolve(file)), before = read(path.join(base, 'frozen-runtime-source-harness.json'))
  if (launch.launchAuthorization !== 'root-explicit-once' && launch.mode !== 'posterior') throw new Error('Missing retained root opt-in')
  if (JSON.stringify(identity(launch.runtime)) !== JSON.stringify(before)) throw new Error('Frozen runtime/source/harness changed before execution')
  write(path.join(launch.directory, 'execution-started.json'), { startedAt: new Date().toISOString(), replayAllowed: false })
  let result, stable = false
  try {
    result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', spec, '--workers=1', '--retries=0',
      '--output=' + path.join(launch.directory, 'playwright')], { cwd: root, env: environment(launch), stdio: 'inherit', windowsHide: false })
    stable = JSON.stringify(identity(launch.runtime)) === JSON.stringify(before)
  } finally {
    write(path.join(launch.directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result?.status ?? null,
      signal: result?.signal ?? null, error: result?.error?.message ?? null, runtimeSourceHarnessUnchanged: stable, launchSlotRetained: true })
    collect()
  }
  if (result?.error) throw result.error
  if (!stable) throw new Error('Runtime/source/harness changed during retained execution')
  process.exitCode = result?.status ?? 1
} else {
  const model = names.includes(mode)
  if (model && !allowModel) throw new Error('Only root may launch after E/C readiness with explicit --allow-model; this command has submitted no model request')
  const attempts = path.join(base, 'attempts'); fs.mkdirSync(attempts, { recursive: true })
  for (const name of fs.readdirSync(attempts)) {
    const old = read(path.join(attempts, name))
    if (!fs.existsSync(path.join(old.directory, 'finished.json'))) throw new Error('One retained execution is unfinished; do not start another root: ' + name)
  }
  const priorPath = options.get('--prior') && path.resolve(options.get('--prior'))
  const prior = priorPath ? read(priorPath) : undefined
  const name = model ? mode : prior?.creationCase?.acceptance?.policy === 'remediation-small' ? 'small'
    : prior?.creationCase?.acceptance?.policy === 'remediation-24pages' ? '24pages' : undefined
  if (!name) throw new Error('Posterior requires exact original remediation evidence')
  const casePath = path.join(base, name + '-case.json')
  if (!fs.existsSync(casePath) || JSON.stringify(read(casePath)) !== JSON.stringify(definitions[name])) throw new Error('Prepare and retain the exact case first')
  const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
  if (model && (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json')))) throw new Error('Existing authorized GPT OAuth owner is required')
  const planPath = options.get('--plan') && path.resolve(options.get('--plan'))
  if (!model && (!priorPath || !planPath || !fs.existsSync(planPath))) throw new Error('Posterior requires an observed-UI plan and original evidence; no model is started')
  const timeoutMs = Number(options.get('--timeout-ms') || (name === 'small' ? 900000 : 2400000))
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 2700000) throw new Error('Model timeout must be 1000..2700000ms')
  const before = identity(runtime), freeze = path.join(base, 'frozen-runtime-source-harness.json')
  if (fs.existsSync(freeze)) { if (JSON.stringify(read(freeze)) !== JSON.stringify(before)) throw new Error('Frozen runtime/source/harness changed; retained evidence is unchanged') }
  else if (model) write(freeze, before)
  else throw new Error('Posterior requires the retained creation freeze')
  const slot = path.join(attempts, name + '.json')
  if (model && fs.existsSync(slot)) throw new Error('The one root slot is consumed; no automatic root retry or repair')
  const directory = fs.mkdtempSync(path.join(base, name + (model ? '-creation-' : '-posterior-')))
  const launch = { case: name, mode: model ? 'creation' : 'posterior', policy: definitions[name].acceptance.policy,
    startedAt: new Date().toISOString(), directory, buildId: before.buildInfo.buildId, runtime, casePath,
    promptSha256: definitions[name].provenance.promptSha256, timeoutMs, model: definitions[name].acceptance.root.model,
    effort: 'high', nativeConcurrency: 'owner', maximumRootSubmissions: model ? 1 : 0, automaticRootRetry: false,
    ...(model ? { owner: path.resolve(owner), launchAuthorization: 'root-explicit-once' } : { priorPath, planPath }) }
  const launchPath = path.join(directory, 'launch.json'); write(launchPath, launch)
  if (model) write(slot, launch)
  else write(path.join(attempts, path.basename(directory) + '.json'), launch)
  checkpoint(launch, launchPath)
  console.log(JSON.stringify({ ...launch, checkpoint: 'durable supervisor started; collect original evidence after completion' }))
}

