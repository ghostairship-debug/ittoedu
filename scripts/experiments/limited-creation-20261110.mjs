import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parse } from '@babel/parser'

// Preparation/collection is zero-model. Only root's explicit small/24pages launch
// consumes a retained slot; no build, install, repair prompt or automatic retry.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const [mode, ...args] = process.argv.slice(2), cases = ['small', '24pages']
if (!['prepare', 'collect', ...cases].includes(mode)) throw new Error('Choose prepare, small, 24pages or collect')
const options = new Map(); let allowModel = false
for (let index = 0; index < args.length; index++) {
  const option = args[index]
  if (option === '--allow-model') { allowModel = true; continue }
  if (!['--owner', '--runtime', '--output', '--timeout-ms'].includes(option) || !args[index + 1] || args[index + 1].startsWith('--'))
    throw new Error('Invalid option: ' + option)
  options.set(option, args[++index])
}
if (['prepare', 'collect'].includes(mode) && allowModel) throw new Error(mode + ' never accepts model authorization')
const base = path.resolve(root, options.get('--output') || 'output/limited-creation-20261110')
const runtime = path.resolve(root, options.get('--runtime') || '.')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const write = (filename, value, exclusive = true) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', { flag: exclusive ? 'wx' : 'w' })
const walk = (directory, relative = '') => fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
  const name = path.join(relative, entry.name)
  return entry.isDirectory() ? walk(directory, name) : entry.isFile() ? [name.replaceAll('\\', '/')] : []
}).sort()
const spec = 'tests/e2e/creationNavigation20261109.spec.ts'
const source = fs.readFileSync(path.join(root, spec), 'utf8'), ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
const literal = node => node?.type === 'StringLiteral' ? node.value
  : node?.type === 'BinaryExpression' && node.operator === '+' ? literal(node.left) + literal(node.right)
  : (() => { throw new Error('Business source must remain a literal string, not evaluated code') })()
const constant = name => {
  for (const statement of ast.program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const item of declaration.declarations) if (item.id.type === 'Identifier' && item.id.name === name) return literal(item.init)
  }
  throw new Error('Missing business literal ' + name)
}
const original = constant('navigationCreationBusinessBrief')
const common = '使用当前正式 workflow action=start,preset="creation" 创作意图接口。由你依据内容真实依赖、耦合与工作量决定 units 和分组，每个单元可制作一页或多页；不固定工作者数，也不把最后一页预留给父任务。先决定整体教学使用路径和共同设计，在 design 简述。只建立所需正式空页及真实页路径，生产正文、图形和功能交给所选单元的 producer；软件冻结来源、执行机械节点、封存候选和正式保存。任务之间仅传必要共同约定、各自目标和真实依赖。默认 depth="draft"：正文与功能仍须完整可交付，draft 只表示常规机械检查，不表示占位稿。当前产品冻结并发上限是容量条件，不是最优拆分结论。保持当前 Luna High，不换供应商或模型，不调用本机外部 Agent，不生成付费图片、不联网取材，不另开根任务或根级修复提示。'
const smallAddition = common + '为一个有代表性且确有判断价值的单元声明一次独立 review，checks 包含 content 和 visual，criteria 指向该单元的原业务要求与实际画面，maxRepairs=1；其余单元沿普通生产和机械检查，不把每页全套视觉检查扩展成要求。独立检查使用软件冻结的同版候选，由只读 checker 返回判断；producer 不能自称独立检查。仅 blocking 缺陷可以触发这一轮局部返修，无证据、无进展或仍不通过就如实结束，不递归检查或全局重做。完整三页的原业务质量线保持，未由这次代表性检查覆盖的质量留待人工后验。'
const twentyFour = '请制作完整24页中文课件《雨水与海绵校园》，用于初中科学课堂的桌面投屏。内容围绕一场雨、径流与下渗、水循环、地面材料、校园用水与排水、海绵设施及其适用条件、证据与方案权衡、一个校园改造建议展开。请自主设计合理的24页教学推进和每页标题，每页有完整且适龄的正文、明确教学要点或课堂问题，不能只放目录、空标题、重复占位语或等待后续填充。必要处用原生可编辑形状、箭头、标注和图表说明过程与比较；保留标题和主要正文为原生可编辑对象，互动程序保留完整可编辑源码。采用清楚一致的16:9设计，1280×720内可读、可操作，正文不要溢出或过小。\n'
  + '保持单位和因果准确：可沿用虚构教学情境100平方米地面降雨10毫米、总降水1000升，硬地900升径流；草地成本6000元、径流200升，透水砖成本9000元、径流400升，硬地改造成本0元。所有这些数字明确标注为虚构教学样例，不能当成真实工程测算。说明草地不能代替所有通行路面，透水砖适合步行但有成本与维护条件，没有普遍最优方案。\n'
  + '仅设计少量真正有教学价值的功能：例如三方案比较与可编辑预算输入，以及可填写的课堂建议；无需每页编程或强制互动。方案比较必须保留当前选择，准确显示成本、径流、减少量和预算反馈，不能自动换掉超预算选择。必要的进退或开放浏览方式由你按教学设计选择并实现。\n'
  + '本轮只要求24页完整可编辑GLX交付，保存为“雨水与海绵校园24页.glx”；不要额外制作HTML或其他格式，不新增图片、网络材料或外部模型。普通首版沿生产与机械检查、正式保存，不为每页增加独立视觉/交互判定，内容和画面质量由人工后验。\n' + common
const definitions = {
  small: { prompt: original + '\n' + smallAddition, outputName: constant('outputName'), htmlName: constant('htmlName'), expectedRootCount: 3,
    provenance: { businessSource: spec, businessSourceSha256: sha(source), businessLiteralSha256: sha(original),
      addition: smallAddition, boundary: 'Original business literal unchanged. Model selects units and their scope; one representative independent content/visual review, at most one blocking repair.' } },
  '24pages': { prompt: twentyFour, outputName: '雨水与海绵校园24页.glx', htmlName: '未请求导出.html', requireHtml: false, expectedRootCount: 24,
    provenance: { boundary: '24 complete editable pages; model-selected units; ordinary draft production/mechanical default; no extra export or required per-page model review.' } },
}
for (const value of Object.values(definitions)) value.provenance.promptSha256 = sha(value.prompt)
fs.mkdirSync(base, { recursive: true })

function collect() {
  const evidence = walk(base).filter(name => /(?:^|\/)evidence\.json$/.test(name)).flatMap(name => {
    const value = JSON.parse(fs.readFileSync(path.join(base, name), 'utf8'))
    if (!value.creationCase || !value.rootRunId) return []
    const accounting = value.limitedObservation?.summary && fs.existsSync(value.limitedObservation.summary)
      ? JSON.parse(fs.readFileSync(value.limitedObservation.summary, 'utf8')) : null
    const caseName = cases.find(name => definitions[name].prompt === value.creationCase.prompt) ?? 'unmatched'
    const review = accounting?.reviewGates.filter(item => item.input?.mode === 'review' && item.result?.data?.checked?.includes('content')
      && item.result.data.checked.includes('visual') && item.result.data.verdict !== 'unverified') ?? []
    return [{ case: caseName, evidence: path.join(base, name), status: value.status, rootRunId: value.rootRunId,
      submittedPrompts: value.submittedPrompts, failure: value.failure ?? null, assertionFailures: value.assertionFailures,
      originalRecords: value.limitedObservation?.originals ?? null, accountingFile: value.limitedObservation?.summary ?? null,
      accounting: accounting && { tree: accounting.tree, readonlyJobs: accounting.readonlyJobs, stages: accounting.stages,
        nodeIntervals: accounting.nodeIntervals, jobIntervals: accounting.jobIntervals, saves: accounting.saves,
        unlocks: accounting.unlocks, nativeConcurrency: accounting.nativeConcurrency, failures: accounting.failures },
      representativeIndependentReviewObserved: caseName === 'small' ? review.length > 0 && accounting.readonlyJobs.requests > 0 : null,
      finalGlx: value.saved ?? (fs.existsSync(value.filename) ? { path: value.filename, bytes: fs.statSync(value.filename).size, sha256: sha(fs.readFileSync(value.filename)), savedReceipt: null } : null),
      candidate: value.candidate ?? null, cold: value.cold ?? null, finalDiskIntegrity: value.finalDiskIntegrity ?? null,
      humanQualityAcceptance: 'pending actual posterior inspection; mechanical completion or model pass is not a whole-work quality verdict', firstQualifiedAt: null }]
  })
  write(path.join(base, 'collection.json'), { collectedAt: new Date().toISOString(), evidence,
    boundary: 'Reads existing case evidence only; never sends a model request, changes a page, exports or repairs.' }, false)
  console.log(JSON.stringify({ mode: 'collect', samples: evidence.length, collection: path.join(base, 'collection.json') }))
  return evidence
}

if (mode === 'prepare') {
  for (const name of cases) {
    const filename = path.join(base, name + '-case.json')
    if (fs.existsSync(filename)) {
      if (JSON.stringify(JSON.parse(fs.readFileSync(filename, 'utf8'))) !== JSON.stringify(definitions[name])) throw new Error('Retained case differs; no evidence was replaced: ' + name)
    } else write(filename, definitions[name])
  }
  write(path.join(base, 'preflight.json'), { preparedAt: new Date().toISOString(), rootsSubmitted: 0, realModelAllowed: false,
    cases: cases.map(name => ({ name, promptSha256: definitions[name].provenance.promptSha256,
      maximumRootSubmissions: 1, model: 'gpt-6-luna', effort: 'high', compressionModel: 'gpt-6-luna', compressionEffort: 'low',
      nativeConcurrency: 'owner frozen product configuration; recorded per run, no optimality claim' })),
    gate: 'Root confirms final current build and infrastructure before explicitly using --allow-model. No source changes during the two retained launches.',
    commands: cases.map(name => `node scripts/experiments/limited-creation-20261110.mjs ${name} --allow-model --owner "<EXISTING_OAUTH_OWNER_PROFILE>" --runtime .`) }, false)
  console.log(JSON.stringify({ mode, base, rootsSubmitted: 0, cases: cases.map(name => ({ name, pages: definitions[name].expectedRootCount })) }))
} else if (mode === 'collect') collect()
else {
  if (!allowModel) throw new Error('Only root may start after infrastructure readiness; explicit --allow-model is required')
  const casePath = path.join(base, mode + '-case.json')
  if (!fs.existsSync(casePath) || JSON.stringify(JSON.parse(fs.readFileSync(casePath, 'utf8'))) !== JSON.stringify(definitions[mode]))
    throw new Error('Run prepare first and retain the exact business case')
  const owner = options.get('--owner') || process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE
  if (!owner || !fs.existsSync(path.join(owner, 'workbench-v2/settings/execution-settings-v1.json'))) throw new Error('Existing authorized OAuth owner is required')
  const timeoutMs = Number(options.get('--timeout-ms') || (mode === 'small' ? 900000 : 3600000))
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 5400000) throw new Error('timeout-ms must be 1000..5400000')
  for (const name of ['dist-renderer/index.html', 'dist-electron/main/index.js', 'dist-electron/main/build-info.json',
    'dist-electron/main/workbench/execution/creationWorkflow.js', 'dist-electron/core/tools/CreationWorkflowInput.js'])
    if (!fs.existsSync(path.join(runtime, name))) throw new Error('Build the final current product first: ' + name)
  const buildInfo = JSON.parse(fs.readFileSync(path.join(runtime, 'dist-electron/main/build-info.json'), 'utf8'))
  if (!buildInfo.buildId || buildInfo.buildId === 'source-unbuilt') throw new Error('A real frozen build identity is required')
  const harness = [spec, 'scripts/experiments/limited-creation-20261110.mjs', 'tests/e2e/helpers/limitedCreationObservation20261110.ts',
    'tests/e2e/helpers/g20M20Harness.ts', 'tests/e2e/helpers/oauthLunaLaunch.ts', 'tests/e2e/helpers/oauthLunaMain.cjs',
    'tests/e2e/helpers/oauthAcceptanceConfig.cjs', 'tests/e2e/helpers/actualOfficeModel.ts', 'playwright.config.ts']
  const digest = (base, names) => names.map(name => ({ name, sha256: sha(fs.readFileSync(path.join(base, name))) }))
  const identity = () => ({ runtime, buildInfo,
    runtimeFiles: digest(runtime, ['package.json', ...['dist-electron', 'dist-renderer'].flatMap(directory => walk(path.join(runtime, directory)).map(name => directory + '/' + name))]),
    sourceFiles: digest(root, walk(path.join(root, 'src')).map(name => 'src/' + name)),
    skills: digest(root, walk(path.join(root, '.agents/skills')).map(name => '.agents/skills/' + name)),
    harness: digest(root, harness), packageLock: sha(fs.readFileSync(path.join(root, 'package-lock.json'))) })
  const before = identity(), freeze = path.join(base, 'frozen-runtime-source-harness.json')
  if (fs.existsSync(freeze)) { if (JSON.stringify(JSON.parse(fs.readFileSync(freeze, 'utf8'))) !== JSON.stringify(before)) throw new Error('Frozen runtime/source/harness changed; original evidence retained') }
  else write(freeze, before)
  const attempts = path.join(base, 'attempts'); fs.mkdirSync(attempts, { recursive: true })
  const slot = path.join(attempts, mode + '.json')
  if (fs.existsSync(slot)) throw new Error('This case already consumed its one formal launch; no automatic root retry or repair')
  const directory = fs.mkdtempSync(path.join(base, mode + '-'))
  const launch = { case: mode, startedAt: new Date().toISOString(), directory, buildId: buildInfo.buildId,
    runtime, casePath, promptSha256: definitions[mode].provenance.promptSha256, timeoutMs,
    model: 'gpt-6-luna', effort: 'high', nativeConcurrency: 'owner', maximumRootSubmissions: 1, automaticRootRetry: false }
  write(slot, launch); write(path.join(directory, 'launch.json'), launch)
  const environment = { ...process.env }
  for (const key of ['TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'COURSEWARE_E2E_PACKAGED_EXECUTABLE',
    'GUOLING_NAVIGATION_PRIOR', 'GUOLING_NAVIGATION_PLAN', 'GUOLING_NAVIGATION_REPAIR_PROMPT', 'GUOLING_OFFICE_OFFLINE_ACCEPTANCE',
    'GUOLING_WORKFLOW_REAL_API', 'GUOLING_WORKFLOW_GENERAL_REAL_API', 'GUOLING_WORKFLOW_INTENT_REAL_API']) delete environment[key]
  Object.assign(environment, { GUOLING_GPT_OAUTH_OWNER_PROFILE: path.resolve(owner), GUOLING_NAVIGATION_MODE: 'creation',
    GUOLING_NAVIGATION_ALLOW_MODEL: '1', GUOLING_NAVIGATION_CASE: casePath, GUOLING_NAVIGATION_BUILT_ROOT: runtime,
    GUOLING_NAVIGATION_EXPECTED_BUILD_ID: buildInfo.buildId, GUOLING_NAVIGATION_OUTPUT_BASE: directory,
    GUOLING_NAVIGATION_MODEL: 'gpt-6-luna', GUOLING_NAVIGATION_EFFORT: 'high', GUOLING_NAVIGATION_NATIVE_CONCURRENCY: 'owner',
    GUOLING_NAVIGATION_MODEL_TIMEOUT_MS: String(timeoutMs), GUOLING_LIMITED_CREATION_OBSERVER: '1', GUOLING_LIMITED_CREATION_CASE: mode })
  console.log(JSON.stringify(launch))
  const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', spec, '--workers=1', '--retries=0',
    '--output=' + path.join(directory, 'playwright')], { cwd: root, env: environment, stdio: 'inherit', windowsHide: false })
  const stable = JSON.stringify(before) === JSON.stringify(identity())
  write(path.join(directory, 'finished.json'), { endedAt: new Date().toISOString(), exitCode: result.status,
    signal: result.signal, error: result.error?.message, runtimeSourceHarnessUnchanged: stable, launchSlotRetained: true })
  const evidence = collect()
  if (result.error) throw result.error
  if (!stable) throw new Error('Runtime/source/harness changed during the sample; evidence retained but freeze failed')
  const sample = evidence.find(value => value.case === mode)
  if (mode === 'small' && !sample?.representativeIndependentReviewObserved) {
    console.error('No confirmed independent content/visual review in original receipts; no automatic retry')
    process.exitCode = 1
  } else process.exitCode = result.status ?? 1
}
