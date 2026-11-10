import { test, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'
import type { WorkflowDefinition } from '../../src/shared/workbench/workflow'
import { validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'
import { assertActualOfficeRunModel, configureActualOfficeModel } from './helpers/actualOfficeModel'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'

// Controlled product-chain acceptance, not a UI routing experiment.
// Only the real product model writes candidate/final deliverables. Observers
// read files and original journals; no test-authored answer or repair is supplied.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
type Mode = 'direct' | 'parallel' | 'adaptive'
type Branch = 'revenue' | 'stock'
const branches: Branch[] = ['revenue', 'stock']
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const root = resolve(__dirname, '../..')
const selection = { model: 'gpt-6-luna' as const, effort: 'high' as const }
const observationMs = 500
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const json = (filename: string, value: unknown, exclusive = false) => writeFileSync(filename,
  JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', ...(exclusive ? { flag: 'wx' } : {}) })
const sourceNames = { revenue: 'orders.csv', stock: 'inventory.csv' } as const
const sourceText = {
  revenue: [
    'order_id,revision,region,status,gross_cents,discount_cents,refund_cents',
    'o101,1,east,paid,12000,2000,0', 'o102,2,west,refunded,8000,0,10000',
    'o101,3,east,paid,15000,2500,1000', 'o103,1,north,paid,5000,0,0',
    'o104,1,east,cancelled,9000,0,0', 'o103,2,north,cancelled,5000,0,0',
    'o105,2,west,paid,7000,500,500', 'o102,1,west,paid,8000,0,0',
    'o106,1,east,refunded,0,0,3000', 'o107,1,south,paid,2500,2500,0',
    'o105,1,west,paid,4000,0,0', 'o108,1,north,pending,6000,0,0',
  ].join('\n') + '\n',
  stock: [
    'sku,warehouse,revision,on_hand,reserved,damaged,target,active',
    'A,WH1,1,8,2,1,12,1', 'B,WH2,2,4,6,0,8,1', 'A,WH2,3,5,1,0,12,1',
    'C,WH1,1,20,1,1,5,1', 'A,WH1,2,10,3,2,12,1', 'B,WH1,1,4,0,0,8,1',
    'D,WH3,1,9,0,0,6,1', 'D,WH3,2,100,0,0,6,0', 'D,WH1,1,3,0,0,6,1',
    'A,WH2,1,9,0,0,12,1', 'C,WH2,1,1,3,0,5,1', 'E,WH1,1,0,0,0,0,1',
    'F,WH9,1,30,0,0,5,0', 'B,WH1,3,5,1,0,8,1',
  ].join('\n') + '\n',
}
const branchRules = {
  revenue: [
    '订单分支：读取 orders.csv，保存 revenue.json。',
    '先按 order_id 只保留 revision 最大的一行；同一订单相同 revision 不重复出现。输入未按版本排序。',
    '只计入最终状态 paid 或 refunded，其他状态排除；净额 = gross_cents - discount_cents - refund_cents，负值和零值必须保留，单位为整数分。',
    'JSON 根对象只含 schemaVersion:1、currency:"CNY"、includedOrderIds、excludedOrderIds、regions、totalNetCents。',
    '两份 ID 数组各按 order_id ASCII 升序；regions 只含有纳入订单的地区，按 region ASCII 升序，每项只含 region、orderCount、netCents。totalNetCents 为各地区净额之和。',
  ].join('\n'),
  stock: [
    '库存分支：读取 inventory.csv，保存 stock.json。',
    '先按 (sku,warehouse) 只保留 revision 最大的一行；同一组合相同 revision 不重复出现。输入未按版本排序。',
    '每个 SKU 的所有行 target 一致。只汇总最终 active=1 的仓库；每仓可用量 = on_hand - reserved - damaged，允许负值，不能逐仓截断为零。',
    '对输入出现的每个 SKU 都输出一项，包括没有活跃仓库的 SKU；合计可用量后再计算 reorderUnits=max(0,target-availableUnits)。',
    'JSON 根对象只含 schemaVersion:1、skus、inactivePairs、totalAvailableUnits、totalReorderUnits。',
    'skus 按 sku ASCII 升序，每项只含 sku、activeWarehouseCount、availableUnits、targetUnits、reorderUnits；inactivePairs 是最终 active=0 的 "sku@warehouse" 字符串，ASCII 升序；两个 total 为对应字段求和。',
  ].join('\n'),
}
const sharedRules = '只处理当前明确给出的来源，保留原始 CSV 字节；只新增本分支要求的 JSON 文件，UTF-8 且可直接 JSON.parse；数字均为整数，键不得缺失或增加。不要联网，不使用外部 CLI Agent/其他模型，不增加无关成果。'
const commonPrompt = [
  '请完成一个通用订单与库存数据处理任务，在当前工作空间交付 revenue.json 和 stock.json。',
  sharedRules, branchRules.revenue, branchRules.stock,
  '每支文件保存后立即做独立机械核对：用 programmatic.execute 读取该原始 CSV 与已保存 JSON，按上述规则重新计算，逐字段断言，不只检查文件存在或 JSON 可解析。',
  '成功检查返回 {checked:true,branch:"revenue"} 或 {checked:true,branch:"stock"}；不要把期望总数当成输入，不要以文字声称代替实际工具回执。全部完成后简短告知文件与实际检查结果。',
].join('\n\n')
const modeInstruction: Record<Mode, string> = {
  direct: '本次由当前单一助手直接完成。不要调用 workflow（任何 action）或 delegate.*，不要创建工作流或子助手；可使用文件工具与 programmatic.execute。逐支保存和检查。',
  parallel: '宿主已注入明确标为测试 fixture 的 schemaVersion:2 并行图：每支为独立 worker→artifact.save→机械 check。它会在你首次回复前沿真实执行链推进。遵循其已记录结果，全部通过后简短交付，不重新生成图或重复做已成功操作。',
  adaptive: '本次由你自主调用 workflow action=start 并提交自适应 definition（schemaVersion:2）。两份数据互不依赖，请安排两个独立 worker，各只收到本分支目标/规则/来源，capabilityProfile:"general",skills:[]，每个 worker 不再委派或建图。每支 worker 以 files 交付本支 JSON，声明 outputs 和 sources；紧随该支 artifact.save 保存到工作空间根，再跟该支 programmatic.execute 机械检查，不等另一支完成才检查。图外不要手工 delegate 或重复等待，宿主推进后你负责简短交付；如真实失败，按原回执决定后续，不隐藏失败。',
}

// Pure oracle source. It is sent only to the fixed fixture's mechanical check,
// never to a worker or as a precomputed answer. It reads inputs and only compares.
const oracleSource = [
  'function rows(text) { const lines=text.trim().split(/\\r?\\n/); const keys=lines.shift().split(","); return lines.map(line=>{const v=line.split(","); if(v.length!==keys.length)throw Error("CSV width"); return Object.fromEntries(keys.map((key,i)=>[key,v[i]]));}); }',
  'function revenue(text) { const latest=new Map(); for(const r of rows(text)){const p=latest.get(r.order_id);if(!p||Number(r.revision)>Number(p.revision))latest.set(r.order_id,r);} const included=[],excluded=[],regions=new Map(); for(const r of latest.values()){if(!["paid","refunded"].includes(r.status)){excluded.push(r.order_id);continue;} included.push(r.order_id);const a=regions.get(r.region)||{region:r.region,orderCount:0,netCents:0};a.orderCount++;a.netCents+=Number(r.gross_cents)-Number(r.discount_cents)-Number(r.refund_cents);regions.set(r.region,a);}const values=[...regions.values()].sort((a,b)=>a.region<b.region?-1:a.region>b.region?1:0);return {schemaVersion:1,currency:"CNY",includedOrderIds:included.sort(),excludedOrderIds:excluded.sort(),regions:values,totalNetCents:values.reduce((s,r)=>s+r.netCents,0)};}',
  'function stock(text) { const latest=new Map(),targets=new Map();for(const r of rows(text)){const key=r.sku+"@"+r.warehouse,p=latest.get(key);if(!p||Number(r.revision)>Number(p.revision))latest.set(key,r);if(targets.has(r.sku)&&targets.get(r.sku)!==Number(r.target))throw Error("inconsistent target");targets.set(r.sku,Number(r.target));}const bySku=new Map([...targets].map(([sku,targetUnits])=>[sku,{sku,activeWarehouseCount:0,availableUnits:0,targetUnits,reorderUnits:0}])),inactivePairs=[];for(const [key,r] of latest){if(r.active!=="1"){inactivePairs.push(key);continue;}const a=bySku.get(r.sku);a.activeWarehouseCount++;a.availableUnits+=Number(r.on_hand)-Number(r.reserved)-Number(r.damaged);}const skus=[...bySku.values()].sort((a,b)=>a.sku<b.sku?-1:a.sku>b.sku?1:0);for(const r of skus)r.reorderUnits=Math.max(0,r.targetUnits-r.availableUnits);return {schemaVersion:1,skus,inactivePairs:inactivePairs.sort(),totalAvailableUnits:skus.reduce((s,r)=>s+r.availableUnits,0),totalReorderUnits:skus.reduce((s,r)=>s+r.reorderUnits,0)};}',
  'function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));return value;}',
].join('\n')
const oracle = new Function(oracleSource + '\nreturn {revenue,stock,canonical};')() as
  Record<Branch, (source: string) => any> & { canonical(value: unknown): unknown }
function checkCode(branch: Branch) {
  return [oracleSource,
    'const source=await tools.call("file.read",{path:' + JSON.stringify(sourceNames[branch]) + ',limit:64000});',
    'const result=await tools.call("file.read",{path:' + JSON.stringify(branch + '.json') + ',limit:64000});',
    'if(source.kind!=="read"||result.kind!=="read"||typeof source.data?.text!=="string"||typeof result.data?.text!=="string"||source.data.nextCursor||result.data.nextCursor)throw Error("Incomplete file read");',
    'const actual=JSON.parse(result.data.text);const expected=' + branch + '(source.data.text);',
    'if(JSON.stringify(canonical(actual))!==JSON.stringify(canonical(expected)))throw Error("Business assertion failed: ' + branch + '");',
    'return {checked:true,branch:' + JSON.stringify(branch) + '};',
  ].join('\n')
}
function fixtureGraph(): WorkflowDefinition {
  return validateWorkflowDefinition({ schemaVersion: 2, name: 'General data branches — explicit test fixture', nodes: branches.flatMap(branch => [
    { id: branch, kind: 'worker', task: branchRules[branch], shared: sharedRules + ' 本工作单元由你直接完成，不再委派或创建 workflow。',
      inputs: { source: sourceNames[branch], output: branch + '.json' }, capabilityProfile: 'general', skills: [],
      delegation: { delivery: 'files', outputs: [branch + '.json'], sources: [sourceNames[branch]] } },
    { id: branch + 'Save', kind: 'tool', needs: [branch], call: { name: 'artifact.save',
      input: { source: { $ref: { node: branch, path: ['data', 'snapshot', 'artifacts', '0', 'source'] } }, destination: branch + '.json' } } },
    { id: branch + 'Check', kind: 'tool', needs: [branch + 'Save'], call: { name: 'programmatic.execute', input: { code: checkCode(branch) } } },
  ]) })
}
function accounting(runs: any[], events: any[]) {
  const requests = runs.flatMap(run => run.requests), tools = runs.flatMap(run => run.tools)
  const usage = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'].map(field => {
    const known = requests.filter(request => Number.isFinite(request.usage?.[field]))
    return [field, { knownSubtotal: !requests.length ? 0 : known.length ? known.reduce((sum, request) => sum + request.usage[field], 0) : null,
      knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]
  }))
  const intervals = runs.map(run => ({ runId: run.runId, createdAt: run.createdAt,
    endedAt: events.findLast(event => event.runId === run.runId && event.type === 'run.end')?.time ?? null }))
  return { runCount: runs.length, requests: requests.length, tools: tools.length, usage, intervals,
    failedRequests: requests.filter(request => request.state === 'failed').length,
    missingUsageRequests: requests.filter(request => !request.usage).length,
    unfinishedRequests: requests.filter(request => request.state === 'sending').length,
    toolErrors: tools.filter(tool => tool.result?.kind === 'error').length,
    actualModels: [...new Set(requests.map(request => request.actualModel).filter(Boolean))],
    purposes: Object.fromEntries([...new Set(requests.map(request => request.kind ?? 'conversation'))]
      .map(kind => [kind, requests.filter(request => (request.kind ?? 'conversation') === kind).length])),
    wallMs: intervals.length && intervals.every(interval => interval.endedAt !== null)
      ? Math.max(...intervals.map(interval => interval.endedAt!)) - Math.min(...intervals.map(interval => interval.createdAt)) : null,
    boundary: 'All original parent/child requests including failures, compression and internal retries. Original run.end clocks; cache and reasoning are subsets. Missing usage is unknown, monetary cost is not inferred.' }
}
function childBrief(run: any) {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const text = run.input.instruction as string, index = text.indexOf(marker)
  if (index < 0) return null
  try { return JSON.parse(text.slice(index + marker.length)) } catch { return null }
}
function scopedFile(workspace: string, name: string) {
  const result = resolve(workspace, name), suffix = relative(workspace, result)
  if (!suffix || suffix === '..' || suffix.startsWith('..\\') || suffix.startsWith('../') || isAbsolute(suffix)) throw new Error('Observer source escaped candidate workspace')
  return result
}
function runEvidence(runs: any[], events: any[], rootRunId: string) {
  const parent = runs.find(run => run.runId === rootRunId)
  const childRuns = runs.filter(run => run.delegatedBy)
  const checks = runs.flatMap(run => run.tools.filter((tool: any) => tool.call.name === 'programmatic.execute').map((tool: any) => {
    const receipt = tool.result?.data, value = receipt?.value
    const node = Object.entries(parent?.workflow?.nodes ?? {}).find(([, value]: any) => value.callId === tool.callId)
    const startedAt = (node?.[1] as any)?.startedAt ?? events.find(event => event.runId === run.runId && event.itemId === tool.callId && event.type === 'tool')?.time ?? null
    const children = (receipt?.children ?? []).map((child: any) => run.tools.find((entry: any) => entry.callId === child.callId)).filter(Boolean)
    return { runId: run.runId, callId: tool.callId, origin: tool.origin ?? 'model', branch: value?.branch ?? null,
      checked: receipt?.status === 'completed' && value?.checked === true, startedAt, receiptTime: tool.receiptTime ?? null,
      codeSha256: sha(tool.call.input.code), childTools: children.map((child: any) => ({ name: child.call.name, input: child.call.input, resultKind: child.result?.kind })),
      overlapsWorkers: childRuns.filter(child => {
        const end = events.findLast(event => event.runId === child.runId && event.type === 'run.end')?.time
        return child.runId !== run.runId && startedAt !== null && child.createdAt <= startedAt && (end === undefined || end > startedAt)
      }).map(child => child.runId) }
  }))
  const contexts = childRuns.map(run => {
    const brief = childBrief(run), sources = brief?.sources ?? []
    const materialized = sources.map((source: any) => {
      try { const file = scopedFile(run.input.workspaceRoot, source.path), bytes = readFileSync(file)
        return { ...source, exists: true, observedSha256: sha(bytes), observedBytes: bytes.length } }
      catch (error) { return { ...source, exists: false, observationError: String(error) } }
    })
    return { runId: run.runId, parent: run.delegatedBy, conversationId: run.input.conversationId,
      workspaceRoot: run.input.workspaceRoot, capabilityProfile: run.input.capabilityProfile, skills: run.input.skills ?? [],
      inputContextCount: run.input.inputContext?.context?.length ?? run.input.context?.length ?? 0, documents: run.input.documents,
      frozenBrief: brief, frozenSources: materialized,
      sourceReads: run.tools.filter((tool: any) => tool.call.name === 'file.read').map((tool: any) => ({ callId: tool.callId, path: tool.call.input.path, kind: tool.result?.kind })),
      boundary: 'Frozen inline brief plus materialized source identities. File existence does not imply a model read; actual file.read receipts are separate.' }
  })
  const disclosure = runs.map(run => ({
    runId: run.runId, capabilityProfile: run.input.capabilityProfile, skills: run.input.skills ?? [],
    initial: run.initialPayload ? { delivery: run.initialPayload.delivery, payloadDigest: run.initialPayload.payloadDigest,
      tools: run.initialPayload.tools, userText: run.initialPayload.userText, automaticContext: run.initialPayload.automaticContext } : null,
    systemMessages: run.messages.slice(0, run.initialMessageCount).filter((message: any) => message.role === 'system'),
    expansionReceipts: run.tools.filter((tool: any) => /load.*tools|tools.*(search|describe)|skill.*(catalog|read)/i.test(tool.call.name)),
    actualCalledTools: [...new Set(run.tools.map((tool: any) => tool.call.name))],
    boundary: 'Initial tool names/digests are from the actual sent payload manifest. Later expansions are original tool receipts; no per-request schema list is reconstructed or claimed.' }))
  return { checks, contexts, disclosure, workflow: parent?.workflow ?? null,
    independentContexts: new Set(childRuns.map(run => run.input.conversationId)).size === childRuns.length
      && new Set(childRuns.map(run => run.input.workspaceRoot)).size === childRuns.length }
}

function experiment(mode: Mode, info: TestInfo) {
  const directory = resolve(process.env.GUOLING_WORKFLOW_GENERAL_CASE_DIR!)
  const comparisonBase = resolve(process.env.GUOLING_WORKFLOW_GENERAL_BASE!)
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace, { recursive: true })
  for (const branch of branches) writeFileSync(join(workspace, sourceNames[branch]), sourceText[branch], { encoding: 'utf8', flag: 'wx' })
  const modelTimeoutMs = Number(process.env.GUOLING_WORKFLOW_GENERAL_TIMEOUT_MS || 900000)
  const runtimeRoot = resolve(process.env.GUOLING_WORKFLOW_GENERAL_RUNTIME_ROOT || root)
  const evidencePath = join(directory, 'evidence.json')
  const facts: any = { mode, directory, workspace, runtimeRoot, status: 'preparing', startedAt: Date.now(),
    configuration: { ...selection, oauth: true, nativeConcurrency: 2, capabilityProfile: 'general', skills: [],
      compression: { model: 'gpt-6-luna', effort: 'low' } }, rootSubmissions: 0, automaticResubmission: false,
    runs: [], jobs: [], events: [], pageErrors: [], outputObservations: [], firstQualifiedAt: null, branchFirstQualifiedAt: {},
    acceptanceBoundary: 'Controlled ExecutionDesktopService.engine.start product-chain acceptance with real provider/tools/RunStore/permissions. Not UI natural routing. Parallel definition/check code are declared fixtures; adaptive definition is model-authored.',
    fixture: { sources: branches.map(branch => ({ name: sourceNames[branch], sha256: sha(sourceText[branch]), rows: sourceText[branch].trim().split('\n').length - 1 })),
      ruleSha256: sha(commonPrompt), graphOrigin: mode === 'parallel' ? 'test fixture' : mode === 'adaptive' ? 'product model' : 'none' },
    qualificationBoundary: { nominalPollMs: observationMs, clock: 'observer Date.now', rule: 'Both actual saved JSON files pass complete business oracle and original CSV bytes remain unchanged',
      limit: 'First observed qualification is an upper bound. Poll timestamps/gaps are retained; it is distinct from task completed and tool check completion.' } }
  let app: ElectronApplication | undefined, page: Page | undefined, polling: ReturnType<typeof setInterval> | undefined
  const eventCursors: Record<string, number> = {}
  const persist = () => json(evidencePath, facts)
  function observe() {
    const at = Date.now()
    const outcomes = branches.map(branch => {
      try {
        const source = readFileSync(join(workspace, sourceNames[branch]), 'utf8')
        if (sha(source) !== sha(sourceText[branch])) return { branch, passed: false, reason: 'source-changed' }
        const bytes = readFileSync(join(workspace, branch + '.json')), value = JSON.parse(bytes.toString('utf8'))
        const passed = JSON.stringify(oracle.canonical(value)) === JSON.stringify(oracle.canonical(oracle[branch](source)))
        return { branch, passed, sha256: sha(bytes), bytes: bytes.length, ...(passed ? {} : { reason: 'business-mismatch' }) }
      } catch (error) { return { branch, passed: false, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-created' : 'not-readable-json' } }
    })
    const passed = outcomes.every(outcome => outcome.passed)
    facts.outputObservations.push({ observedAt: at, durationMs: Date.now() - at, passed, outcomes })
    for (const outcome of outcomes) if (outcome.passed && !facts.branchFirstQualifiedAt[outcome.branch]) facts.branchFirstQualifiedAt[outcome.branch] = at
    if (passed && facts.firstQualifiedAt === null) facts.firstQualifiedAt = at
    facts.latestQualification = { observedAt: at, passed, outcomes }
  }
  const capture = async () => {
    if (!app) return
    if (!facts.rootRunId && facts.rootSubmissions) facts.rootRunId = await app.evaluate(() => (globalThis as any).__workflowGeneralRootRunId ?? null)
    if (!facts.rootRunId) return
    const captured = await app.evaluate(async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
      const delegation = load('./dist-electron/main/workbench/workbenchToolServices.js').workbenchDelegationService()
      const ids = new Set<string>(input.ids), allJobs = new Map<string, any>()
      let added = true
      while (added) {
        added = false
        for (const job of await delegation.listNative([...ids])) {
          allJobs.set(job.jobId, job)
          if (job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); added = true }
        }
      }
      const records = (await Promise.all([...ids].map(id => service.engine.read(id)))).filter(Boolean)
      const safe = (value: any) => value && ({ model: value.model, parameters: value.parameters,
        connection: { id: value.connection.id, revision: value.connection.revision, provider: value.connection.provider,
          protocol: value.connection.protocol, auth: { kind: value.connection.auth.kind } } })
      const cursors = { ...input.cursors }, events: any[] = []
      for (const conversationId of new Set<string>(records.map((run: any) => run.input.conversationId))) {
        let more = true
        while (more) {
          const result = await service.events.readPage({ conversationId, after: cursors[conversationId] ?? 0, limit: 5000 })
          events.push(...result.events.filter((event: any) => ids.has(event.runId)))
          cursors[conversationId] = result.cursor; more = result.hasMore
        }
      }
      return { records: records.map((run: any) => ({ ...run, input: { ...run.input, selection: safe(run.input.selection),
        compressionSelection: safe(run.input.compressionSelection), visionSelection: safe(run.input.visionSelection) } })),
        jobs: [...allJobs.values()], cursors, events }
    }, { ids: [facts.rootRunId, ...facts.runs.map((run: any) => run.runId)], cursors: eventCursors })
    Object.assign(eventCursors, captured.cursors)
    facts.runs = captured.records; facts.jobs = captured.jobs; facts.events.push(...captured.events)
    facts.accounting = { tree: accounting(facts.runs, facts.events),
      parent: accounting(facts.runs.filter((run: any) => run.runId === facts.rootRunId), facts.events),
      children: accounting(facts.runs.filter((run: any) => run.runId !== facts.rootRunId), facts.events) }
    facts.execution = runEvidence(facts.runs, facts.events, facts.rootRunId)
    for (const run of facts.runs) json(join(directory, 'run-' + run.runId + '.json'), run)
    json(join(directory, 'execution-events.json'), facts.events); persist()
  }
  async function launchAndSubmit() {
    ;({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, runtimeRoot,
      windowTimeoutMs: 90000, oauthModel: selection.model, oauthEffort: selection.effort, oauthNativeConcurrency: 2 }))
    page.on('pageerror', error => { facts.pageErrors.push({ at: Date.now(), message: error.message }); persist() })
    const runtime = await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, appPath: app.getAppPath(), userData: app.getPath('userData'),
        buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO }
    })
    expect(resolve(runtime.appPath).toLowerCase()).toBe(runtimeRoot.toLowerCase())
    expect(runtime.buildInfo.buildId).toBe(process.env.GUOLING_WORKFLOW_GENERAL_BUILD_ID)
    facts.runtime = runtime; persist()
    await chooseM20Workspace(app, page, workspace)
    facts.modelConfiguration = await configureActualOfficeModel(page, selection.effort, selection.model)
    expect(facts.modelConfiguration.nativeConcurrencyLimit).toBe(2)
    const conversation = await page.evaluate(async workspace => {
      const opened = await window.desktopAPI.execution!.workspace(workspace)
      return window.desktopAPI.execution!.createConversation(opened.workspace.workspaceId, 'General workflow acceptance')
    }, workspace)
    const frozen = await app.evaluate(async ({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const settings = await load('./dist-electron/main/workbench/providers/executionSettingsService.js').executionSettingsStore()
      const selected = await settings.snapshot('conversation'), compression = await settings.snapshot('compression')
      ;(globalThis as any).__workflowGeneralSelection = { selected, compression }
      const safe = (value: any) => ({ model: value.model, parameters: value.parameters,
        connection: { id: value.connection.id, revision: value.connection.revision, provider: value.connection.provider,
          protocol: value.connection.protocol, auth: { kind: value.connection.auth.kind } } })
      return { selection: safe(selected), compressionSelection: safe(compression), nativeConcurrencyLimit: selected.nativeConcurrencyLimit }
    })
    expect(frozen.nativeConcurrencyLimit).toBe(2)
    const frozenPath = join(comparisonBase, 'frozen-selection.json')
    if (existsSync(frozenPath)) expect(frozen).toEqual(JSON.parse(readFileSync(frozenPath, 'utf8')))
    else json(frozenPath, frozen, true)
    facts.frozenSelection = frozen
    const prompt = commonPrompt + '\n\n' + modeInstruction[mode], graph = mode === 'parallel' ? fixtureGraph() : undefined
    facts.prompt = prompt; facts.promptSha256 = sha(prompt)
    if (graph) { facts.injectedDefinition = graph; json(join(directory, 'fixture-definition.json'), graph) }
    if (facts.rootSubmissions !== 0) throw new Error('This case permits one root submission only')
    facts.rootSubmissions = 1; facts.submissionAttemptedAt = Date.now(); facts.status = 'model-running'; persist()
    json(join(directory, 'root-submission.json'), { attemptedAt: facts.submissionAttemptedAt, mode, promptSha256: facts.promptSha256 }, true)
    observe(); polling = setInterval(() => { observe() }, observationMs)
    facts.rootRunId = await app.evaluate(async ({ app }, serialized: string) => {
      const input = JSON.parse(serialized) as { mode: string; workspace: string; prompt: string; conversationId: string; graph?: unknown }
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
      const frozen = (globalThis as any).__workflowGeneralSelection
      if (!frozen) throw new Error('Missing frozen acceptance selection')
      const taskId = 'wf-langgraph-general-' + input.mode + '-' + Date.now()
      const run = await service.engine.start({ conversationId: input.conversationId, taskId, instruction: input.prompt,
        selection: frozen.selected, compressionSelection: frozen.compression,
        nativeConcurrencyLimit: frozen.selected.nativeConcurrencyLimit, documents: [], workspaceRoot: input.workspace,
        permission: 'workspace', capabilityProfile: 'general', skills: [], visionUnavailableReason: '验收隔离配置未选择视觉角色',
        selectionSource: { role: 'conversation', reason: '隔离验收配置冻结的真实模型', profileRevision: frozen.selected.profileRevision },
        inputContext: { id: taskId + ':input', capturedAt: Date.now(), instruction: input.prompt, attachments: [], context: [] },
        ...(input.graph ? { workflow: input.graph } : {}) }, undefined, async (prepared: { runId: string }) => {
          ;(globalThis as any).__workflowGeneralRootRunId = prepared.runId
        })
      return run.runId
    }, JSON.stringify({ mode, workspace, prompt, conversationId: conversation.conversationId, graph }))
    persist()
  }
  async function settle() {
    await expect.poll(async () => {
      await capture()
      const run = facts.runs.find((run: any) => run.runId === facts.rootRunId)
      return run && terminal.has(run.status) ? run.status : null
    }, { timeout: modelTimeoutMs, intervals: [1000] }).not.toBeNull()
    await expect.poll(async () => { await capture(); return facts.runs.every((run: any) => terminal.has(run.status)
      && run.requests.every((request: any) => request.state !== 'sending')
      && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state))) && facts.jobs.every((job: any) => job.terminal)
    }, { timeout: 45000, intervals: [500, 1000] }).toBe(true)
    observe()
    const run = facts.runs.find((run: any) => run.runId === facts.rootRunId)
    facts.modelResult = { status: run.status, rootRunId: run.runId, createdAt: run.createdAt,
      endedAt: facts.events.findLast((event: any) => event.runId === run.runId && event.type === 'run.end')?.time ?? null,
      observedSettledAt: Date.now() }
    facts.qualificationLatencyMs = facts.firstQualifiedAt === null ? null : facts.firstQualifiedAt - run.createdAt
    const observations = facts.outputObservations
    facts.qualificationBoundary.maxObservedGapMs = observations.length > 1
      ? Math.max(...observations.slice(1).map((observation: any, index: number) => observation.observedAt - observations[index].observedAt)) : null
    facts.workspaceEntries = readdirSync(workspace); persist()
    expect(run.status, 'Retain the first outcome; no hidden root replay').toBe('completed')
    expect(facts.modelResult.endedAt).not.toBeNull()
    expect(facts.latestQualification.passed, 'Actual saved files must satisfy every business requirement').toBe(true)
    for (const record of facts.runs) {
      assertActualOfficeRunModel(record, selection)
      expect(record.input.nativeConcurrencyLimit).toBe(2)
      expect(record.input.capabilityProfile).toBe('general'); expect(record.input.skills ?? []).toEqual([])
      expect(record.initialPayload?.delivery.status).toBe('sent')
      expect(record.initialPayload.tools.map((tool: any) => tool.name).filter((name: string) => /^(course|project|object|lesson|glx|animation|event|lessonFlow)\./i.test(name))).toEqual([])
    }
    const checks = facts.execution.checks.filter((check: any) => check.checked && check.runId === facts.rootRunId)
    for (const branch of branches) expect(checks.some((check: any) => check.branch === branch
      && check.childTools.every((tool: any) => tool.name === 'file.read')
      && [sourceNames[branch], branch + '.json'].every(name => check.childTools.some((tool: any) =>
        tool.name === 'file.read' && String(tool.input.path).replaceAll('\\', '/').endsWith(name)))),
      'Each saved branch requires a real programmatic check with a file.read child receipt').toBe(true)
    if (mode === 'direct') {
      expect(facts.runs).toHaveLength(1); expect(run.workflow).toBeUndefined()
      expect(run.tools.filter((tool: any) => tool.call.name === 'workflow' || tool.call.name.startsWith('delegate.'))).toEqual([])
    } else {
      expect(run.workflow?.definition.schemaVersion).toBe(2); expect(run.workflow?.status).toBe('completed')
      const workers = run.workflow.definition.nodes.filter((node: any) => node.kind === 'worker')
      expect(workers).toHaveLength(2)
      expect(facts.runs.filter((record: any) => record.delegatedBy)).toHaveLength(2)
      expect(facts.execution.independentContexts).toBe(true)
      for (const context of facts.execution.contexts) {
        expect(context.inputContextCount).toBe(0); expect(context.documents).toEqual([])
        expect(context.frozenBrief?.requirements?.[0]?.mode).toBe('isolated')
        const dataSources = context.frozenSources.filter((source: any) => source.path.endsWith('.csv'))
        expect(dataSources).toHaveLength(1)
        const matched = branches.find(branch => dataSources[0].observedSha256 === sha(sourceText[branch]))
        expect(matched).toBeDefined()
        expect(context.frozenSources.every((source: any) => source.exists)).toBe(true)
        expect(JSON.stringify(context.frozenBrief)).not.toContain(commonPrompt)
      }
      if (mode === 'parallel') expect(run.input.workflow).toEqual(fixtureGraph())
      else {
        expect(run.input.workflow).toBeUndefined()
        expect(run.tools.some((tool: any) => tool.origin !== 'host' && tool.call.name === 'workflow'
          && tool.call.input.action === 'start' && tool.call.input.definition?.schemaVersion === 2)).toBe(true)
      }
      // Timing is reported as observed; a naturally non-overlapping run is kept,
      // never delayed, rerun or transformed into a claimed speedup.
      facts.branchCheckOverlapObserved = checks.some((check: any) => check.overlapsWorkers.length > 0)
    }
    facts.status = 'passed'; persist()
  }
  async function finish(error?: unknown) {
    if (polling) clearInterval(polling)
    if (error) {
      facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
      await capture().catch(failure => { facts.observerFailure = String(failure) })
      const pending = facts.runs.filter((run: any) => !terminal.has(run.status)).map((run: any) => run.runId)
      if (pending.length && app) {
        facts.cleanupStop = { runIds: pending, at: Date.now(), reason: 'Stop owned unfinished runs after acceptance failure; no re-submission or repair.' }
        await app.evaluate(async ({ app }, ids) => {
          const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
          const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
          for (const id of ids) await service.engine.stop(id)
        }, pending).catch(failure => { facts.stopFailure = String(failure) })
        await capture().catch(() => undefined)
      }
    }
    observe(); persist()
    try { if (app) await closeM20(app) }
    catch (failure) { facts.status = 'failed'; facts.closeFailure = String(failure); throw failure }
    finally {
      facts.oauthIsolation = readdirSync(directory).filter(name => name.startsWith('oauth-bootstrap-')).flatMap(name => {
        const file = join(directory, name, 'evidence.json'); return existsSync(file) ? [{ path: file, ...JSON.parse(readFileSync(file, 'utf8')) }] : []
      })
      facts.finishedAt = Date.now(); facts.assertionFailures = info.errors.map(value => value.message ?? String(value)); persist()
      await info.attach('general workflow evidence', { path: evidencePath, contentType: 'application/json' })
    }
  }
  persist()
  return { modelTimeoutMs, launchAndSubmit, settle, finish }
}

test('Workflow general 20261110: contract', async ({}, info) => {
  const graph = fixtureGraph()
  expect(graph.nodes).toHaveLength(6)
  expect(oracle.revenue(sourceText.revenue).totalNetCents).toBe(12500)
  expect(oracle.stock(sourceText.stock).totalAvailableUnits).toBe(30)
  expect(oracle.stock(sourceText.stock).totalReorderUnits).toBe(17)
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  for (const branch of branches) {
    let bad = false, reads: string[] = []
    const run = () => new AsyncFunction('tools', checkCode(branch))({ call: async (name: string, input: any) => {
      expect(name).toBe('file.read'); reads.push(input.path)
      return { kind: 'read', data: { text: input.path.endsWith('.csv') ? sourceText[branch]
        : JSON.stringify(bad ? { schemaVersion: 1 } : oracle[branch](sourceText[branch])) } }
    } })
    await expect(run()).resolves.toEqual({ checked: true, branch })
    expect(reads).toEqual([sourceNames[branch], branch + '.json'])
    bad = true; reads = []; await expect(run()).rejects.toThrow('Business assertion failed')
    expect(reads).toEqual([sourceNames[branch], branch + '.json'])
  }
  await info.attach('zero-model contract', { body: JSON.stringify({ schemaVersion: 2, nodes: graph.nodes.length,
    rootsSubmitted: 0, checks: 'Valid answers accepted, malformed answers rejected; only file.read allowed by fixture checker',
    ruleSha256: sha(commonPrompt), sources: branches.map(branch => ({ name: sourceNames[branch], sha256: sha(sourceText[branch]) })),
    answerBoundary: 'Expected values are only in test memory. No final answer file or model request is created.' }, null, 2), contentType: 'application/json' })
})
for (const mode of ['direct', 'parallel', 'adaptive'] as const) test('Workflow general 20261110: ' + mode, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_WORKFLOW_GENERAL_REAL_API !== '1'
    || process.env.GUOLING_WORKFLOW_GENERAL_MODE !== mode, 'Explicit one-mode real Luna High OAuth opt-in')
  if (!process.env.GUOLING_WORKFLOW_GENERAL_CASE_DIR || !process.env.GUOLING_WORKFLOW_GENERAL_BASE
    || !process.env.GUOLING_WORKFLOW_GENERAL_BUILD_ID) throw new Error('Use the guarded experiment launcher')
  const e = experiment(mode, info); test.setTimeout(e.modelTimeoutMs + 240000)
  let failure: unknown
  try { await e.launchAndSubmit(); await e.settle() }
  catch (error) { failure = error; throw error }
  finally { await e.finish(failure) }
})

