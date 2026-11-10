import { test, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'
import type { WorkflowDefinition } from '../../src/shared/workbench/workflow'
import { validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'
import { compileWorkflowPlan, workflowPlanSchema } from '../../src/core/tools/WorkflowIntent'
import { assertActualOfficeRunModel, configureActualOfficeModel } from './helpers/actualOfficeModel'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'

// Controlled product-chain acceptance, not a UI routing experiment.
// Only the real product model writes candidate/final deliverables. Observers
// read files and original journals; no test-authored answer or repair is supplied.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
type Mode = 'direct' | 'preset' | 'adaptive'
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
  preset: '宿主已注入明确标为测试 fixture 的高层 Workflow plan，并由产品编译器生成执行图。每支意图只声明任务、材料、交付文件内容契约和机械核对；派工、隔离材料、选择成果、保存与等待由软件完成。它会在你首次回复前沿真实执行链推进。遵循其已记录结果，全部通过后简短交付。',
  adaptive: '本次由你自主调用 workflow action=start，使用高层 plan 接口组织两份互不依赖的数据任务。每个 task 只声明业务名称、完整本分支目标和规则、必要 materials、output 交付文件与内容契约、check 机械核对，capabilityProfile:"general",skills:[]；worker 直接生产，不再委派或建图。来源隔离、成果选择、保存、等待和检查依赖由软件完成。不要手写 definition/nodes/$ref，不在图外手工 delegate 或重复等待。每支保存后立即按前述完整规则独立机械检查，不等另一支；如真实失败，按原回执决定后续并保留失败。全部完成后简短交付。',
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
function fixturePlan(): Parameters<typeof compileWorkflowPlan>[0] {
  return workflowPlanSchema.parse({
    name: 'General data branches — explicit high-level intent fixture',
    shared: sharedRules + ' 本工作单元由你直接完成，不再委派或创建 workflow。',
    tasks: branches.map(branch => ({
      name: branch, task: branchRules[branch], materials: [sourceNames[branch]],
      capabilityProfile: 'general', skills: [],
      output: { path: branch + '.json', format: 'json', requiredKeys: branch === 'revenue'
        ? ['schemaVersion', 'currency', 'includedOrderIds', 'excludedOrderIds', 'regions', 'totalNetCents']
        : ['schemaVersion', 'skus', 'inactivePairs', 'totalAvailableUnits', 'totalReorderUnits'] },
      check: { name: 'programmatic.execute', input: { code: checkCode(branch) } },
    })),
  })
}
function fixtureGraph(): WorkflowDefinition {
  return validateWorkflowDefinition(compileWorkflowPlan(fixturePlan()))
}

const fileLeaf = (value: unknown) => String(value ?? '').replaceAll(String.fromCharCode(92), '/').split('/').at(-1)
function completeRead(tool: any) {
  const data = tool?.result?.kind === 'read' ? tool.result.data : undefined
  if (tool?.call?.name !== 'file.read' || typeof data?.text !== 'string') return null
  const complete = !tool.call.input.cursor && !data.nextCursor && data.truncated !== true
    && (data.offset === undefined || data.offset === 0)
    && (data.total === undefined || data.total === data.text.length)
  return { callId: tool.callId, name: fileLeaf(data.path ?? tool.call.input.path), path: data.path ?? tool.call.input.path,
    complete, sha256: complete ? sha(data.text) : null, hostVersion: data.version ?? null }
}
function checkReceipts(facts: any) {
  const parent = facts.runs?.find((run: any) => run.runId === facts.rootRunId)
  if (!parent) return []
  return parent.tools.filter((tool: any) => tool.call.name === 'programmatic.execute').map((tool: any) => {
    const result = tool.result?.data, branch = result?.value?.branch as Branch
    const reads = (result?.children ?? []).map((child: any) => parent.tools.find((entry: any) => entry.callId === child.callId))
      .map(completeRead).filter(Boolean)
    const markerPassed = result?.status === 'completed' && result.value?.checked === true && branches.includes(branch)
    const expectedSource = branches.includes(branch) ? sha(sourceText[branch]) : null
    return { callId: tool.callId, branch, origin: tool.origin ?? 'model', markerPassed,
      receiptTime: Number.isFinite(tool.receiptTime) ? tool.receiptTime : null, reads, codeSha256: sha(String(tool.call.input.code)),
      sourceMatched: expectedSource !== null && reads.some((read: any) => read.name === sourceNames[branch]
        && read.complete && read.sha256 === expectedSource),
      outputHashes: [...new Set(reads.filter((read: any) => read.name === branch + '.json' && read.complete)
        .map((read: any) => read.sha256))] }
  })
}
function qualification(facts: any) {
  const parent = facts.runs?.find((run: any) => run.runId === facts.rootRunId)
  const observations = [...facts.outputObservations ?? []].sort((a, b) => a.observedAt - b.observedAt)
  const checks = checkReceipts(facts).filter((check: any) => check.markerPassed && check.receiptTime !== null)
  const files = observations.find(observation => observation.passed)
  const afterChecks = observations.find(observation => observation.passed && branches.every(branch =>
    checks.some((check: any) => check.branch === branch && check.receiptTime <= observation.observedAt)))
  const matching = observations.find(observation => observation.passed && branches.every(branch => {
    const output = observation.outcomes?.find((value: any) => value.branch === branch && value.passed)
    return output?.sha256 && checks.some((check: any) => check.branch === branch && check.receiptTime <= observation.observedAt
      && check.sourceMatched && check.outputHashes.includes(output.sha256))
  }))
  const binding = matching ? branches.map(branch => {
    const output = matching.outcomes.find((value: any) => value.branch === branch)
    const check = checks.find((value: any) => value.branch === branch && value.receiptTime <= matching.observedAt
      && value.sourceMatched && value.outputHashes.includes(output.sha256))
    return { branch, checkCallId: check!.callId, checkReceiptTime: check!.receiptTime,
      sourceSha256: sha(sourceText[branch]), outputSha256: output.sha256 }
  }) : []
  const latency = (at: any) => Number.isFinite(at) && Number.isFinite(parent?.createdAt) ? at - parent.createdAt : null
  const gaps = observations.slice(1).map((value, index) => value.observedAt - observations[index].observedAt)
  return { filesFirstObservedPassAt: files?.observedAt ?? null, filesFirstObservedPassMs: latency(files?.observedAt),
    checksThenOracleFirstPassAt: afterChecks?.observedAt ?? null, checksThenOracleFirstPassMs: latency(afterChecks?.observedAt),
    sameCheckedBytesFirstObservedPassAt: matching?.observedAt ?? null,
    sameCheckedBytesFirstObservedPassMs: latency(matching?.observedAt), binding, checks,
    nominalPollMs: observationMs, observationCount: observations.length, maxObservedGapMs: gaps.length ? Math.max(...gaps) : null,
    boundary: 'First observed exact checked-byte pass is an upper bound. Files alone, checked flags alone, graph completion and run.end are separate. Every full CSV/result digest must match the passing observation.' }
}

function accounting(runs: any[], events: any[]) {
  const requests = runs.flatMap(run => run.requests), tools = runs.flatMap(run => run.tools)
  const usage = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'].map(field => {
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
  const nodes = parent?.workflow?.definition?.nodes?.map((node: any) => {
    const state = parent.workflow.nodes[node.id] ?? {}
    return { id: node.id, kind: node.kind, needs: node.needs ?? [], name: node.name ?? null,
      ...state, durationMs: Number.isFinite(state.startedAt) && Number.isFinite(state.finishedAt) ? state.finishedAt - state.startedAt : null }
  }) ?? []
  const intervals = childRuns.map(child => ({ runId: child.runId, startedAt: child.createdAt,
    endedAt: events.findLast(event => event.runId === child.runId && event.type === 'run.end')?.time ?? null }))
  const childOverlaps = intervals.flatMap((left, index) => intervals.slice(index + 1).map(right => ({
    left: left.runId, right: right.runId,
    overlapMs: [left.startedAt, left.endedAt, right.startedAt, right.endedAt].every(Number.isFinite)
      ? Math.max(0, Math.min(left.endedAt!, right.endedAt!) - Math.max(left.startedAt, right.startedAt)) : null,
  })))
  const providerIntervals = childRuns.flatMap(child => child.requests.map((request: any) => ({
    runId: child.runId, requestId: request.requestId, state: request.state,
    startedAt: request.timing?.provider?.fetchStartedAt ?? null,
    endedAt: request.timing?.provider?.terminalEventAt ?? null,
  })))
  const providerOverlaps = providerIntervals.flatMap((left, index) => providerIntervals.slice(index + 1)
    .filter(right => right.runId !== left.runId).map(right => ({
      left: { runId: left.runId, requestId: left.requestId }, right: { runId: right.runId, requestId: right.requestId },
      overlapMs: [left.startedAt, left.endedAt, right.startedAt, right.endedAt].every(Number.isFinite)
        ? Math.max(0, Math.min(left.endedAt, right.endedAt) - Math.max(left.startedAt, right.startedAt)) : null,
    })).filter(pair => pair.overlapMs === null || pair.overlapMs > 0))
  const toolRows = runs.flatMap(run => run.tools.map((tool: any) => ({ runId: run.runId, callId: tool.callId,
    name: tool.call.name, origin: tool.origin ?? 'model', input: tool.call.input,
    receiptTime: tool.receiptTime ?? null, resultKind: tool.result?.kind ?? null, errorCode: tool.result?.code ?? null })))
  const deliveries = (parent?.tools ?? []).filter((tool: any) => tool.call.name === 'artifact.save').map((tool: any) => ({
    callId: tool.callId, origin: tool.origin ?? 'model', receiptTime: tool.receiptTime ?? null,
    source: tool.call.input.source, destination: tool.call.input.destination, result: tool.result,
  }))
  const workerWrites = childRuns.flatMap(child => child.tools.filter((tool: any) => tool.call.name === 'file.write').map((tool: any) => ({
    runId: child.runId, jobId: child.delegatedBy?.jobId, callId: tool.callId, path: tool.call.input.path,
    receiptTime: tool.receiptTime ?? null, resultKind: tool.result?.kind, saved: tool.result?.data?.saved === true,
    version: tool.result?.data?.afterVersion ?? null, operation: tool.result?.data?.operation ?? null,
    contentSha256: typeof tool.call.input.content === 'string' ? sha(tool.call.input.content) : null,
  })))
  return { checks, contexts, disclosure, workflow: parent?.workflow ?? null, nodes, childIntervals: intervals, childOverlaps,
    providerConcurrency: { intervals: providerIntervals, overlaps: providerOverlaps,
      complete: providerIntervals.every(value => Number.isFinite(value.startedAt) && Number.isFinite(value.endedAt)),
      boundary: 'Actual provider fetchStartedAt to terminalEventAt per original request; distinct-worker overlap is separate from run envelopes. Missing timing remains unknown.' },
    toolRows, deliveries, workerWrites,
    toolsByOrigin: Object.fromEntries(['host', 'model'].map(origin => [origin, toolRows.filter(tool => tool.origin === origin).length])),
    errors: toolRows.filter(tool => tool.resultKind === 'error'),
    independentContexts: new Set(childRuns.map(run => run.input.conversationId)).size === childRuns.length
      && new Set(childRuns.map(run => run.input.workspaceRoot)).size === childRuns.length }
}

function experiment(mode: Mode, info: TestInfo) {
  const directory = resolve(process.env.GUOLING_WORKFLOW_INTENT_CASE_DIR!)
  const comparisonBase = resolve(process.env.GUOLING_WORKFLOW_INTENT_BASE!)
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace, { recursive: true })
  for (const branch of branches) writeFileSync(join(workspace, sourceNames[branch]), sourceText[branch], { encoding: 'utf8', flag: 'wx' })
  const modelTimeoutMs = Number(process.env.GUOLING_WORKFLOW_INTENT_TIMEOUT_MS || 900000)
  const runtimeRoot = resolve(process.env.GUOLING_WORKFLOW_INTENT_RUNTIME_ROOT || root)
  const evidencePath = join(directory, 'evidence.json')
  const facts: any = { mode, directory, workspace, runtimeRoot, status: 'preparing', startedAt: Date.now(),
    configuration: { ...selection, oauth: true, nativeConcurrency: 2, capabilityProfile: 'general', skills: [],
      compression: { model: 'gpt-6-luna', effort: 'low' } }, rootSubmissions: 0, automaticResubmission: false,
    runs: [], jobs: [], events: [], pageErrors: [], outputObservations: [], firstQualifiedAt: null, filesFirstQualifiedAt: null, branchFilesFirstQualifiedAt: {},
    acceptanceBoundary: 'Controlled ExecutionDesktopService.engine.start product-chain acceptance with real provider/tools/RunStore/permissions. Not UI natural routing. Preset high-level plan/check code are declared fixtures; product software compiles the graph. Adaptive plan is model-authored.',
    fixture: { sources: branches.map(branch => ({ name: sourceNames[branch], sha256: sha(sourceText[branch]), rows: sourceText[branch].trim().split('\n').length - 1 })),
      ruleSha256: sha(commonPrompt), graphOrigin: mode === 'preset' ? 'product compiler from high-level test intent' : mode === 'adaptive' ? 'product compiler from model-authored intent' : 'none', compiler: 'src/core/tools/WorkflowIntent.ts#compileWorkflowPlan' },
    qualificationBoundary: { nominalPollMs: observationMs, clock: 'observer Date.now', rule: 'Both saved JSONs pass the unchanged full business oracle; both successful independent root checks fully read the original CSV and these exact output bytes; CSV bytes remain unchanged',
      limit: 'First observed same-checked-bytes qualification is an upper bound. filesFirstObservedPass is separate. A checked marker or run.end alone never qualifies.' } }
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
    for (const outcome of outcomes) if (outcome.passed && !facts.branchFilesFirstQualifiedAt[outcome.branch]) facts.branchFilesFirstQualifiedAt[outcome.branch] = at
    if (passed && facts.filesFirstQualifiedAt === null) facts.filesFirstQualifiedAt = at
    facts.latestQualification = { observedAt: at, passed, outcomes }
    facts.qualification = qualification(facts)
    facts.firstQualifiedAt = facts.qualification.sameCheckedBytesFirstObservedPassAt
  }
  const capture = async () => {
    if (!app) return
    if (!facts.rootRunId && facts.rootSubmissions) facts.rootRunId = await app.evaluate(() => (globalThis as any).__workflowIntentRootRunId ?? null)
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
    const final = facts.latestQualification?.outcomes ?? []
    facts.workerProduction = facts.execution.workerWrites.map((write: any) => {
      const hash = typeof write.version === 'string' ? write.version.replace(/^sha256:/, '') : null
      const delivered = facts.execution.deliveries.filter((delivery: any) =>
        String(delivery.result?.data?.sourceId ?? delivery.source).startsWith(write.jobId + '@')
        && delivery.result?.kind === 'read' && delivery.result?.data?.status === 'written'
        && delivery.result?.data?.version?.replace(/^sha256:/, '') === hash)
      const outputs = final.filter((output: any) => output.passed && output.sha256 === hash)
      return { ...write, deliveryCallIds: delivered.map((delivery: any) => delivery.callId), finalBranches: outputs.map((output: any) => output.branch),
        actualProduction: write.saved && hash !== null && delivered.length > 0 && outputs.length > 0 }
    })
    facts.qualification = qualification(facts)
    facts.firstQualifiedAt = facts.qualification.sameCheckedBytesFirstObservedPassAt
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
    expect(runtime.buildInfo.buildId).toBe(process.env.GUOLING_WORKFLOW_INTENT_BUILD_ID)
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
      ;(globalThis as any).__workflowIntentSelection = { selected, compression }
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
    const prompt = commonPrompt + '\n\n' + modeInstruction[mode], graph = mode === 'preset' ? fixtureGraph() : undefined
    facts.prompt = prompt; facts.promptSha256 = sha(prompt)
    if (graph) { facts.injectedPlan = fixturePlan(); facts.compiledDefinition = graph
      json(join(directory, 'fixture-plan.json'), facts.injectedPlan); json(join(directory, 'compiled-definition.json'), graph) }
    if (facts.rootSubmissions !== 0) throw new Error('This case permits one root submission only')
    facts.rootSubmissions = 1; facts.submissionAttemptedAt = Date.now(); facts.status = 'model-running'; persist()
    json(join(directory, 'root-submission.json'), { attemptedAt: facts.submissionAttemptedAt, mode, promptSha256: facts.promptSha256 }, true)
    observe(); polling = setInterval(() => { observe() }, observationMs)
    facts.rootRunId = await app.evaluate(async ({ app }, serialized: string) => {
      const input = JSON.parse(serialized) as { mode: string; workspace: string; prompt: string; conversationId: string; graph?: unknown }
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
      const frozen = (globalThis as any).__workflowIntentSelection
      if (!frozen) throw new Error('Missing frozen acceptance selection')
      const taskId = 'wf-langgraph-intent-' + input.mode + '-' + Date.now()
      const run = await service.engine.start({ conversationId: input.conversationId, taskId, instruction: input.prompt,
        selection: frozen.selected, compressionSelection: frozen.compression,
        nativeConcurrencyLimit: frozen.selected.nativeConcurrencyLimit, documents: [], workspaceRoot: input.workspace,
        permission: 'workspace', capabilityProfile: 'general', skills: [], visionUnavailableReason: '验收隔离配置未选择视觉角色',
        selectionSource: { role: 'conversation', reason: '隔离验收配置冻结的真实模型', profileRevision: frozen.selected.profileRevision },
        inputContext: { id: taskId + ':input', capturedAt: Date.now(), instruction: input.prompt, attachments: [], context: [] },
        ...(input.graph ? { workflow: input.graph } : {}) }, undefined, async (prepared: { runId: string }) => {
          ;(globalThis as any).__workflowIntentRootRunId = prepared.runId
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
    observe(); await capture(); observe()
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
    expect(facts.qualification.sameCheckedBytesFirstObservedPassAt,
      'Both independent root checks must bind their complete source/output reads to these exact passing bytes').not.toBeNull()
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
      expect(workers.length).toBeGreaterThanOrEqual(2)
      expect(facts.runs.filter((record: any) => record.delegatedBy).length).toBeGreaterThanOrEqual(2)
      if (mode === 'preset') expect(workers).toHaveLength(2)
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
      if (mode === 'preset') expect(run.input.workflow).toEqual(fixtureGraph())
      else {
        expect(run.input.workflow).toBeUndefined()
        expect(run.tools.some((tool: any) => tool.origin !== 'host' && tool.call.name === 'workflow'
          && tool.call.input.action === 'start' && tool.call.input.plan)).toBe(true)
        expect(run.tools.filter((tool: any) => tool.origin !== 'host' && tool.call.name === 'workflow'
          && ['start', 'revise'].includes(tool.call.input.action) && tool.call.input.definition)).toEqual([])
      }
      // Timing is reported as observed; a naturally non-overlapping run is kept,
      // never delayed, rerun or transformed into a claimed speedup.
      facts.branchCheckOverlapObserved = checks.some((check: any) => check.overlapsWorkers.length > 0)
      expect(new Set(facts.workerProduction.filter((write: any) => write.actualProduction).map((write: any) => write.runId)).size,
        'Two separate workers must write candidates whose successful host deliveries match final oracle bytes').toBeGreaterThanOrEqual(2)
      expect(run.tools.filter((tool: any) => tool.origin !== 'host' && ['delegate.agent', 'job.wait', 'artifact.save'].includes(tool.call.name)),
        'Intent execution owns mechanical dispatch, waiting and delivery').toEqual([])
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
      await info.attach('intent workflow evidence', { path: evidencePath, contentType: 'application/json' })
    }
  }
  persist()
  return { modelTimeoutMs, launchAndSubmit, settle, finish }
}

test('Workflow intent 20261110: contract', async ({}, info) => {
  const graph = fixtureGraph()
  expect(fixturePlan().tasks).toHaveLength(2)
  expect(graph.nodes.filter(node => node.kind === 'worker')).toHaveLength(2)
  expect(graph.nodes.filter(node => node.kind === 'tool').length).toBeGreaterThanOrEqual(4)
  const previous = readFileSync(join(root, 'tests/e2e/workflowGeneral20261110.spec.ts'), 'utf8')
  const current = readFileSync(__filename, 'utf8')
  const unchanged = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)))
  expect(unchanged(current, 'const sourceText =', 'const modeInstruction:')).toBe(unchanged(previous, 'const sourceText =', 'const modeInstruction:'))
  expect(unchanged(current, 'const oracleSource =', 'function fixturePlan')).toBe(unchanged(previous, 'const oracleSource =', 'function fixtureGraph'))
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
  const markerTools: any[] = branches.flatMap((branch, index) => [
    { callId: branch + ':source', call: { name: 'file.read', input: { path: sourceNames[branch] } },
      result: { kind: 'read', data: { path: sourceNames[branch], text: sourceText[branch] } } },
    { callId: branch + ':output', call: { name: 'file.read', input: { path: branch + '.json' } },
      result: { kind: 'read', data: { path: branch + '.json', text: JSON.stringify(oracle[branch](sourceText[branch])) } } },
    { callId: branch + ':check', receiptTime: 20 + index * 10,
      call: { name: 'programmatic.execute', input: { code: checkCode(branch) } },
      result: { kind: 'read', data: { status: 'completed', value: { checked: true, branch },
        children: [{ callId: branch + ':source' }, { callId: branch + ':output' }] } } },
  ])
  const sample: any = { rootRunId: 'root', runs: [{ runId: 'root', createdAt: 0, tools: markerTools }],
    outputObservations: [10, 25, 35].map(observedAt => ({ observedAt, passed: true,
      outcomes: branches.map(branch => ({ branch, passed: true, sha256: sha(JSON.stringify(oracle[branch](sourceText[branch]))) })) })) }
  expect(qualification(sample).filesFirstObservedPassMs).toBe(10)
  expect(qualification(sample).sameCheckedBytesFirstObservedPassMs).toBe(35)
  const staleBytes = structuredClone(sample)
  staleBytes.outputObservations[2].outcomes[0].sha256 = sha('replaced-after-check')
  expect(qualification(staleBytes).sameCheckedBytesFirstObservedPassAt).toBeNull()
  const partialRead = structuredClone(sample)
  partialRead.runs[0].tools[1].result.data.nextCursor = 'unread-remainder'
  expect(qualification(partialRead).sameCheckedBytesFirstObservedPassAt).toBeNull()
  const wrongSource = structuredClone(sample)
  wrongSource.runs[0].tools[0].result.data.text += 'unexpected\n'
  expect(qualification(wrongSource).sameCheckedBytesFirstObservedPassAt).toBeNull()
  const missing = accounting([{ runId: 'no-usage', createdAt: 0, requests: [{ state: 'completed' }], tools: [] }], [])
  expect(missing.usage.inputTokens).toMatchObject({ knownSubtotal: null, complete: false, knownRequests: 0, totalRequests: 1 })
  await info.attach('zero-model contract', { body: JSON.stringify({ schemaVersion: 2, nodes: graph.nodes.length,
    rootsSubmitted: 0, checks: 'Valid answers accepted, malformed answers rejected; unchanged prior business oracle; only file.read allowed by fixture checker',
    ruleSha256: sha(commonPrompt), sources: branches.map(branch => ({ name: sourceNames[branch], sha256: sha(sourceText[branch]) })),
    answerBoundary: 'Expected values are only in test memory. No final answer file or model request is created.' }, null, 2), contentType: 'application/json' })
})
for (const mode of ['direct', 'preset', 'adaptive'] as const) test('Workflow intent 20261110: ' + mode, async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_WORKFLOW_INTENT_REAL_API !== '1'
    || process.env.GUOLING_WORKFLOW_INTENT_MODE !== mode, 'Explicit one-mode real Luna High OAuth opt-in')
  if (!process.env.GUOLING_WORKFLOW_INTENT_CASE_DIR || !process.env.GUOLING_WORKFLOW_INTENT_BASE
    || !process.env.GUOLING_WORKFLOW_INTENT_BUILD_ID) throw new Error('Use the guarded experiment launcher')
  const e = experiment(mode, info); test.setTimeout(e.modelTimeoutMs + 240000)
  let failure: unknown
  try { await e.launchAndSubmit(); await e.settle() }
  catch (error) { failure = error; throw error }
  finally { await e.finish(failure) }
})
