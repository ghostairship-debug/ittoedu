import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const directory = 'output/creation-remediation-20261111/creation-stop-lifecycle'
const read = async file => JSON.parse(await readFile(path.join(directory, file), 'utf8'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const output = async (file, value) => writeFile(path.join(directory, file),
  typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const original = await read('baseline-before.json')
const afterBefore = await read('after-before.json')
const files = [
  'engine-1794336694824-b66222bb-83f8-4f4c-a12c-ca89c4a93605.json',
  'engine-1794336951759-baca891a-03c0-494b-9248-3d5c04c90394.json',
]
const records = await Promise.all(files.map(read))
const selected = report => report.testResults.flatMap(suite => suite.assertionResults)
  .filter(test => test.status === 'passed' || test.status === 'failed')
const baselineTests = selected(await read('baseline-results.json'))
const afterTests = selected(await read('after-results.json'))
assert.equal(baselineTests.length, 2)
assert.equal(baselineTests.filter(test => test.status === 'failed').length, 1)
assert.equal(afterTests.length, 2)
assert(afterTests.every(test => test.status === 'passed'))

const summary = records.map((record, index) => {
  const writer = record.timing.filter(mark => mark.runId === record.ended.runId
    && mark.stage.startsWith('writer.settlement.'))
  assert.deepEqual(writer.map(mark => mark.stage), ['writer.settlement.started', 'writer.settlement.finished'])
  assert.equal(writer[0].clockInstanceId, writer[1].clockInstanceId)
  assert.equal(record.externalModelRequests, 0)
  assert.equal(record.qualityT1, null)
  const stop = record.stopReceipts[0]
  return {
    source: path.join(directory, files[index]), runId: record.ended.runId,
    parentProviderRequests: record.parentTurns, parentStoredRequests: record.ended.requests.length,
    parentAfterStopAttempted: record.parentAfterStopAttempted,
    continuationWrites: record.continuationWrites.length,
    continuationWriteResults: record.continuationWrites.map(tool => tool.result?.result?.status ?? null),
    stop: { next: stop.result.data.next, verdict: stop.result.data.verdict,
      reason: stop.result.data.reason, receiptTime: stop.receiptTime },
    rootStatus: record.ended.status, workflowStatus: record.ended.workflow.status,
    rootFailure: record.ended.failure ?? null,
    deliveryGate: record.ended.workflow.nodes['delivery:gate'].status,
    deliverySave: record.ended.workflow.nodes['delivery:save'].status,
    fileSaveCalls: record.ended.tools.filter(tool => tool.call.name === 'file.save').length,
    partialChildren: record.children.filter(child => child.status === 'partial').length,
    beforeUndo: record.beforeUndo, humanUndoStatus: record.undo.status, afterUndo: record.afterUndo,
    writerSettlement: { startWallTimeMs: writer[0].wallTimeMs, finishWallTimeMs: writer[1].wallTimeMs,
      clockInstanceId: writer[0].clockInstanceId, durationMs: writer[1].monotonicMs - writer[0].monotonicMs,
      stopReceiptToFinishWallMs: writer[1].wallTimeMs - stop.receiptTime },
    qualityT1: null, deterministicProvider: true, externalModelRequests: 0,
  }
})
assert.equal(summary[0].parentProviderRequests, 3)
assert.equal(summary[0].continuationWrites, 1)
assert.deepEqual(summary[0].continuationWriteResults, ['applied'])
assert.equal(summary[1].parentProviderRequests, 1)
assert.equal(summary[1].continuationWrites, 0)
assert.equal(summary[1].rootFailure.code, 'creation-quality-unverified')
for (const item of summary) {
  assert.equal(item.rootStatus, 'partial')
  assert.equal(item.workflowStatus, 'paused')
  assert.equal(item.deliveryGate, 'pending')
  assert.equal(item.deliverySave, 'pending')
  assert.equal(item.fileSaveCalls, 0)
  assert.equal(item.beforeUndo.humanEditingBlocked, false)
  assert.equal(item.humanUndoStatus, 'applied')
  assert.equal(item.afterUndo.humanEditingBlocked, false)
}

const integrity = await Promise.all(original.files.map(async entry => {
  const current = sha(await readFile(entry.path))
  return { path: entry.path, beforeSha256: entry.sha256, afterSha256: current,
    unchanged: current === entry.sha256 }
}))
assert(integrity.filter(entry => entry.path.includes('/small-creation-')).every(entry => entry.unchanged))
assert(integrity.find(entry => entry.path.startsWith('tests/')).unchanged)
const evidenceIntegrity = await Promise.all([
  'baseline-before.json', 'after-before.json', 'baseline-results.json', 'after-results.json', ...files,
].map(async file => ({ path: path.join(directory, file), sha256: sha(await readFile(path.join(directory, file))) })))

// Recover the exact pre-fix Engine bytes without changing the working source.
// The baseline execution recorded its hash before any lifecycle patch existed.
// Only save this reconstruction if that independent original hash matches.
const baselineEngineHash = original.files.find(entry => entry.path.startsWith('src/')).sha256
const fixedEngine = await readFile(path.join(directory, 'after-sources/ExecutionEngine.ts.txt'), 'utf8')
const eol = fixedEngine.includes('\r\n') ? '\r\n' : '\n'
const replaceOnce = (text, from, to) => {
  assert.equal(text.split(from).length, 2, 'Expected exactly one lifecycle patch block')
  return text.replace(from, to)
}
let recovered = replaceOnce(fixedEngine,
  'const graphResult = await new LangGraphWorkflowHost(this.options.runs).run(',
  'await new LangGraphWorkflowHost(this.options.runs).run(')
recovered = replaceOnce(recovered, [
  "      else if (graphResult.status === 'paused' && current() && await this.originalCreationContract(record) && current()) {",
  '        // The graph has settled every admitted operation before returning. A',
  '        // creation hold must now enter the existing partial/finally settlement,',
  '        // rather than letting the parent write beyond a bounded review stop.',
  "        // General plans retain their coordinator's explicit revision path.",
  "        state.status = 'paused'",
  "        record.failure ??= { code: 'creation-quality-unverified',",
  "          message: '本次创作尚未确认合格。已保留当前稿和原检查结果，任务结算后可继续人工编辑。' }",
  '      }', '',
].join(eol), '')
recovered = replaceOnce(recovered, [
  "          const creationStopped = record.failure?.code === 'creation-quality-unverified'",
  "          await this.event(record, 'workflow-paused', 'run.state', { status: 'partial',",
  "            label: creationStopped ? '创作已停止，尚未确认合格' : '工作流已暂停',",
  "            text: creationStopped ? record.failure!.message : '已保留当前阶段、结果和未执行节点；可在原任务继续。' })",
].join(eol), "          await this.event(record, 'workflow-paused', 'run.state', { status: 'partial', label: '工作流已暂停', text: '已保留当前阶段、结果和未执行节点；可在原任务继续。' })")
assert.equal(sha(recovered), baselineEngineHash, 'Reconstructed baseline must match the hash taken before the failed test')
await output('baseline-sources/ExecutionEngine.ts.txt', recovered)
await output('baseline-sources/reconstructed.json', {
  method: 'Reverse only the recorded lifecycle patch in the frozen after source; hash checked against baseline-before.json',
  sha256: sha(recovered), matchesOriginalBeforeRunHash: true,
})
await output('source-integrity.json', { capturedAt: new Date().toISOString(),
  originalSmallUnchanged: true, identicalTestBeforeAfter: true, files: integrity, evidence: evidenceIntegrity,
  baselineEngineHash, afterEngineHash: afterBefore.files.find(entry => entry.path.startsWith('src/')).sha256,
  baselineSourceReconstructionVerified: true,
})
await output('comparison.json', { baseline: summary[0], after: summary[1],
  baselineTests: baselineTests.map(test => ({ title: test.title, status: test.status, failureMessages: test.failureMessages })),
  afterTests: afterTests.map(test => ({ title: test.title, status: test.status })),
  checkpoints: { baseline: '1794336674537-8c71eaa5', after: '1794336930343-33876c17' },
})

const a = summary[0], b = summary[1]
await output('RESULT.md', `# 创作停止接点：真实 Engine 零模型前后回归

## 结论

同一测试源码，修复前准确失败、修复后两项通过。创作的必要条件返修返回 \`next=stop\` 后，原 Engine 丢弃图运行器的 \`paused\` 返回值，使父 provider 可以继续发起原权限内的写入。修复由原 Engine 生命周期消费这一返回值，并沿原 \`partial\` 与 \`finally\` 写入者结算路径结束。通用工作流的暂停与父协调者修订路径仍通过。

该结果修复的是停止边界。原 small 仍是失败材料，质量 T1 为 null；没有追认合格，也没有运行新模型来替换原结果。

## 实际链与固定输入

用例位于 \`tests/integration/creationWorkflowEngine20261110.test.ts\`，名称为 \`settles bounded creation stop before a parent provider can continue writing P2\`。在新建的独立三页 GLX 中，P1 必需原生正文缺失，实际捕获、封存、必要条件判定和一次局部返修后仍不满足，原 gate 返回 blocking / stop。独立第三页生产者使用一个明确无效的工具字段，经真实输入校验和子任务结算成为 partial；它使原交付 gate/save 继续 pending。未伪造运行器或图节点状态。

确定 provider 若在 stop 之后又被请求，会经真实 \`object.insert\` 写入 P2 标记 \`STOP_BOUNDARY_P2_CONTINUATION\`，再下一次自然结束以使反例有限结算。provider 是本地确定替身，外部模型请求为 0；Engine、NativeTaskRunner、Job、候选封存、DocumentHost、会话写入、写入者结算、人工 undo 都是实际实现。故本测试不证明模型质量或新真实样本的成本。

## 前后事实

| 项目 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 父 provider / 原请求记录数 | ${a.parentProviderRequests} / ${a.parentStoredRequests} | ${b.parentProviderRequests} / ${b.parentStoredRequests} |
| stop 后实际 P2 写入 | ${a.continuationWrites}，applied | ${b.continuationWrites} |
| P2 标记存在 | ${a.beforeUndo.hasP2Continuation} | ${b.beforeUndo.hasP2Continuation} |
| root / graph 终态 | partial / paused | partial / paused |
| delivery:gate / delivery:save | pending / pending | pending / pending |
| file.save 调用 | 0 | 0 |
| partial 子任务 | ${a.partialChildren} | ${b.partialChildren} |
| humanEditingBlocked / 实际 undo | false / applied | false / applied |
| 写入者结算同进程单调时钟耗时 | ${a.writerSettlement.durationMs.toFixed(4)} ms | ${b.writerSettlement.durationMs.toFixed(4)} ms |
| stop 回执至写入者结算结束，墙钟 | ${a.writerSettlement.stopReceiptToFinishWallMs} ms | ${b.writerSettlement.stopReceiptToFinishWallMs} ms |
| 质量 T1 | null | null |

修复前之所以最终也能 partial 和解锁，是固定 provider 第三次请求自行结束；它不能遮盖在停止后已经发生的实际 P2 提交。新例的三个 soft 断言正是请求次数、写入次数和正式文档内容，基线仅这三处失败。修复后原 Engine 直接保留 \`creation-quality-unverified\` 失败说明，未请求 provider 来决定是否停止；界面原 run.state 入口显示“创作已停止，尚未确认合格”。

以上毫秒值仅是这个固定输入的实际记录，不作为原 small 省时量估计。原 small 的末 producer 后父 35 请求与 3 次 P2 写入等事实仍见 \`../real-creation/small-accounting/final/RESULT.md\`。

## 通用工作流对照

复用 \`tests/integration/isolatedWorkflowEngine20261110.test.ts\` 的 \`keeps the coordinator able to revise after a failed branch and pauses only when that owner ends\`。该原测试实际保留失败分支，由父 provider 继续 \`workflow.revise\` 到新 revision 并完成独立写入；前后均 PASS。未扩大测试库、引入全局写锁或改动该文件。

## 执行记录与保全

- 基线 checkpoint：\`1794336674537-8c71eaa5\`，预期 FAILED；选中 2 项，创作反例失败，通用负例通过。\`baseline-results.json\` 保留完整失败断言。
- 修复后 checkpoint：\`1794336930343-33876c17\`，PASSED，选中同 2 项全部通过。其余 17 项未运行，不把 skipped 计作通过。
- 两次完全相同的测试源码 SHA：\`79206b6524789d90b38cc6e58ffb755636de3c91508d76450805f234825108c8\`。
- 基线 Engine SHA：\`${baselineEngineHash}\`；修复后：\`${afterBefore.files.find(entry => entry.path.startsWith('src/')).sha256}\`。
- \`baseline-sources/ExecutionEngine.ts.txt\` 是从修复后冻结源仅逆转这次生命周期补丁得到，并与运行前独立保存的 SHA 完全相同；这一重建过程有单独记录。所有重建写在证据目录，不修改工作源码。
- 原 small 的 evidence、原完整树 records、原 accounting、原 GLX 与原策划 5 文件 SHA 前后全部一致，详见 \`source-integrity.json\`。无原件写入。
- \`comparison.json\` 保存请求/写入、原停止回执、交付状态、锁状态、undo 与计时的可复核摘要；两个 \`engine-*.json\` 保存实际原始 Engine 记录。\`baseline-spec.json\` 与 \`after-spec.json\` 保存相同筛选的监督命令。

摘要脚本为 \`scripts/experiments/summarize-creation-stop-20261111.mjs\`，仅只读上述日志并以 wx 写入派生证据，不导入产品或 provider，不调用模型。源码修复由主 Agent 负责；本分工只修改测试及证据脚本。
`)
console.log(JSON.stringify({ output: directory, baseline: 'expected failure', after: '2/2 passed',
  originalSmallUnchanged: true, baselineSourceReconstructionVerified: true,
  parentRequests: [a.parentProviderRequests, b.parentProviderRequests], writes: [a.continuationWrites, b.continuationWrites] }))
