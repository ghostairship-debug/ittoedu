// @vitest-environment node
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { initialWorkingNote } from '../../src/core/tools/TaskNoteTools'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource, nativeTaskRequirementsContext } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import type { ExecutionRunRecord, ExecutionStart, ExperienceFlowDecision } from '../../src/shared/workbench/execution'
import type { NativeDocumentGrant } from '../../src/shared/workbench/toolPorts'

const choices: ExperienceFlowDecision[] = [
  { documentId: 'work-a', mode: 'designed', summary: '完成场景中的实验触发后续内容。', sourceRefs: ['tool:parent-observe'] },
  { documentId: 'work-b', mode: 'existing', summary: '沿用模板现有目录、返回和页间衔接。' },
  { documentId: 'work-c', mode: 'open', summary: '自由探索游戏，不要求显式导航，可关闭宿主兜底。' },
]
function parent(): ExecutionRunRecord {
  const record: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, status: 'running', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'parent-conversation', taskId: 'parent-task', instruction: '\uFEFF请完成三份体验不同的作品。\r\n这是真实用户原话。  🧪',
      selection: { model: 'frozen-parent-model', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
        baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture-only' },
        billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unknown' } } },
      documents: choices.map(choice => ({ documentId: choice.documentId, writable: [{ kind: 'document' as const }] })),
      permission: 'workspace', workspaceRoot: path.resolve(os.tmpdir(), 'experience-flow-parent') },
    messages: [{ role: 'assistant', content: 'PRIVATE_PARENT_HISTORY' }], initialMessageCount: 1, requests: [], tools: [],
    steering: [{ submissionId: 'user-adjustment', text: '保留模板中已有的使用方式。', acceptedAt: 2, appliedAt: 3 }] }
  record.workingNote = { ...initialWorkingNote(record.input), experienceFlows: structuredClone(choices),
    decisions: [{ text: 'PRIVATE_OTHER_DECISION' }], remaining: ['PRIVATE_REMAINING'], risks: ['PRIVATE_RISK'] }
  return record
}

it('freezes only the typed per-work choices separately from exact user requirements', () => {
  const record = parent(), source = createNativeTaskRequirementsSource(record)
  const captured = JSON.parse(new TextDecoder().decode(source.bytes))
  expect(captured).toEqual({ instruction: record.input.instruction, userAdjustments: record.steering,
    advisory: { authority: 'parent-model-decisions', experienceFlows: choices } })
  const context = nativeTaskRequirementsContext(source)
  expect(context.advisory?.experienceFlows).toEqual(choices)
  expect(context.scope).toContain('不是用户原话、完成证明或新授权')
  expect(context.scope).toContain('不把一份作品的决定套用到其他作品')
  for (const unrelated of ['PRIVATE_PARENT_HISTORY', 'PRIVATE_OTHER_DECISION', 'PRIVATE_REMAINING', 'PRIVATE_RISK', 'fixture-only'])
    expect(new TextDecoder().decode(source.bytes) + JSON.stringify(context)).not.toContain(unrelated)
  record.workingNote!.experienceFlows![1]!.summary = '后来才决定的新路径'
  record.workingNote!.experienceFlows!.push({ documentId: 'work-d', mode: 'open', summary: '后来的另一个作品' })
  expect(nativeTaskRequirementsContext(source).advisory?.experienceFlows).toEqual(choices)
  expect(createNativeTaskRequirementsSource(record).version).not.toBe(source.version)
})

it('keeps unrelated note changes out of the frozen source version and preserves legacy no-flow inputs', () => {
  const record = parent(), source = createNativeTaskRequirementsSource(record)
  record.workingNote!.decisions = [{ text: '另一个不相关判断' }]
  record.workingNote!.remaining = []
  expect(createNativeTaskRequirementsSource(record).version).toBe(source.version)
  const legacy = createNativeTaskRequirementsSource({ ...record, workingNote: { summary: 'legacy-advisory-only' } })
  expect(nativeTaskRequirementsContext(legacy)).not.toHaveProperty('advisory')
  expect(nativeTaskRequirementsContext(legacy).text).toBe(record.input.instruction)
  const malformed = createNativeTaskRequirementsSource({ ...record, workingNote: { experienceFlows: [{ status: 'done' }] } })
  expect(nativeTaskRequirementsContext(malformed)).not.toHaveProperty('advisory')
  expect(nativeTaskRequirementsContext(malformed).text).toBe(record.input.instruction)
})

it('projects only an explicitly granted work while keeping the immutable source identity and bytes', () => {
  const source = createNativeTaskRequirementsSource(parent()), before = new Uint8Array(source.bytes)
  const context = nativeTaskRequirementsContext({ ...source, name: 'inputs/' + source.name }, 'work-b')
  expect(context).toMatchObject({ source: source.source, path: 'inputs/' + source.name, version: source.version,
    byteLength: source.bytes.byteLength, advisory: { authority: 'parent-model-decisions', experienceFlows: [choices[1]] } })
  expect(nativeTaskRequirementsContext(source, 'unrelated-work')).not.toHaveProperty('advisory')
  expect(source.bytes).toEqual(before)
  expect(nativeTaskRequirementsContext(source).advisory?.experienceFlows).toHaveLength(3)
})

it('passes the frozen choice through the real native runner without rereading live parent notes or changing model selection', async () => {
  // The runner boundary is real; the Engine is a no-provider fixture. This verifies
  // projection and grant preservation, not document edits, visual quality or Save.
  const record = parent()
  const grant: NativeDocumentGrant = { documentId: 'work-b', epoch: 'work-b-epoch', revision: 4,
    target: { kind: 'course-surface', surfaceId: 'page-one' }, parentLease: 'host-issued-parent-lease' }
  let started: ExecutionStart | undefined, child: ExecutionRunRecord | undefined
  const engine: NativeExecutionEnginePort = {
    read: async runId => runId === record.runId ? record : child?.runId === runId ? child : null,
    start: async (input, _continuation, onPrepared, options) => {
      started = structuredClone(input)
      child = { ...record, runId: 'child', input, messages: [], initialMessageCount: 0, requests: [], tools: [],
        workingNote: initialWorkingNote(input), delegatedBy: options?.delegatedBy }
      await onPrepared?.(child)
      return child
    },
    resume: async () => { throw new Error('No resume in this projection case') },
    wait: async () => ({ ...child!, status: 'completed' }),
    stop: async () => child ?? null, subscribe: () => () => {}, message: async () => record,
  }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const source = await runner.requirements(record.runId)
  record.workingNote!.experienceFlows![1]!.summary = 'LIVE_PARENT_CHANGE_MUST_NOT_REPLACE_FROZEN_CHOICE'
  const result = await runner.run({ runId: record.runId, jobId: 'page-job', taskId: 'page-task',
    copyRoot: path.resolve(os.tmpdir(), 'experience-flow-child'), permission: 'workspace', documentGrant: grant,
    intent: { goal: '仅完成模板中的这一页', sharedBrief: '保留当前页主题', delivery: 'document', target: { path: 'pages/page-one.json' } },
    sources: [{ ...source, name: 'inputs/' + source.name }] })
  expect(result.status, result.reason).toBe('verified')
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const brief = JSON.parse(started!.instruction.slice(started!.instruction.indexOf(marker) + marker.length))
  expect(brief.requirements[0]).toMatchObject({ path: 'inputs/' + source.name, version: source.version,
    text: record.input.instruction, advisory: { authority: 'parent-model-decisions', experienceFlows: [choices[1]] } })
  expect(started!.instruction).not.toContain('LIVE_PARENT_CHANGE_MUST_NOT_REPLACE_FROZEN_CHOICE')
  expect(started!.selection).toEqual(record.input.selection)
  expect(started!.documents).toEqual([{ documentId: grant.documentId, epoch: grant.epoch, revision: grant.revision,
    writable: [grant.target], selection: [grant.target] }])
})
