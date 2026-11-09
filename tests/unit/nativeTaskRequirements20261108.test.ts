// @vitest-environment node
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { createNativeTaskRequirementsSource, nativeTaskRequirementsContext,
  NATIVE_TASK_REQUIREMENTS_FILENAME } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'

const original = '\uFEFF请完成四页作品。\r\n第4页：每处实测/正常流量、持续小时均可编辑；单位水费（元/升）默认0.005且可编辑。\n图书馆120/40升每小时持续8小时，食堂90/30持续6小时，宿舍160/80持续8小时。\n本轮主助手负责整体四页及保存，子任务只完成被分配页面。  🧪\n'
type Steering = NonNullable<ExecutionRunRecord['steering']>
const parent = (instruction = original, steering: Steering = []) => ({
  runId: 'parent-run-1', input: { instruction }, steering,
})
const content = (source: ReturnType<typeof createNativeTaskRequirementsSource>) =>
  JSON.parse(new TextDecoder().decode(source.bytes))

it('preserves the complete original requirements through UTF-8, including editable hours, price and parent routing', () => {
  const source = createNativeTaskRequirementsSource(parent())
  expect(source.name).toBe(NATIVE_TASK_REQUIREMENTS_FILENAME)
  expect(source.mimeType).toBe('application/json')
  expect(content(source)).toEqual({ instruction: original, userAdjustments: [] })
  expect(nativeTaskRequirementsContext(source).text).toBe(original)
})

it('keeps run provenance separate from the immutable content version', () => {
  const source = createNativeTaskRequirementsSource(parent())
  expect(source.source).toBe('task-requirements:parent-run-1')
  expect(source.version).toBe('sha256:' + createHash('sha256').update(source.bytes).digest('hex'))
  const otherRun = createNativeTaskRequirementsSource({ ...parent(), runId: 'parent-run-2' })
  expect(otherRun.source).toBe('task-requirements:parent-run-2')
  expect(otherRun.version).toBe(source.version)
  expect(createNativeTaskRequirementsSource(parent(original + '修订')).version).not.toBe(source.version)
})

it('advertises the relocated input and the child scope without copying unrelated parent state', () => {
  const input = { ...parent(),
    input: { instruction: original, selection: { connection: { secret: 'credential-do-not-copy' } }, attachments: ['private-attachment'] },
    messages: [{ role: 'assistant', content: 'parent-history-do-not-copy' }],
    workingNote: { summary: 'model-summary-do-not-copy' },
  }
  const source = createNativeTaskRequirementsSource(input)
  const context = nativeTaskRequirementsContext({ ...source, name: 'inputs/' + source.name })
  expect(context.path).toBe('inputs/' + NATIVE_TASK_REQUIREMENTS_FILENAME)
  expect(context.text).toBe(original)
  expect(context.scope).toContain('goal/sharedBrief')
  expect(context.scope).toContain('不扩大本子任务 goal、权限或可写范围')
  expect(context.scope).toContain('不要求本子任务全部执行或接管父任务全部分工')
  const visible = JSON.stringify(context) + new TextDecoder().decode(source.bytes)
  for (const unrelated of ['credential-do-not-copy', 'private-attachment', 'parent-history-do-not-copy', 'model-summary-do-not-copy'])
    expect(visible).not.toContain(unrelated)
})

it('preserves applied real user changes in journal order with their original identity and timestamps', () => {
  const changes: Steering = [
    { submissionId: 'user-1', text: '  持续小时还需支持小数。\r\n', acceptedAt: 10, appliedAt: 12 },
    { submissionId: 'user-2', text: '单位水费改为默认0.006；仍可编辑。🧪', acceptedAt: 14, appliedAt: 15 },
  ]
  const source = createNativeTaskRequirementsSource(parent(original, changes))
  expect(content(source)).toEqual({ instruction: original, userAdjustments: changes })
  expect(nativeTaskRequirementsContext(source).userAdjustments).toEqual(changes)
  expect(createNativeTaskRequirementsSource(parent()).version).not.toBe(source.version)
})

it('excludes collaboration messages and unapplied user changes rather than promoting them to requirements', () => {
  const changes: Steering = [
    { submissionId: 'peer', senderRunId: 'child-peer', text: '协作摘要不是用户修订', acceptedAt: 1, appliedAt: 2 },
    { submissionId: 'pending-user', text: '尚未应用的改动', acceptedAt: 3 },
    { submissionId: 'applied-user', text: '已应用的用户原话', acceptedAt: 4, appliedAt: 5 },
  ]
  expect(content(createNativeTaskRequirementsSource(parent(original, changes))).userAdjustments)
    .toEqual([{ submissionId: 'applied-user', text: '已应用的用户原话', acceptedAt: 4, appliedAt: 5 }])
})

it('freezes requirements at preparation instead of observing later parent mutations', () => {
  const input = parent(original, [{ submissionId: 'user-1', text: '保留此版原话', acceptedAt: 1, appliedAt: 2 }])
  const source = createNativeTaskRequirementsSource(input)
  input.input.instruction = '后来的任务原文'
  input.steering[0]!.text = '后来的修改'
  input.steering.push({ submissionId: 'user-2', text: '后来应用', acceptedAt: 3, appliedAt: 4 })
  expect(nativeTaskRequirementsContext(source)).toMatchObject({ text: original,
    userAdjustments: [{ submissionId: 'user-1', text: '保留此版原话', acceptedAt: 1, appliedAt: 2 }] })
})

it('freezes complete workflow results before projecting a brief with a child-local file continuation', () => {
  const text = '开始\n' + '阶段原结果'.repeat(12000) + '\nTAIL_SENTINEL'
  const workflow = { name: '完整交接', revision: 2, status: 'running', current: { id: 'author', task: '消费原始结果', inputs: {
    prior: { status: 'succeeded', sourceId: 'run:parent-run-1:tool:original-call', output: { text, rows: Array.from({ length: 900 }, (_, index) => ({ index })) } },
  } }, nodes: [{ id: 'prior', kind: 'agent', status: 'succeeded' }, { id: 'author', kind: 'agent', status: 'running' }] }
  const source = createNativeTaskRequirementsSource(parent(), workflow)
  const frozenWorkflow = structuredClone(workflow)
  workflow.current.inputs.prior.output.text = 'later parent mutation'
  expect(content(source).advisory.workflow).toEqual(frozenWorkflow)
  expect(content(source).advisory.workflow.current.inputs.prior.output.text).toBe(text)
  expect(source.version).toBe('sha256:' + createHash('sha256').update(source.bytes).digest('hex'))
  const context = nativeTaskRequirementsContext({ ...source, name: 'inputs/__task_requirements-2.json' })
  const advisory = context.advisory as any
  expect(advisory.workflowSource).toMatchObject({ path: 'inputs/__task_requirements-2.json', version: source.version,
    jsonPath: ['advisory', 'workflow'], read: { tool: 'file.read', input: { path: 'inputs/__task_requirements-2.json' } } })
  expect(advisory.workflow.modelDelivery).toMatchObject({ complete: false, sourceId: source.source,
    read: { tool: 'file.read', input: { path: 'inputs/__task_requirements-2.json' } } })
  expect(JSON.stringify(advisory.workflow)).not.toContain('TAIL_SENTINEL')
  expect(JSON.stringify(advisory.workflow)).not.toContain('"tool":"context.read"')
  expect(Buffer.byteLength(JSON.stringify(advisory.workflow), 'utf8')).toBeLessThan(14000)
  expect(content(source).advisory.workflow).toEqual(frozenWorkflow)
})

it('keeps a small workflow brief intact while identifying its own complete frozen file', () => {
  const workflow = { name: '短交接', current: { id: 'next', inputs: { prior: { output: { count: 3 } } } } }
  const source = createNativeTaskRequirementsSource(parent(), workflow)
  const context = nativeTaskRequirementsContext(source)
  expect(context.advisory).toMatchObject({ workflow, workflowSource: {
    source: source.source, path: source.name, read: { tool: 'file.read', input: { path: source.name } },
  } })
})
