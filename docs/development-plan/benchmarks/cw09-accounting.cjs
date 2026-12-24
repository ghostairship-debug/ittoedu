// Read a finished CW09 benchmark directory. Never call the desktop, rerun a tool
// or repair the journal. Output only counts, tool names and diagnostic codes.
// node --require tsx/cjs docs/development-plan/benchmarks/cw09-accounting.cjs <live-run-v2>
const { readFileSync, readdirSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { decodeRunCheckpoint, restoreRunChanges } = require('../../../src/main/workbench/execution/executionRunCheckpoint.ts')

function readRun(file) {
  // ExecutionRunStore.loadUnlocked may truncate an uncommitted tail. Reuse
  // only its pure decoders, and take the final state of each tool exactly once.
  const checkpoint = decodeRunCheckpoint(readFileSync(file, 'utf8'))
  const tail = file + '.' + checkpoint.generation + '.changes'
  if (!checkpoint.generation || !existsSync(tail)) return checkpoint.record
  const bytes = readFileSync(tail)
  const { record, committedBytes } = restoreRunChanges(checkpoint, bytes)
  if (committedBytes !== bytes.length) throw Error('运行记录末尾不完整，未修改原件')
  return record
}

function accountArm(dir) {
  const { rounds } = JSON.parse(readFileSync(join(dir, 'run-summary.json'), 'utf8'))
  const folder = join(dir, 'profile', 'workbench-v2', 'runs')
  const runs = new Map(), children = new Map()
  for (const name of readdirSync(folder)) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) continue // exclude graph snapshots
    const run = readRun(join(folder, name))
    runs.set(run.runId, run)
    if (run.delegatedBy) {
      const parent = run.delegatedBy.runId
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(run)
    }
  }
  const seen = new Set()
  return rounds.map(({ roundName, runId }) => {
    const result = {
      round: roundName, childRuns: 0, rootRequests: 0, childRequests: 0,
      requestFailures: 0, zeroToolsExposed: 0, rootModelCalls: 0, childModelCalls: 0,
      hostCalls: 0, toolErrors: [], checkIssues: [],
    }
    const owners = new Map()
    function visit(run) {
      if (!run || seen.has(run.runId)) throw Error('轮次记录缺失或重复')
      seen.add(run.runId)
      const level = run.delegatedBy ? 'child' : 'root'
      if (run.delegatedBy) result.childRuns++
      for (const request of run.requests) owners.set(request.requestId, level)
      const delegated = children.get(run.runId) ?? []
      for (const { origin, call, result: receipt } of run.tools) {
        const actor = origin === 'host' ? 'host' : 'model'
        result[actor === 'host' ? 'hostCalls' : level + 'ModelCalls']++
        const item = { level, actor, tool: call.name }
        if (receipt?.kind === 'error') {
          result.toolErrors.push({ ...item, code: receipt.code })
          continue
        }
        const data = receipt?.data
        if (call.name === 'delegate.agent' && data?.executionKind === 'native' &&
            !delegated.some(child => child.delegatedBy.jobId === data.jobId))
          throw Error('原生委派缺少对应子任务回执')
        // A read can contain a failed or unverified check. Keep this separate
        // from top-level errors and count the check once, not once per step.
        const check = call.name === 'view.check' && data?.check
        if (check && check.status !== 'passed') {
          const codes = check.steps.flatMap(s => s.result?.kind === 'error' ? [s.result.code] : [])
          result.checkIssues.push({ ...item, status: check.status, fault: check.fault, codes })
        }
      }
      for (const child of delegated) visit(child)
    }
    visit(runs.get(runId))
    // The meter already covers all descendants. Only attribute its attempts,
    // never add logical requests or child usage to the captured network total.
    const lines = readFileSync(join(dir, roundName, 'usage.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      const attempt = JSON.parse(line)
      const level = owners.get(attempt.requestId)
      if (!level) throw Error('发出请求缺少本轮所属运行')
      result[level + 'Requests']++
      if (attempt.status !== 'response.completed') result.requestFailures++
      if (attempt.exposedToolCount === 0) result.zeroToolsExposed++
    }
    return result
  })
}

const root = process.argv[2]
if (!root) throw Error('请提供已结束的 CW09 基准目录')
const arms = JSON.parse(readFileSync(join(root, 'unblind-key-v2.json'), 'utf8'))
const report = {}
for (const [label, { runKey }] of Object.entries(arms).sort()) {
  report[label] = accountArm(join(root, 'runs', runKey))
}
console.log(JSON.stringify(report, null, 2))
