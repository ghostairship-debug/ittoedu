// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort, type NativeExecutionStartOptions } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { NativeDocumentGrant, NativeDelegationIntent } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'

// Real runner + durable job owner, mocked Engine boundary. These cases do not
// claim to prove actual Gateway/Session authorization, visual quality or Save.
const services: DelegationJobService[] = []
afterEach(async () => { for (const service of services.splice(0)) await service.cancelRun('parent') })
const evidenceBase = path.resolve('output/scoped-page-production-20261108')
const selection = { model: 'no-provider-fixture', connection: { id: 'fixture-only' } } as ModelSelection
const original = '请完成四页校园节水作品。\r\n第4页三处场所的实测/正常流量和持续小时均可编辑；单位水费（元/升）默认0.005且可编辑。\n父助手完成其余三页和整工程保存，子任务只负责第4页。🧪'
const pageGrant: NativeDocumentGrant = { documentId: 'formal-document', epoch: 'formal-epoch', revision: 4,
  target: { kind: 'course-surface', surfaceId: 'fourth-page' }, parentLease: 'host-parent-lease-1' }
const intent: NativeDelegationIntent = { goal: '独立完成第4页漏损实验，保留全部必要控件',
  sharedBrief: '蓝绿设计，只处理已分配页。', delivery: 'document', target: { path: 'pages/04-夜间漏损实验.html' } }
const receipt = (status: 'applied' | 'unchanged', revision: number, operationId: string): ToolResult => ({
  kind: 'document-operation', result: { status, documentId: pageGrant.documentId, operationId,
    beforeRevision: status === 'applied' ? revision - 1 : revision, revision, persistence: 'recoverable' }, affected: ['child-page-handle'],
})
const tool = (index: number, name: string, result: ToolResult): ExecutionToolRecord => ({
  callId: 'child-call-' + index, providerCallId: 'child-provider-call-' + index, requestId: 'child-request',
  call: { name, input: name === 'project.read' ? { path: 'pages/04-夜间漏损实验.json' }
    : { target: 'child-page-handle', kind: 'text', text: '本页标题' } }, state: 'returned', result, receiptTime: index + 10,
})
type Finished = { tools: ExecutionToolRecord[]; status?: 'completed' | 'failed'; finalReply?: string }
async function fixture(finished: Finished = { tools: [tool(1, 'object.insert', receipt('applied', 5, 'actual-page-insert'))] }) {
  await fs.mkdir(evidenceBase, { recursive: true })
  const root = await fs.mkdtemp(path.join(evidenceBase, 'native-document-unit-'))
  const parent: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, status: 'running', createdAt: 1, updatedAt: 2,
    initialMessageCount: 0, messages: [{ role: 'assistant', content: 'PRIVATE_PARENT_HISTORY_DO_NOT_FORK' }], requests: [], tools: [],
    input: { conversationId: 'parent-conversation', taskId: 'parent-task', instruction: original, selection,
      permission: 'full', workspaceRoot: path.join(root, 'parent-workspace'),
      documents: [{ documentId: pageGrant.documentId, writable: [{ kind: 'document' }] },
        { documentId: 'other-parent-document', writable: [{ kind: 'document' }] }] },
    steering: [
      { submissionId: 'applied-user', text: '持续小时必须支持小数，单位水费仍可编辑。', acceptedAt: 3, appliedAt: 4 },
      { submissionId: 'peer-message', text: 'PRIVATE_PEER_MESSAGE_NOT_USER_REQUIREMENT', senderRunId: 'peer', acceptedAt: 5, appliedAt: 6 },
      { submissionId: 'pending-user', text: 'PENDING_USER_NOT_YET_APPLIED', acceptedAt: 7 },
    ] }
  const records = new Map<string, ExecutionRunRecord>()
  let nextFinished = finished
  const starts: Array<{ input: ExecutionStart; options?: NativeExecutionStartOptions; method: 'start' | 'resume'; previous?: string }> = []
  const open = async (input: ExecutionStart, options: NativeExecutionStartOptions | undefined, method: 'start' | 'resume',
    onPrepared?: (record: ExecutionRunRecord) => Promise<void>, previous?: string) => {
    const runId = 'child-' + (starts.length + 1)
    starts.push({ input: structuredClone(input), options, method, previous })
    const opened: ExecutionRunRecord = { schemaVersion: 1, runId, version: 1, status: 'running', createdAt: 10, updatedAt: 11,
      input, delegatedBy: options?.delegatedBy, initialMessageCount: 0, messages: [], requests: [], tools: [] }
    records.set(runId, opened)
    await onPrepared?.(opened)
    const ended: ExecutionRunRecord = { ...opened, status: nextFinished.status ?? 'completed', updatedAt: 20,
      ...(nextFinished.status === 'failed' ? { failure: { code: 'fixture-later-failure', message: '子任务提交后遇到其他真实未完项' } } : {}),
      tools: nextFinished.tools,
      requests: [{ requestId: 'child-request', state: 'completed', finishReason: 'tool_calls',
        usage: { inputTokens: 100, cachedInputTokens: 25, outputTokens: 20, reasoningTokens: 3, raw: { fixture: true } } },
      { requestId: 'child-final-request', state: 'completed', finishReason: 'stop', assistantMessageIndex: 0,
        usage: { inputTokens: 100, cachedInputTokens: 25, outputTokens: 20, reasoningTokens: 3, raw: { fixture: true } } }],
      messages: [{ role: 'assistant', content: nextFinished.finalReply
        ?? '已说明本页实际修改；未保存整工程，也未宣称整体质量合格。' }] }
    records.set(runId, ended)
    return opened
  }
  const engine: NativeExecutionEnginePort = {
    read: vi.fn(async runId => runId === parent.runId ? parent : records.get(runId) ?? null),
    start: vi.fn((input, _continuation, onPrepared, options) => open(input, options, 'start', onPrepared)),
    resume: vi.fn((runId, input, onPrepared, options) => open(input, options, 'resume', onPrepared, runId)),
    wait: vi.fn(async runId => records.get(runId)!),
    stop: vi.fn(async runId => records.get(runId) ?? null),
    subscribe: () => () => {}, message: async runId => records.get(runId) ?? parent,
  }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), nativeRunner: runner }
  const service = new DelegationJobService(options)
  services.push(service)
  const start = async (jobId = 'document-job', grant = pageGrant) => {
    await service.startNative({ runId: parent.runId, jobId, taskId: 'independent-page-task', permission: 'full',
      documentGrant: grant, intent, sources: [] })
    return service.wait(parent.runId, jobId, 5000)
  }
  const brief = (index = 0) => {
    const instruction = starts[index]!.input.instruction
    const marker = '共享约定、目标、来源版本和成果如下：\n'
    return JSON.parse(instruction.slice(instruction.indexOf(marker) + marker.length)) as {
      goal: string; delivery: string; outputs?: string[];
      requirements: { source: string; path: string; text: string;
        userAdjustments: { submissionId: string; text: string; acceptedAt: number; appliedAt: number }[]; scope: string }[]
    }
  }
  const audit = async (name: string, value: unknown) => fs.writeFile(path.join(root, name + '.json'), JSON.stringify({
    scope: 'NativeTaskRunner plus durable DelegationJobService; Engine mocked, no provider calls/UI/actual Session commits.',
    evidenceDirectory: root, value,
  }, null, 2) + '\n', 'utf8')
  return { root, parent, records, engine, service, options, starts, start, brief, audit,
    finishNextWith: (value: Finished) => { nextFinished = value } }
}

it('delivers the one host-granted formal page through runner and job owner without a candidate file or artifact read', async () => {
  const h = await fixture({ tools: [tool(1, 'object.insert', receipt('applied', 5, 'actual-page-insert')),
    tool(2, 'object.update', receipt('unchanged', 5, 'actual-page-noop'))] })
  const artifactRead = vi.spyOn(h.service, 'readArtifact')
  const ready = await h.start(), started = h.starts[0]!, brief = h.brief()
  expect(ready, ready.reason).toMatchObject({ status: 'ready', candidateComplete: true, childRunId: 'child-1', artifacts: [],
    documentDelivery: { documentId: pageGrant.documentId, epoch: pageGrant.epoch, target: pageGrant.target,
      revision: 5, status: 'committed', commits: [{ operationId: 'actual-page-insert', revision: 5, status: 'applied' },
        { operationId: 'actual-page-noop', revision: 5, status: 'unchanged' }] } })
  expect(started.input.permission).toBe('workspace')
  expect(started.input.documents).toEqual([{ documentId: pageGrant.documentId, epoch: pageGrant.epoch, revision: 4,
    writable: [pageGrant.target], selection: [pageGrant.target] }])
  expect(started.options).toMatchObject({ documentGrant: pageGrant, delegatedBy: { runId: 'parent', jobId: ready.jobId } })
  expect(brief).toMatchObject({ goal: intent.goal, delivery: 'document' })
  expect(brief).not.toHaveProperty('outputs')
  expect(started.input.instruction).not.toContain('PRIVATE_PARENT_HISTORY_DO_NOT_FORK')
  expect(started.input.instruction).not.toContain(pageGrant.parentLease)
  expect(ready.documentDelivery).not.toHaveProperty('parentLease')
  expect(artifactRead).not.toHaveBeenCalled()
  expect(ready.summary).toContain('保存和整体验收分别以实际结果为准')
  const restored = new DelegationJobService(h.options)
  expect((await restored.status('parent', ready.jobId)).documentDelivery).toEqual(ready.documentDelivery)
  await h.audit('formal-page-delivery', { pageGrant, childInputDocuments: started.input.documents,
    childPermission: started.input.permission, engineDocumentGrant: started.options?.documentGrant, job: ready,
    artifactReadCalls: artifactRead.mock.calls.length })
})

it('automatically materializes the exact original and applied user requirements in copyRoot and in the child brief', async () => {
  const h = await fixture(), ready = await h.start(), brief = h.brief(), requirements = brief.requirements[0]!
  expect(requirements.source).toBe('task-requirements:parent')
  expect(requirements.text).toBe(original)
  expect(requirements.userAdjustments).toEqual([{ submissionId: 'applied-user',
    text: '持续小时必须支持小数，单位水费仍可编辑。', acceptedAt: 3, appliedAt: 4 }])
  expect(requirements.scope).toContain('不扩大本子任务 goal、权限或可写范围')
  const onDisk = JSON.parse(await fs.readFile(path.join(h.starts[0]!.input.workspaceRoot!, requirements.path), 'utf8'))
  expect(onDisk).toEqual({ instruction: original, userAdjustments: requirements.userAdjustments })
  expect(h.starts[0]!.input.instruction).not.toContain('PRIVATE_PEER_MESSAGE_NOT_USER_REQUIREMENT')
  expect(h.starts[0]!.input.instruction).not.toContain('PENDING_USER_NOT_YET_APPLIED')
  expect(await fs.readdir(h.starts[0]!.input.workspaceRoot!)).toEqual([requirements.path])
  expect(ready.artifacts).toEqual([])
  await h.audit('requirements-source-and-inline', { requirements, onDisk, artifactCount: ready.artifacts.length })
})

it('preserves the natural child report and its unchecked tail through job reload and nested model job.wait projection', async () => {
  const finalReply = '已核对默认每日1640升、30日49200升、费用246元。\n'
    + '只修复图书馆后为每日1000升、30日30000升、费用150元，减少19200升和96元。\n'
    + '未验事实：尚未独立核查离线静态依赖闭包；没有替父任务保存或确认整份工程。'
  const h = await fixture({ tools: [tool(1, 'object.insert', receipt('applied', 5, 'checked-page-commit'))], finalReply })
  const ready = await h.start(), reloaded = await new DelegationJobService(h.options).status('parent', ready.jobId)
  expect(ready.summary).toContain(finalReply)
  expect(ready.summary).toContain('作者陈述，不替代宿主事务或独立验收')
  expect(reloaded.summary).toBe(ready.summary)
  const projected = modelToolResult('job.wait', { kind: 'read', data: { kind: 'delegation', jobId: ready.jobId,
    status: reloaded.status, terminal: reloaded.terminal, snapshot: reloaded } })
  expect(projected).toMatchObject({ kind: 'read', data: { snapshot: {
    summary: expect.stringContaining(finalReply), documentDelivery: { status: 'committed' },
  } } })
  await h.audit('natural-final-report-parent-projection', { finalReply, readySummary: ready.summary,
    reloadedSummary: reloaded.summary, projected })
})

it('settles zero canonical commits as no-change rather than trusting a prose committed claim', async () => {
  const h = await fixture({ tools: [tool(1, 'project.read', { kind: 'read', data: { status: 'read',
    summary: '文本声称committed，不能代替正式事务回执' } })] })
  const ready = await h.start()
  expect(ready).toMatchObject({ status: 'ready', artifacts: [], documentDelivery: {
    status: 'no-change', revision: pageGrant.revision, commits: [],
  } })
  expect(ready.summary).toContain('no-change')
  expect(ready.summary).toContain('0项真实事务回执')
  await h.audit('no-change-is-not-quality', { job: ready, meaning: 'Job settlement does not prove business quality or an actual new page commit.' })
})

it('preserves an accepted page receipt when the child later fails instead of fabricating a ready complete result', async () => {
  const h = await fixture({ tools: [tool(1, 'object.insert', receipt('applied', 5, 'accepted-before-failure'))],
    status: 'failed', finalReply: '' })
  const failed = await h.start()
  expect(failed).toMatchObject({ status: 'failed', candidateComplete: false, artifacts: [], documentDelivery: {
    status: 'committed', commits: [{ operationId: 'accepted-before-failure', revision: 5, status: 'applied' }],
  } })
  expect(failed.summary).not.toContain('子助手最终报告')
  expect(failed.summary).not.toContain('已说明本页实际修改')
  await h.audit('accepted-receipt-with-child-failure', failed)
})

it('retains formal committed receipts when Engine.wait throws and the catch path stops the child', async () => {
  const h = await fixture({ tools: [tool(1, 'object.insert', receipt('applied', 5, 'accepted-before-wait-error'))] })
  const waitFailure = new Error('fixture wait failed after the formal commit')
  vi.mocked(h.engine.wait).mockRejectedValueOnce(waitFailure)
  const failed = await h.start()
  // Runner's catch path stops the child, so its non-success result is cancelled.
  // That result must not discard the already accepted transaction or become ready.
  expect(failed).toMatchObject({ status: 'cancelled', candidateComplete: false, childRunId: 'child-1', artifacts: [],
    documentDelivery: { status: 'committed', documentId: pageGrant.documentId, epoch: pageGrant.epoch,
      target: pageGrant.target, revision: 5,
      commits: [{ operationId: 'accepted-before-wait-error', revision: 5, status: 'applied' }] } })
  expect(h.engine.wait).toHaveBeenCalledTimes(1)
  expect(h.engine.stop).toHaveBeenCalledExactlyOnceWith('child-1')
  expect(h.engine.start).toHaveBeenCalledTimes(1)
  await h.audit('accepted-receipt-with-wait-error', { injectedWaitError: waitFailure.message, job: failed })
})

it('passes a fresh host page grant to Engine.resume and settles from the resumed child receipts', async () => {
  const h = await fixture(), first = await h.start()
  const grant = { ...pageGrant, revision: 5, parentLease: 'host-parent-lease-2' }
  h.finishNextWith({ tools: [tool(1, 'object.update', receipt('applied', 6, 'actual-resumed-page-update'))] })
  await h.service.resumeNative({ runId: 'parent', jobId: 'resumed-document-job', taskId: 'resume-page-task', permission: 'full',
    sourceRunId: 'parent', sourceJobId: first.jobId, documentGrant: grant, intent: { ...intent, goal: '仅调整本页现有说明' }, sources: [] })
  const ready = await h.service.wait('parent', 'resumed-document-job', 5000), resumed = h.starts[1]!
  expect(h.engine.resume).toHaveBeenCalledTimes(1)
  expect(resumed.method).toBe('resume')
  expect(resumed.previous).toBe(first.childRunId)
  expect(resumed.options).toMatchObject({ continuationReads: 'none', documentGrant: grant,
    delegatedBy: { runId: 'parent', jobId: ready.jobId } })
  expect(resumed.input.permission).toBe('workspace')
  expect(resumed.input.documents).toEqual([{ documentId: grant.documentId, epoch: grant.epoch, revision: 5,
    writable: [grant.target], selection: [grant.target] }])
  expect(h.brief(1)).toMatchObject({ delivery: 'document', goal: '仅调整本页现有说明' })
  expect(ready.documentDelivery?.commits).toEqual([{ operationId: 'actual-resumed-page-update', revision: 6, status: 'applied' }])
  expect(ready.artifacts).toEqual([])
  await h.audit('resumed-page-grant', { grant, engineOptions: { documentGrant: resumed.options?.documentGrant,
    continuationReads: resumed.options?.continuationReads }, childDocuments: resumed.input.documents, job: ready })
})

it('requires fresh page authority for a user child-view continuation and preserves the new user text', async () => {
  const h = await fixture(), first = await h.start()
  const text = '请把本页说明改为“小时与水费可调”，保留现有计算。'
  await expect(h.service.resumeFromUser({ runId: 'parent', jobId: first.jobId, submissionId: 'user-without-fresh-grant',
    text, permission: 'full' })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(h.engine.start).toHaveBeenCalledTimes(1)
  expect(h.engine.resume).not.toHaveBeenCalled()
  const grant: NativeDocumentGrant = { ...pageGrant, revision: 5, parentLease: 'host-current-user-page-lease' }
  h.finishNextWith({ tools: [tool(1, 'object.update', receipt('applied', 6, 'actual-user-page-update'))] })
  const opened = await h.service.resumeFromUser({ runId: 'parent', jobId: first.jobId, submissionId: 'user-with-fresh-grant',
    text, permission: 'full', documentGrant: grant })
  const ready = await h.service.wait('parent', opened.jobId, 5000), resumed = h.starts[1]!
  expect(ready, ready.reason).toMatchObject({ status: 'ready', childRunId: 'child-2', artifacts: [], documentDelivery: {
    status: 'committed', revision: 6, commits: [{ operationId: 'actual-user-page-update', revision: 6, status: 'applied' }],
  } })
  expect(h.engine.start).toHaveBeenCalledTimes(1)
  expect(h.engine.resume).toHaveBeenCalledTimes(1)
  expect(resumed.options).toMatchObject({ documentGrant: grant, continuationReads: 'none' })
  expect(resumed.options).not.toHaveProperty('userInitiatedCandidate')
  expect(resumed.input.permission).toBe('workspace')
  expect(resumed.input.documents).toEqual([{ documentId: grant.documentId, epoch: grant.epoch, revision: grant.revision,
    writable: [grant.target], selection: [grant.target] }])
  expect(h.brief(1).goal).toContain(intent.goal)
  expect(h.brief(1).goal).toContain(text)
  expect(JSON.stringify(resumed.input.context)).toContain('用户在子任务视图续接已授权正式页面')
  expect(JSON.stringify(resumed.input.context)).toContain(text)
  await h.audit('user-child-view-fresh-page-grant', { userText: text, grant, childDocuments: resumed.input.documents,
    childPermission: resumed.input.permission, job: ready, missingGrantStartedChild: false })
})

it('settles the parent job without requiring an artifact read for an already delivered formal page', async () => {
  const h = await fixture(), ready = await h.start()
  const pending: ExecutionToolRecord = { callId: 'parent-delegate', providerCallId: 'parent-delegate', requestId: 'parent-request',
    call: { name: 'delegate.agent', input: intent }, state: 'returned', result: { kind: 'read', data: { job: ready.jobId, status: 'running' } } }
  const observed: ExecutionToolRecord = { callId: 'parent-status', providerCallId: 'parent-status', requestId: 'parent-status-request',
    call: { name: 'job.status', input: { job: ready.jobId } }, state: 'returned', result: { kind: 'read', data: {
      kind: 'delegation', jobId: ready.jobId, status: ready.status, terminal: ready.terminal, snapshot: ready,
    } } }
  const record = { ...h.parent, tools: [pending, observed] }
  expect(executionCompletionIssues(record).filter(issue => issue.kind === 'delegation' && issue.job === ready.jobId)).toEqual([])
  expect(record.tools.map(item => item.call.name)).toEqual(['delegate.agent', 'job.status'])
  await h.audit('parent-job-no-artifact-read', { issues: executionCompletionIssues(record), tools: record.tools })
})
